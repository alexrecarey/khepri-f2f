// Run with: yarn test:js
// Where the build takes the army data from (source.mjs), and the folder
// store it copies R2's snapshot into (store.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {LIVE, factionPath, makeManifest, metadataPath, snapshotKey, wholeSnapshots} from '../../src/pipeline/snapshot.js';
import {deployMessage} from '../cloudflare/deploy.mjs';
import {r2Credentials, r2Store} from './r2.mjs';
import {armyData, openArmySource} from './source.mjs';
import {copyKeys, dirStore, eachAtOnce} from './store.mjs';

const KEY = {CLOUDFLARE_ACCOUNT_ID: 'acc', ARMY_R2_ACCESS_KEY_ID: 'id', ARMY_R2_SECRET_ACCESS_KEY: 'secret'};

// A folder of its own, removed when the test ends.
/** @param {import('node:test').TestContext} t */
async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'army-source-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

test('the build takes R2\'s live data when it has the key, and what ARMY_DATA says', () => {
  assert.deepEqual(armyData(KEY), {data: 'r2'});
  assert.deepEqual(armyData({...KEY, ARMY_DATA: 'fixture'}), {data: 'fixture'});
  assert.deepEqual(armyData({ARMY_DATA: 'fixture'}), {data: 'fixture'});
  assert.deepEqual(armyData({ARMY_DATA: '.cache/army'}), {data: '.cache/army'});
  assert.deepEqual(armyData({...KEY, ARMY_DATA: 'r2'}), {data: 'r2'});
});

// A build no one told where to read (Workers Builds, a forgotten variable)
// never ships the fixture as production's data.
test('without the key or ARMY_DATA, only the dev server and PR previews take the fixture (with a warning); a build stops', () => {
  /** @type {[Record<string, string>, {serve?: boolean}][]} */
  const fallbacks = [[{}, {serve: true}], [{PREVIEW: '1'}, {}]];
  for (const [env, how] of fallbacks) {
    const {data, warning} = armyData(env, how);
    assert.equal(data, 'fixture');
    assert.match(warning ?? '', /No R2 key in the environment: the app is built from the tests' fixture/);
  }
  assert.throws(() => armyData({}), /^Error: No army data for this build: ARMY_DATA is unset and the environment has no R2 key\. Production needs CLOUDFLARE_ACCOUNT_ID, .*ARMY_DATA=fixture builds from the tests' fixture/);
  assert.throws(() => armyData({PREVIEW: ''}, {serve: false}), /No army data for this build/);
});

// What yarn build:production asks for: never the fixture in its place.
test('ARMY_DATA=r2 without the key stops the build', () => {
  assert.throws(() => armyData({ARMY_DATA: 'r2'}), /ARMY_DATA=r2 needs CLOUDFLARE_ACCOUNT_ID, ARMY_R2_ACCESS_KEY_ID and ARMY_R2_SECRET_ACCESS_KEY/);
  assert.throws(() => armyData({ARMY_DATA: 'r2', CLOUDFLARE_ACCOUNT_ID: 'acc', ARMY_R2_ACCESS_KEY_ID: 'id'}), /needs/);
  assert.throws(() => armyData({ARMY_DATA: 'r2', PREVIEW: '1'}, {serve: true}), /needs/);
});

test('the fixture is army.json and names.es.json as committed, dated by army.json', async () => {
  const source = await openArmySource({ARMY_DATA: 'fixture'});
  const army = await readFile(new URL('../../src/army/army.json', import.meta.url), 'utf8');
  assert.equal(source.id, 'fixture');
  assert.equal(source.date, JSON.parse(army).generatedAt.slice(0, 10));
  assert.equal(source.warning, undefined);
  assert.deepEqual(source.builtFrom, {data: 'fixture'});
  const files = await source.files();
  assert.deepEqual(Object.keys(files), ['army.json', 'names.es.json']);
  assert.equal(files['army.json'], army);
});

test('copyKeys copies what the folder lacks or holds wrong, a whole file at a time, and leaves what it holds right', async (t) => {
  const dir = await tempDir(t);
  const to = dirStore(dir);
  await to.put('raw/a/x.json', 'from raw/a/x.json');
  await to.put('raw/a/w.json', 'cut sho');
  const asked = [];
  const from = {get: async (/** @type {string} */ key) => (asked.push(key), `from ${key}`)};
  // What the manifest would say: each key's text is `from <key>`.
  const check = async (/** @type {string} */ key, /** @type {string} */ text) => {
    if (text !== `from ${key}`) throw new Error(`${key}: not the file the manifest names`);
  };
  await copyKeys(from, to, ['raw/a/x.json', 'raw/a/w.json', 'raw/a/y.json', 'raw/b/z.json'], check);
  assert.deepEqual(asked.sort(), ['raw/a/w.json', 'raw/a/y.json', 'raw/b/z.json']);
  assert.equal(await to.get('raw/a/w.json'), 'from raw/a/w.json');
  assert.equal(await to.get('raw/b/z.json'), 'from raw/b/z.json');
  assert.deepEqual(await readdir(path.join(dir, 'raw', 'a')), ['w.json', 'x.json', 'y.json'], 'no .part file left');
  await assert.rejects(to.get('raw/c.json'), /raw\/c\.json is not in /);
  // A source that sends the wrong file: nothing is written for it.
  const wrong = {get: async () => 'tampered'};
  await assert.rejects(copyKeys(wrong, to, ['raw/d.json'], check), /raw\/d\.json: not the file the manifest names/);
  assert.equal(await to.has('raw/d.json'), false);
});

test('eachAtOnce, after a failure, starts nothing more and rejects once the runs under way have ended', async () => {
  /** @type {string[]} */
  const log = [];
  /** @type {() => void} */
  let release = () => {};
  const slow = new Promise((/** @type {(v?: unknown) => void} */ r) => { release = r; });
  const done = eachAtOnce([1, 2, 3, 4], 2, async (i) => {
    log.push(`start ${i}`);
    if (i === 1) { await slow; log.push('end 1'); return; }
    throw new Error(`run ${i} failed`);
  });
  setTimeout(release, 10);
  await assert.rejects(done, /^Error: run 2 failed$/);
  assert.deepEqual(log, ['start 1', 'start 2', 'end 1']);
});

// The cut of a real download the pipeline's tests use: three armies, so the
// checks that need the whole Army fail, as a broken release would. Its keys
// and texts, as a store holds them.
const raw = JSON.parse(await readFile(new URL('../../src/pipeline/fixtures/raw.json', import.meta.url), 'utf8'));
const ID = '20261221T111622Z';
/** @type {Map<string, string>} */
const files = new Map();
for (const lang of ['en', 'es']) {
  files.set(snapshotKey(ID, metadataPath(lang)), JSON.stringify(raw[lang].metadata));
  for (const f of [101, 104, 501]) files.set(snapshotKey(ID, factionPath(lang, f)), JSON.stringify(raw[lang].factions[f]));
}
const base = {fetchedAt: '2026-12-21T11:16:22.403Z', languages: ['en', 'es'], factions: [101, 104, 501]};
const manifest = `${JSON.stringify(await makeManifest(async (key) => /** @type {string} */ (files.get(key)), base))}\n`;
/** @type {Map<string, string>} */
const snapshot = new Map([...files, [snapshotKey(ID, 'manifest'), manifest], [LIVE, JSON.stringify({snapshot: ID})]]);
const DOESNT_BUILD = /^Error: Army snapshot 20261221T111622Z doesn't build:\n\d+ problem\(s\) the calculator can't take yet:\n {2}- .*is on no trooper any more/;

test('a snapshot folder is built by the build, and one that doesn\'t build stops it with the report', async (t) => {
  const dir = await tempDir(t);
  const store = dirStore(dir);
  for (const [key, text] of snapshot) await store.put(key, text);
  const source = await openArmySource({...KEY, ARMY_DATA: dir});
  assert.equal(source.id, ID);
  assert.equal(source.date, '2026-12-21');
  assert.match(source.label, /^snapshot 20261221T111622Z \(/);
  assert.deepEqual(source.builtFrom, {data: dir, snapshot: ID});
  await assert.rejects(source.files(), DOESNT_BUILD);
});

/**
 * R2 as r2Store reads it, over a fetch that answers from `bucket` (a key that
 * isn't there is a 404, as R2 answers it), and the folder it copies to.
 * @param {import('node:test').TestContext} t
 * @param {Map<string, string>} bucket
 */
async function fromR2(t, bucket, {down = false, build = /** @type {import('./source.mjs').SourceIO['build']} */ (undefined)} = {}) {
  const copy = await tempDir(t);
  /** @type {string[]} */
  const asked = [];
  const fetchFn = /** @type {typeof fetch} */ (async (url) => {
    const {pathname, searchParams} = new URL(String(url));
    // A list (ListObjectsV2), in one page: the folders under the prefix.
    if (searchParams.has('list-type')) {
      const prefix = searchParams.get('prefix') ?? '';
      asked.push(`list ${prefix}`);
      const folders = new Set([...bucket.keys()].filter((k) => k.startsWith(prefix) && k.indexOf('/', prefix.length) > 0)
        .map((k) => k.slice(0, k.indexOf('/', prefix.length) + 1)));
      return new Response(`<ListBucketResult><Prefix>${prefix}</Prefix><IsTruncated>false</IsTruncated>` +
        `${[...folders].map((f) => `<CommonPrefixes><Prefix>${f}</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`);
    }
    const key = pathname.replace(/^\/khepri-army\//, '');
    asked.push(key);
    if (down) throw new TypeError('fetch failed', {cause: new Error('getaddrinfo ENOTFOUND')});
    const text = bucket.get(key);
    return text == null ? new Response('<Error><Code>NoSuchKey</Code></Error>', {status: 404}) : new Response(text);
  });
  const r2 = (/** @type {Parameters<typeof r2Store>[0]} */ credentials) => r2Store(credentials, {fetch: fetchFn, wait: async () => {}});
  return {open: () => openArmySource(KEY, {r2, r2Copy: copy, build}), copy, asked, bucket: r2(/** @type {Parameters<typeof r2Store>[0]} */ (r2Credentials(KEY)))};
}

// A download that stopped: a folder with a file and no manifest.
const STOPPED = '20261222T052300Z';
const stoppedFile = snapshotKey(STOPPED, factionPath('en', 101));
/** @param {import('./store.mjs').Reader} store */
async function wholeIds(store) {
  const ids = [];
  for await (const {id} of wholeSnapshots({folders: store.folders, get: store.find})) ids.push(id);
  return ids;
}

test('a folder and R2 each list their folders, and find answers null for a key that isn\'t there: a folder without a manifest isn\'t a whole snapshot', async (t) => {
  const dir = await tempDir(t);
  const folder = dirStore(dir);
  assert.deepEqual(await folder.folders('raw/'), [], 'no raw/ yet: no folders');
  for (const [key, text] of [...snapshot, [stoppedFile, '{}']]) await folder.put(key, text);
  assert.deepEqual((await folder.folders('raw/')).sort(), [ID, STOPPED]);
  assert.equal(await folder.find(snapshotKey(STOPPED, 'manifest')), null);
  assert.equal(await folder.find(LIVE), snapshot.get(LIVE));
  assert.deepEqual(await wholeIds(folder), [ID]);

  const r2 = await fromR2(t, new Map([...snapshot, [stoppedFile, '{}']]));
  assert.deepEqual((await r2.bucket.folders('raw/')).sort(), [ID, STOPPED]);
  assert.equal(await r2.bucket.find(snapshotKey(STOPPED, 'manifest')), null);
  assert.deepEqual(await wholeIds(r2.bucket), [ID]);
});

test('a build from R2 copies the live snapshot to its own folder, checked, with its manifest and live.json, then builds it', async (t) => {
  const r2 = await fromR2(t, snapshot);
  const source = await r2.open();
  assert.equal(source.label, 'snapshot 20261221T111622Z (R2 khepri-army)');
  assert.equal(source.id, ID);
  assert.equal(source.date, '2026-12-21');
  await assert.rejects(source.files(), DOESNT_BUILD);
  const copy = dirStore(r2.copy);
  for (const [key, text] of snapshot) assert.equal(await copy.get(key), key === LIVE ? `${JSON.stringify({snapshot: ID})}\n` : text, key);
  // Once more: R2 is asked only for live.json and the manifest, once each
  // (the manifest copied is the one read to open it); every file is in the
  // folder already, and right.
  r2.asked.length = 0;
  await assert.rejects((await r2.open()).files(), DOESNT_BUILD);
  assert.deepEqual(r2.asked, [LIVE, snapshotKey(ID, 'manifest')]);
});

// The cut above never builds, so the files a build returns are checked with
// a build that passes: it reads the copy, not R2.
test('a build from R2 that passes returns the files the build made, from the copy', async (t) => {
  const EN = snapshotKey(ID, metadataPath('en'));
  /** @type {string[]} */
  const built = [];
  const r2 = await fromR2(t, snapshot, {
    build: async (get, {id}) => {
      built.push(id);
      const army = await get(EN);
      return /** @type {import('../../src/pipeline/buildArmy.js').BuiltArmy} */ (
        /** @type {unknown} */ ({files: {'army.json': army, 'names.es.json': '{}'}, problems: [], failed: [], languages: {}, unresolved: [], log: []}));
    },
  });
  const source = await r2.open();
  const files = await source.files();
  assert.deepEqual(files, {'army.json': snapshot.get(EN), 'names.es.json': '{}'});
  // What the build records (vite.config.js), and production deploys it.
  assert.deepEqual(source.builtFrom, {data: 'r2', snapshot: ID});
  assert.equal(deployMessage('3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6', JSON.stringify(source.builtFrom)), '3c8e386 army 20261221T111622Z');
  assert.deepEqual(built, [ID]);
  // R2 was asked for each file once, to copy it; the build read the copy.
  assert.equal(r2.asked.filter((k) => k === EN).length, 1);
  assert.equal(await dirStore(r2.copy).get(LIVE), `${JSON.stringify({snapshot: ID})}\n`);
});

test('a file in R2 that isn\'t the one its manifest names stops the build, and isn\'t copied', async (t) => {
  const key = snapshotKey(ID, factionPath('es', 104));
  const r2 = await fromR2(t, new Map([...snapshot, [key, '{"version": "edited", "units": []}']]));
  await assert.rejects((await r2.open()).files(), /^Error: raw\/20261221T111622Z\/units\/es\/104\.json: not the file the manifest names/);
  assert.equal(await dirStore(r2.copy).has(key), false);
  assert.equal(await dirStore(r2.copy).has(LIVE), false, 'no live.json for a snapshot not copied whole');
});

test('a file missing from R2 stops the build with its key', async (t) => {
  const key = snapshotKey(ID, factionPath('es', 501));
  const r2 = await fromR2(t, new Map([...snapshot].filter(([k]) => k !== key)));
  await assert.rejects((await r2.open()).files(), /^Error: raw\/20261221T111622Z\/units\/es\/501\.json is not in R2 khepri-army$/);
  const noManifest = await fromR2(t, new Map([...snapshot].filter(([k]) => k !== snapshotKey(ID, 'manifest'))));
  await assert.rejects(noManifest.open(), /^Error: raw\/20261221T111622Z\/manifest\.json is not in R2 khepri-army$/);
});

test('R2 out of reach stops the build, and says how to build without it', async (t) => {
  const r2 = await fromR2(t, snapshot, {down: true});
  await assert.rejects(r2.open(), /^R2Unreachable: R2 khepri-army unreachable for live\.json after 4 tries .*\nTo build without R2: ARMY_DATA=\.cache\/army-r2/);
});
