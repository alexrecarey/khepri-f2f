// Run with: yarn test:js
// fetch-army --publish (publish.mjs), over a bucket and a git that only
// record what they are asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LIVE, makeManifest, snapshotKey, snapshotPaths} from '../../src/pipeline/snapshot.js';
import {checkOnMain, publish, wranglerBucket} from './publish.mjs';

const ID = '20261221T110007Z';
const base = {fetchedAt: '2026-12-21T11:00:07.000Z', languages: ['en', 'es'], factions: [101, 104]};
const text = (/** @type {string} */ p) => `{"file": "${p}"}`;
const manifest = await makeManifest(async (key) => text(key), base);
const snapshot = {id: ID, manifest};
const FILES = snapshotPaths(manifest).map((p) => snapshotKey(ID, p));
const MANIFEST = snapshotKey(ID, 'manifest');

/**
 * A bucket holding `held` (key -> text), which records each get and put.
 * @param {Record<string, string>} held
 * @param {{getFails?: Error, putFails?: string}} [how]
 */
function bucket(held, {getFails, putFails} = {}) {
  /** @type {string[]} */
  const puts = [];
  return {
    puts,
    get: async (/** @type {string} */ key) => {
      if (getFails) throw getFails;
      return held[key] ?? null;
    },
    put: async (/** @type {string} */ key) => {
      if (key === putFails) throw new Error(`put ${key} failed`);
      puts.push(key);
    },
  };
}

test('a snapshot R2 lacks: its files, then its manifest, then live.json', async () => {
  const r2 = bucket({});
  assert.match(await publish(snapshot, r2), /^Published snapshot 20261221T110007Z live in R2 khepri-army/);
  assert.deepEqual(r2.puts.slice(0, -2).sort(), [...FILES].sort());
  assert.deepEqual(r2.puts.slice(-2), [MANIFEST, LIVE]);
});

test('a snapshot R2 holds with the same files: only live.json moves (a rollback)', async () => {
  // The same files, written in another key order.
  const reordered = {...manifest, files: Object.fromEntries(Object.entries(manifest.files).reverse())};
  const r2 = bucket({[MANIFEST]: JSON.stringify(reordered)});
  assert.match(await publish(snapshot, r2), /^Made snapshot 20261221T110007Z live/);
  assert.deepEqual(r2.puts, [LIVE]);
});

test('a snapshot R2 holds with other files is refused, and nothing is uploaded', async () => {
  const [first] = Object.keys(manifest.files);
  const other = (/** @type {object} */ change) =>
    JSON.stringify({...manifest, files: {...manifest.files, [first]: {...manifest.files[first], ...change}}});
  for (const changed of [other({sha256: '0'.repeat(64)}), other({bytes: 1})]) {
    const r2 = bucket({[MANIFEST]: changed});
    await assert.rejects(publish(snapshot, r2), /already holds a snapshot 20261221T110007Z with other files/);
    assert.deepEqual(r2.puts, []);
  }
});

test('a manifest in R2 that doesn\'t parse, `null` included, stops the publish', async () => {
  for (const bad of ['null', '{}', 'not json']) {
    const r2 = bucket({[MANIFEST]: bad});
    await assert.rejects(publish(snapshot, r2), /^Error: raw\/20261221T110007Z\/manifest\.json: /);
    assert.deepEqual(r2.puts, []);
  }
});

test('a failure to read R2\'s manifest stops the publish', async () => {
  const r2 = bucket({}, {getFails: new Error('Authentication error')});
  await assert.rejects(publish(snapshot, r2), /Authentication error/);
  assert.deepEqual(r2.puts, []);
});

test('a file that fails to upload: no manifest and no live.json', async () => {
  const r2 = bucket({}, {putFails: FILES[2]});
  await assert.rejects(publish(snapshot, r2), /failed/);
  assert.equal(r2.puts.includes(MANIFEST), false);
  assert.equal(r2.puts.includes(LIVE), false);
});

// wrangler 4.149.0 turns every 404 into "The specified key does not exist."
// on stderr. Anything else, whatever its message or command line holds, is
// a failure.
test('wrangler: only its "key does not exist" on stderr reads as absent', async () => {
  /** @param {object} fail */
  const failing = (fail) => wranglerBucket(async () => { throw Object.assign(new Error('Command failed: npx wrangler r2 object get khepri-army/raw/20261221T110007Z/manifest.json'), fail); }, '/x');
  assert.equal(await failing({stdout: '', stderr: '✘ [ERROR] The specified key does not exist.\n'}).get(MANIFEST), null);
  for (const fail of [
    {stdout: '', stderr: '✘ [ERROR] Authentication error [code: 10000]'},
    {stdout: 'The specified key does not exist.', stderr: ''},
    {stdout: '', stderr: 'NoSuchKey 10007'},
    {},
  ]) {
    await assert.rejects(failing(fail).get(MANIFEST), /Command failed/, JSON.stringify(fail));
  }
  /** @type {string[][]} */
  const ran = [];
  const ok = wranglerBucket(async (a) => (ran.push(a), {stdout: '{"a":1}', stderr: ''}), '/cache');
  assert.equal(await ok.get(LIVE), '{"a":1}');
  await ok.put(LIVE);
  assert.deepEqual(ran, [
    ['get', `khepri-army/${LIVE}`, '--pipe'],
    ['put', `khepri-army/${LIVE}`, '--file', `/cache/${LIVE}`, '--content-type', 'application/json'],
  ]);
});

/**
 * git as checkOnMain asks it: HEAD, origin's main, the tracked changes.
 * @param {string} head
 * @param {string} main
 * @param {string} [changed]
 */
const git = (head, main, changed = '') => async (/** @type {string[]} */ a) => ({
  stdout: {'rev-parse': `${head}\n`, 'ls-remote': `${main}\trefs/heads/main\n`, status: changed}[a[0]] ?? '',
  stderr: '',
});
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

test('--publish runs only on origin\'s main, unchanged, unless --force-branch', async () => {
  assert.equal(await checkOnMain(git(A, A), false), undefined);
  await assert.rejects(checkOnMain(git(A, B), false), /HEAD is aaaaaaa and origin's main bbbbbbb\. Run it from main/);
  await assert.rejects(checkOnMain(git(A, A, ' M vite.config.js\n'), false), /HEAD is aaaaaaa, with local changes, and origin's main aaaaaaa/);
  assert.equal(await checkOnMain(git(A, B), true), '--force-branch: publishing with the code of aaaaaaa, not origin\'s main (bbbbbbb)');
  assert.match(/** @type {string} */ (await checkOnMain(git(A, A, ' M x\n'), true)), /aaaaaaa and local changes/);
});
