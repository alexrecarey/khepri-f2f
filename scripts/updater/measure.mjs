#!/usr/bin/env node
// Measures one check of the army updater (updater/check.js), and one "Make
// live" (updater/make.js), in workerd, the Workers runtime, on a real
// snapshot: the isolate's peak heap and the CPU time, against a Worker's
// 128 MB and its CPU limit.
//
//   node scripts/updater/measure.mjs [snapshots folder] [--cap <MB>]
//
// The snapshot the folder's live.json names (default .cache/army, as
// fetch-army leaves it) is put in wrangler dev's local R2, never the real
// bucket, and made live. A fake Army API answers as Corvus Belli's does
// (src/pipeline/armyApi.js: 304 for a metadata file that hasn't changed,
// every army whole, compressed as the request accepts) and serves it as it
// is (nothing new), then as a release: every file changed (each army a new
// version, every loadout a point dearer, the metadata a byte longer), the
// worst case for the download, the build and the diff. Auto-live is on
// (updater/switch.json seeded) and the same server answers as main's deploy
// hook does at /hook, a stub, so a release that passes is made live in the
// local R2 and its build asked for, as it would be. Then "Make live" of
// the folder's snapshot after such a release was made live (a rollback,
// which pauses auto-live): it builds the snapshot again, checks it and
// diffs it against the release, as a release's check does, without the
// download; the check before it isn't measured. Then a check with nothing
// new that checks a failed release again (updater/recheck.js): R2 also
// holds a copy of the snapshot under a newer id, RECHECKED, whose report
// says an earlier updater failed its checks, and the API serves its files;
// the check downloads them, finds nothing new, then builds and checks the
// copy with its version (each wrangler dev is a new one), diffs it and
// makes it live, as a release's check does. wrangler dev runs
// measureWorker.mjs, which runs check() from its Cron Trigger
// (--test-scheduled) and make() from POST /make/<snapshot>, with the API's
// address swapped. Each run reports:
//   heap   V8's own figure: workerd runs with --trace-gc, which prints an
//          isolate's heap at each garbage collection; the peak is the
//          largest "used before" of the Worker's isolate (MB, 10^6 bytes)
//   cap    the release, and the make, again with --max-heap-size=<MB> (128
//          unless --cap): V8 stops the isolate if its heap ever needs more
//   CPU    user + system time during the check (/proc) of the Worker's
//          workerd: its busiest thread (the isolate's, the CPU time a Worker
//          is charged) and all its threads (V8's GC helpers too)
//   wall   from the trigger (the make's POST) to the end of the check
//          (local disk and API)
//   RSS    the Worker's workerd's peak resident memory during the check
//          (VmHWM, reset before it), and before it: the process's, so
//          workerd itself too, not only the Worker's isolate
// and the subrequests it made (API, hook, R2), the bytes the API sent (on
// the wire, compressed), the state it wrote and what live.json names after.
// Each run's wrangler output is kept in its .cache/measure-* folder
// (dev.log).
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import {apiEtag} from '../../src/pipeline/armyApi.js';
import {LIVE, isMetadataPath, liveSnapshot, snapshotId, snapshotKey, snapshotPaths} from '../../src/pipeline/snapshot.js';
import {reportKey} from '../../updater/r2.js';
import {SWITCH} from '../../updater/release.js';
import {CACHE, ROOT, dirStore} from '../army/store.mjs';
import {WRANGLER} from '../crests/config.mjs';

const args = process.argv.slice(2);
const capAt = args.indexOf('--cap');
const CAP_MB = capAt >= 0 ? Number(args[capAt + 1]) : 128;
const folder = args.find((a, i) => !a.startsWith('--') && i !== capAt + 1) ?? CACHE;
const store = dirStore(path.resolve(folder));
const snapshot = await liveSnapshot(store.get);
const SNAPSHOT_KEYS = [snapshotKey(snapshot.id, 'manifest'), ...snapshotPaths(snapshot.manifest).map((p) => snapshotKey(snapshot.id, p))];
const NEW_VERSION = '7.99999.1';
// The copy a check with nothing new checks again: an hour newer, the same
// files (its manifest's time is its id's), failed by an updater whose
// report said no version.
const RECHECKED_AT = new Date(Date.parse(snapshot.manifest.fetchedAt) + 3600_000).toISOString();
const RECHECKED = snapshotId(RECHECKED_AT);
/** @returns {Promise<[string, string][]>} */
const recheckedKeys = async () => [
  [snapshotKey(RECHECKED, 'manifest'), JSON.stringify({...JSON.parse(await store.get(snapshotKey(snapshot.id, 'manifest'))), fetchedAt: RECHECKED_AT})],
  ...await Promise.all(snapshotPaths(snapshot.manifest).map(async (p) => /** @type {[string, string]} */ ([snapshotKey(RECHECKED, p), await store.get(snapshotKey(snapshot.id, p))]))),
  [reportKey(RECHECKED), JSON.stringify({id: RECHECKED, outcome: 'changed', snapshot: RECHECKED, version: null,
    check: {passed: false, errors: ['measure.mjs: failed by an earlier updater'], warnings: []}})],
];

// A release made of the snapshot: what the fake API serves when `release`.
/** @param {string} apiPath @param {string} text */
const released = (apiPath, text) => (isMetadataPath(apiPath) ? `${text}\n`
  : text.replace(/"version":"[^"]*"/, `"version":"${NEW_VERSION}"`).replace(/"points":(\d+)/g, (_, p) => `"points":${Number(p) + 1}`));

// What the API compresses an answer with, of what the request accepts: CB's
// sent deflate to curl's "deflate, gzip, br, zstd" (2026-12-23).
const ENCODINGS = {deflate: zlib.deflateSync, gzip: zlib.gzipSync};

// What main's deploy hook answers a POST
// (developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/).
const HOOK_ANSWER = JSON.stringify({success: true, errors: [], messages: [], result: {build_uuid: '00000000-0000-4000-8000-000000000000', branch: 'main', worker: 'khepri-f2f'}});

/**
 * The fake Army API, as the real one answers (src/pipeline/armyApi.js): a
 * metadata file with Express's ETag, 304 to If-None-Match; an army's file
 * with its MD5, always whole; each compressed as the request accepts.
 * Counts the requests and the bytes it sends. POST /hook is the stub
 * deploy hook, counted apart.
 */
async function fakeApi() {
  const api = {release: false, requests: 0, hooks: 0, port: 0, sent: 0, encodings: new Set()};
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/hook') {
      api.hooks++;
      res.writeHead(200, {'content-type': 'application/json'}).end(HOOK_ANSWER);
      return;
    }
    api.requests++;
    const apiPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.replace(/^\/army\//, ''));
    let text;
    try {
      text = await store.get(snapshotKey(snapshot.id, apiPath));
    } catch {
      res.writeHead(404).end();
      return;
    }
    const body = api.release ? released(apiPath, text) : text;
    const etag = isMetadataPath(apiPath) ? await apiEtag(body) : `"${createHash('md5').update(body).digest('hex')}"`;
    if (isMetadataPath(apiPath) && req.headers['if-none-match'] === etag) {
      res.writeHead(304, {etag}).end();
      return;
    }
    const accepted = String(req.headers['accept-encoding'] ?? '');
    api.encodings.add(accepted);
    const encoding = Object.keys(ENCODINGS).find((e) => accepted.includes(e));
    const sent = encoding ? ENCODINGS[/** @type {keyof typeof ENCODINGS} */ (encoding)](body) : Buffer.from(body);
    api.sent += sent.length;
    res.writeHead(200, {etag, 'content-type': 'application/json', ...(encoding ? {'content-encoding': encoding} : {})}).end(sent);
  });
  // Connections kept open while idle: the hook is asked after the build,
  // past Node's 5 s, on the one workerd kept from the download, which
  // would be closed under it (a reset, and the hook asked again).
  server.keepAliveTimeout = 0;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  api.port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  return {api, close: () => (server.close(), server.closeAllConnections())};
}

// wrangler dev starts two workerd processes in its group: a proxy on the dev
// port and the one that runs the Worker. Which is which shows in the GC trace
// (each line starts with its pid), so all of them are measured and the run
// keeps the one whose isolate peaked.
const statFields = (/** @type {string} */ stat) => stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
async function workerds(/** @type {number} */ group) {
  const pids = [];
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const comm = (await readFile(`/proc/${entry}/comm`, 'utf8').catch(() => '')).trim();
    const stat = comm === 'workerd' ? await readFile(`/proc/${entry}/stat`, 'utf8').catch(() => '') : '';
    if (stat && Number(statFields(stat)[2]) === group) pids.push(Number(entry));
  }
  return pids;
}
/** A /proc/<pid>/status figure, in MiB. @param {number} pid @param {string} field */
const statusMiB = async (pid, field) => Number(new RegExp(`${field}:\\s+(\\d+)`).exec(await readFile(`/proc/${pid}/status`, 'utf8'))?.[1]) / 1024;
const TICKS_PER_SECOND = 100;
// Each thread's user + system seconds: the busiest one is the isolate's (the
// CPU time a Worker is charged), the sum adds V8's GC helpers and workerd's.
async function threadSeconds(/** @type {number} */ pid) {
  /** @type {Map<string, number>} */
  const threads = new Map();
  for (const tid of await readdir(`/proc/${pid}/task`)) {
    const stat = await readFile(`/proc/${pid}/task/${tid}/stat`, 'utf8').catch(() => '');
    if (stat) threads.set(tid, (Number(statFields(stat)[11]) + Number(statFields(stat)[12])) / TICKS_PER_SECOND);
  }
  return threads;
}
function cpuSince(/** @type {Map<string, number>} */ before, /** @type {Map<string, number>} */ after) {
  const used = [...after].map(([tid, s]) => s - (before.get(tid) ?? 0));
  return {isolate: Math.max(0, ...used), all: used.reduce((a, b) => a + b, 0)};
}

// What stops a run: wrangler's errors, an exception, V8 out of memory.
const FAILED = /\[ERROR\]|Uncaught|out of memory/i;
// [pid:0xisolate] 1234 ms: Mark-Compact 95.3 (101.2) -> 60.1 (70.3) MB, ...
const GC = /\[(\d+):(0x[0-9a-f]+)(?::\d+)?\]\s+\d+ ms: .*? ([\d.]+) \(([\d.]+)\) -> ([\d.]+) \(([\d.]+)\) MB/;

/**
 * One check in a fresh wrangler dev, with `v8Flags`; with `make`, that
 * check unmeasured, then "Make live" of the folder's snapshot, measured;
 * with `recheck`, R2 holds RECHECKED too.
 * @param {string} name
 * @param {Awaited<ReturnType<typeof fakeApi>>['api']} api
 * @param {string} v8Flags
 * @param {{make?: boolean, recheck?: boolean}} [how]
 */
async function run(name, api, v8Flags, {make = false, recheck = false} = {}) {
  const persist = await mkdtemp(path.join(ROOT, '.cache', 'measure-'));
  const port = 8700 + Math.floor(Math.random() * 200);
  /** @type {string[]} */
  const lines = [];
  const dev = spawn('npx', ['--yes', WRANGLER, 'dev', '--config', path.join(ROOT, 'scripts', 'updater', 'measure.jsonc'),
    '--port', String(port), '--inspector-port', String(port + 1000), '--test-scheduled', '--persist-to', persist,
    '--var', `FAKE_API:http://127.0.0.1:${api.port}/army`, '--var', `FAKE_HOOK:http://127.0.0.1:${api.port}/hook`], {
    // Its own process group, stopped whole at the end: npx doesn't pass a
    // signal on to wrangler, nor wrangler always to workerd.
    cwd: ROOT, detached: true, env: {...process.env, MINIFLARE_WORKERD_V8_FLAGS: v8Flags, WRANGLER_SEND_METRICS: 'false'}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = createWriteStream(path.join(persist, 'dev.log'));
  for (const stream of [dev.stdout, dev.stderr]) {
    let rest = '';
    stream.on('data', (chunk) => {
      log.write(chunk);
      const parts = (rest + chunk).split('\n');
      rest = /** @type {string} */ (parts.pop());
      lines.push(...parts);
    });
  }
  // 'close' comes once every process of the group has let go of the output
  // (npx exits before wrangler and workerd stop writing).
  const closed = new Promise((resolve) => dev.on('close', resolve));
  const until = async (/** @type {RegExp} */ re, /** @type {number} */ from, ms = 600_000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      // A failure first: after a crash wrangler restarts workerd and runs
      // the event again, whose line isn't this run's.
      const failed = lines.slice(from).find((l) => FAILED.test(l));
      if (failed || dev.exitCode !== null) throw new Error(`${name}: ${failed ?? 'wrangler stopped'} (${persist}/dev.log)`);
      const line = lines.slice(from).find((l) => re.test(l));
      if (line) return line;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`${name}: no ${re} after ${ms / 1000} s (${persist}/dev.log)`);
  };
  try {
    await until(/Ready on http/, 0, 120_000);
    const base = `http://127.0.0.1:${port}`;
    const on = JSON.stringify({on: true, at: new Date().toISOString(), by: 'owner', why: 'measure.mjs'});
    for (const [key, body] of [...await Promise.all([...SNAPSHOT_KEYS, LIVE].map(async (k) => [k, await store.get(k)])), [SWITCH, on], ...recheck ? await recheckedKeys() : []]) {
      const res = await fetch(`${base}/seed/${key}`, {method: 'PUT', body});
      if (!res.ok) throw new Error(`seed ${key}: ${res.status}`);
    }
    // The release the make rolls back, made live by a check first.
    if (make) {
      const checked = lines.length;
      await fetch(`${base}/__scheduled?cron=23+5+*+*+*`);
      await until(/MEASURE \{/, checked);
    }
    const pids = await workerds(/** @type {number} */ (dev.pid));
    if (!pids.length) throw new Error('no workerd process');
    for (const pid of pids) await writeFile(`/proc/${pid}/clear_refs`, '5');
    const rssBefore = new Map(await Promise.all(pids.map(async (pid) => /** @type {const} */ ([pid, await statusMiB(pid, 'VmRSS')]))));
    const mark = lines.length;
    const requests = api.requests;
    const hooks = api.hooks;
    const sent = api.sent;
    const before = new Map(await Promise.all(pids.map(async (pid) => /** @type {const} */ ([pid, await threadSeconds(pid)]))));
    const t0 = Date.now();
    await fetch(make ? `${base}/make/${snapshot.id}` : `${base}/__scheduled?cron=23+5+*+*+*`, {method: make ? 'POST' : 'GET'});
    const done = await until(/MEASURE \{/, mark);
    const wall = (Date.now() - t0) / 1000;
    /** @type {Map<string, {pid: number, peak: number, committed: number, gcs: number}>} */
    const isolates = new Map();
    for (const line of lines.slice(mark)) {
      const m = GC.exec(line);
      if (!m) continue;
      const i = isolates.get(m[2]) ?? {pid: Number(m[1]), peak: 0, committed: 0, gcs: 0};
      isolates.set(m[2], {...i, peak: Math.max(i.peak, Number(m[3])), committed: Math.max(i.committed, Number(m[4]), Number(m[6])), gcs: i.gcs + 1});
    }
    const heap = [...isolates.values()].sort((a, b) => b.peak - a.peak)[0];
    const start = heap && before.get(heap.pid);
    // A Worker reloaded during the check (a source file changed) runs in a
    // new workerd, whose CPU wasn't read before it.
    if (!start) throw new Error(`${name}: the check ran in a workerd that started after it (did wrangler reload?) (${persist}/dev.log)`);
    const cpu = cpuSince(start, await threadSeconds(heap.pid));
    const rss = {before: /** @type {number} */ (rssBefore.get(heap.pid)), peak: await statusMiB(heap.pid, 'VmHWM')};
    const {state, count} = JSON.parse(done.slice(done.indexOf('MEASURE ') + 'MEASURE '.length));
    const mail = lines.slice(mark).find((l) => l.includes('MEASURE mail:'))?.replace(/^.*MEASURE mail: /, '');
    const live = await (await fetch(`${base}/seed/${LIVE}`)).text();
    // A make writes the last check's state back, its report the make's.
    const outcome = state === null ? 'no lock taken' : make ? `report ${state.report}`
      : `${state.outcome}${state.recheck ? `, ${state.recheck.snapshot} checked again: checks ${state.recheck.passed ? 'pass' : 'FAIL'}` : ''}`;
    return {name, v8Flags, outcome, heap, cpu, wall, rss, api: api.requests - requests, hooks: api.hooks - hooks, sent: api.sent - sent, subrequests: count, mail, live};
  } finally {
    process.kill(-(/** @type {number} */ (dev.pid)), 'SIGTERM');
    if (!(await Promise.race([closed.then(() => true), new Promise((r) => setTimeout(() => r(false), 10_000))]))) {
      process.kill(-(/** @type {number} */ (dev.pid)), 'SIGKILL');
      await closed;
    }
    log.end();
  }
}
const {api, close} = await fakeApi();
const results = [];
try {
  api.release = false;
  results.push(await run('nothing new', api, '--trace-gc'));
  api.release = true;
  results.push(await run('release (every file changed)', api, '--trace-gc'));
  // A cap the run doesn't fit in fails it: say so rather than stop.
  results.push(await run(`release, heap capped at ${CAP_MB} MB`, api, `--trace-gc --max-heap-size=${CAP_MB}`)
    .catch((/** @type {Error} */ e) => ({name: `release, heap capped at ${CAP_MB} MB`, failed: e.message})));
  const rollback = `"Make live" of ${snapshot.id} after the release (a rollback)`;
  results.push(await run(rollback, api, '--trace-gc', {make: true}));
  results.push(await run(`${rollback}, heap capped at ${CAP_MB} MB`, api, `--trace-gc --max-heap-size=${CAP_MB}`, {make: true})
    .catch((/** @type {Error} */ e) => ({name: `${rollback}, heap capped at ${CAP_MB} MB`, failed: e.message})));
  api.release = false;
  const recheck = `nothing new, then ${RECHECKED} (failed earlier) checked again`;
  results.push(await run(recheck, api, '--trace-gc', {recheck: true}));
  results.push(await run(`${recheck}, heap capped at ${CAP_MB} MB`, api, `--trace-gc --max-heap-size=${CAP_MB}`, {recheck: true})
    .catch((/** @type {Error} */ e) => ({name: `${recheck}, heap capped at ${CAP_MB} MB`, failed: e.message})));
} finally {
  close();
}
console.log(`Snapshot ${snapshot.id} from ${store.name}; wrangler ${WRANGLER}\n`);
for (const r of results) {
  if ('failed' in r) {
    console.log(`${r.name}: FAILED: ${r.failed}`);
    continue;
  }
  console.log(`${r.name} [${r.v8Flags}]: ${r.outcome}`);
  console.log(`  heap peak ${r.heap.peak} MB used, ${r.heap.committed} MB committed (${r.heap.gcs} GCs)`);
  console.log(`  CPU ${r.cpu.isolate.toFixed(2)} s on the isolate's thread, ${r.cpu.all.toFixed(2)} s on all of workerd's; wall ${r.wall.toFixed(1)} s; peak RSS ${r.rss.peak.toFixed(0)} MiB (${r.rss.before.toFixed(0)} before)`);
  console.log(`  subrequests: ${r.subrequests.api} to the API (${r.api} answered, ${(r.sent / 1e6).toFixed(2)} MB sent), ${r.subrequests.hook} to the hook (${r.hooks} answered), ${r.subrequests.r2} to R2${r.mail ? `; mail: ${r.mail}` : ''}`);
  console.log(`  live.json after: ${r.live.trim()}`);
}
console.log(`\nThe Worker's Accept-Encoding: ${[...api.encodings].join(' | ') || 'none'}`);
