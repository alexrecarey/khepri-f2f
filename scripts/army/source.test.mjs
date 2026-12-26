// Run with: yarn test:js
// Where the build takes the army data from (source.mjs), and the folder
// store it copies R2's snapshot into (store.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {LIVE, factionPath, makeManifest, metadataPath, snapshotKey, snapshotTime, wholeSnapshots} from '../../src/pipeline/snapshot.js';
import {deployMessage} from '../cloudflare/deploy.mjs';
import {r2Credentials, r2Store} from './r2.mjs';
import {VERSION_CAP, armyData, openArmySource} from './source.mjs';
import {copyKeys, dirStore, eachAtOnce} from './store.mjs';
import {TEST_COPY_ID, testCopyFiles} from './testCopy.mjs';
import {buildVersions, versionFiles} from './versions.mjs';
import {army as testArmy} from '../../src/army/testArmy.mjs';
import {splitNames} from '../../src/army/localize.js';
import {searchIndex} from '../../src/search/indexes.js';

// The live version as buildVersions has it built, which names it: the
// fixture's army stands in (its build is what vite.config.js armyData does).
const builtLive = async () => ({army: testArmy});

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
  assert.equal(source.cap, 1, 'one version');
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
 * What R2 does instead of answering from the bucket, for what is asked (a
 * key, or `list <prefix>`): nothing (null), be out of reach ('down'), or
 * answer this.
 * @typedef {(asked: string) => null | 'down' | Response} Trouble
 */
/**
 * R2 as r2Store reads it, over a fetch that answers from `bucket` (a key that
 * isn't there is a 404, as R2 answers it), and the folder it copies to.
 * `trouble` can be changed once it is open (setTrouble).
 * @param {import('node:test').TestContext} t
 * @param {Map<string, string>} bucket
 * @param {{trouble?: Trouble, build?: import('./source.mjs').SourceIO['build']}} [how]
 */
async function fromR2(t, bucket, {trouble = () => null, build} = {}) {
  const copy = await tempDir(t);
  /** @type {string[]} */
  const asked = [];
  let now = trouble;
  const fetchFn = /** @type {typeof fetch} */ (async (url) => {
    const {pathname, searchParams} = new URL(String(url));
    const list = searchParams.has('list-type');
    const prefix = searchParams.get('prefix') ?? '';
    const key = pathname.replace(/^\/khepri-army\/?/, '');
    const what = list ? `list ${prefix}` : key;
    asked.push(what);
    const instead = now(what);
    if (instead === 'down') throw new TypeError('fetch failed', {cause: new Error('getaddrinfo ENOTFOUND')});
    if (instead) return instead;
    // A list (ListObjectsV2), in one page: the folders under the prefix.
    if (list) {
      const folders = new Set([...bucket.keys()].filter((k) => k.startsWith(prefix) && k.indexOf('/', prefix.length) > 0)
        .map((k) => k.slice(0, k.indexOf('/', prefix.length) + 1)));
      return new Response(`<ListBucketResult><Prefix>${prefix}</Prefix><IsTruncated>false</IsTruncated>` +
        `${[...folders].map((f) => `<CommonPrefixes><Prefix>${f}</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`);
    }
    const text = bucket.get(key);
    return text == null ? new Response('<Error><Code>NoSuchKey</Code></Error>', {status: 404}) : new Response(text);
  });
  const r2 = (/** @type {Parameters<typeof r2Store>[0]} */ credentials) => r2Store(credentials, {fetch: fetchFn, wait: async () => {}});
  return {
    open: (/** @type {Record<string, string>} */ env = {}) => openArmySource({...KEY, ...env}, {r2, r2Copy: copy, build}),
    copy, asked, bucket: r2(/** @type {Parameters<typeof r2Store>[0]} */ (r2Credentials(KEY))),
    setTrouble: (/** @type {Trouble} */ trouble) => { now = trouble; },
  };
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
  // What the build records (vite.config.js, through buildVersions: R2 holds
  // no older snapshot), and production deploys it.
  assert.deepEqual(source.builtFrom, {data: 'r2', snapshot: ID});
  const {builtFrom} = await buildVersions(source, {live: builtLive, build: async () => { throw new Error('no older one'); }});
  assert.deepEqual(builtFrom, {data: 'r2', snapshot: ID, older: [], dropped: [], testCopy: false});
  assert.equal(deployMessage('3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6', JSON.stringify(builtFrom)), '3c8e386 army 20261221T111622Z');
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
  const r2 = await fromR2(t, snapshot, {trouble: () => 'down'});
  await assert.rejects(r2.open(), /^R2Unreachable: R2 khepri-army unreachable for live\.json after 4 tries .*\nTo build without R2: ARMY_DATA=\.cache\/army-r2/);
});

// ---- The older versions a build ships beside the live one ----

/**
 * The cut's snapshot again under another id, with one army's file edited
 * (by `tag`: two copies with the same tag hold the same files) and its
 * manifest made again: another version of the data, as a release that
 * changed one army is. With a null tag, the live snapshot's files as they
 * are.
 * @param {string} id
 * @param {string | null} [tag]
 */
async function copyOf(id, tag = id) {
  const edited = snapshotKey(id, factionPath('es', 104));
  /** @type {Map<string, string>} */
  const texts = new Map([...files].map(([key, text]) => [key.replace(`raw/${ID}/`, `raw/${id}/`), text]));
  if (tag !== null) {
    const army = JSON.parse(/** @type {string} */ (texts.get(edited)));
    texts.set(edited, JSON.stringify({...army, version: `${army.version} ${tag}`}));
  }
  const made = await makeManifest(async (key) => /** @type {string} */ (texts.get(key)), {...base, fetchedAt: snapshotTime(id)});
  return new Map([...texts, [snapshotKey(id, 'manifest'), `${JSON.stringify(made)}\n`]]);
}
/**
 * @param {import('./source.mjs').OpenSource} source
 * @param {(id: string, error: Error) => void} [onBroken]
 */
async function olderOf(source, onBroken = (id, error) => { throw new Error(`${id} reported broken: ${error.message}`); }) {
  const versions = [];
  for await (const version of source.older(onBroken)) versions.push(version);
  return versions;
}
/** @param {import('node:test').TestContext} t @param {Map<string, string>[]} maps */
async function folderOf(t, ...maps) {
  const dir = await tempDir(t);
  const store = dirStore(dir);
  for (const map of maps) for (const [key, text] of map) await store.put(key, text);
  return dir;
}
const [NEWER, OLDER, FAILING, TWIN, SAME_AS_LIVE, OLDEST] =
  ['20261224T090000Z', '20261214T090000Z', '20261213T090000Z', '20261212T090000Z', '20261210T090000Z', '20261207T090000Z'];
/** @param {string} id */
const editedVersion = async (id) => JSON.parse(/** @type {string} */ ((await copyOf(id)).get(snapshotKey(id, factionPath('es', 104))))).version;

test('a build opens the older snapshots too: the whole ones before live, newest first, each dated by its fetch, none newer than live', async (t) => {
  const dir = await folderOf(t, snapshot, await copyOf(NEWER), await copyOf(OLDER), await copyOf(OLDEST), new Map([[stoppedFile, '{}']]));
  const source = await openArmySource({ARMY_DATA: dir});
  assert.equal(source.id, ID, 'live.json still names the live one');
  assert.deepEqual((await olderOf(source)).map(({id, date}) => [id, date]), [[OLDER, '2026-12-14'], [OLDEST, '2026-12-07']]);
  // The seed and one edited copy of it: both.
  const two = await openArmySource({ARMY_DATA: await folderOf(t, snapshot, await copyOf(OLDER))});
  assert.deepEqual((await olderOf(two)).map(({id}) => id), [OLDER]);
  // One alone: nothing older.
  assert.deepEqual(await olderOf(await openArmySource({ARMY_DATA: await folderOf(t, snapshot)})), []);
});

// Thirteen older snapshots, each with files of its own: their manifests
// alone, as the list reads no other file.
const MANY = Array.from({length: 13}, (_, i) => `202612${String(i + 1).padStart(2, '0')}T090000Z`);
const manifests = new Map(MANY.map((id) => {
  const {files: held, ...rest} = JSON.parse(manifest);
  const own = {...held, [factionPath('en', 101)]: {sha256: createHash('sha256').update(id).digest('hex'), bytes: 1}};
  return [snapshotKey(id, 'manifest'), JSON.stringify({...rest, fetchedAt: snapshotTime(id), files: own})];
}));

// The versions a build ships from `source` (buildVersions), each older one
// built by `build`: by default, one that builds without reading a file.
/**
 * @param {import('./source.mjs').OpenSource} source
 * @param {(version: import('./source.mjs').OpenVersion) => Promise<unknown>} [build]
 */
const shipped = (source, build = async () => {}) => buildVersions(source, {
  live: builtLive,
  build: async (version) => {
    await build(version);
    return {files: {core: `/army/${version.id}/core.json`, names: {}, search: {}}, assets: [], release: {time: '09:00', version: '7.0.0'}};
  },
});
const ids = async (/** @type {ReturnType<typeof shipped>} */ built) => (await built).versions.map(({id}) => id);
// Each older one built from its files, as the build does.
const copied = (/** @type {import('./source.mjs').OpenVersion} */ version) => version.files();

test('a build ships 12 versions at most, live included; a preview (PREVIEW=1) live and the one before it, then the test copy past the cap; the dev server no older one', async (t) => {
  assert.deepEqual(VERSION_CAP, {build: 12, preview: 2, serve: 1});
  const dir = await folderOf(t, snapshot, manifests);
  const newestFirst = [...MANY].reverse();
  const build = await openArmySource({ARMY_DATA: dir});
  assert.equal(build.cap, 12);
  assert.deepEqual(await ids(shipped(build)), [ID, ...newestFirst.slice(0, 11)]);
  // The source lists them all; the build stops at the cap.
  assert.deepEqual((await olderOf(build)).map(({id}) => id), newestFirst);
  assert.deepEqual(await ids(shipped(await openArmySource({ARMY_DATA: dir, PREVIEW: '1'}))), [ID, newestFirst[0], TEST_COPY_ID]);
  assert.deepEqual(await ids(shipped(await openArmySource({ARMY_DATA: dir}, {serve: true}))), [ID, TEST_COPY_ID]);
  // From R2, the same: a preview with the key builds live and one more, and
  // reads the list and that one's manifest only: not live's again (read to
  // open it), nor any after.
  const r2 = await fromR2(t, new Map([...snapshot, ...manifests]));
  const preview = await r2.open({PREVIEW: '1'});
  assert.equal(preview.cap, 2);
  r2.asked.length = 0;
  assert.deepEqual(await ids(shipped(preview)), [ID, newestFirst[0], TEST_COPY_ID]);
  assert.deepEqual(r2.asked, ['list raw/', snapshotKey(newestFirst[0], 'manifest')]);
});

test('a folder under raw/ that isn\'t named as a snapshot is no version and isn\'t read: not one R2\'s key can\'t sign, nor one with a manifest', async (t) => {
  // A copy made by hand of OLDER's folder, named so that it sorts before
  // it, with a space (which signV4 won't sign), and a folder of notes.
  const stray = '20261215T090000Z copy';
  const strayFiles = new Map([...await copyOf(OLDER)].map(([key, text]) => [key.replace(`raw/${OLDER}/`, `raw/${stray}/`), text]));
  const notes = new Map([['raw/2026-notes/manifest.json', '{}']]);
  const r2 = await fromR2(t, new Map([...snapshot, ...await copyOf(OLDER), ...strayFiles, ...notes]));
  assert.deepEqual((await olderOf(await r2.open())).map(({id}) => id), [OLDER]);
  assert.deepEqual(r2.asked.filter((key) => key.includes(' copy') || key.includes('notes')), []);
  // A folder, the same.
  const dir = await folderOf(t, snapshot, await copyOf(OLDER), strayFiles, notes);
  assert.deepEqual((await olderOf(await openArmySource({ARMY_DATA: dir}))).map(({id}) => id), [OLDER]);
});

test('a list of the snapshots without the live one\'s folder stops the build: it lists less than R2 holds', async (t) => {
  const r2 = await fromR2(t, new Map([...snapshot, ...await copyOf(OLDER)]));
  const source = await r2.open();
  r2.setTrouble((asked) => (asked === 'list raw/' ? new Response('<ListBucketResult><Prefix>raw/</Prefix><IsTruncated>false</IsTruncated></ListBucketResult>') : null));
  await assert.rejects(ids(shipped(source)), /^Error: R2 khepri-army lists no raw\/20261221T111622Z\/, the live snapshot's folder: its list of snapshots can't be right$/);
});

test('R2 out of reach or refusing while an older version is listed, read or copied stops the build (and says how to build without it); a file missing or wrong leaves that version out', async (t) => {
  const bucket = new Map([...snapshot, ...await copyOf(OLDER)]);
  const file = snapshotKey(OLDER, factionPath('es', 101));
  /** @type {[string, string][]} what R2 can't be reached for, as it is asked and as the error names it */
  const cuts = [['list raw/', 'the folders under raw/'], [snapshotKey(OLDER, 'manifest'), snapshotKey(OLDER, 'manifest')], [file, file]];
  for (const [cut, named] of cuts) {
    const r2 = await fromR2(t, bucket, {build: passing});
    const source = await r2.open();
    r2.setTrouble((asked) => (asked === cut ? 'down' : null));
    await assert.rejects(ids(shipped(source, copied)), (e) => {
      assert.equal(/** @type {Error} */ (e).name, 'R2Unreachable');
      assert.equal(/** @type {Error} */ (e).message.split('\n')[0].replace(/ after .*/, ''), `R2 khepri-army unreachable for ${named}`);
      assert.match(/** @type {Error} */ (e).message, /\nTo build without R2: ARMY_DATA=\.cache\/army-r2/);
      return true;
    }, cut);
  }
  const refusing = await fromR2(t, bucket, {build: passing});
  const source = await refusing.open();
  refusing.setTrouble((asked) => (asked === file ? new Response('<Error><Code>AccessDenied</Code></Error>', {status: 403, statusText: 'Forbidden'}) : null));
  await assert.rejects(ids(shipped(source, copied)), /^R2Failed: R2 khepri-army answered 403 Forbidden for raw\/20261214T090000Z\/units\/es\/101\.json: AccessDenied$/);
  // The snapshot's own faults: the build goes on without it.
  const gone = await fromR2(t, new Map([...bucket].filter(([key]) => key !== file)), {build: passing});
  assert.deepEqual((await shipped(await gone.open(), copied)).builtFrom.dropped, [{id: OLDER, error: `${file} is not in R2 khepri-army`}]);
  const wrong = await fromR2(t, new Map([...bucket, [file, '{"version": "edited", "units": []}']]), {build: passing});
  const [left] = (await shipped(await wrong.open(), copied)).builtFrom.dropped;
  assert.equal(left.id, OLDER);
  assert.match(left.error, /^raw\/20261214T090000Z\/units\/es\/101\.json: not the file the manifest names/);
});

test('a snapshot whose manifest can\'t be read is reported, with what is wrong, and skipped: the list goes on', async (t) => {
  const dir = await folderOf(t, snapshot, await copyOf(OLDER), await copyOf(OLDEST), new Map([[snapshotKey(OLDER, 'manifest'), '{}']]));
  /** @type {[string, string][]} */
  const broken = [];
  const versions = await olderOf(await openArmySource({ARMY_DATA: dir}), (id, error) => broken.push([id, error.message]));
  assert.deepEqual(versions.map(({id}) => id), [OLDEST]);
  assert.equal(broken.length, 1);
  assert.equal(broken[0][0], OLDER);
  assert.match(broken[0][1], /^raw\/20261214T090000Z\/manifest\.json: fetchedAt: /);
});

test('a run of manifests that can\'t be read doesn\'t keep an older whole snapshot out: they cost no build', async (t) => {
  // The review of PR #151's case: a preview, six folders between live and
  // OLDER whose manifest is {}.
  const broken = ['20261220T090000Z', '20261219T090000Z', '20261218T090000Z', '20261217T090000Z', '20261216T090000Z', '20261215T090000Z'];
  const dir = await folderOf(t, snapshot, new Map(broken.map((id) => [snapshotKey(id, 'manifest'), '{}'])), await copyOf(OLDER));
  const {versions, builtFrom} = await shipped(await openArmySource({ARMY_DATA: dir, PREVIEW: '1'}));
  // Then a preview's test copy, past the cap.
  assert.deepEqual(versions.map(({id}) => id), [ID, OLDER, TEST_COPY_ID]);
  assert.deepEqual(builtFrom.dropped?.map(({id}) => id), broken);
});

// A build that passes, for the cut that doesn't: army.json is the tests'
// fixture, with the edited army's version as its own, so each snapshot
// builds data of its own; one snapshot (FAILING) has a problem.
const fixtureArmy = await readFile(new URL('../../src/army/army.json', import.meta.url), 'utf8');
const namesEsText = await readFile(new URL('../../src/army/names.es.json', import.meta.url), 'utf8');
/** @type {NonNullable<import('./source.mjs').SourceIO['build']>} */
const passing = async (get, {id}) => {
  const {version} = JSON.parse(await get(snapshotKey(id, factionPath('es', 104))));
  return /** @type {import('../../src/pipeline/buildArmy.js').BuiltArmy} */ (/** @type {unknown} */ ({
    files: id === FAILING ? null : {'army.json': JSON.stringify({...JSON.parse(fixtureArmy), version}), 'names.es.json': namesEsText},
    problems: id === FAILING ? ['a skill the rules don\'t know yet'] : [], failed: [], languages: {}, unresolved: [], log: [],
  }));
};

test('a build from R2 copies each older version to its folder too, checked, without moving live.json, and builds it from there', async (t) => {
  const r2 = await fromR2(t, new Map([...snapshot, ...await copyOf(OLDER)]), {build: passing});
  const source = await r2.open();
  await source.files();
  const [version] = await olderOf(source);
  r2.asked.length = 0;
  const built = await version.files();
  assert.equal(JSON.parse(built['army.json']).version, await editedVersion(OLDER));
  const copy = dirStore(r2.copy);
  for (const [key, text] of await copyOf(OLDER)) assert.equal(await copy.get(key), text, key);
  assert.equal(await copy.get(LIVE), `${JSON.stringify({snapshot: ID})}\n`, 'live.json names the live one');
  assert.ok(r2.asked.length > 0 && r2.asked.every((key) => key.startsWith(`raw/${OLDER}/`)), 'only its own files read from R2');
  // Offline, the copy holds the same versions.
  assert.deepEqual((await olderOf(await openArmySource({ARMY_DATA: r2.copy}))).map(({id}) => id), [OLDER]);
});

// What vite.config.js does with them (scripts/army/versions.mjs), and what
// the build records for the deploy.
test('an older snapshot that doesn\'t build, or whose manifest can\'t be read, is left out and recorded; one that builds is a version with its files', async (t) => {
  const dir = await folderOf(t, snapshot, await copyOf(OLDER), await copyOf(FAILING), await copyOf(OLDEST),
    new Map([[snapshotKey(OLDEST, 'manifest'), '{"fetchedAt": 1}']]));
  const source = await openArmySource({ARMY_DATA: dir}, {build: passing});
  const {versions, assets, builtFrom} = await buildVersions(source, {
    live: builtLive,
    build: async (version) => {
      const built = await version.files();
      const army = JSON.parse(built['army.json']);
      return versionFiles(version.id, {army, names: {es: JSON.parse(built['names.es.json'])}, split: splitNames(army), searchIndex});
    },
  });
  assert.deepEqual(versions.map(({id, date, files}) => [id, date, Boolean(files)]), [[ID, '2026-12-21', false], [OLDER, '2026-12-14', true]]);
  assert.equal(JSON.parse(/** @type {string} */ (assets.find(({fileName}) => fileName.startsWith(`army/${OLDER}/core.`))?.text)).version, await editedVersion(OLDER));
  assert.deepEqual(builtFrom.older, [OLDER]);
  assert.deepEqual(builtFrom.dropped?.map(({id}) => id), [FAILING, OLDEST]);
  assert.match(builtFrom.dropped?.[0].error ?? '', /^Army snapshot 20261213T090000Z doesn't build:\n1 problem\(s\) the calculator can't take yet:\n {2}- a skill the rules don't know yet/);
  assert.match(builtFrom.dropped?.[1].error ?? '', /^raw\/20261207T090000Z\/manifest\.json: fetchedAt: /);
  assert.equal(deployMessage('3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6', JSON.stringify(builtFrom), {preview: true}), `3c8e386 army ${ID} +1 older, 2 dropped`);
});

test('a snapshot with the same files as a version already built is that version again, not one more', async (t) => {
  // TWIN holds OLDER's files; SAME_AS_LIVE the live one's, unedited.
  const dir = await folderOf(t, snapshot, await copyOf(OLDER), await copyOf(TWIN, OLDER), await copyOf(SAME_AS_LIVE, null), await copyOf(OLDEST));
  assert.deepEqual(await ids(shipped(await openArmySource({ARMY_DATA: dir}, {build: passing}), copied)), [ID, OLDER, OLDEST]);
});

test('a snapshot that doesn\'t build hides no twin: an older one with the same files, whole, is built in its turn', async (t) => {
  // OLDER with a file missing from R2; TWIN holds OLDER's files, all of them.
  const file = snapshotKey(OLDER, factionPath('es', 101));
  const bucket = new Map([...snapshot, ...await copyOf(OLDER), ...await copyOf(TWIN, OLDER)].filter(([key]) => key !== file));
  const r2 = await fromR2(t, bucket, {build: passing});
  const {versions, builtFrom} = await shipped(await r2.open(), copied);
  assert.deepEqual(versions.map(({id}) => id), [ID, TWIN]);
  assert.deepEqual(builtFrom.dropped, [{id: OLDER, error: `${file} is not in R2 khepri-army`}]);
});

// Production never lists the test copy (testCopy.mjs), whatever its
// environment holds: a build has it only when it is a preview's (PREVIEW=1),
// and the dev server always.
test('only a preview (PREVIEW=1) and the dev server have the test copy: no other build, from the fixture, a folder or R2, with the key or without', async (t) => {
  const dir = await folderOf(t, snapshot);
  const r2 = await fromR2(t, snapshot);
  /** @type {[string, Promise<import('./source.mjs').OpenSource>][]} */
  const builds = [
    ['the fixture', openArmySource({ARMY_DATA: 'fixture'})],
    ['the fixture, with the key', openArmySource({...KEY, ARMY_DATA: 'fixture'})],
    ['a folder', openArmySource({ARMY_DATA: dir})],
    ['R2, by its key', r2.open()],
    ['R2, as build:production asks', r2.open({ARMY_DATA: 'r2'})],
    ['PREVIEW other than 1', openArmySource({ARMY_DATA: 'fixture', PREVIEW: 'true'})],
  ];
  for (const [what, source] of builds) assert.equal((await source).testCopy, null, what);
  /** @type {[string, Promise<import('./source.mjs').OpenSource>][]} */
  const previews = [
    ['a preview without the key (the fixture)', openArmySource({PREVIEW: '1'})],
    ['a preview of a folder', openArmySource({ARMY_DATA: dir, PREVIEW: '1'})],
    ['a preview from R2', r2.open({PREVIEW: '1'})],
    ['the dev server without the key (the fixture)', openArmySource({}, {serve: true})],
    ['the dev server on a folder', openArmySource({ARMY_DATA: dir}, {serve: true})],
  ];
  for (const [what, opened] of previews) {
    const {date, testCopy} = await opened;
    assert.deepEqual([testCopy?.id, testCopy?.date], [TEST_COPY_ID, date], what);
  }
});

// What Workers Builds runs (docs/workers-builds.md): build:production
// empties PREVIEW, so a PREVIEW=1 left in production's build environment
// makes no build that its deploy then refuses (deploy.mjs).
test('build:production has no test copy whatever PREVIEW its environment holds; build:preview has it', async (t) => {
  const {scripts} = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  // The variables a script sets before its command, as the shell sets them.
  const setBy = (/** @type {string} */ name) => Object.fromEntries(
    scripts[name].split(' ').map((word) => /^(\w+)=(.*)$/.exec(word)).filter(Boolean).map((m) => [m[1], m[2]]));
  assert.equal(setBy('build:production').ARMY_DATA, 'r2');
  const r2 = await fromR2(t, snapshot);
  assert.equal((await r2.open({PREVIEW: '1', ...setBy('build:production')})).testCopy, null);
  assert.equal((await r2.open(setBy('build:preview'))).testCopy?.id, TEST_COPY_ID);
});

// The dev server builds again on the next request, a build on the next
// module that asks (vite.config.js).
test('a live build that fails isn\'t kept: the next to ask builds it again, the test copy too', async (t) => {
  let fails = 1;
  /** @type {string[]} */
  const built = [];
  const source = await openArmySource({ARMY_DATA: await folderOf(t, snapshot)}, {serve: true, build: async (get, snapshot) => {
    built.push(snapshot.id);
    if (fails-- > 0) throw new Error('out of memory');
    return passing(get, snapshot);
  }});
  const copy = /** @type {import('./source.mjs').OpenVersion} */ (source.testCopy);
  await assert.rejects(copy.files(), /out of memory/);
  assert.equal(JSON.parse((await copy.files())['army.json']).units.find((/** @type {{id: number}} */ u) => u.id === 1).byFaction[101].groups[0].profiles[0].bs, 15);
  assert.ok((await source.files())['army.json']);
  assert.deepEqual(built, [ID, ID]);
});

test('the test copy is made from the live one\'s files as the build built them: the snapshot is built once, for both', async (t) => {
  /** @type {string[]} */
  const built = [];
  const source = await openArmySource({ARMY_DATA: await folderOf(t, snapshot), PREVIEW: '1'}, {
    build: async (get, snapshot) => { built.push(snapshot.id); return passing(get, snapshot); },
  });
  const copy = await /** @type {import('./source.mjs').OpenVersion} */ (source.testCopy).files();
  const files = await source.files();
  assert.deepEqual(built, [ID]);
  assert.deepEqual(copy, testCopyFiles(files));
});
