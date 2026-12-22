// Run with: yarn test:js
// Where the build takes the army data from (source.mjs), and the folder
// store it copies R2's snapshot into (store.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {LIVE, factionPath, makeManifest, metadataPath, snapshotKey} from '../../src/pipeline/snapshot.js';
import {armyData, openArmySource} from './source.mjs';
import {copyKeys, dirStore} from './store.mjs';

const KEY = {CLOUDFLARE_ACCOUNT_ID: 'acc', ARMY_R2_ACCESS_KEY_ID: 'id', ARMY_R2_SECRET_ACCESS_KEY: 'secret'};

test('the build takes R2\'s live data when it has the key, the fixture (with a warning) when not, and what ARMY_DATA says', () => {
  assert.deepEqual(armyData(KEY), {data: 'r2'});
  assert.equal(armyData({}).data, 'fixture');
  assert.match(armyData({}).warning ?? '', /No R2 key in the environment: the app is built from the tests' fixture/);
  assert.deepEqual(armyData({...KEY, ARMY_DATA: 'fixture'}), {data: 'fixture'});
  assert.deepEqual(armyData({ARMY_DATA: '.cache/army'}), {data: '.cache/army'});
  assert.deepEqual(armyData({...KEY, ARMY_DATA: 'r2'}), {data: 'r2'});
});

// What deploy.yml asks for production: never the fixture in its place.
test('ARMY_DATA=r2 without the key stops the build', () => {
  assert.throws(() => armyData({ARMY_DATA: 'r2'}), /ARMY_DATA=r2 needs CLOUDFLARE_ACCOUNT_ID, ARMY_R2_ACCESS_KEY_ID and ARMY_R2_SECRET_ACCESS_KEY/);
  assert.throws(() => armyData({ARMY_DATA: 'r2', CLOUDFLARE_ACCOUNT_ID: 'acc', ARMY_R2_ACCESS_KEY_ID: 'id'}), /needs/);
});

test('the fixture is army.json and names.es.json as committed, dated by army.json', async () => {
  const source = await openArmySource({ARMY_DATA: 'fixture'});
  const army = await readFile(new URL('../../src/army/army.json', import.meta.url), 'utf8');
  assert.equal(source.date, JSON.parse(army).generatedAt.slice(0, 10));
  assert.equal(source.warning, undefined);
  const files = await source.files();
  assert.deepEqual(Object.keys(files), ['army.json', 'names.es.json']);
  assert.equal(files['army.json'], army);
});

test('copyKeys copies what the folder lacks or holds wrong, a whole file at a time, and leaves what it holds right', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'army-store-'));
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

// The cut of a real download the pipeline's tests use: three armies, so the
// checks that need the whole Army fail, as a broken release would.
test('a snapshot folder is built by the build, and one that doesn\'t build stops it with the report', async () => {
  const raw = JSON.parse(await readFile(new URL('../../src/pipeline/fixtures/raw.json', import.meta.url), 'utf8'));
  const dir = await mkdtemp(path.join(tmpdir(), 'army-snapshot-'));
  const store = dirStore(dir);
  const id = '20261221T111622Z';
  const base = {fetchedAt: '2026-12-21T11:16:22.403Z', languages: ['en', 'es'], factions: [101, 104, 501]};
  for (const lang of base.languages) {
    await store.put(snapshotKey(id, metadataPath(lang)), JSON.stringify(raw[lang].metadata));
    for (const f of base.factions) await store.put(snapshotKey(id, factionPath(lang, f)), JSON.stringify(raw[lang].factions[f]));
  }
  await store.put(snapshotKey(id, 'manifest'), JSON.stringify(await makeManifest(store.get, base)));
  await store.put(LIVE, JSON.stringify({snapshot: id}));
  const source = await openArmySource({...KEY, ARMY_DATA: dir});
  assert.equal(source.date, '2026-12-21');
  assert.match(source.label, /^snapshot 20261221T111622Z \(/);
  await assert.rejects(source.files(), /^Error: Army snapshot 20261221T111622Z doesn't build:\n\d+ problem\(s\) the calculator can't take yet:\n {2}- .*is on no trooper any more/);
});
