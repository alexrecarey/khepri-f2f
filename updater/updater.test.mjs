// The army updater (check.js, release.js, deploy.js, events.js, status.js, report.js)
// over a fake R2 binding, a fake Army API (src/pipeline/testArmyApi.mjs: the
// pipeline fixture's three armies and a small army for each other), a fake
// deploy hook, fake Workers Builds events and a fake email.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {format, isDeepStrictEqual} from 'node:util';
import {FACTIONS} from '../src/pipeline/armyApi.js';
import {armyInvariants} from '../src/data/invariants.js';
import {compactArmy, finishArmy} from '../src/pipeline/buildArmy.js';
import {LIVE, factionPath, isMetadataPath, liveText, makeManifest, snapshotKey, snapshotLanguage} from '../src/pipeline/snapshot.js';
import {LANGS, PATHS, RAW, SERVED, fakeApi} from '../src/pipeline/testArmyApi.mjs';
import {MANUAL_GAP_MS, RUN_MS, STATE, UNSENT_MAX, armyBucket, check, newestSnapshot} from './check.js';
import {DEPLOY, HOOK_TRIES, rebuild} from './deploy.js';
import {BUILDS_QUEUE, EVENT_RETRIES, EVENT_RETRY_DELAY_MS, buildEvents} from './events.js';
import {reportKey} from './r2.js';
import {LIVE_LOG, SWITCH} from './release.js';
import {changeSummary, mimeMessage} from './report.js';
import {handle} from './status.js';

const OLD_AT = '2026-12-17T15:56:16.834Z';
const OLD = '20261217T155616Z';
const NEWER_AT = '2026-12-20T09:00:00.000Z';
const NEWER = '20261220T090000Z';
const AT = '2026-12-22T05:23:00.000Z';
const ID = '20261222T052300Z';
/** `ms` after AT. @param {number} ms */
const after = (ms) => new Date(Date.parse(AT) + ms);
const NEXT_DAY = after(24 * 3600_000);

/**
 * The R2 binding, as much of it as the updater uses, over a Map; records
 * each put. An object's ETag is its MD5, as R2's for a put; a put with
 * onlyIf writes nothing and answers null unless the key's ETag is
 * etagMatches, or isn't etagDoesNotMatch ('*': any, so only a key that
 * isn't there). list() answers two folders a page, so the cursor is
 * followed. `stop` says what a put does instead: 'stop' never returns (the
 * Worker is stopped there), 'fail' rejects, a promise holds it until it
 * settles; `getFails`, which gets reject.
 * @param {Map<string, string>} [keys]
 * @param {(key: string, value: string) => 'stop' | 'fail' | Promise<unknown> | undefined} [stop]
 * @param {(key: string) => boolean} [getFails]
 */
function fakeR2(keys = new Map(), stop = () => undefined, getFails = () => false) {
  /** @type {string[]} */
  const puts = [];
  const etag = (/** @type {string} */ key) => {
    const text = keys.get(key);
    return text === undefined ? null : createHash('md5').update(text).digest('hex');
  };
  return {
    keys,
    puts,
    get: async (/** @type {string} */ key) => {
      if (getFails(key)) throw new Error('R2 is down');
      const text = keys.get(key);
      return text === undefined ? null : {text: async () => text, etag: /** @type {string} */ (etag(key))};
    },
    put: async (/** @type {string} */ key, /** @type {string} */ value, /** @type {{onlyIf?: {etagMatches?: string, etagDoesNotMatch?: string}}} */ {onlyIf} = {}) => {
      const how = stop(key, value);
      if (how === 'stop') return new Promise(() => {});
      if (how === 'fail') throw new Error('R2 is down');
      if (how instanceof Promise) await how;
      const now = etag(key);
      if (onlyIf?.etagMatches !== undefined && now !== onlyIf.etagMatches) return null;
      if (onlyIf?.etagDoesNotMatch !== undefined && now !== null && (onlyIf.etagDoesNotMatch === '*' || now === onlyIf.etagDoesNotMatch)) return null;
      puts.push(key);
      keys.set(key, value);
      return {etag: /** @type {string} */ (etag(key))};
    },
    list: async (/** @type {{prefix?: string, delimiter?: string, cursor?: string}} */ {prefix = '', delimiter = '/', cursor}) => {
      const folders = [...new Set([...keys.keys()].filter((k) => k.startsWith(prefix) && k.indexOf(delimiter, prefix.length) >= 0)
        .map((k) => k.slice(0, k.indexOf(delimiter, prefix.length) + 1)))].sort();
      const start = Number(cursor ?? 0);
      const more = start + 2 < folders.length;
      return {delimitedPrefixes: folders.slice(start, start + 2), truncated: more, cursor: more ? String(start + 2) : undefined};
    },
  };
}

/**
 * R2 holding a snapshot of `served` under `id`.
 * @param {Map<string, string>} keys
 * @param {string} id
 * @param {string} fetchedAt
 * @param {Map<string, string>} [served]
 */
async function holding(keys, id, fetchedAt, served = SERVED) {
  for (const [p, text] of served) keys.set(snapshotKey(id, p), text);
  const manifest = await makeManifest(async (key) => /** @type {string} */ (keys.get(key)), {fetchedAt, languages: LANGS, factions: FACTIONS});
  keys.set(snapshotKey(id, 'manifest'), `${JSON.stringify(manifest, null, 1)}\n`);
  return keys;
}
// The log as the first check left it: OLD, published by hand (the seed).
const SEEDED = {pending: null, log: [{at: OLD_AT, from: null, to: OLD, by: 'hand'}]};
/**
 * R2 with the snapshot OLD of what the API serves, live, and logged.
 * @param {Parameters<typeof fakeR2>[1]} [stop]
 */
const liveR2 = async (stop) => fakeR2(new Map([...await holding(new Map(), OLD, OLD_AT), [LIVE, `{"snapshot":"${OLD}"}`], [LIVE_LOG, JSON.stringify(SEEDED)]]), stop);
/** Auto-live on, in `r2`, as Resume leaves it. @param {ReturnType<typeof fakeR2>} r2 */
const switchedOn = (r2) => r2.keys.set(SWITCH, JSON.stringify({on: true, at: OLD_AT, by: 'owner', why: 'Resume pressed on the status page'}));
/** A put of the state that says `outcome`. @param {string} outcome */
const stateSays = (outcome) => (/** @type {string} */ key, /** @type {string} */ value) => key === STATE && JSON.parse(value).outcome === outcome;

/**
 * What the API serves with Fusiliers' first loadout `by` points dearer: PanOceania's English file, as a new version.
 * @param {number} [by] 4 for a later release than the 2 of most tests
 */
function dearer(by = 2) {
  const file = {...structuredClone(RAW.en.factions[101]), version: '7.26356.1'};
  const fusiliers = /** @type {import('../src/pipeline/raw.js').RawUnit} */ (file.units.find((u) => u.id === 1));
  const option = /** @type {import('../src/pipeline/raw.js').RawOption[]} */ (fusiliers.profileGroups?.[0].options)[0];
  option.points += by;
  return new Map([...SERVED, [factionPath('en', 101), JSON.stringify(file)]]);
}

// A cut of the Army always fails the checks that need all of it
// (src/pipeline/buildArmy.test.mjs): buildSnapshot past those, as a
// release that passes.
const WHOLE_ARMY = /is on no trooper any more|is not in the data any more/;
/** @type {typeof import('../src/pipeline/snapshot.js').buildSnapshot} */
const passingBuild = async (get, snapshot) => {
  const en = await snapshotLanguage(get, snapshot, 'en');
  const compacted = compactArmy(en, {generatedAt: snapshot.manifest.fetchedAt});
  const checked = armyInvariants(compacted.army);
  return finishArmy(compacted, {...checked, problems: checked.problems.filter((p) => !WHOLE_ARMY.test(p))}, en, (lang) => snapshotLanguage(get, snapshot, lang));
};
// A Worker over its limits is stopped where it is: a build that never returns.
const stoppedBuild = () => new Promise(() => {});

/**
 * What a check is handed: the bucket over `r2`, the API and the deploy hook
 * (HOOK unless `hook`, answering `answers` in turn: fakeHook), the clock
 * (AT unless `at`) and an email that is recorded (or fails, with
 * `mailFails`, or never returns, with `mailStops`).
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {ReturnType<typeof fakeApi>} api
 * @param {{build?: typeof passingBuild, mailFails?: Error, mailStops?: boolean, at?: Date, hook?: string, answers?: HookAnswer[]}} [how]
 */
function io(r2, api, how = {}) {
  const {build, mailFails, mailStops, at = new Date(AT), answers = [HOOK_ANSWER]} = how;
  const hook = 'hook' in how ? how.hook : HOOK;
  const deployHook = fakeHook(answers);
  /** @type {{subject: string, text: string}[]} */
  const mails = [];
  return {
    mails,
    posted: deployHook.posted,
    io: {
      bucket: armyBucket(r2),
      fetch: /** @type {typeof fetch} */ ((input, init) => (String(input) === HOOK ? deployHook.fetch(input, init) : api.fetch(input, init))),
      now: () => at,
      hook,
      send: async (/** @type {{subject: string, text: string}} */ mail) => {
        if (mailStops) return new Promise(() => {});
        if (mailFails) throw mailFails;
        mails.push(mail);
      },
      ...(build ? {build} : {}),
    },
  };
}
/**
 * A check that runs (or is refused) and returns a state.
 * @param {Parameters<typeof check>} args
 */
async function checked(...args) {
  const state = await check(...args);
  assert.ok(state);
  return state;
}
/**
 * A check that never returns (the Worker is stopped in it), once it has
 * written the state that says `outcome`.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {import('./check.js').IO} checkIo
 * @param {string} outcome
 */
async function stoppedWhile(r2, checkIo, outcome) {
  void check(checkIo);
  for (let i = 0; i < 1000 && !(r2.keys.has(STATE) && JSON.parse(/** @type {string} */ (r2.keys.get(STATE))).outcome === outcome); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(json(r2, STATE).outcome, outcome);
}
// A stand-in for main's deploy hook: its URL is the credential, so the
// tests look for it, and its id, everywhere the updater writes or shows.
const HOOK_ID = 'stub-hook-id-7f3a9c';
const HOOK = `https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/${HOOK_ID}`;
const BUILD = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
// What the hook answers a POST (developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/):
// the build `uuid` it started; HOOK_QUEUED, BUILD handed back, a build of main still queued.
const hookAnswer = (/** @type {string} */ uuid) =>
  ({status: 200, body: JSON.stringify({success: true, errors: [], messages: [], result: {build_uuid: uuid, branch: 'main', worker: 'khepri-f2f'}})});
const HOOK_ANSWER = hookAnswer(BUILD);
const HOOK_QUEUED = {status: 200, body: JSON.stringify({success: true, errors: [], messages: [], result: {build_uuid: BUILD, status: 'queued', created_on: '2026-12-22T05:20:00Z', already_exists: true}})};
const HOOK_500 = {status: 500, body: 'Internal Server Error'};
/** @typedef {{status: number, body: string} | 'throws' | 'stops'} HookAnswer */
/**
 * The deploy hook: the nth POST gets the nth of `answers` (the last once
 * they run out); 'throws' throws as a fetch that gets no answer does,
 * naming the URL, and 'stops' never answers (the Worker is stopped while
 * it waits). Records each POST and its signal.
 * @param {HookAnswer[]} answers
 */
function fakeHook(answers) {
  /** @type {{url: string, method: string | undefined}[]} */
  const posted = [];
  /** @type {(AbortSignal | null | undefined)[]} */
  const signals = [];
  /** @type {typeof fetch} */
  const hookFetch = async (input, init) => {
    posted.push({url: String(input), method: init?.method});
    signals.push(init?.signal);
    const answer = answers[Math.min(posted.length, answers.length) - 1];
    if (answer === 'stops') return new Promise(() => {});
    if (answer === 'throws') throw new TypeError(`fetch failed: ${input} did not answer`);
    return new Response(answer.body, {status: answer.status});
  };
  return {fetch: hookFetch, posted, signals};
}
/**
 * What the Worker hands the pages, over `r2`; records each start, each
 * promise handed to the runtime to see through (`kept`), and each POST to
 * the deploy hook, which answers `answer` (fakeHook). `hook` is the secret
 * DEPLOY_HOOK, HOOK unless given (undefined: not put).
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {{at?: Date, access?: boolean, hook?: string, answer?: HookAnswer}} [how]
 */
function pages(r2, how = {}) {
  const {at = new Date(AT), access = true, answer = HOOK_ANSWER} = how;
  const hook = 'hook' in how ? how.hook : HOOK;
  const started = {count: 0};
  const deployHook = fakeHook([answer]);
  /** @type {Promise<unknown>[]} */
  const kept = [];
  const bucket = armyBucket(r2);
  const now = () => at;
  return {
    started,
    posted: deployHook.posted,
    signals: deployHook.signals,
    kept,
    pages: {
      bucket, now, fromAccess: async () => access, start: async () => { started.count++; },
      rebuild: () => rebuild({bucket, fetch: deployHook.fetch, now, hook}),
      waitUntil: (/** @type {Promise<unknown>} */ promise) => { kept.push(promise); },
      hasHook: hook !== undefined,
    },
  };
}
const json = (/** @type {ReturnType<typeof fakeR2>} */ r2, /** @type {string} */ key) => JSON.parse(/** @type {string} */ (r2.keys.get(key)));
/**
 * The report each email is of: the key of the report in `r2` that keeps it.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {{subject: string, text: string}[]} mails
 */
const mailedReports = (r2, mails) => mails.map((mail) => [...r2.keys.keys()].find((k) => k.startsWith('reports/') && isDeepStrictEqual(json(r2, k).mail, mail)));
const newFiles = [...PATHS.map((p) => snapshotKey(ID, p)), snapshotKey(ID, 'manifest')].sort();

test('nothing new: one request per file (an ETag only for the metadata), and three writes, the state', async () => {
  const r2 = await liveR2();
  const api = fakeApi(SERVED);
  const run = io(r2, api);
  const state = await checked(run.io);
  assert.equal(api.asked.length, PATHS.length);
  assert.ok(api.asked.every((a) => (a.etag !== null) === isMetadataPath(a.path)));
  // The check runs (the state it puts over the one it read), compares with OLD, then nothing new.
  assert.deepEqual(r2.puts, [STATE, STATE, STATE]);
  assert.deepEqual(run.mails, []);
  assert.deepEqual(state, {checkedAt: AT, outcome: 'unchanged', baseline: OLD, snapshot: null, report: null, subject: null, mailError: null, unsent: []});
  assert.deepEqual(json(r2, STATE), state);
});

test('a new release that passes: its snapshot, then the report and the email; live.json untouched', async () => {
  const r2 = await liveR2();
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(run.io);
  // The state that it runs, then that it checks against OLD, the snapshot (the manifest after its files),
  // the state while it builds, then built, then the report and the state.
  assert.deepEqual(r2.puts.slice(0, 2), [STATE, STATE]);
  assert.deepEqual(r2.puts.slice(2, -4).sort(), newFiles);
  assert.equal(r2.puts.indexOf(snapshotKey(ID, 'manifest')), PATHS.length + 2);
  assert.deepEqual(r2.puts.slice(-4), [STATE, STATE, reportKey(ID), STATE]);
  assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.live, report.changedFiles], ['changed', ID, OLD, OLD, [factionPath('en', 101)]]);
  assert.equal(report.version, '7.26351.308–7.26356.1');
  assert.deepEqual([report.check.passed, report.check.errors], [true, []]);
  assert.deepEqual(report.summary, [{title: 'Points changed', count: 1, lines: ['Fusiliers (PanOceania): FUSILIER, 12 pts · 0 SWC · Combi Rifle, Pistol, CC Weapon: Points: 10 → 12']}]);
  assert.equal(run.mails.length, 1);
  assert.deepEqual(report.mail, run.mails[0]);
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks pass');
  assert.match(run.mails[0].text, /New snapshot: 20261222T052300Z .*1 file\(s\) changed since 20261217T155616Z/);
  assert.match(run.mails[0].text, /\nNot live: auto-live is paused \("Resume" on the status page turns it on\)\. Production still builds 20261217T155616Z\. To release it by hand/);
  assert.match(run.mails[0].text, /Points changed: 1\n {4}Fusiliers \(PanOceania\): FUSILIER/);
  assert.deepEqual(state, {checkedAt: AT, outcome: 'changed', baseline: OLD, snapshot: null, report: ID, subject: run.mails[0].subject, mailError: null, unsent: []});
});

test('a release the checks fail: the snapshot is kept, the report lists the problems, and it is not reported again', async () => {
  const r2 = await liveR2();
  const run = io(r2, fakeApi(dearer()));
  await check(run.io);
  assert.ok(r2.keys.has(snapshotKey(ID, 'manifest')));
  const report = json(r2, reportKey(ID));
  assert.equal(report.check.passed, false);
  assert.match(report.check.errors[0], /^\d+ problem\(s\) the calculator can't take yet:$/);
  assert.ok(report.check.errors.some((/** @type {string} */ e) => WHOLE_ARMY.test(e)), report.check.errors.join('\n'));
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks FAIL');
  // The next day: the same files, compared with the kept snapshot.
  const next = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual([state.outcome, state.baseline, state.report], ['unchanged', ID, ID]);
  assert.deepEqual(next.mails, []);
});

test('a build that throws: the snapshot is kept and the report says where it stopped', async () => {
  const r2 = await liveR2();
  const run = io(r2, fakeApi(dearer()), {build: async () => { throw new Error('Faction 101 returned no units'); }});
  await check(run.io);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.check, report.changes], ['changed', {passed: false, errors: ['The build stopped: Faction 101 returned no units'], warnings: []}, null]);
  assert.ok(r2.keys.has(snapshotKey(ID, 'manifest')));
  assert.match(run.mails[0].text, /\nNo army was built, so what changed since the live snapshot is not known\.\n/);
});

test('a check while another runs (Check now twice, the cron during a manual check) writes and sends nothing', async () => {
  for (const [outcome, how] of /** @type {const} */ ([
    // Stopped, or still running, while it asks the API: an answer that never comes.
    ['checking', {api: {...fakeApi(dearer()), fetch: () => new Promise(() => {})}}],
    ['building', {api: fakeApi(dearer()), build: stoppedBuild}],
  ])) {
    const r2 = await liveR2();
    const first = io(r2, how.api, 'build' in how ? {build: how.build} : {});
    await stoppedWhile(r2, first.io, outcome);
    const writes = r2.puts.length;
    const api = fakeApi(dearer());
    const second = io(r2, api, {build: async () => assert.fail('built twice'), at: after(RUN_MS - 1000)});
    const state = await checked(second.io);
    assert.deepEqual([state.outcome, state.checkedAt], [outcome, AT]);
    assert.deepEqual([r2.puts.length, api.asked, second.mails, first.mails], [writes, [], [], []]);
    const page = await (await handle(new Request('https://army-updater.example/'), pages(r2, {at: after(60_000)}).pages)).text();
    assert.match(page, outcome === 'building' ? /building and checking the new snapshot 20261222T052300Z/ : /asking the Army API: it is still running/);
  }
});

test('a check stopped while it builds (out of memory, CPU time): the next one reports the snapshot, without building it', async () => {
  const r2 = await liveR2();
  await stoppedWhile(r2, io(r2, fakeApi(dearer()), {build: stoppedBuild}).io, 'building');
  const stoppedPage = await (await handle(new Request('https://army-updater.example/'), pages(r2, {at: after(RUN_MS)}).pages)).text();
  assert.match(stoppedPage, /stopped \(past its 15 minutes, or out of memory or CPU time\) while it built snapshot 20261222T052300Z: the next check reports it/);
  // The next check: the report the stopped one couldn't write, under its id, and no request to the API.
  const api = fakeApi(dearer());
  const next = io(r2, api, {build: async () => assert.fail('built again'), at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(api.asked, []);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.checkedAt, report.snapshot, report.baseline, report.changedFiles, report.check], ['changed', AT, ID, OLD, [factionPath('en', 101)], null]);
  assert.match(report.error, /^The check of 2026-12-22 05:23 UTC downloaded this snapshot, then was stopped/);
  assert.equal(next.mails[0].subject, 'Army data: new Army files, checks did not finish');
  assert.match(next.mails[0].text, /\nNot live: its checks did not finish\. Production still builds 20261217T155616Z\.\n/);
  assert.deepEqual([state.outcome, state.baseline, state.report], ['changed', OLD, ID]);
  // The day after, the API is asked again, against that snapshot.
  const day3 = await checked(io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)}).io);
  assert.deepEqual([day3.outcome, day3.baseline], ['unchanged', ID]);
});

test('stopped between its snapshot\'s manifest and the state that says it builds: the next check builds and reports it', async () => {
  const r2 = await liveR2((key, value) => (stateSays('building')(key, value) ? 'stop' : undefined));
  // The put never returns: the Worker was stopped there.
  void check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(snapshotKey(ID, 'manifest')); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(json(r2, STATE).outcome, 'checking');
  const api = fakeApi(dearer());
  const next = io(fakeR2(r2.keys), api, {build: passingBuild, at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(api.asked, []);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.changedFiles, report.check.passed], ['changed', ID, OLD, [factionPath('en', 101)], true]);
  assert.equal(next.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks pass');
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  const day3 = await checked(io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(2 * 24 * 3600_000)}).io);
  assert.deepEqual([day3.outcome, day3.baseline, day3.report], ['unchanged', ID, ID]);
});

test('a state that can\'t be written while it builds: the check reports the snapshot all the same', async () => {
  const r2 = await liveR2((key, value) => (stateSays('building')(key, value) ? 'fail' : undefined));
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(run.io);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.snapshot, report.check.passed], ['changed', ID, true]);
  assert.equal(run.mails.length, 1);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
});

test('stopped after its report was written: the next check sends the email again, and reports nothing twice', async () => {
  const r2 = await liveR2();
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(ID)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(json(r2, STATE).outcome, 'checking');
  const writes = r2.puts.length;
  const next = io(r2, fakeApi(dearer()), {build: async () => assert.fail('built again'), at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(next.mails, [json(r2, reportKey(ID)).mail]);
  assert.equal(r2.puts.slice(writes).filter((k) => k.startsWith('reports/')).length, 0);
  // It asked the API as usual, against the snapshot.
  assert.deepEqual([state.outcome, state.baseline, state.report, state.mailError], ['unchanged', ID, ID, null]);
});

/**
 * A check whose Worker is stopped while it asks the API: it waits for the
 * last file's answer forever. Resolves once it does.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {Parameters<typeof io>[2]} [how]
 */
async function stoppedAsking(r2, how) {
  const api = fakeApi(dearer());
  let asking = false;
  const fetch = (/** @type {Parameters<typeof api.fetch>} */ ...[url, init]) => {
    if (!String(url).endsWith(PATHS.at(-1) ?? '')) return api.fetch(url, init);
    asking = true;
    return new Promise(() => {});
  };
  const run = io(r2, {...api, fetch}, how);
  void check(run.io);
  for (let i = 0; i < 1000 && !asking; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(asking);
  return run;
}

test('a check stopped while it asked the API (a slow API, 15 minutes): the next reports it failed, under its id, then asks the API itself; each email once', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, r2.keys.has(snapshotKey(ID, 'manifest'))], ['checking', ID, false]);
  const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: NEXT_DAY}).pages)).text();
  assert.match(page, /it was stopped \(past its 15 minutes, or out of memory or CPU time\) before it finished/);
  const NEXT = '20261223T052300Z';
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(NEXT)]);
  const stopped = json(r2, reportKey(ID));
  assert.deepEqual([stopped.outcome, stopped.checkedAt, stopped.snapshot, stopped.baseline, stopped.changedFiles], ['failed', AT, null, OLD, []]);
  assert.match(stopped.error, /^It began asking the Army API, and left neither a whole snapshot nor a report: it was stopped .*, or R2 refused its last write/);
  assert.deepEqual(run.mails.map((m) => m.subject), ['Army data: the check of 2026-12-22 05:23 UTC failed', 'Army data: new release 7.26351.308–7.26356.1, checks pass']);
  assert.match(run.mails[0].text, /No whole snapshot was written: the newest is still 20261217T155616Z/);
  assert.deepEqual([state.outcome, state.baseline, state.snapshot, state.report, state.unsent], ['changed', OLD, null, NEXT, []]);
  // The day after: nothing new, and nothing sent again.
  const day3 = io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const last = await checked(day3.io);
  assert.deepEqual(day3.mails, []);
  assert.deepEqual([last.outcome, last.baseline, last.report, last.unsent], ['unchanged', NEXT, NEXT, []]);
});

test('a slow API every day: each check stopped while it asked is reported by the next, once', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  // Day 2: reports day 1's, then is stopped while it asks the API too.
  const DAY2 = '20261223T052300Z';
  const day2 = await stoppedAsking(fakeR2(r2.keys), {at: NEXT_DAY});
  assert.deepEqual(mailedReports(r2, day2.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, json(r2, STATE).report, json(r2, STATE).unsent], ['checking', DAY2, ID, []]);
  // Day 3: day 2's alone, and the API answers: nothing new.
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(DAY2)]);
  assert.match(json(r2, reportKey(DAY2)).error, /The check of 2026-12-24 05:23 UTC wrote this report\.$/);
  assert.deepEqual([state.outcome, state.baseline, state.report, state.unsent], ['unchanged', OLD, DAY2, []]);
});

test('a check stopped while it asked the API, and email failing: its report and the release\'s are kept, and sent the next day, oldest first', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  const NEXT = '20261223T052300Z';
  const day2 = await checked(io(fakeR2(r2.keys), fakeApi(dearer()), {mailFails: new Error('destination address not verified'), at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.report, day2.unsent], ['changed', NEXT, [ID, NEXT]]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(NEXT)]);
  assert.deepEqual([state.outcome, state.report, state.unsent, state.mailError], ['unchanged', NEXT, [], null]);
});

test('a check stopped before it asked the API: nothing to report, and the next asks it', async () => {
  const r2 = await liveR2();
  // Stopped at its second state, the one it writes before it asks the API.
  const {r2: stopping, seen} = stoppingAt(r2.keys, {n: 2});
  void check(io(stopping, fakeApi(dearer())).io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', null]);
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual([run.mails, [...r2.keys.keys()].filter((k) => k.startsWith('reports/'))], [[], []]);
  assert.deepEqual([state.outcome, state.report], ['unchanged', null]);
});

test('a check stopped while it asked the API, then the next stopped as it wrote that report: the one after writes it, with the first\'s time', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: reportKey(ID)});
  void check(io(stopping, fakeApi(dearer()), {at: NEXT_DAY}).io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  // Its state, written first, still names day 1's snapshot.
  assert.deepEqual([json(r2, STATE).checkedAt, json(r2, STATE).snapshot, r2.keys.has(reportKey(ID))], [NEXT_DAY.toISOString(), ID, false]);
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, reportKey(ID)).outcome, json(r2, reportKey(ID)).checkedAt], ['failed', AT]);
  assert.deepEqual([state.outcome, state.report, state.unsent], ['unchanged', ID, []]);
});

test('a check whose last write R2 refuses (the state after nothing new, the report of an API error): the next reports it as one that left neither a whole snapshot nor a report', async () => {
  const path = factionPath('es', 504);
  for (const {api, refused} of [
    {api: fakeApi(SERVED), refused: stateSays('unchanged')},
    {api: fakeApi(dearer(), {status: {[path]: 500}}), refused: (/** @type {string} */ key, /** @type {string} */ _value) => key === reportKey(ID)},
  ]) {
    const r2 = await liveR2((key, value) => (refused(key, value) ? 'fail' : undefined));
    await assert.rejects(check(io(r2, api).io), /R2 is down/);
    assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, r2.keys.has(reportKey(ID))], ['checking', ID, false]);
    const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: NEXT_DAY});
    const state = await checked(run.io);
    assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
    assert.match(json(r2, reportKey(ID)).error, /left neither a whole snapshot nor a report: it was stopped .*, or R2 refused its last write \(the state that says nothing is new, or the report of a failure\)/);
    assert.deepEqual([state.outcome, state.report, state.unsent], ['unchanged', ID, []]);
  }
});

test('a check that fails (R2 refuses) as it writes the report of one that left no whole snapshot: its email and the status page say so, the next writes that report, and the newer stays the state\'s', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  const DAY2 = '20261223T052300Z';
  const failed = io(fakeR2(r2.keys, (key) => (key === reportKey(ID) ? 'fail' : undefined)), fakeApi(SERVED), {at: NEXT_DAY});
  const day2 = await checked(failed.io);
  assert.deepEqual([day2.outcome, day2.snapshot, day2.report, r2.keys.has(reportKey(ID))], ['failed', ID, DAY2, false]);
  assert.match(failed.mails[0].text, /It was finishing what the check 20261222T052300Z left and did not report: its snapshot, or, if it left none whole, a report that says so\./);
  const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: NEXT_DAY}).pages)).text();
  assert.match(page, /it failed while it finished what the check 20261222T052300Z left \(its snapshot, or a report that it left none whole\)/);
  // R2 takes it again: day 1's report is written, with its time, and sent;
  // day 2's, newer, is still the state's newest report.
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, reportKey(ID)).outcome, json(r2, reportKey(ID)).checkedAt], ['failed', AT]);
  assert.deepEqual([day3.outcome, day3.snapshot, day3.report, day3.subject, day3.unsent], ['unchanged', null, DAY2, day2.subject, []]);
});

test('a release reported and mailed whose last state R2 refuses, then a check that fails as it reads that report: the one after sends it again, and it is the state\'s newest, not the newer failure', async () => {
  const r2 = await liveR2((key, value) => (stateSays('changed')(key, value) ? 'fail' : undefined));
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  await assert.rejects(check(day1.io), /R2 is down/);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, day1.mails.length], ['checking', ID, 1]);
  const DAY2 = '20261223T052300Z';
  const day2 = await checked(io(fakeR2(r2.keys, undefined, (key) => key === reportKey(ID)), fakeApi(dearer()), {at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.snapshot, day2.report], ['failed', ID, DAY2]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([day3.outcome, day3.baseline, day3.snapshot, day3.report, day3.subject, day3.unsent], ['unchanged', ID, null, ID, day1.mails[0].subject, []]);
  // The status page links the release's report.
  const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: after(2 * 24 * 3600_000)}).pages)).text();
  assert.ok(page.includes(`<a href="/reports/${ID}.json">`));
});

test('an API error or a file that isn\'t an army: no whole snapshot, a failure reported, live.json untouched', async () => {
  const path = factionPath('es', 504);
  for (const api of [fakeApi(dearer(), {status: {[path]: 500}}), fakeApi(new Map([...dearer(), [path, '<html>502</html>']]))]) {
    const r2 = await liveR2();
    const run = io(r2, api);
    const state = await checked(run.io);
    assert.equal(r2.keys.has(snapshotKey(ID, 'manifest')), false);
    assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
    assert.deepEqual(r2.puts.slice(-2), [reportKey(ID), STATE]);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.outcome, report.snapshot, report.baseline], ['failed', null, OLD]);
    assert.match(report.error, /units\/es\/504/);
    assert.equal(run.mails[0].subject, 'Army data: the check of 2026-12-22 05:23 UTC failed');
    assert.match(run.mails[0].text, /No whole snapshot was written: the newest is still 20261217T155616Z\. A download cut short leaves its files in raw\/20261222T052300Z\/ with no manifest/);
    assert.deepEqual([state.outcome, state.report], ['failed', ID]);
    // A download cut short is no snapshot: the next check compares with OLD.
    const next = await checked(io(r2, fakeApi(SERVED), {at: NEXT_DAY}).io);
    assert.deepEqual([next.outcome, next.baseline, next.report], ['unchanged', OLD, ID]);
  }
});

test('a newer snapshot than live, with what the API serves: nothing is written again', async () => {
  const r2 = await liveR2();
  await holding(r2.keys, NEWER, NEWER_AT, dearer());
  const state = await checked(io(r2, fakeApi(dearer())).io);
  assert.deepEqual([state.outcome, state.baseline], ['unchanged', NEWER]);
  assert.deepEqual(r2.puts, [STATE, STATE, STATE]);
});

test('the baseline is the newest whole snapshot: R2\'s list is read to its last page, a folder without a manifest is skipped, and no older manifest is read', async () => {
  // A download that stopped, newer than ID: files, no manifest.
  const STOPPED = '20261223T052300Z';
  const keys = await holding(await holding(await holding(new Map(), OLD, OLD_AT), NEWER, NEWER_AT, dearer()), ID, AT);
  keys.set(snapshotKey(STOPPED, factionPath('en', 101)), /** @type {string} */ (keys.get(snapshotKey(ID, factionPath('en', 101)))));
  const r2 = fakeR2(keys);
  /** @type {string[]} */
  const read = [];
  /** @type {(string | undefined)[]} */
  const cursors = [];
  const bucket = armyBucket({...r2,
    get: (key) => { read.push(key); return r2.get(key); },
    list: (options) => { cursors.push(options.cursor); return r2.list(options); }});
  // Two folders a page: OLD and NEWER, then ID and STOPPED.
  const newest = await newestSnapshot(bucket);
  assert.deepEqual([newest?.id, newest?.manifest.fetchedAt], [ID, AT]);
  assert.deepEqual(cursors, [undefined, '2']);
  assert.deepEqual(read, [snapshotKey(STOPPED, 'manifest'), snapshotKey(ID, 'manifest')]);
  // None whole: null. A manifest it can't read stops it, with the key.
  assert.equal(await newestSnapshot(armyBucket(fakeR2(new Map([[snapshotKey(STOPPED, factionPath('en', 101)), '{}']])))), null);
  assert.equal(await newestSnapshot(armyBucket(fakeR2())), null);
  await assert.rejects(newestSnapshot(armyBucket(fakeR2(new Map([...keys, [snapshotKey(ID, 'manifest'), '{}']])))), /^Error: raw\/20261222T052300Z\/manifest\.json: fetchedAt: /);
});

test('an email that can\'t be sent: the report is written all the same, the state says why, and the next check sends it again', async () => {
  const r2 = await liveR2();
  const state = await checked(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  assert.ok(r2.keys.has(reportKey(ID)));
  assert.equal(state.mailError, 'destination address not verified');
  const page = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  assert.match(page, /Emails not sent yet: <a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a> \(last failure: destination address not verified\)\. The next check sends them again/);
  // Still failing the next day: the error stays, for the day after.
  const day2 = await checked(io(r2, fakeApi(dearer()), {mailFails: new Error('still not verified'), at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.report, day2.mailError], ['unchanged', ID, 'still not verified']);
  const run = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(run.mails, [json(r2, reportKey(ID)).mail]);
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks FAIL');
  assert.deepEqual([day3.outcome, day3.report, day3.subject, day3.mailError], ['unchanged', ID, run.mails[0].subject, null]);
  // Sent: not again.
  const day4 = io(r2, fakeApi(dearer()), {at: after(3 * 24 * 3600_000)});
  await check(day4.io);
  assert.deepEqual(day4.mails, []);
});

test('emails not sent before a newer report: each is kept until it is sent, oldest first', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  // R0 (ID): its email fails, and again the next day.
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified, at: NEXT_DAY}).io);
  // Day 3: R1, a newer release, and the email still fails.
  const R1 = '20261224T052300Z';
  const day3 = await checked(io(r2, fakeApi(dearer(4)), {mailFails: notVerified, at: after(2 * 24 * 3600_000)}).io);
  const page = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  // Day 4: the email works again: R0's, then R1's.
  const run = io(r2, fakeApi(dearer(4)), {at: after(3 * 24 * 3600_000)});
  const day4 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(R1)]);
  assert.deepEqual([day3.outcome, day3.report, day3.unsent, day3.mailError], ['changed', R1, [ID, R1], 'destination address not verified']);
  assert.match(page, /Emails not sent yet: <a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a>, <a href="\/reports\/20261224T052300Z\.json">20261224T052300Z<\/a> \(last failure: destination address not verified\)\. The next check sends them again, oldest first\./);
  assert.deepEqual([day4.outcome, day4.report, day4.unsent, day4.mailError], ['unchanged', R1, [], null]);
  const day5 = io(r2, fakeApi(dearer(4)), {at: after(4 * 24 * 3600_000)});
  await check(day5.io);
  assert.deepEqual(day5.mails, []);
});

test('an email not sent, then a check stopped after a newer report: the next check sends both, oldest first', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  // The next day: R1, its report written, then the Worker is stopped before the state says so.
  const R1 = '20261223T052300Z';
  const stopped = fakeR2(r2.keys, (key, value) => (stateSays('changed')(key, value) ? 'stop' : undefined));
  void check(io(stopped, fakeApi(dearer(4)), {mailFails: notVerified, at: NEXT_DAY}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(R1)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', R1]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer(4)), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(R1)]);
  assert.deepEqual([state.outcome, state.baseline, state.report, state.unsent, state.mailError], ['unchanged', R1, R1, [], null]);
});

test('a state from before `unsent` (phase 5) is read, and its report\'s email that wasn\'t sent is sent again', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // The state as phase 5 wrote it.
  r2.keys.set(STATE, JSON.stringify({checkedAt: AT, outcome: 'changed', baseline: OLD, snapshot: null, report: ID, subject: json(r2, reportKey(ID)).mail.subject,
    mailError: 'destination address not verified'}));
  const page = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  assert.match(page, /Emails not sent yet: <a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a> \(last failure: destination address not verified\)\. The next check/);
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([state.outcome, state.report, state.unsent, state.mailError], ['unchanged', ID, [], null]);
});

test('an email sent again, then a report R2 doesn\'t read: the one sent isn\'t sent again, the other is kept', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  // R0 (ID), then R1 the next day: neither email is sent.
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  const R1 = '20261223T052300Z';
  await check(io(r2, fakeApi(dearer(4)), {mailFails: notVerified, at: NEXT_DAY}).io);
  // The email works again, but R2 doesn't answer for R1's report.
  const run = io(fakeR2(r2.keys, undefined, (key) => key === reportKey(R1)), fakeApi(dearer(4)), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([day3.outcome, day3.report, day3.unsent], ['unchanged', R1, [R1]]);
  assert.equal(day3.mailError, 'reports/20261223T052300Z.json could not be read to send its email again: R2 is down');
  // R2 answers again: R1's alone.
  const day4 = io(r2, fakeApi(dearer(4)), {at: after(3 * 24 * 3600_000)});
  const state = await checked(day4.io);
  assert.deepEqual(mailedReports(r2, day4.mails), [reportKey(R1)]);
  assert.deepEqual([state.unsent, state.mailError], [[], null]);
});

test('a check stopped after a newer report, and an older email whose report R2 doesn\'t read: the newer is sent, the older kept', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  // The next day: R1, its report written, then the Worker is stopped before the state says so.
  const R1 = '20261223T052300Z';
  const stopped = fakeR2(r2.keys, (key, value) => (stateSays('changed')(key, value) ? 'stop' : undefined));
  void check(io(stopped, fakeApi(dearer(4)), {mailFails: notVerified, at: NEXT_DAY}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(R1)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  // The email works again, but R2 doesn't answer for R0's report.
  const run = io(fakeR2(r2.keys, undefined, (key) => key === reportKey(ID)), fakeApi(dearer(4)), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(R1)]);
  assert.deepEqual([day3.outcome, day3.baseline, day3.snapshot, day3.report, day3.unsent], ['unchanged', R1, null, R1, [ID]]);
  // R2 answers again: R0's alone.
  const day4 = io(r2, fakeApi(dearer(4)), {at: after(3 * 24 * 3600_000)});
  const state = await checked(day4.io);
  assert.deepEqual(mailedReports(r2, day4.mails), [reportKey(ID)]);
  assert.deepEqual(state.unsent, []);
});

test('a report gone from R2 (deleted by hand): its email is no longer kept to send again', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  r2.keys.delete(reportKey(ID));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([state.outcome, state.unsent, state.mailError], ['unchanged', [], null]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), ['reports/20261222T052300Z.json is not in R2 khepri-army, or keeps no email: it is not sent again']);
});

test(`at most ${UNSENT_MAX} emails are kept to send again: a newer one drops the oldest`, async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  // UNSENT_MAX reports of 2026-11-01, oldest first, none of their emails sent.
  const old = Array.from({length: UNSENT_MAX}, (_, i) => `20261101T05${String(i).padStart(4, '0')}Z`);
  for (const id of old) r2.keys.set(reportKey(id), JSON.stringify({id, mail: {subject: id, text: id}}));
  r2.keys.set(STATE, JSON.stringify({checkedAt: '2026-11-02T05:23:00.000Z', outcome: 'unchanged', baseline: OLD, snapshot: null, report: old.at(-1), subject: old.at(-1),
    mailError: notVerified.message, unsent: old}));
  const state = await checked(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  assert.deepEqual([state.outcome, state.report, state.unsent], ['changed', ID, [...old.slice(1), ID]]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), [`reports/${old[0]}.json's email is not sent again: more than ${UNSENT_MAX} were not sent`]);
});

test('a state that names a report both as unsent and as a stopped check\'s: its email is sent once', async () => {
  const r2 = await liveR2();
  const unsent = await checked(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // Written by hand: the check as if stopped after its report.
  r2.keys.set(STATE, JSON.stringify({...unsent, outcome: 'checking', snapshot: ID}));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([state.outcome, state.unsent], ['unchanged', []]);
});

test('a check stopped after it sent the emails not sent before: the next doesn\'t send them again', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // The next day the email works, and the Worker is stopped at the state
  // put before the download (the first that names a baseline).
  let stopped = false;
  const stopping = fakeR2(r2.keys, (key, value) => {
    if (key !== STATE || JSON.parse(value).baseline === null) return undefined;
    stopped = true;
    return 'stop';
  });
  const day2 = io(stopping, fakeApi(dearer()), {at: NEXT_DAY});
  void check(day2.io);
  for (let i = 0; i < 1000 && !stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(mailedReports(r2, day2.mails), [reportKey(ID)]);
  const run = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([day3.outcome, day3.unsent], ['unchanged', []]);
});

/**
 * R2 over `keys` where the Worker is stopped at the `n`th put of the state
 * (1: the one that says the check runs), at the put of `key`, or at the
 * first put `when` picks.
 * @param {Map<string, string>} keys
 * @param {{n?: number, key?: string, when?: (key: string, value: string) => boolean}} at
 */
function stoppingAt(keys, {n = Infinity, key: at, when = () => false}) {
  const seen = {states: 0, stopped: false};
  const r2 = fakeR2(keys, (key, value) => {
    if (key === STATE) seen.states++;
    if (seen.states !== n && key !== at && !when(key, value)) return undefined;
    seen.stopped = true;
    return 'stop';
  });
  return {r2, seen};
}

test('a check stopped right after it said it sent a stopped check\'s email: the next doesn\'t send it again', async () => {
  const r2 = await liveR2();
  // Day 1: stopped after its report was written, before its email went.
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(ID)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  // Day 2: sends it, says so (its second state), and is stopped at the next state.
  const {r2: stopping, seen} = stoppingAt(r2.keys, {n: 3});
  const day2 = io(stopping, fakeApi(dearer()), {at: NEXT_DAY});
  void check(day2.io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(mailedReports(r2, day2.mails), [reportKey(ID)]);
  // It hadn't asked the API: its state names no snapshot, so it isn't reported as stopped while it did.
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', null]);
  const run = io(r2, fakeApi(dearer()), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([day3.outcome, day3.report, day3.unsent], ['unchanged', ID, []]);
});

test('a check stopped right after it said it sent the emails, while it reported a snapshot whose build was stopped: the next doesn\'t build it', async () => {
  const r2 = await liveR2();
  // Day 1: R0 (ID), its email not sent.
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // Day 2: R0's email fails again; R1, a newer release, stopped while it builds.
  const R1 = '20261223T052300Z';
  await stoppedWhile(r2, io(r2, fakeApi(dearer(4)), {build: stoppedBuild, mailFails: new Error('destination address not verified'), at: NEXT_DAY}).io, 'building');
  // Day 3: R0's email sent and said so, then stopped as it writes R1's report.
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: reportKey(R1)});
  const day3 = io(stopping, fakeApi(dearer(4)), {at: after(2 * 24 * 3600_000)});
  void check(day3.io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(mailedReports(r2, day3.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, json(r2, STATE).unsent], ['building', R1, []]);
  // Day 4: R1 reported without a build, as stopped while it built; R0's not sent again.
  const api = fakeApi(dearer(4));
  const run = io(r2, api, {build: async () => assert.fail('built again'), at: after(3 * 24 * 3600_000)});
  const day4 = await checked(run.io);
  assert.deepEqual(api.asked, []);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(R1)]);
  const report = json(r2, reportKey(R1));
  assert.deepEqual([report.outcome, report.check], ['changed', null]);
  assert.match(report.error, /^The check of 2026-12-23 05:23 UTC downloaded this snapshot, then was stopped/);
  assert.deepEqual([day4.outcome, day4.report, day4.unsent], ['changed', R1, []]);
});

test(`${UNSENT_MAX} emails not sent and a stopped check's: each is sent again, the oldest too`, async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  const old = Array.from({length: UNSENT_MAX + 1}, (_, i) => `20261101T05${String(i).padStart(4, '0')}Z`);
  for (const id of old) r2.keys.set(reportKey(id), JSON.stringify({id, mail: {subject: id, text: id}}));
  // Stopped after the last's report: its state still says it runs, and names that report's snapshot.
  r2.keys.set(STATE, JSON.stringify({checkedAt: '2026-11-02T05:23:00.000Z', outcome: 'checking', baseline: OLD, snapshot: old.at(-1), report: old.at(-2), subject: old.at(-2),
    mailError: 'destination address not verified', unsent: old.slice(0, -1)}));
  const run = io(r2, fakeApi(SERVED));
  const state = await checked(run.io);
  assert.deepEqual(run.mails.map((m) => m.subject), old);
  assert.deepEqual([state.outcome, state.report, state.unsent, state.mailError], ['unchanged', old.at(-1), [], null]);
  assert.deepEqual(errors.mock.calls, []);
});

test('a report that keeps no email: it is no longer kept to send again', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  const {mail: _, ...report} = json(r2, reportKey(ID));
  r2.keys.set(reportKey(ID), JSON.stringify(report));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([state.outcome, state.unsent, state.mailError], ['unchanged', [], null]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), ['reports/20261222T052300Z.json is not in R2 khepri-army, or keeps no email: it is not sent again']);
});

test('a check asked for by hand starts no sooner than ten minutes after the last began; the cron\'s always runs', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(SERVED)).io);
  const writes = r2.puts.length;
  const api = fakeApi(SERVED);
  const soon = await checked(io(r2, api, {at: after(MANUAL_GAP_MS - 1000)}).io, {manual: true});
  assert.deepEqual([soon.checkedAt, r2.puts.length, api.asked], [AT, writes, []]);
  const cron = await checked(io(r2, fakeApi(SERVED), {at: after(MANUAL_GAP_MS - 1000)}).io);
  assert.equal(cron.checkedAt, after(MANUAL_GAP_MS - 1000).toISOString());
  const later = await checked(io(r2, fakeApi(SERVED), {at: after(2 * MANUAL_GAP_MS)}).io, {manual: true});
  assert.equal(later.checkedAt, after(2 * MANUAL_GAP_MS).toISOString());
});

test('no snapshot in R2 yet: every file is downloaded, and there is no live one to compare with', async () => {
  const r2 = fakeR2();
  const api = fakeApi(SERVED);
  const run = io(r2, api, {build: passingBuild});
  await check(run.io);
  assert.ok(api.asked.every((a) => a.etag === null));
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.baseline, report.live, report.changes, report.changedFiles.length], [null, null, null, PATHS.length]);
  assert.match(run.mails[0].text, /No live snapshot to compare with/);
});

test('a check that fails (R2 doesn\'t answer) while it finishes a snapshot a stopped one left: its state still names it, and the next reports it', async () => {
  // What R2 fails to answer: the report the stopped check may have written
  // (leftBehind), the baseline's manifest (the files changed since it).
  for (const failing of [reportKey(ID), snapshotKey(OLD, 'manifest')]) {
    // Stopped between its snapshot's manifest and the state that says it builds.
    const r2 = await liveR2((key, value) => (stateSays('building')(key, value) ? 'stop' : undefined));
    void check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
    for (let i = 0; i < 1000 && !r2.keys.has(snapshotKey(ID, 'manifest')); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(json(r2, STATE).outcome, 'checking');
    const failed = io(fakeR2(r2.keys, undefined, (key) => key === failing), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
    const day2 = await checked(failed.io);
    assert.deepEqual([day2.outcome, day2.snapshot, day2.baseline], ['failed', ID, OLD]);
    assert.equal(r2.keys.has(reportKey(ID)), false);
    assert.match(failed.mails[0].text, /It was finishing what the check 20261222T052300Z left and did not report: its snapshot, or, if it left none whole, a report that says so\. The next check finishes it/);
    const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: NEXT_DAY}).pages)).text();
    assert.match(page, /it failed while it finished what the check 20261222T052300Z left \(its snapshot, or a report that it left none whole\): see the report\. The next check finishes it\./);
    // R2 answers again: the snapshot is reported, as its check's, against
    // OLD, and the API isn't asked.
    const api = fakeApi(dearer());
    const run = io(fakeR2(r2.keys), api, {build: passingBuild, at: after(2 * 24 * 3600_000)});
    const day3 = await checked(run.io);
    assert.deepEqual(api.asked, []);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.changedFiles, report.check.passed], ['changed', ID, OLD, [factionPath('en', 101)], true]);
    assert.deepEqual(run.mails.map((m) => m.subject), ['Army data: new release 7.26351.308–7.26356.1, checks pass']);
    assert.deepEqual([day3.outcome, day3.snapshot, day3.report], ['changed', null, ID]);
    const day4 = await checked(io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(3 * 24 * 3600_000)}).io);
    assert.deepEqual([day4.outcome, day4.baseline, day4.report], ['unchanged', ID, ID]);
  }
});

test('a build that passed and a report R2 doesn\'t take: the next check builds and reports it, not as stopped while it built', async () => {
  const r2 = await liveR2((key) => (key === reportKey(ID) ? 'fail' : undefined));
  await assert.rejects(check(io(r2, fakeApi(dearer()), {build: passingBuild}).io), /R2 is down/);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', ID]);
  const api = fakeApi(dearer());
  const next = io(fakeR2(r2.keys), api, {build: passingBuild, at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(api.asked, []);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.check.passed, report.error], ['changed', true, null]);
  assert.deepEqual(next.mails.map((m) => m.subject), ['Army data: new release 7.26351.308–7.26356.1, checks pass']);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
});

test('the cron and "Check now" begun at once, with or without a state yet: one checks and reports, the other writes and sends nothing', async () => {
  const withState = await liveR2();
  await check(io(withState, fakeApi(SERVED), {at: after(-24 * 3600_000)}).io);
  for (const r2 of [await liveR2(), withState]) {
    const cron = io(r2, fakeApi(dearer()), {build: passingBuild});
    const manual = io(r2, fakeApi(dearer()), {build: passingBuild, at: after(1000)});
    await Promise.all([check(cron.io), check(manual.io, {manual: true})]);
    const made = [...r2.keys.keys()].filter((k) => k.endsWith('/manifest.json') && k !== snapshotKey(OLD, 'manifest'));
    assert.equal(made.length, 1, made.join());
    assert.equal([...r2.keys.keys()].filter((k) => k.startsWith('reports/')).length, 1);
    assert.equal(cron.mails.length + manual.mails.length, 1);
    assert.equal(json(r2, STATE).outcome, 'changed');
  }
});

test('a baseline file gone from R2 is downloaded again, as a change, so the checks don\'t all fail; R2 failing to answer still fails the check', async () => {
  const path = factionPath('es', 801);
  const r2 = await liveR2();
  r2.keys.delete(snapshotKey(OLD, path));
  const run = io(r2, fakeApi(SERVED), {build: passingBuild});
  const state = await checked(run.io);
  assert.deepEqual([state.outcome, state.baseline, json(r2, reportKey(ID)).changedFiles], ['changed', OLD, [path]]);
  assert.equal(r2.keys.get(snapshotKey(ID, path)), SERVED.get(path));
  const day2 = await checked(io(r2, fakeApi(SERVED), {at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.baseline], ['unchanged', ID]);
  const down = await liveR2();
  const failed = await checked(io(fakeR2(down.keys, undefined, (key) => key === snapshotKey(OLD, path)), fakeApi(SERVED)).io);
  assert.equal(failed.outcome, 'failed');
  assert.match(json(down, reportKey(ID)).error, /R2 is down/);
});

test('the status page and a report are read without a write or a request; GET /check does nothing', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer())).io);
  const writes = r2.puts.length;
  const {pages: reading, started} = pages(r2);
  const get = (/** @type {string} */ path) => handle(new Request(`https://army-updater.example${path}`), reading);
  const page = await get('/');
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.match(body, /Snapshot 20261217T155616Z, downloaded 2026-12-17T15:56:16\.834Z/);
  assert.match(body, /<a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a>: Army data: new release 7\.26351\.308–7\.26356\.1, checks FAIL/);
  assert.match(body, /<form method="post" action="\/check">/);
  assert.deepEqual(await (await get(`/reports/${ID}.json`)).json(), json(r2, reportKey(ID)));
  assert.equal((await get('/reports/..%2Fstate.json')).status, 404);
  assert.equal((await get('/reports/20991231T000000Z.json')).status, 404);
  assert.equal((await get('/check')).status, 405);
  assert.equal((await get('/live.json')).status, 404);
  assert.equal(r2.puts.length, writes);
  assert.equal(started.count, 0);
});

test('POST /check starts a check and answers at once; refused from another site\'s page, past Access, or sooner than ten minutes after the last', async () => {
  const r2 = await liveR2();
  const post = (/** @type {ReturnType<typeof pages>['pages']} */ io, /** @type {string | null} */ origin = 'https://army-updater.example') =>
    handle(new Request('https://army-updater.example/check', {method: 'POST', headers: origin ? {Origin: origin} : {}}), io);
  const run = pages(r2);
  assert.equal((await post(run.pages, 'https://evil.example')).status, 403);
  assert.equal((await post(pages(r2, {access: false}).pages)).status, 403);
  assert.equal(run.started.count, 0);
  // The check runs after the answer (index.js, the queue): nothing is written here.
  const res = await post(run.pages, null);
  assert.equal(res.status, 202);
  assert.match(await res.text(), /Check started\. It runs on its own, so this page can be closed/);
  assert.deepEqual([run.started.count, r2.puts], [1, []]);
  // Once a check has begun, not again for ten minutes.
  await check(io(r2, fakeApi(SERVED)).io, {manual: true});
  const soon = pages(r2, {at: after(MANUAL_GAP_MS - 60_000)});
  const refused = await post(soon.pages);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('retry-after'), '60');
  assert.match(await refused.text(), /The next can start at 2026-12-22 05:33 UTC/);
  assert.equal(soon.started.count, 0);
  const later = pages(r2, {at: after(MANUAL_GAP_MS)});
  assert.equal((await post(later.pages)).status, 202);
  assert.equal(later.started.count, 1);
});

/**
 * POST `path` to the pages, from the updater's own page unless `origin`.
 * @param {ReturnType<typeof pages>['pages']} io
 * @param {string} path
 * @param {string | null} [origin]
 */
const postTo = (io, path, origin = 'https://army-updater.example') =>
  handle(new Request(`https://army-updater.example${path}`, {method: 'POST', headers: origin ? {Origin: origin} : {}}), io);
const statusText = async (/** @type {ReturnType<typeof pages>['pages']} */ io) => (await handle(new Request('https://army-updater.example/'), io)).text();

test('POST /rebuild asks the deploy hook once, then sends the browser back to the status, which shows the build; deploy.json says so, the check\'s state is untouched', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(SERVED)).io);
  const state = r2.keys.get(STATE);
  const puts = r2.puts.length;
  const run = pages(r2, {at: after(60_000)});
  assert.match(await statusText(run.pages), /<h2>Production build<\/h2>\n<p>None asked for from here yet\.<\/p>\n<form method="post" action="\/rebuild">/);
  const res = await postTo(run.pages, '/rebuild');
  assert.deepEqual([res.status, res.headers.get('location'), await res.text()], [303, '/', '']);
  assert.deepEqual(run.posted, [{url: HOOK, method: 'POST'}]);
  // With a timeout: a hook that never answers would outlast what the runtime keeps of a closed tab's request.
  assert.ok(run.signals[0] instanceof AbortSignal);
  assert.equal(run.signals[0].aborted, false);
  assert.deepEqual(r2.puts.slice(puts), [DEPLOY]);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: after(60_000).toISOString(), status: 'started', code: 200});
  assert.equal(r2.keys.get(STATE), state);
  assert.match(await statusText(run.pages), new RegExp(`<h2>Production build</h2>\n<p>2026-12-22 05:24 UTC: Production build ${BUILD} started, of snapshot ${OLD}: Workers Builds builds and deploys it`));
  assert.equal(run.started.count, 0);
});

test('a closed tab loses no record: POST /rebuild hands the runtime the build and its record (ctx.waitUntil), which outlive the request', async () => {
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  const r2 = await liveR2((key) => (key === DEPLOY ? held : undefined));
  const run = pages(r2);
  // The tab closes: its answer is never read, and the runtime sees through only what it was handed.
  void postTo(run.pages, '/rebuild');
  for (let i = 0; i < 1000 && run.posted.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(run.posted.length, 1);
  assert.equal(run.kept.length, 1);
  const settles = (/** @type {Promise<unknown>} */ p) => Promise.race([p.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 20))]);
  // Still running while the record's put waits.
  assert.equal(await settles(run.kept[0]), false);
  assert.equal(r2.keys.has(DEPLOY), false);
  release();
  assert.equal(await settles(run.kept[0]), true);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: AT, status: 'started', code: 200});
});

test('POST /rebuild while a check runs: the build is asked for, and the check\'s state and deploy.json both stay as each wrote them', async () => {
  const r2 = await liveR2();
  /** @type {() => void} */
  let finish = () => {};
  const held = new Promise((resolve) => { finish = () => resolve(undefined); });
  /** @type {typeof passingBuild} */
  const build = async (get, snapshot) => {
    await held;
    return passingBuild(get, snapshot);
  };
  const running = check(io(r2, fakeApi(dearer()), {build}).io);
  for (let i = 0; i < 1000 && !(r2.keys.has(STATE) && json(r2, STATE).outcome === 'building'); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(json(r2, STATE).outcome, 'building');
  const run = pages(r2, {at: after(60_000)});
  assert.equal((await postTo(run.pages, '/rebuild')).status, 303);
  const deploy = json(r2, DEPLOY);
  finish();
  const state = await running;
  assert.equal(state?.outcome, 'changed');
  assert.deepEqual(json(r2, STATE), state);
  assert.deepEqual(json(r2, DEPLOY), deploy);
  assert.equal(r2.puts.filter((k) => k === DEPLOY).length, 1);
  assert.equal(run.posted.length, 1);
});

test('a build of main still queued: the hook hands it back (already_exists), and the status page says no second one was started', async () => {
  const r2 = await liveR2();
  const run = pages(r2, {answer: HOOK_QUEUED});
  assert.equal((await postTo(run.pages, '/rebuild')).status, 303);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: AT, status: 'queued', code: 200});
  assert.match(await statusText(run.pages), new RegExp(`<p>2026-12-22 05:23 UTC: Production build ${BUILD} was already queued, so no second one was started\\. It builds the snapshot live\\.json names when it runs \\(${OLD} when asked\\)\\.</p>`));
});

test('POST /rebuild is refused from another site\'s page, past Access, and as a GET: nothing asked, nothing written', async () => {
  const r2 = await liveR2();
  const run = pages(r2);
  assert.equal((await postTo(run.pages, '/rebuild', 'https://evil.example')).status, 403);
  const outside = pages(r2, {access: false});
  assert.equal((await postTo(outside.pages, '/rebuild')).status, 403);
  for (const method of ['GET', 'HEAD']) {
    const res = await handle(new Request('https://army-updater.example/rebuild', {method}), run.pages);
    assert.deepEqual([res.status, res.headers.get('allow')], [405, 'POST']);
  }
  assert.deepEqual([run.posted, outside.posted, r2.puts], [[], [], []]);
});

test('a deploy hook that answers an error or doesn\'t answer: asked once, no retry, and the status page says so', async () => {
  for (const [answer, code, says] of /** @type {const} */ ([
    [{status: 500, body: 'Internal Server Error'}, 500, 'No build started, as the deploy hook answered HTTP 500\\. Press &#34;Rebuild now&#34; again\\.'],
    // It may have queued one before the timeout, or before the connection dropped.
    ['throws', null, 'The deploy hook did not answer, so the build may not have started: Workers Builds&#39; dashboard shows whether it did\\. If not, press &#34;Rebuild now&#34; again\\.'],
  ])) {
    const r2 = await liveR2();
    const run = pages(r2, {answer});
    const res = await postTo(run.pages, '/rebuild');
    assert.deepEqual([res.status, res.headers.get('location')], [303, '/']);
    assert.equal(run.posted.length, 1);
    assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: null, at: AT, status: 'not-started', code});
    assert.match(await statusText(run.pages), new RegExp(`<h2>Production build</h2>\n<p>2026-12-22 05:23 UTC: ${says}</p>`));
  }
});

test('no hook, or no live.json it can read: not started, and the answer says why; nothing asked, nothing written', async () => {
  const r2 = await liveR2();
  const unset = pages(r2, {hook: undefined});
  const res = await postTo(unset.pages, '/rebuild');
  assert.equal(res.status, 502);
  assert.match(await res.text(), /<p>Not started: the Worker has no deploy hook \(the secret DEPLOY_HOOK, README &#34;The army updater&#34;\)\.<\/p>/);
  assert.deepEqual([unset.posted, r2.puts], [[], []]);
  // The build reads that snapshot, and stops without it.
  for (const [live, why] of [[null, 'live\\.json is not in R2 khepri-army'], ['{"snapshot":"<script>x</script>"}', 'live\\.json: snapshot: .*&#60;script&#62;x&#60;/script&#62;']]) {
    const broken = await liveR2();
    if (live === null) broken.keys.delete(LIVE);
    else broken.keys.set(LIVE, live);
    const run = pages(broken);
    const res = await postTo(run.pages, '/rebuild');
    assert.equal(res.status, 502);
    const body = await res.text();
    assert.match(body, new RegExp(`<p>Not started: the build reads the snapshot live\\.json names, and live\\.json can&#39;t be read: ${why}`));
    assert.equal(body.includes('<script>'), false);
    assert.deepEqual([run.posted, broken.puts], [[], []]);
  }
});

test('the deploy hook\'s URL is in no R2 write, mail, page or console line', async (t) => {
  const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) => t.mock.method(console, /** @type {'log'} */ (m), () => {}));
  const r2 = await liveR2();
  /** @type {string[]} */
  const seen = [];
  const written = () => [...r2.keys.values()];
  for (const answer of [HOOK_ANSWER, {status: 500, body: `no hook at ${HOOK}`}, /** @type {const} */ ('throws')]) {
    const run = pages(r2, {answer});
    const res = await postTo(run.pages, '/rebuild');
    seen.push(await res.text(), JSON.stringify([...res.headers]), await statusText(run.pages), ...written());
    assert.equal(run.posted[0].url, HOOK);
  }
  // A check after a rebuild, auto-live on: the release made live, the hook
  // asked until it answers; its writes and its email.
  switchedOn(r2);
  const day = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY, answers: [{status: 500, body: `no hook at ${HOOK}`}, 'throws', HOOK_ANSWER]});
  await check(day.io);
  assert.deepEqual([day.posted.length, json(r2, DEPLOY).status], [HOOK_TRIES, 'started']);
  seen.push(...day.mails.flatMap((m) => [m.subject, m.text]), ...written(), await statusText(pages(r2).pages));
  seen.push(...logs.flatMap((m) => m.mock.calls.map((c) => format(...c.arguments))));
  assert.ok(seen.length > 10);
  assert.deepEqual(seen.filter((s) => s.includes(HOOK_ID)), []);
});

/**
 * Waits until `done()`: a check left running gets there, or is stopped
 * there.
 * @param {() => boolean} done
 */
async function until(done) {
  for (let i = 0; i < 1000 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(done());
}
// The log once ID is made live by the check of AT.
const MADE = {pending: null, log: [...SEEDED.log, {at: AT, from: OLD, to: ID, by: 'auto'}]};
const POINTS = [{title: 'Points changed', count: 1, lines: ['Fusiliers (PanOceania): FUSILIER, 12 pts · 0 SWC · Combi Rifle, Pistol, CC Weapon: Points: 10 → 12']}];
const LIVE_SUBJECT = 'Army data: new release 7.26351.308–7.26356.1, checks pass, live in R2';
// The log's put that says live.json names ID (the flip still pending): before the build is asked for.
const landing = (/** @type {string} */ key, /** @type {string} */ value) => key === LIVE_LOG && JSON.parse(value).log.length === 2;

test('auto-live, stopped between the flip and its report: the next check flips nothing, asks for the build unless it was, and diffs against what was live', async () => {
  // Stopped at the log that says live.json names it (before the build is asked for), while the
  // hook is asked (it never answers), at the build's record (asked for, not recorded), or at the
  // report (both done).
  /** @type {{where: string, key?: string, stop?: typeof landing, answers: HookAnswer[], posts: number, asks: number}[]} */
  const cases = [
    {where: 'the log', stop: landing, answers: [HOOK_ANSWER], posts: 0, asks: 1},
    {where: 'the POST', answers: ['stops'], posts: 1, asks: 1},
    {where: 'the record', key: DEPLOY, answers: [HOOK_ANSWER], posts: 1, asks: 1},
    {where: 'the report', key: reportKey(ID), answers: [HOOK_ANSWER], posts: 1, asks: 0},
  ];
  const BEING = 'Being made live since 2026-12-22 05:23 UTC: snapshot 20261222T052300Z, after 20261217T155616Z. If no check runs now, the next finishes it ' +
    'if live.json names it; else it decides again, and holds it if a rule does.';
  const LANDED = 'Snapshot 20261222T052300Z was made live by the updater at 2026-12-22 05:23 UTC, after 20261217T155616Z.</p>\n<p>Its report is not ' +
    'written yet. If no check runs now, the next writes it and asks for its build, unless one was; a publish by hand since stays, and holds it.';
  for (const {where, key, stop, answers, posts, asks} of cases) {
    const r2 = await liveR2();
    switchedOn(r2);
    const {r2: stopping, seen} = stoppingAt(r2.keys, {key, when: stop});
    const day1 = io(stopping, fakeApi(dearer()), {build: passingBuild, answers});
    void check(day1.io);
    await until(() => (key || stop ? seen.stopped : day1.posted.length === 1));
    assert.equal(r2.keys.get(LIVE), liveText(ID), where);
    assert.deepEqual(json(r2, LIVE_LOG).pending, {at: AT, from: OLD, to: ID, by: 'auto'});
    assert.deepEqual([day1.posted.length, day1.mails], [posts, []], where);
    assert.ok((await statusText(pages(r2).pages)).includes(stop ? BEING : LANDED), where);
    const next = fakeR2(r2.keys);
    const api = fakeApi(dearer());
    const day2 = io(next, api, {build: passingBuild, at: NEXT_DAY});
    const state = await checked(day2.io);
    assert.deepEqual(api.asked, []);
    assert.equal(next.puts.includes(LIVE), false);
    assert.equal(day2.posted.length, asks, where);
    // What changed since OLD, which live.json named before the flip: not since ID itself.
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.live, report.summary], [OLD, POINTS]);
    const asked = asks ? NEXT_DAY.toISOString() : AT;
    assert.deepEqual(report.release, {made: true, from: OLD, deploy: {snapshot: ID, build: BUILD, at: asked, status: 'started', code: 200}});
    assert.deepEqual(json(r2, DEPLOY), report.release.deploy);
    assert.deepEqual(json(r2, LIVE_LOG), MADE);
    assert.deepEqual(day2.mails.map((m) => m.subject), [LIVE_SUBJECT]);
    assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  }
});

test('a rollback by hand once a flip made live.json name the release, its check stopped before the report: the next keeps the rollback, holds the release and logs the publish', async () => {
  // The flip asked for the build (production builds ID), then the check was stopped at the report.
  const r2 = await liveR2();
  switchedOn(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: reportKey(ID)});
  const day1 = io(stopping, fakeApi(dearer()), {build: passingBuild});
  void check(day1.io);
  await until(() => seen.stopped);
  assert.deepEqual([r2.keys.get(LIVE), day1.posted.length, day1.mails], [liveText(ID), 1, []]);
  // yarn fetch-army --publish of OLD, without Pause.
  r2.keys.set(LIVE, liveText(OLD));
  const next = fakeR2(r2.keys);
  const day2 = io(next, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const state = await checked(day2.io);
  assert.equal(r2.keys.get(LIVE), liveText(OLD));
  assert.deepEqual([day2.posted, next.puts.includes(LIVE), next.puts.includes(DEPLOY)], [[], false, false]);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.live, report.summary], [OLD, POINTS]);
  assert.deepEqual(report.release, {made: false, held: 'older', live: OLD, landed: AT});
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...MADE.log, {at: NEXT_DAY.toISOString(), from: ID, to: OLD, by: 'hand'}]});
  assert.deepEqual(day2.mails.map((m) => m.subject), ['Army data: new release 7.26351.308–7.26356.1, checks pass']);
  assert.match(day2.mails[0].text, /\nNot live: it was made live in R2 at 2026-12-22 05:23 UTC, then live\.json was published by hand before this report was written: a publish by hand stays, and auto-live never makes this release live again\. Production now builds 20261217T155616Z\. To release it by hand/);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  // A newer release still goes live by itself: Pause holds it.
  const LATER = '20261224T052300Z';
  const day3 = io(r2, fakeApi(dearer(4)), {build: passingBuild, at: after(2 * 24 * 3600_000)});
  await check(day3.io);
  assert.deepEqual([r2.keys.get(LIVE), json(r2, reportKey(LATER)).release.from], [liveText(LATER), OLD]);
});

test('auto-live, R2 refusing live.json\'s write: the check stops there, flip pending, and the next makes the release live', async () => {
  let refused = 0;
  const r2 = await liveR2((key) => (key === LIVE && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  await assert.rejects(check(day1.io), /R2 is down/);
  assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', ID]);
  assert.deepEqual(json(r2, LIVE_LOG).pending, {at: AT, from: OLD, to: ID, by: 'auto'});
  assert.deepEqual([day1.posted, day1.mails], [[], []]);
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const state = await checked(day2.io);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.equal(day2.posted.length, 1);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.live, report.summary, report.release.made, report.release.from], [OLD, POINTS, true, OLD]);
  // Decided again, and made live, by the check of the next day: the log says when.
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: ID, by: 'auto'}]});
  assert.deepEqual(day2.mails.map((m) => m.subject), [LIVE_SUBJECT]);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
});

test('a flip left pending while live.json still names `from` is decided again: a Pause since, checks that fail when it is built again, or that did not finish hold it, and the flip is cleared', async () => {
  /** @type {{why: string, hold: string, says: RegExp, diffed?: null, stop?: (r2: ReturnType<typeof fakeR2>, key: string, value: string) => 'fail' | undefined, then?: (r2: ReturnType<typeof fakeR2>) => Promise<unknown>, how: Parameters<typeof io>[2]}[]} */
  const cases = [
    {why: 'Pause pressed since', hold: 'paused', then: (r2) => postTo(pages(r2, {at: after(3600_000)}).pages, '/pause'), how: {build: passingBuild},
      says: /\nNot live: auto-live is paused \("Resume" on the status page turns it on\)\. Production still builds 20261217T155616Z\. To release it by hand/},
    // Built with buildSnapshot itself: a cut of the Army fails the checks that need all of it.
    {why: 'the checks fail when it is built again', hold: 'checks', how: {}, says: /\nNot live: its checks do not pass\. Production still builds 20261217T155616Z\.\n/},
    // The state couldn't say the build returned: the next check reports it without building it, nor a diff.
    {why: 'its checks did not finish', hold: 'checks', diffed: null, how: {build: async () => assert.fail('built again')},
      stop: (r2, key, value) => (key === STATE && r2.keys.has(STATE) && json(r2, STATE).outcome === 'building' && JSON.parse(value).outcome === 'checking' ? 'fail' : undefined),
      says: /\nNot live: its checks did not finish\. Production still builds 20261217T155616Z\.\n/},
  ];
  for (const c of cases) {
    let refused = 0;
    /** @type {ReturnType<typeof fakeR2>} */
    const r2 = await liveR2((key, value) => c.stop?.(r2, key, value) ?? (key === LIVE && refused++ === 0 ? 'fail' : undefined));
    switchedOn(r2);
    await assert.rejects(check(io(r2, fakeApi(dearer()), {build: passingBuild}).io), /R2 is down/);
    assert.deepEqual([r2.keys.get(LIVE), json(r2, LIVE_LOG).pending?.to], [`{"snapshot":"${OLD}"}`, ID], c.why);
    await c.then?.(r2);
    const next = fakeR2(r2.keys);
    const day2 = io(next, fakeApi(dearer()), {...c.how, at: NEXT_DAY});
    await check(day2.io);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.live, report.release], ['diffed' in c ? c.diffed : OLD, {made: false, held: c.hold, live: OLD}], c.why);
    assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`, c.why);
    assert.deepEqual([day2.posted, next.puts.includes(LIVE), next.puts.includes(DEPLOY)], [[], false, false], c.why);
    assert.deepEqual(json(r2, LIVE_LOG), SEEDED, c.why);
    assert.doesNotMatch(day2.mails[0].subject, /live in R2/, c.why);
    assert.match(day2.mails[0].text, c.says, c.why);
  }
});

test('a hand publish between a resumed flip\'s read of live.json and its write wins: the write is refused, the release held, the publish logged', async () => {
  let refused = 0;
  const r2 = await liveR2((key) => (key === LIVE && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  await assert.rejects(check(io(r2, fakeApi(dearer()), {build: passingBuild}).io), /R2 is down/);
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  // By hand, as the next check writes live.json: after it read it.
  const racing = fakeR2(r2.keys, (key) => {
    if (key === LIVE) r2.keys.set(LIVE, liveText(NEWER));
    return undefined;
  });
  const day2 = io(racing, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await check(day2.io);
  assert.deepEqual([r2.keys.get(LIVE), day2.posted], [liveText(NEWER), []]);
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: false, held: 'moved', live: NEWER});
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.match(day2.mails[0].text, /\nNot live: live\.json changed while it was checked or made live \(published by hand\?\)\. Production still builds 20261220T090000Z\./);
});

test('R2 refusing deploy.json\'s write after the hook took the build: logged, and the check goes on to report and mail the release; the next asks again', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  let refused = 0;
  const r2 = await liveR2((key) => (key === DEPLOY && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(day1.io);
  assert.deepEqual([r2.keys.get(LIVE), day1.posted.length, r2.keys.has(DEPLOY)], [liveText(ID), 1, false]);
  const deploy = {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200};
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: true, from: OLD, deploy});
  assert.deepEqual(day1.mails.map((m) => m.subject), [LIVE_SUBJECT]);
  assert.match(day1.mails[0].text, new RegExp(`\n2026-12-22 05:23 UTC: Production build ${BUILD} started`));
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]),
    [`${DEPLOY} could not record the build of ${ID} asked for at ${AT} (started, HTTP 200): R2 is down. The next check asks for it again.`]);
  // No record of it: the next check asks for it again, and records it.
  const day2 = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  await check(day2.io);
  assert.deepEqual([day2.posted.length, json(r2, DEPLOY).at, day2.mails], [1, NEXT_DAY.toISOString(), []]);
});

test('a read R2 drops while the diff is worked out is tried again, so the release is made live; one that keeps failing holds it, its checks passed', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  // Read only by the diff, once the new snapshot is whole: the live snapshot's English file.
  const en = snapshotKey(OLD, factionPath('en', 101));
  for (const [fails, made] of /** @type {const} */ ([[1, true], [3, false]])) {
    errors.mock.resetCalls();
    let failed = 0;
    const keys = (await liveR2()).keys;
    const r2 = fakeR2(keys, undefined, (key) => key === en && keys.has(snapshotKey(ID, 'manifest')) && failed++ < fails);
    switchedOn(r2);
    const run = io(r2, fakeApi(dearer()), {build: passingBuild});
    await check(run.io);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.check.passed, report.release.made, r2.keys.get(LIVE)], [true, made, made ? liveText(ID) : `{"snapshot":"${OLD}"}`]);
    assert.equal(errors.mock.calls.length, Math.min(fails, 2));
    if (made) {
      assert.deepEqual([report.live, report.summary, report.error], [OLD, POINTS, null]);
    } else {
      assert.deepEqual(report.release, {made: false, held: 'unknown', live: OLD});
      assert.match(report.error, /^The changes since the live snapshot could not be worked out: R2 is down$/);
    }
  }
});

test('a flip left once live.json named it, finished by a check with no deploy hook: made, no build asked for, and the next check with a hook asks for it', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: DEPLOY});
  void check(io(stopping, fakeApi(dearer()), {build: passingBuild}).io);
  await until(() => seen.stopped);
  // The secret deleted since.
  const day2 = io(fakeR2(r2.keys), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY, hook: undefined});
  await check(day2.io);
  assert.deepEqual([json(r2, reportKey(ID)).release, day2.posted, r2.keys.has(DEPLOY)], [{made: true, from: OLD, deploy: null}, [], false]);
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.equal(day2.mails[0].subject, LIVE_SUBJECT);
  assert.match(day2.mails[0].text, /\nLive in R2: live\.json names 20261222T052300Z \(it named 20261217T155616Z\)\.\nNo production build was asked for: the Worker has no deploy hook\. The next check that has one asks for it\.\n/);
  const day3 = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  await check(day3.io);
  assert.deepEqual([day3.posted.length, json(r2, DEPLOY).snapshot, json(r2, DEPLOY).status], [1, ID, 'started']);
});

test('a flip left pending with no report and no check to write it (the state lost): logged as made once live.json named it, its build asked for, and the console says no report comes', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const made = `${LIVE_LOG}: ${ID} was made live at ${AT}, but its check was stopped before its report, and no check's state names it to write one: ` +
    'the flip is logged, with no report or email';
  // Stopped at live.json's write (not made), at the log that says it landed (no build asked for
  // yet), or at the report (the build asked for).
  const cases = [
    {where: 'live.json', at: {key: LIVE}, live: `{"snapshot":"${OLD}"}`, log: SEEDED, asks: 0, says: `${LIVE_LOG}: the flip of ${ID} was left with no report to finish it: not made live`},
    {where: 'the log', at: {when: landing}, live: liveText(ID), log: MADE, asks: 1, says: made},
    {where: 'the report', at: {key: reportKey(ID)}, live: liveText(ID), log: MADE, asks: 0, says: made},
  ];
  for (const c of cases) {
    errors.mock.resetCalls();
    const r2 = await liveR2();
    switchedOn(r2);
    const {r2: stopping, seen} = stoppingAt(r2.keys, c.at);
    void check(io(stopping, fakeApi(dearer()), {build: passingBuild}).io);
    await until(() => seen.stopped);
    r2.keys.delete(STATE);
    const run = io(fakeR2(r2.keys), fakeApi(dearer()), {at: NEXT_DAY});
    const state = await checked(run.io);
    assert.deepEqual([r2.keys.get(LIVE), json(r2, LIVE_LOG), run.posted.length, run.mails], [c.live, c.log, c.asks, []], c.where);
    assert.deepEqual([state.outcome, state.baseline], ['unchanged', ID], c.where);
    assert.deepEqual(errors.mock.calls.map((call) => call.arguments[0]), [c.says], c.where);
  }
});

test('a held flip whose report was written, stopped before the log: the next check logs the hand publish that won, not a flip', async () => {
  const r2 = await liveR2((key, value) => {
    // By hand, as the flip says it is pending.
    if (key === LIVE_LOG && JSON.parse(value).pending) r2.keys.set(LIVE, liveText(NEWER));
    return undefined;
  });
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  switchedOn(r2);
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  await until(() => r2.keys.has(reportKey(ID)));
  assert.deepEqual([json(r2, reportKey(ID)).release.held, json(r2, LIVE_LOG).pending?.to], ['moved', ID]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {at: NEXT_DAY});
  await check(run.io);
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.deepEqual(run.posted, []);
});

test('R2 refusing the log once a flip is reported: logged, the check ends as usual, and the next logs the flip, with no second build', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  let refused = 0;
  const r2 = await liveR2((key, value) => (key === LIVE_LOG && JSON.parse(value).pending === null && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(day1.io);
  assert.deepEqual([state.outcome, day1.mails.map((m) => m.subject), json(r2, LIVE_LOG).pending?.to], ['changed', [LIVE_SUBJECT], ID]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), [`${LIVE_LOG} could not say the flip of ${ID} is done: R2 is down`]);
  const day2 = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  await check(day2.io);
  assert.deepEqual([json(r2, LIVE_LOG), day2.posted, day2.mails], [MADE, [], []]);
});

test('a hand publish (yarn fetch-army --publish) is logged by the next check, by hand, once; the first check logs the one it finds', async () => {
  // The first check, with no log yet: the seed, published by hand.
  const fresh = await liveR2();
  fresh.keys.delete(LIVE_LOG);
  await check(io(fresh, fakeApi(SERVED)).io);
  assert.deepEqual(json(fresh, LIVE_LOG), {pending: null, log: [{at: AT, from: null, to: OLD, by: 'hand'}]});
  const r2 = await liveR2();
  await holding(r2.keys, NEWER, NEWER_AT, dearer());
  r2.keys.set(LIVE, liveText(NEWER));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.deepEqual([state.outcome, run.mails, run.posted], ['unchanged', [], []]);
  assert.match(await statusText(pages(r2).pages), /<p>Snapshot 20261220T090000Z was published by hand: the check of 2026-12-23 05:23 UTC saw it\.<\/p>/);
  const puts = r2.puts.length;
  await check(io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)}).io);
  assert.equal(r2.puts.slice(puts).includes(LIVE_LOG), false);
});

test('a hand publish while a flip was left pending wins: the release is held, nothing asked, and the publish logged', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: LIVE});
  void check(io(stopping, fakeApi(dearer()), {build: passingBuild}).io);
  await until(() => seen.stopped);
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  r2.keys.set(LIVE, liveText(NEWER));
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await check(run.io);
  assert.deepEqual([r2.keys.get(LIVE), run.posted], [liveText(NEWER), []]);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.live, report.release], [OLD, {made: false, held: 'moved', live: NEWER}]);
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks pass');
  assert.match(run.mails[0].text, /\nNot live: live\.json changed while it was checked or made live \(published by hand\?\)\. Production still builds 20261220T090000Z\. To release it by hand/);
});

test(`a deploy hook that answers 500 ${HOOK_TRIES} times: live.json stays flipped, the email says no build started, and each check asks again until one does`, async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild, answers: [HOOK_500]});
  await check(day1.io);
  assert.equal(day1.posted.length, HOOK_TRIES);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: null, at: AT, status: 'not-started', code: 500});
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.equal(day1.mails[0].subject, LIVE_SUBJECT);
  assert.match(day1.mails[0].text, /\nLive in R2: live\.json names 20261222T052300Z \(it named 20261217T155616Z\)\.\n2026-12-22 05:23 UTC: No build started, as the deploy hook answered HTTP 500\. Press "Rebuild now" again\.\nThe next check asks for it again, until the hook takes one\.\n/);
  // Still failing the next day: asked again, as many times, before the API.
  const day2 = io(r2, fakeApi(dearer()), {at: NEXT_DAY, answers: [HOOK_500]});
  await check(day2.io);
  assert.deepEqual([day2.posted.length, json(r2, DEPLOY).at, day2.mails], [HOOK_TRIES, NEXT_DAY.toISOString(), []]);
  // A 500, then a build: asked twice, and no more.
  const day3 = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000), answers: [HOOK_500, HOOK_ANSWER]});
  const state = await checked(day3.io);
  assert.deepEqual([day3.posted.length, json(r2, DEPLOY).status, json(r2, DEPLOY).build, state.outcome], [2, 'started', BUILD, 'unchanged']);
  const day4 = io(r2, fakeApi(dearer()), {at: after(3 * 24 * 3600_000)});
  await check(day4.io);
  assert.deepEqual(day4.posted, []);
});

test('auto-live, stopped after a flip\'s report was written: the next check sends its email again and logs the flip, with no second build', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  await until(() => r2.keys.has(reportKey(ID)));
  assert.deepEqual(json(r2, LIVE_LOG).pending, {at: AT, from: OLD, to: ID, by: 'auto'});
  const run = io(r2, fakeApi(dearer()), {build: async () => assert.fail('built again'), at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual([mailedReports(r2, run.mails), run.posted], [[reportKey(ID)], []]);
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.deepEqual([state.outcome, state.report, state.unsent], ['unchanged', ID, []]);
});

test('auto-live on: a release that passes is made live in R2 and production build asked for; the email and the page say so, never "is live"', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(run.io);
  // After the build: the flip pending, live.json, the flip logged (still pending), the build's record, the report,
  // pending cleared, the state.
  assert.deepEqual(r2.puts.slice(-8), [STATE, LIVE_LOG, LIVE, LIVE_LOG, DEPLOY, reportKey(ID), LIVE_LOG, STATE]);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.deepEqual(run.posted, [{url: HOOK, method: 'POST'}]);
  const deploy = {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200};
  assert.deepEqual(json(r2, DEPLOY), deploy);
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: true, from: OLD, deploy});
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.equal(run.mails[0].subject, LIVE_SUBJECT);
  assert.match(run.mails[0].text, new RegExp(`\nLive in R2: live\\.json names ${ID} \\(it named ${OLD}\\)\\.\n2026-12-22 05:23 UTC: Production build ${BUILD} started, of snapshot ${ID}: Workers Builds builds and deploys it`));
  assert.doesNotMatch(run.mails[0].text, /is live/);
  assert.deepEqual([state.outcome, state.report, state.subject], ['changed', ID, LIVE_SUBJECT]);
  const page = await statusText(pages(r2).pages);
  assert.match(page, /<p>Snapshot 20261222T052300Z was made live by the updater at 2026-12-22 05:23 UTC, after 20261217T155616Z\.<\/p>/);
  assert.match(page, /<form method="post" action="\/pause"><button>Pause<\/button><\/form>/);
  // The next check: nothing new, nothing asked, nothing logged.
  const puts = r2.puts.length;
  const next = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  await check(next.io);
  assert.deepEqual([next.posted, r2.puts.slice(puts).includes(LIVE_LOG)], [[], false]);
});

test('warnings (names unresolved or kept in English) don\'t hold a release: it is made live, and the email lists them', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  /** @type {typeof passingBuild} */
  const warned = async (get, snapshot) => ({...await passingBuild(get, snapshot), unresolved: ['Equipment 9999']});
  const run = io(r2, fakeApi(dearer()), {build: warned});
  await check(run.io);
  const report = json(r2, reportKey(ID));
  // The Spanish file is still the older version: its names stay in English.
  const warnings = ['Unresolved names: Equipment 9999', 'es names, kept in English for now:', '  - es faction 101 is version 7.26351.308, English is 7.26356.1'];
  assert.deepEqual([report.check.passed, report.check.warnings, report.release.made], [true, warnings, true]);
  assert.match(run.mails[0].text, /\nChecks: pass\n {2}Unresolved names: Equipment 9999\n {2}es names, kept in English for now:\n/);
});

test('auto-live holds a release when a rule says so: live.json untouched, nothing asked, and the email says which', async (t) => {
  // The diff that fails is tried again, logged.
  t.mock.method(console, 'error', () => {});
  const LATER = '20261230T000000Z';
  /** @type {{why: string, hold: string, says: RegExp, live?: string, unreadable?: true, set?: (r2: ReturnType<typeof fakeR2>) => void, how?: Parameters<typeof io>[2]}[]} */
  const cases = [
    {why: 'switch never turned on', hold: 'paused', set: (r2) => r2.keys.delete(SWITCH), says: /auto-live is paused/},
    {why: 'Pause pressed', hold: 'paused', set: (r2) => r2.keys.set(SWITCH, JSON.stringify({on: false, at: AT, by: 'owner', why: 'Pause pressed on the status page'})), says: /auto-live is paused/},
    {why: 'a switch that can\'t be read', hold: 'paused', set: (r2) => r2.keys.set(SWITCH, '{"on":"yes"}'), says: /auto-live is paused/},
    {why: 'no deploy hook', hold: 'no-hook', how: {hook: undefined}, says: /the Worker has no deploy hook \(the secret DEPLOY_HOOK\)/},
    {why: 'the checks fail', hold: 'checks', how: {build: undefined}, says: /Not live: its checks do not pass\. Production still builds 20261217T155616Z\.\n/},
    {why: 'no live.json', hold: 'unknown', live: undefined, set: (r2) => r2.keys.delete(LIVE),
      says: /\nNot live: what changed since the live snapshot is not known \(no live\.json, or the diff failed\), so nothing says what it would change\. R2 has no live\.json, so production keeps what it last built\. To release it by hand/},
    {why: 'a live.json that can\'t be read', hold: 'unknown', live: '{"snapshot":1}', unreadable: true, set: (r2) => r2.keys.set(LIVE, '{"snapshot":1}'),
      says: /\nNot live: what changed since the live snapshot is not known \(no live\.json, or the diff failed\), so nothing says what it would change\. R2's live\.json can't be read, so a production build stops before it deploys: production keeps what it last built\. To release it by hand/},
    // live.json names a snapshot R2 doesn't hold: the diff fails.
    {why: 'the diff failed', hold: 'unknown', live: liveText(NEWER), set: (r2) => r2.keys.set(LIVE, liveText(NEWER)), says: /not known/},
    // A rollback by hand from LATER, made live before.
    {why: 'older than the log', hold: 'older', set: (r2) => r2.keys.set(LIVE_LOG, JSON.stringify({pending: null, log: [{at: AT, from: OLD, to: LATER, by: 'auto'}, {at: AT, from: LATER, to: OLD, by: 'hand'}]})),
      says: /it is not newer than every snapshot made live: auto-live never goes back to one, so a rollback sticks\./},
  ];
  for (const c of cases) {
    const r2 = await liveR2();
    switchedOn(r2);
    c.set?.(r2);
    const run = io(r2, fakeApi(dearer()), {build: passingBuild, ...c.how});
    await check(run.io);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.release.made, report.release.held, report.release.unreadable], [false, c.hold, c.unreadable], c.why);
    assert.equal(r2.keys.get(LIVE), 'live' in c ? c.live : `{"snapshot":"${OLD}"}`, c.why);
    assert.deepEqual([run.posted, r2.puts.includes(DEPLOY), json(r2, LIVE_LOG).pending], [[], false, null], c.why);
    assert.match(run.mails[0].text, c.says, c.why);
    assert.doesNotMatch(run.mails[0].subject, /live in R2/, c.why);
  }
});

test('auto-live, live.json published by hand while the check made it live: the write is refused (its ETag moved), and the release held', async () => {
  const r2 = await liveR2((key, value) => {
    // By hand, as the flip says it is pending.
    if (key === LIVE_LOG && JSON.parse(value).pending) r2.keys.set(LIVE, liveText(NEWER));
    return undefined;
  });
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  switchedOn(r2);
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  await check(run.io);
  assert.deepEqual([r2.keys.get(LIVE), run.posted], [liveText(NEWER), []]);
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: false, held: 'moved', live: NEWER});
  assert.match(run.mails[0].text, /\nNot live: live\.json changed while it was checked or made live \(published by hand\?\)\. Production still builds 20261220T090000Z\./);
  const logged = {pending: null, log: [...SEEDED.log, {at: AT, from: OLD, to: NEWER, by: 'hand'}]};
  assert.deepEqual(json(r2, LIVE_LOG), logged);
  // Logged once.
  await check(io(r2, fakeApi(dearer()), {at: NEXT_DAY}).io);
  assert.deepEqual(json(r2, LIVE_LOG), logged);
});

test('a live-log.json that can\'t be read stops the check, which reports why; it is not written over', async () => {
  const r2 = await liveR2();
  const broken = '{"pending":null,"log":[{"to":"x"}]}';
  r2.keys.set(LIVE_LOG, broken);
  const api = fakeApi(dearer());
  const state = await checked(io(r2, api, {build: passingBuild}).io);
  assert.deepEqual([state.outcome, api.asked, r2.keys.get(LIVE_LOG)], ['failed', [], broken]);
  assert.match(json(r2, reportKey(ID)).error, /^updater\/live-log\.json can't be read: log\.0\.at: /);
  assert.match(await statusText(pages(r2).pages), /<p>updater\/live-log\.json can&#39;t be read: /);
});

test('POST /resume and /pause turn auto-live on and off, then back to the status; refused from another site\'s page, past Access, and as a GET', async () => {
  const r2 = await liveR2();
  const run = pages(r2);
  assert.match(await statusText(run.pages), /<h2>Auto-live<\/h2>\n<p>Off: it has never been turned on \(R2 has no updater\/switch\.json\)\. &#34;Resume&#34; turns it on\.<\/p>\n<form method="post" action="\/resume"><button>Resume<\/button><\/form>/);
  for (const path of ['/resume', '/pause']) {
    assert.equal((await postTo(run.pages, path, 'https://evil.example')).status, 403);
    assert.equal((await postTo(pages(r2, {access: false}).pages, path)).status, 403);
    for (const method of ['GET', 'HEAD']) assert.equal((await handle(new Request(`https://army-updater.example${path}`, {method}), run.pages)).status, 405);
  }
  assert.deepEqual(r2.puts, []);
  const res = await postTo(run.pages, '/resume');
  assert.deepEqual([res.status, res.headers.get('location')], [303, '/']);
  assert.deepEqual(json(r2, SWITCH), {on: true, at: AT, by: 'owner', why: 'Resume pressed on the status page'});
  assert.match(await statusText(run.pages), /<p>On since 2026-12-22 05:23 UTC \(Resume pressed on the status page\): a release that passes every check is made live in R2, and production is built from it\.<\/p>\n<form method="post" action="\/pause"><button>Pause<\/button>/);
  const later = pages(r2, {at: after(60_000)});
  assert.equal((await postTo(later.pages, '/pause')).status, 303);
  assert.deepEqual(json(r2, SWITCH), {on: false, at: after(60_000).toISOString(), by: 'owner', why: 'Pause pressed on the status page'});
  assert.match(await statusText(later.pages), /<p>Paused since 2026-12-22 05:24 UTC \(Pause pressed on the status page\): a release is reported, not made live, until &#34;Resume&#34;\.<\/p>\n<form method="post" action="\/resume">/);
  assert.deepEqual(r2.puts, [SWITCH, SWITCH]);
  assert.match(await statusText(pages(r2, {hook: undefined}).pages), /The Worker has no deploy hook \(the secret DEPLOY_HOOK\), so every release is held until it has one\./);
  r2.keys.set(SWITCH, '{"on":"yes"}');
  assert.match(await statusText(pages(r2).pages), /<p>Off: updater\/switch\.json can&#39;t be read\. &#34;Resume&#34; writes it again, on\.<\/p>\n<form method="post" action="\/resume">/);
});

test('deploy.json, written by a check and by "Rebuild now": the record of the later ask is kept, whichever lands last', async () => {
  let raced = false;
  const press = pages(fakeR2(), {at: after(60_000)});
  const r2 = await liveR2((key) => {
    if (key !== DEPLOY || raced) return undefined;
    raced = true;
    // "Rebuild now", pressed a minute after the check asked, records first.
    return postTo({...press.pages, bucket: armyBucket(r2), rebuild: () => rebuild({...press.pages, bucket: armyBucket(r2), fetch: fakeHook([HOOK_ANSWER]).fetch, hook: HOOK})}, '/rebuild');
  });
  switchedOn(r2);
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  await check(run.io);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: BUILD, at: after(60_000).toISOString(), status: 'started', code: 200});
  // The check's own record is in its report.
  assert.equal(json(r2, reportKey(ID)).release.deploy.at, AT);
});

// How a build Workers Builds' events are of ends: [payload.status, payload.buildOutcome].
const ENDS = {succeeded: ['success', 'success'], failed: ['failed', 'failure'], canceled: ['canceled', 'canceled']};
/**
 * A Workers Builds event as its Event Subscription puts it on the queue
 * (developers.cloudflare.com/queues/event-subscriptions/events-schemas/,
 * "Workers Builds"): the build `uuid` (BUILD unless given) ended as
 * `outcome`, on `branch`, started by `source`.
 * @param {keyof typeof ENDS} outcome
 * @param {{uuid?: string, branch?: string, source?: string}} [how]
 */
function buildEventBody(outcome, {uuid = BUILD, branch = 'main', source = 'deploy_hook'} = {}) {
  const [status, buildOutcome] = ENDS[outcome];
  return {
    type: `cf.workersBuilds.worker.build.${outcome}`,
    source: {type: 'workersBuilds.worker', workerName: 'khepri-f2f'},
    payload: {
      buildUuid: `build-${uuid}`, status, buildOutcome,
      createdAt: '2026-12-22T05:23:01.000Z', initializingAt: '2026-12-22T05:23:02.000Z', runningAt: '2026-12-22T05:23:10.000Z', stoppedAt: '2026-12-22T05:27:00.000Z',
      buildTriggerMetadata: {buildTriggerSource: source, branch, commitHash: 'abc1234', commitMessage: 'A commit', author: 'someone',
        buildCommand: 'yarn build:production', deployCommand: 'yarn deploy:production', rootDirectory: '/', repoName: 'khepri-f2f', providerAccountName: 'someone', providerType: 'github'},
    },
    metadata: {accountId: 'account-id', eventSubscriptionId: 'subscription-id', eventSchemaVersion: 1, eventTimestamp: '2026-12-22T05:27:00.000Z'},
  };
}
/**
 * `bodies` delivered as one batch of BUILDS_QUEUE (events.js buildEvents),
 * with the clock at `at` and the email failing with `mailFails`: what was
 * done with each (acked, or retried: delivered again), and the emails.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {unknown[]} bodies
 * @param {{at?: Date, mailFails?: Error}} [how]
 */
async function deliver(r2, bodies, how = {}) {
  const run = io(r2, fakeApi(SERVED), how);
  /** @type {string[]} */
  const done = [];
  await buildEvents(run.io, bodies.map((body) => ({body, ack: () => done.push('ack'), retry: () => done.push('retry')})));
  return {done, mails: run.mails};
}
// R2 once the check of AT made ID live, auto-live on, and the hook started BUILD for it.
async function flipped() {
  const r2 = await liveR2();
  switchedOn(r2);
  await check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200});
  return r2;
}
/** What the consumer logged, by `method`: its own lines only. @param {{mock: {calls: {arguments: unknown[]}[]}}} method */
const queueLines = (method) => method.mock.calls.map((c) => format(...c.arguments)).filter((l) => l.startsWith(`${BUILDS_QUEUE}: `));

test('the production build of a release made live fails, or is canceled: one email with its id and the rollback steps, however often its event comes; deploy.json and the status page say so, the check\'s state untouched', async () => {
  for (const [outcome, ended] of /** @type {const} */ ([['failed', 'failed'], ['canceled', 'was canceled']])) {
    const r2 = await flipped();
    const state = r2.keys.get(STATE);
    const puts = r2.puts.length;
    const heard = after(5 * 60_000);
    // A queue delivers at least once (developers.cloudflare.com/queues/reference/delivery-guarantees/): twice at once, then later.
    const first = await deliver(r2, [buildEventBody(outcome), buildEventBody(outcome)], {at: heard});
    const later = await deliver(r2, [buildEventBody(outcome)], {at: after(10 * 60_000)});
    assert.deepEqual([first.done, later.done, first.mails.length, later.mails], [['ack', 'ack'], ['ack'], 1, []]);
    assert.equal(first.mails[0].subject, `Army data: the production build of snapshot ${ID} ${ended}`);
    assert.equal(first.mails[0].text, [
      `Workers Builds says production build ${BUILD} ${ended} (the army updater heard at 2026-12-22 05:28 UTC). The updater asked for it at 2026-12-22 05:23 UTC, ` +
        `to build main with snapshot ${ID}, the one live.json named.`,
      '',
      `Production still serves what it last deployed. While live.json names ${ID}, every production and preview build builds it: if it is what broke this ` +
        'build, they fail too. Workers Builds\' dashboard (the Worker khepri-f2f) has the build\'s log.',
      '',
      'To build it again: "Rebuild now" on the updater\'s status page.',
      `To roll back to ${OLD}, the snapshot live before it, from a checkout of main: yarn fetch-army --offline ${OLD} --publish, then "Rebuild now" ` +
        '(README, "Updating the Army data"). Press Pause first, or auto-live makes the next release live by itself.',
    ].join('\n'));
    assert.deepEqual(r2.puts.slice(puts), [DEPLOY]);
    assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200, outcome: {status: outcome, at: heard.toISOString(), mailError: null}});
    assert.equal(r2.keys.get(STATE), state);
    assert.match(await statusText(pages(r2).pages), new RegExp(`<p>2026-12-22 05:23 UTC: Production build ${BUILD} started, of snapshot ${ID}: [^<]*</p>\n` +
      `<p>Workers Builds said at 2026-12-22 05:28 UTC that it ${ended}: production still serves what it last deployed\\. Emailed\\.</p>`));
  }
});

test('the production build of a release made live succeeds: deploy.json and the status page say so, with no email; the check\'s state untouched', async () => {
  const r2 = await flipped();
  const state = r2.keys.get(STATE);
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [buildEventBody('succeeded'), buildEventBody('succeeded')], {at: after(5 * 60_000)});
  assert.deepEqual([done, mails, r2.puts.slice(puts)], [['ack', 'ack'], [], [DEPLOY]]);
  assert.deepEqual(json(r2, DEPLOY).outcome, {status: 'succeeded', at: after(5 * 60_000).toISOString()});
  assert.equal(r2.keys.get(STATE), state);
  assert.match(await statusText(pages(r2).pages), /<p>Workers Builds said at 2026-12-22 05:28 UTC that it succeeded: built and deployed\.<\/p>/);
});

test('a "Rebuild now" build canceled by hand is mailed too: the updater asked for it', async () => {
  const r2 = await liveR2();
  assert.equal((await postTo(pages(r2).pages, '/rebuild')).status, 303);
  const {done, mails} = await deliver(r2, [buildEventBody('canceled')], {at: after(60_000)});
  assert.deepEqual([done, mails.length, json(r2, DEPLOY).outcome.status], [['ack'], 1, 'canceled']);
  assert.equal(mails[0].subject, `Army data: the production build of snapshot ${OLD} was canceled`);
  // The seed, published by hand, has none before it.
  assert.match(mails[0].text, /\nTo roll back to an earlier snapshot, from a checkout of main: yarn fetch-army --offline <id> --publish, then "Rebuild now"/);
});

test('every other build\'s outcome is ignored, and logged with both ids: one asked for before the flip, a preview\'s, a push to main\'s, any while none was asked for or the hook gave no id; nothing written or mailed', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const EARLIER = '0f0f0f0f-1111-2222-3333-444444444444';
  const PREVIEW = '1e1e1e1e-5555-6666-7777-888888888888';
  const PUSH = '2d2d2d2d-9999-aaaa-bbbb-cccccccccccc';
  const r2 = await liveR2();
  const none = await deliver(r2, [buildEventBody('failed', {uuid: EARLIER})]);
  assert.deepEqual([none.done, none.mails, r2.puts], [['ack'], [], []]);
  // "Rebuild now" whose hook answered without a build id: deploy.json names none, so no event is its build's.
  assert.equal((await postTo(pages(r2, {at: after(-2 * 60_000), answer: {status: 200, body: 'ok'}}).pages, '/rebuild')).status, 303);
  const unnamed = r2.keys.get(DEPLOY);
  assert.equal(json(r2, DEPLOY).build, null);
  const noId = await deliver(r2, [buildEventBody('failed')]);
  assert.deepEqual([noId.done, noId.mails, r2.keys.get(DEPLOY)], [['ack'], [], unnamed]);
  // "Rebuild now" a minute before the check that made ID live, and asked for BUILD.
  assert.equal((await postTo(pages(r2, {at: after(-60_000), answer: hookAnswer(EARLIER)}).pages, '/rebuild')).status, 303);
  switchedOn(r2);
  await check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
  const deploy = r2.keys.get(DEPLOY);
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [
    buildEventBody('failed', {uuid: EARLIER}),
    buildEventBody('failed', {uuid: PREVIEW, branch: 'updater/build-failed-mail', source: 'push_event'}),
    buildEventBody('canceled', {uuid: PUSH, source: 'push_event'}),
  ]);
  assert.deepEqual([done, mails, r2.puts.slice(puts), r2.keys.get(DEPLOY)], [['ack', 'ack', 'ack'], [], [], deploy]);
  const ignored = (/** @type {string} */ uuid, /** @type {string} */ outcome, /** @type {string} */ asked) =>
    `${BUILDS_QUEUE}: build build-${uuid} ${outcome}, not the last production build the updater asked for (${asked}): ignored`;
  assert.deepEqual(queueLines(logs), [
    ignored(EARLIER, 'failed', 'none'), ignored(BUILD, 'failed', 'none'), ignored(EARLIER, 'failed', BUILD), ignored(PREVIEW, 'failed', BUILD), ignored(PUSH, 'canceled', BUILD),
  ]);
});

test('a build of main the hook handed back still queued (already_exists) is the one asked for: its failure is matched and mailed', async () => {
  const r2 = await liveR2();
  assert.equal((await postTo(pages(r2, {answer: HOOK_QUEUED}).pages, '/rebuild')).status, 303);
  assert.equal(json(r2, DEPLOY).status, 'queued');
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [buildEventBody('failed')], {at: after(60_000)});
  assert.deepEqual([done, mails.map((m) => m.subject), r2.puts.slice(puts)], [['ack'], [`Army data: the production build of snapshot ${OLD} failed`], [DEPLOY]]);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: AT, status: 'queued', code: 200, outcome: {status: 'failed', at: after(60_000).toISOString(), mailError: null}});
});

test('the rebuild of a snapshot rolled back to by hand fails: the email names no snapshot to roll back to, never the release just left', async () => {
  // ID made live and its build failed; Alex published OLD by hand, as the next check logs it, then pressed "Rebuild now".
  const r2 = await flipped();
  r2.keys.set(LIVE, liveText(OLD));
  r2.keys.set(LIVE_LOG, JSON.stringify({pending: null, log: [...MADE.log, {at: NEXT_DAY.toISOString(), from: ID, to: OLD, by: 'hand'}]}));
  const REBUILT = '3c3c3c3c-dddd-eeee-ffff-000000000000';
  const pressed = new Date(NEXT_DAY.getTime() + 60_000);
  assert.equal((await postTo(pages(r2, {at: pressed, answer: hookAnswer(REBUILT)}).pages, '/rebuild')).status, 303);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: REBUILT, at: pressed.toISOString(), status: 'started', code: 200});
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [buildEventBody('failed', {uuid: REBUILT})], {at: new Date(pressed.getTime() + 5 * 60_000)});
  assert.deepEqual([done, mails.map((m) => m.subject), r2.puts.slice(puts)], [['ack'], [`Army data: the production build of snapshot ${OLD} failed`], [DEPLOY]]);
  assert.equal(mails[0].text.split('\n').at(-1), 'To roll back to an earlier snapshot, from a checkout of main: yarn fetch-army --offline <id> --publish, then "Rebuild now" ' +
    '(README, "Updating the Army data"). Press Pause first, or auto-live makes the next release live by itself.');
});

test('a message that isn\'t a build\'s outcome from Workers Builds is dropped (acked, never delivered again) with what is wrong logged; nothing written or mailed', async (t) => {
  const r2 = await flipped();
  const errors = t.mock.method(console, 'error', () => {});
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [
    'check', null, {type: 'cf.r2.object.created'},
    // Subscribed to by mistake: no outcome yet.
    {...buildEventBody('failed'), type: 'cf.workersBuilds.worker.build.started'},
    {...buildEventBody('failed'), payload: {}},
    // An event is delivered as the object it is, not as JSON text.
    JSON.stringify(buildEventBody('failed')),
  ]);
  assert.deepEqual([done, mails, r2.puts.slice(puts)], [Array(6).fill('ack'), [], []]);
  const lines = queueLines(errors);
  assert.equal(lines.length, 6);
  for (const l of lines) assert.match(l, /^khepri-army-builds: dropped a message that is not a build's outcome from Workers Builds: ./);
  assert.match(lines[3], /: type: Invalid type: Expected \("succeeded" \| "failed" \| "canceled"\) but received "started"$/);
  assert.match(lines[4], /: payload\.buildUuid: /);
});

test('an email that can\'t be sent, or R2 failing: the event is delivered again; deploy.json and the status page say why the email wasn\'t sent, and the next delivery sends it, once', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await flipped();
  const down = await deliver(fakeR2(r2.keys, undefined, () => true), [buildEventBody('failed')]);
  assert.deepEqual([down.done, down.mails], [['retry'], []]);
  const heard = after(5 * 60_000);
  const failed = await deliver(r2, [buildEventBody('failed')], {at: heard, mailFails: new Error('Email Routing is down')});
  assert.deepEqual([failed.done, failed.mails], [['retry'], []]);
  assert.deepEqual(json(r2, DEPLOY).outcome, {status: 'failed', at: heard.toISOString(), mailError: 'Email Routing is down'});
  assert.match(await statusText(pages(r2).pages), /that it failed: production still serves what it last deployed\. Its email was not sent \(Email Routing is down\): the event is delivered again up to 5 times, 5 minutes apart, and each delivery tries it again; after that, it is not sent\.<\/p>/);
  const again = await deliver(r2, [buildEventBody('failed'), buildEventBody('failed')], {at: after(10 * 60_000)});
  assert.deepEqual([again.done, again.mails.length], [['ack', 'ack'], 1]);
  // Heard at its first delivery.
  assert.match(again.mails[0].text, /\(the army updater heard at 2026-12-22 05:28 UTC\)/);
  assert.deepEqual(json(r2, DEPLOY).outcome, {status: 'failed', at: heard.toISOString(), mailError: null});
  assert.deepEqual(queueLines(errors), [
    `${BUILDS_QUEUE}: an event could not be handled, so it is delivered again: R2 is down`,
    `${BUILDS_QUEUE}: the email of build build-${BUILD}, which failed, was not sent, so the event is delivered again: Email Routing is down`,
  ]);
});

test('a build asked for while the email of the last one\'s failure goes: its record is kept, never written over with the older build\'s outcome', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const r2 = await flipped();
  const run = io(r2, fakeApi(SERVED), {at: after(5 * 60_000)});
  const newer = JSON.stringify({snapshot: ID, build: 'newer-build', at: after(4 * 60_000).toISOString(), status: 'started', code: 200});
  /** @type {string[]} */
  const done = [];
  const send = async (/** @type {{subject: string, text: string}} */ mail) => {
    await run.io.send(mail);
    r2.keys.set(DEPLOY, newer);
  };
  await buildEvents({...run.io, send}, [{body: buildEventBody('failed'), ack: () => done.push('ack'), retry: () => done.push('retry')}]);
  assert.deepEqual([done, run.mails.length, r2.keys.get(DEPLOY)], [['ack'], 1, newer]);
  assert.deepEqual(queueLines(logs), [`${BUILDS_QUEUE}: build build-${BUILD} failed, and a build was asked for since: its outcome is not written over that one's`]);
});

test('a build asked for between the read of the record the outcome goes on and its write: the write, only over the record it read, keeps the newer one', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const r2 = await flipped();
  const newer = JSON.stringify({snapshot: ID, build: 'newer-build', at: after(4 * 60_000).toISOString(), status: 'started', code: 200});
  let landed = false;
  // fakeR2 calls this at each put, before it checks the put's condition: the other writer lands there, once.
  const racing = fakeR2(r2.keys, (key) => {
    if (key === DEPLOY && !landed) {
      landed = true;
      r2.keys.set(DEPLOY, newer);
    }
    return undefined;
  });
  const {done, mails} = await deliver(racing, [buildEventBody('failed')], {at: after(5 * 60_000)});
  assert.deepEqual([landed, done, mails.length, r2.keys.get(DEPLOY), racing.puts], [true, ['ack'], 1, newer, []]);
  assert.deepEqual(queueLines(logs), [`${BUILDS_QUEUE}: build build-${BUILD} failed, and a build was asked for since: its outcome is not written over that one's`]);
});

test('wrangler.jsonc consumes BUILDS_QUEUE one event at a time, delivered again while its email isn\'t sent, as often and as far apart as events.js says; nothing in the Worker sends to it', async () => {
  // Its comments are whole lines.
  const config = JSON.parse((await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
  const consumer = config.queues.consumers.find((/** @type {{queue: string}} */ c) => c.queue === BUILDS_QUEUE);
  assert.equal(consumer?.max_concurrency, 1);
  // retry_delay is in seconds (developers.cloudflare.com/queues/configuration/batching-retries/).
  assert.deepEqual([consumer.max_retries, consumer.retry_delay * 1000], [EVENT_RETRIES, EVENT_RETRY_DELAY_MS]);
  assert.equal(config.queues.producers.some((/** @type {{queue: string}} */ p) => p.queue === BUILDS_QUEUE), false);
});

test('the page escapes what it shows', async () => {
  const r2 = fakeR2(new Map([
    [STATE, JSON.stringify({checkedAt: AT, outcome: 'changed', baseline: OLD, snapshot: null, report: ID, subject: '<script>x</script>', mailError: null})],
    [DEPLOY, JSON.stringify({snapshot: OLD, build: '<script>y</script>', at: AT, status: 'started', code: 200, outcome: {status: 'failed', at: AT, mailError: '<script>z</script>'}})],
  ]));
  const body = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  assert.equal(body.includes('<script>'), false);
  assert.match(body, /&#60;script&#62;x&#60;\/script&#62;/);
  assert.match(body, /Production build &#60;script&#62;y&#60;\/script&#62; started/);
  assert.match(body, /Its email was not sent \(&#60;script&#62;z&#60;\/script&#62;\)/);
});

test('the summary counts lines by what they are about, never their text', () => {
  /** @type {import('../src/pipeline/changelog.js').Changelog} */
  const changes = {
    from: {version: '7.1', date: OLD_AT}, to: {version: '7.2', date: AT},
    factions: [{id: 101, name: 'PanOceania', parent: 101, logo: null}, {id: 104, name: 'Neoterra', parent: 101, logo: null}],
    units: [
      {unit: 'Fusiliers', slug: 'fusiliers', crest: null, factions: [101, 104], changes: [
        {kind: 'points', key: 'swc', target: 'FUSILIER|10 pts · 0.5 SWC · Combi Rifle', op: 'up', text: 'SWC: 0 → 0.5'},
        {kind: 'stats', key: 'stat', target: 'FUSILIER', op: 'change', text: 'BS: 12 → 13'},
      ]},
      {unit: 'Bulleteer', slug: 'bulleteer', crest: null, factions: [101], changes: [{kind: 'new', key: 'unit', target: null, op: 'add', text: 'New unit'}]},
      {unit: 'Zondbot', slug: 'zondbot', crest: null, factions: [104], changes: [{kind: 'new', key: 'army', target: null, op: 'add', text: 'Added to this army'}]},
    ],
    weapons: [
      {weapon: 'Test Gun', factions: [], changes: [{kind: 'weapons', key: 'weapon', op: 'add', text: 'New weapon'}]},
      {weapon: 'Combi Rifle', factions: [101], changes: [{kind: 'weapons', key: 'field', op: 'change', text: 'burst: 3 → 4'}]},
    ],
  };
  assert.deepEqual(changeSummary(changes), [
    {title: 'New units', count: 1, lines: ['Bulleteer (PanOceania)']},
    {title: 'Units added to an army', count: 1, lines: ['Zondbot (Neoterra)']},
    {title: 'SWC changed', count: 1, lines: ['Fusiliers (PanOceania, Neoterra): FUSILIER, 10 pts · 0.5 SWC · Combi Rifle: SWC: 0 → 0.5']},
    {title: 'Other unit changes (stats, skills, equipment, names...)', count: 1, lines: ['Fusiliers (PanOceania, Neoterra)']},
    {title: 'New weapons', count: 1, lines: ['Test Gun']},
    {title: 'Weapons changed', count: 1, lines: ['Combi Rifle: burst: 3 → 4']},
  ]);
});

test('the email: headers, a subject beyond ASCII as an encoded word, the text in base64', () => {
  const raw = mimeMessage({from: 'army-updater@example.com', to: 'owner@example.org', subject: 'Army data: new release 7.1–7.2, checks pass',
    text: 'Señor Massacre: Points: 31 → 33\n', date: new Date(AT), messageId: 'abc'});
  const [head, body] = raw.split('\r\n\r\n');
  assert.deepEqual(head.split('\r\n'), [
    'From: Army updater <army-updater@example.com>',
    'To: owner@example.org',
    `Subject: =?UTF-8?B?${Buffer.from('Army data: new release 7.1–7.2, checks pass').toString('base64')}?=`,
    'Date: Tue, 22 Dec 2026 05:23:00 GMT',
    'Message-ID: <abc@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ]);
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Señor Massacre: Points: 31 → 33\n');
  assert.ok(body.split('\r\n').every((line) => line.length <= 76));
  assert.match(mimeMessage({from: 'a@b.c', to: 'd@e.f', subject: 'plain', text: '', date: new Date(AT), messageId: 'x'}), /\r\nSubject: plain\r\n/);
});
