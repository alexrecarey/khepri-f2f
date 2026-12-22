// Run with: yarn test:js
// Snapshots (snapshot.js) over a store in memory holding the cut of a real
// download buildArmy.test.mjs uses (fixtures/raw.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildArmy} from './buildArmy.js';
import {LIVE, buildSnapshot, factionPath, liveSnapshot, metadataPath, openSnapshot, snapshotId, snapshotKey, snapshotLanguage, snapshotPaths} from './snapshot.js';

/** @type {Record<string, import('./raw.js').RawLanguage>} */
const raw = JSON.parse(readFileSync(new URL('fixtures/raw.json', import.meta.url), 'utf8'));
const fetchedAt = '2026-12-21T11:16:22.403Z';
const ID = '20261221T111622Z';
const manifest = {fetchedAt, languages: ['en', 'es'], factions: [101, 104, 501]};

// The fixture as a store holds it, with `patch` on top (a key -> text, or
// null for a key that isn't there).
/** @param {Record<string, string | null>} [patch] */
function store(patch = {}) {
  /** @type {Map<string, string | null>} */
  const keys = new Map(/** @type {[string, string | null][]} */ ([
    [LIVE, JSON.stringify({snapshot: ID})],
    [snapshotKey(ID, 'manifest'), JSON.stringify(manifest)],
    ...manifest.languages.flatMap((lang) => [
      [snapshotKey(ID, metadataPath(lang)), JSON.stringify(raw[lang].metadata)],
      ...manifest.factions.map((f) => [snapshotKey(ID, factionPath(lang, f)), JSON.stringify(raw[lang].factions[f])]),
    ]),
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
  ];
  for (const [patch, error] of cases) await assert.rejects(liveSnapshot(store(patch).get), error, JSON.stringify(patch));
});

test('a language is read as buildArmy reads it, one file at a time, only when asked for', async () => {
  const {get, read} = store();
  const snapshot = await openSnapshot(get, ID);
  assert.deepEqual(await snapshotLanguage(get, snapshot, 'es'), raw.es);
  assert.ok(read.every((key) => !key.includes('/en/')), read.join('\n'));
  await assert.rejects(snapshotLanguage(get, snapshot, 'fr'), /Snapshot 20261221T111622Z has no fr files/);
});

test('an army file without its units, or metadata without its weapons, stops with the key', async () => {
  const noUnits = store({[snapshotKey(ID, factionPath('en', 104))]: JSON.stringify({version: '7.1', filters: {}})});
  await assert.rejects(snapshotLanguage(noUnits.get, {id: ID, manifest}, 'en'), /^Error: raw\/20261221T111622Z\/units\/en\/104\.json: units: Invalid key: Expected "units"/);
  const {weapons, ...noWeapons} = raw.en.metadata;
  const metadata = store({[snapshotKey(ID, metadataPath('en'))]: JSON.stringify(noWeapons)});
  await assert.rejects(snapshotLanguage(metadata.get, {id: ID, manifest}, 'en'), /infinity\/en\/metadata\.json: weapons: Invalid key: Expected "weapons"/);
});

test('buildSnapshot is buildArmy on the snapshot\'s files, made when the snapshot was fetched', async () => {
  const {get} = store();
  const built = await buildSnapshot(get, await liveSnapshot(get));
  const direct = await buildArmy(raw.en, async (lang) => raw[lang], {generatedAt: fetchedAt});
  assert.deepEqual(built, direct);
  assert.equal(built.army.generatedAt, fetchedAt);
});
