// Run with: yarn test:js
// Which crests a crests run uploads (plan.mjs): those of the army data a
// build reads, R2's live snapshot in CI, not the tests' fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {crestSlugs} from '../../src/army/crests.js';
import {LIVE, factionPath, makeManifest, metadataPath, snapshotKey} from '../../src/pipeline/snapshot.js';
import {WEBP_OVER_BYTES} from './config.mjs';
import {crestPlan, wantedCrests} from './plan.mjs';

const KEY = {CLOUDFLARE_ACCOUNT_ID: 'acc', ARMY_R2_ACCESS_KEY_ID: 'id', ARMY_R2_SECRET_ACCESS_KEY: 'secret'};
const fixtureText = await readFile(new URL('../../src/army/army.json', import.meta.url), 'utf8');
/** @type {import('../../src/types.js').Army} */
const fixture = JSON.parse(fixtureText);
const fixtureSlugs = [...crestSlugs(fixture)].sort();

// A unit the fixture doesn't have, as a new release would bring it.
const NEW = 'brand-new-unit-1-1';
assert.ok(!fixtureSlugs.includes(NEW));
const live = {...fixture, units: [...fixture.units, {...fixture.units[0], id: 99999, crest: NEW}]};

// R2's live snapshot, as a store holds it: one file per language and army is
// enough, as the build below doesn't read them; what it builds is `live`.
const ID = '20261222T070000Z';
/** @type {Map<string, string>} */
const files = new Map([
  [snapshotKey(ID, metadataPath('en')), '{"factions": [], "weapons": []}'],
  [snapshotKey(ID, factionPath('en', 101)), '{"version": "1", "units": []}'],
]);
const manifest = await makeManifest(async (key) => /** @type {string} */ (files.get(key)),
  {fetchedAt: '2026-12-22T07:00:00.000Z', languages: ['en'], factions: [101]});
const bucket = new Map([...files, [snapshotKey(ID, 'manifest'), JSON.stringify(manifest)], [LIVE, JSON.stringify({snapshot: ID})]]);

test('a run takes its crests from R2\'s live snapshot when it has the key: a unit new since the fixture gets its crest', async (t) => {
  const copy = await mkdtemp(path.join(tmpdir(), 'crests-plan-'));
  t.after(() => rm(copy, {recursive: true, force: true}));
  /** @type {string[]} */
  const built = [];
  const {label, slugs} = await wantedCrests(KEY, {
    // The crests are the live data's alone: nothing lists the folders.
    r2: () => ({name: 'R2 khepri-army', get: async (key) => {
      const text = bucket.get(key);
      if (text == null) throw new Error(`${key} is not in R2 khepri-army`);
      return text;
    }, find: async (key) => bucket.get(key) ?? null, folders: async () => { throw new Error('not listed'); }}),
    r2Copy: copy,
    build: async (_get, {id}) => {
      built.push(id);
      return /** @type {import('../../src/pipeline/buildArmy.js').BuiltArmy} */ (/** @type {unknown} */ (
        {files: {'army.json': JSON.stringify(live), 'names.es.json': '{}'}, problems: [], failed: [], languages: {}, unresolved: [], log: []}));
    },
  });
  assert.equal(label, `snapshot ${ID} (R2 khepri-army)`);
  assert.deepEqual(built, [ID]);
  assert.deepEqual(slugs, [...fixtureSlugs, NEW].sort());
  // R2 holds every crest the fixture names: the new unit's is the one to do.
  const have = Object.fromEntries(fixtureSlugs.map((s) => [s, {bytes: 1000, format: 'svg'}]));
  assert.deepEqual([...crestPlan(slugs, have)], [[NEW, 'missing']]);
});

test('ARMY_DATA=fixture is the tests\' fixture, for a run without the key (a --dry-run, say)', async () => {
  const {label, slugs} = await wantedCrests({ARMY_DATA: 'fixture'});
  assert.match(label, /^the test fixture \(src\/army\/army\.json\)/);
  assert.deepEqual(slugs, fixtureSlugs);
});

// As a production build: never the fixture in R2's place (CI with a missing
// secret fails instead of syncing the fixture's crests).
test('without the key or ARMY_DATA a run stops', async () => {
  await assert.rejects(wantedCrests({}), /^Error: No army data for this build/);
  await assert.rejects(wantedCrests({ARMY_DATA: 'r2'}), /ARMY_DATA=r2 needs CLOUDFLARE_ACCOUNT_ID/);
});

test('the plan: forced, missing, and stored in the wrong format; slugs only with --force, and only ones the data names', () => {
  const wanted = ['a-1-1', 'b-1-1', 'c-1-1', 'd-1-1', 'e-1-1'];
  const have = {
    'a-1-1': {bytes: 1000, format: 'svg'},
    'b-1-1': {bytes: 1000},                                   // before WebPs: an SVG
    'c-1-1': {bytes: WEBP_OVER_BYTES + 1, format: 'svg'},     // big: should be a WebP
    'd-1-1': {bytes: WEBP_OVER_BYTES + 1, format: 'svg', notes: ['webp rejected, diff 0.2']},
  };
  assert.deepEqual([...crestPlan(wanted, have)], [['e-1-1', 'missing'], ['c-1-1', 'as webp']]);
  assert.deepEqual([...crestPlan(wanted, have, {force: true})].map(([s, why]) => `${s} ${why}`), wanted.map((s) => `${s} forced`));
  assert.deepEqual([...crestPlan(wanted, have, {force: true, named: ['a-1-1']})], [['a-1-1', 'forced'], ['e-1-1', 'missing'], ['c-1-1', 'as webp']]);
  assert.throws(() => crestPlan(wanted, have, {named: ['a-1-1']}), /only mean something with --force/);
  assert.throws(() => crestPlan(wanted, have, {force: true, named: ['zz-1-1']}), /not crests the army data names: zz-1-1/);
});
