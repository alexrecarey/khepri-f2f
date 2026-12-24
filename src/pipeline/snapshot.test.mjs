// Run with: yarn test:js
// Snapshots (snapshot.js) over a store in memory holding the cut of a real
// download buildArmy.test.mjs uses (fixtures/raw.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildArmy} from './buildArmy.js';
import {LIVE, buildSnapshot, checkFile, factionPath, fileDigest, liveSnapshot, makeManifest, metadataPath, openSnapshot, snapshotId, snapshotKey, snapshotLanguage, snapshotPaths, snapshotTime} from './snapshot.js';

/** @type {Record<string, import('./raw.js').RawLanguage>} */
const raw = JSON.parse(readFileSync(new URL('fixtures/raw.json', import.meta.url), 'utf8'));
const fetchedAt = '2026-12-21T11:16:22.403Z';
const ID = '20261221T111622Z';
const base = {fetchedAt, languages: ['en', 'es'], factions: [101, 104, 501]};
/** @type {[string, string][]} */
const files = base.languages.flatMap((lang) => [
  [snapshotKey(ID, metadataPath(lang)), JSON.stringify(raw[lang].metadata)],
  ...base.factions.map((f) => /** @type {[string, string]} */ ([snapshotKey(ID, factionPath(lang, f)), JSON.stringify(raw[lang].factions[f])])),
]);
const manifest = await makeManifest(async (key) => /** @type {string} */ (new Map(files).get(key)), base);

// The fixture as a store holds it, with `patch` on top (a key -> text, or
// null for a key that isn't there).
/** @param {Record<string, string | null>} [patch] */
function store(patch = {}) {
  /** @type {Map<string, string | null>} */
  const keys = new Map(/** @type {[string, string | null][]} */ ([
    [LIVE, JSON.stringify({snapshot: ID})],
    [snapshotKey(ID, 'manifest'), JSON.stringify(manifest)],
    ...files,
    ...Object.entries(patch),
  ]));
  const read = [];
  /** @type {import('./snapshot.js').Get} */
  const get = async (key) => {
    read.push(key);
    const text = keys.get(key);
    if (text == null) throw new Error(`${key} is not in the store`);
    return text;
  };
  return {get, read};
}

test('a snapshot id is its fetch time to the second, in UTC', () => {
  assert.equal(snapshotId(fetchedAt), ID);
  assert.equal(snapshotId('2026-12-21T12:16:22+01:00'), ID);
});

test('snapshotTime is snapshotId\'s inverse: an id, its time to the second, and back', () => {
  assert.equal(snapshotTime(ID), '2026-12-21T11:16:22.000Z');
  for (const id of [ID, '20260101T000000Z', '20261231T235959Z', '20280229T120000Z']) assert.equal(snapshotId(snapshotTime(id)), id);
});

test('a snapshot keeps each file under its API path: every language\'s metadata, then each army', () => {
  assert.deepEqual(snapshotPaths(manifest), [
    'infinity/en/metadata', 'units/en/101', 'units/en/104', 'units/en/501',
    'infinity/es/metadata', 'units/es/101', 'units/es/104', 'units/es/501',
  ]);
  assert.equal(snapshotKey(ID, 'units/es/104'), 'raw/20261221T111622Z/units/es/104.json');
});

test('live.json names the snapshot, read with its manifest', async () => {
  const {get, read} = store();
  assert.deepEqual(await liveSnapshot(get), {id: ID, manifest});
  assert.deepEqual(read, [LIVE, snapshotKey(ID, 'manifest')]);
});

test('a live.json or a manifest it can\'t read stops with the key and what is wrong', async () => {
  /** @type {[Record<string, string | null>, RegExp][]} */
  const cases = [
    [{[LIVE]: '{"snapshot": "../../etc"}'}, /^Error: live\.json: snapshot: Invalid format/],
    [{[LIVE]: 'not json'}, /^Error: live\.json: not JSON/],
    [{[LIVE]: null}, /live\.json is not in the store/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, fetchedAt: 'yesterday'})}, /manifest\.json: fetchedAt: Invalid timestamp/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, languages: ['es', 'en']})}, /English comes first/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, factions: []})}, /manifest\.json: factions: Invalid length/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, factions: [101, 104, 100000]})}, /manifest\.json: factions\.2: Invalid value/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, factions: [0, 104, 501]})}, /manifest\.json: factions\.0: Invalid value/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, fetchedAt: '2026-12-21T11:16:23.000Z'})}, /^Error: raw\/20261221T111622Z\/manifest\.json: fetched at 2026-12-21T11:16:23\.000Z, which is snapshot 20261221T111623Z, not 20261221T111622Z/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({fetchedAt, languages: base.languages, factions: base.factions})}, /manifest\.json: files: Invalid key/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, factions: [101, 104]})}, /manifest\.json: files: units\/en\/501 not in its languages and factions, units\/es\/501 not in/],
    [{[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, factions: [101, 104, 501, 502]})}, /manifest\.json: files: units\/en\/502 missing, units\/es\/502 missing$/],
  ];
  for (const [patch, error] of cases) await assert.rejects(liveSnapshot(store(patch).get), error, JSON.stringify(patch));
});

test('the manifest records each file\'s SHA-256 and size, and may carry a note', async () => {
  // UTF-8: 'ñ' is 2 bytes.
  assert.deepEqual(await fileDigest('ñ'), {sha256: '024bb90888ca89a15a19e9bdd8c712bfb070465fce1ef25e43c170ea44fc5e5f', bytes: 2});
  assert.equal((await fileDigest('')).sha256, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.deepEqual(Object.keys(manifest.files), snapshotPaths(manifest));
  const noted = store({[snapshotKey(ID, 'manifest')]: JSON.stringify({...manifest, note: 'stamped by hand'})});
  assert.equal((await liveSnapshot(noted.get)).manifest.note, 'stamped by hand');
});

test('a file that isn\'t the one the manifest names stops the build with its key', async () => {
  const path = factionPath('en', 104);
  const edited = JSON.stringify({...raw.en.factions[104], version: '9.9'});
  const changed = store({[snapshotKey(ID, path)]: edited});
  await assert.rejects(snapshotLanguage(changed.get, {id: ID, manifest}, 'en'),
    /^Error: raw\/20261221T111622Z\/units\/en\/104\.json: not the file the manifest names \(\d+ bytes, sha256 [0-9a-f]{64}; the manifest has \d+ bytes/);
  await assert.rejects(checkFile({id: ID, manifest}, 'units/en/999', '{}'), /units\/en\/999\.json: not in the snapshot's manifest/);
  await checkFile({id: ID, manifest}, path, JSON.stringify(raw.en.factions[104]));
});

test('a language is read as buildArmy reads it, one file at a time, only when asked for', async () => {
  const {get, read} = store();
  const snapshot = await openSnapshot(get, ID);
  assert.deepEqual(await snapshotLanguage(get, snapshot, 'es'), raw.es);
  assert.ok(read.every((key) => !key.includes('/en/')), read.join('\n'));
  await assert.rejects(snapshotLanguage(get, snapshot, 'fr'), /Snapshot 20261221T111622Z has no fr files/);
});

// A file the manifest records as it is (as if downloaded so), to reach the
// envelope's check behind the hash's.
/** @param {string} path @param {string} text */
const recorded = async (path, text) => ({
  get: store({[snapshotKey(ID, path)]: text}).get,
  snapshot: {id: ID, manifest: {...manifest, files: {...manifest.files, [path]: await fileDigest(text)}}},
});

test('an army file without its units, or metadata without its weapons, stops with the key', async () => {
  const noUnits = await recorded(factionPath('en', 104), JSON.stringify({version: '7.1', filters: {}}));
  await assert.rejects(snapshotLanguage(noUnits.get, noUnits.snapshot, 'en'), /^Error: raw\/20261221T111622Z\/units\/en\/104\.json: units: Invalid key: Expected "units"/);
  const {weapons, ...noWeapons} = raw.en.metadata;
  const metadata = await recorded(metadataPath('en'), JSON.stringify(noWeapons));
  await assert.rejects(snapshotLanguage(metadata.get, metadata.snapshot, 'en'), /infinity\/en\/metadata\.json: weapons: Invalid key: Expected "weapons"/);
});

test('buildSnapshot is buildArmy on the snapshot\'s files, made when the snapshot was fetched', async () => {
  const {get} = store();
  const built = await buildSnapshot(get, await liveSnapshot(get));
  const direct = await buildArmy(raw.en, async (lang) => raw[lang], {generatedAt: fetchedAt});
  assert.deepEqual(built, direct);
  assert.equal(built.army.generatedAt, fetchedAt);
});
