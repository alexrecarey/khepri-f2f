// Run with: yarn test:js
// The test copy (testCopy.mjs), made from the tests' fixture: exactly the
// changes it says, and the army checks pass on it. Where it is listed:
// source.test.mjs, versions.test.mjs and src/data/army.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {armyInvariants} from '../../src/data/invariants.js';
import {SNAPSHOT_ID} from '../../src/pipeline/snapshot.js';
import {TEST_COPY, TEST_COPY_ID, testCopy, testCopyFiles} from './testCopy.mjs';

/** @param {string} name */
const read = (name) => readFile(new URL(`../../src/army/${name}`, import.meta.url), 'utf8');
const live = {'army.json': await read('army.json'), 'names.es.json': await read('names.es.json')};
/** @type {import('../../src/types.js').Army} */
const army = JSON.parse(live['army.json']);
const files = testCopyFiles(live);
/** @type {import('../../src/types.js').Army} */
const copy = JSON.parse(files['army.json']);
const SHOCK_ARMY = 102;
const FUSILIERS = 1;

test('the test copy leaves out Shock Army of Acontecimento, and raises the Fusiliers\' BS by 3', () => {
  assert.deepEqual(TEST_COPY, {sectorial: SHOCK_ARMY, unit: FUSILIERS, bs: 3});
  assert.equal(army.factions[SHOCK_ARMY].name, 'Shock Army of Acontecimento');
  assert.equal(copy.factions[SHOCK_ARMY], undefined);
  const fusiliers = (/** @type {import('../../src/types.js').Army} */ a) => /** @type {import('../../src/types.js').UnitRow} */ (a.units.find((u) => u.id === FUSILIERS));
  assert.equal(fusiliers(army).isc, 'Fusiliers');
  // BS 12 +3, in each army that fields them.
  assert.deepEqual(Object.values(fusiliers(army).byFaction).map(({groups}) => groups[0].profiles[0].bs), [12, 12, 12, 12, 12]);
  assert.deepEqual(Object.values(fusiliers(copy).byFaction).map(({groups}) => groups[0].profiles[0].bs), [15, 15, 15, 15, 15]);
});

test('the test copy changes nothing else: every other faction, unit, weapon and name is the live one\'s', () => {
  const {factions, units, ...rest} = copy;
  const {factions: liveFactions, units: liveUnits, ...liveRest} = army;
  assert.deepEqual(rest, liveRest);
  const {[SHOCK_ARMY]: _, ...others} = liveFactions;
  assert.deepEqual(factions, others);
  // The units only Shock Army fields are gone, the others kept in their order.
  const only = liveUnits.filter((u) => u.inFactions.length === 1 && u.inFactions[0] === SHOCK_ARMY);
  assert.deepEqual(only.map((u) => u.isc), ['Acontecimento Regulars', 'Akalis, Sikh Commandos', 'Bagh-Mari Unit', 'Dragões, Acontecimento Dragoons', 'Guarda de Assalto', 'Kirpal Singh, Akalis Sergeant', 'Lt. Stephen Rao, Bagh-Mari Unit']);
  const kept = liveUnits.filter((u) => !only.includes(u));
  assert.deepEqual(units.map((u) => u.id), kept.map((u) => u.id));
  for (const [i, {inFactions, byFaction, ...unit}] of units.entries()) {
    const {inFactions: liveIn, byFaction: liveBy, ...liveUnit} = kept[i];
    assert.deepEqual(unit, liveUnit);
    assert.deepEqual(inFactions, liveIn.filter((id) => id !== SHOCK_ARMY));
    assert.deepEqual(Object.keys(byFaction), Object.keys(liveBy).filter((id) => id !== String(SHOCK_ARMY)));
    for (const [id, entry] of Object.entries(byFaction)) {
      // The Fusiliers' entries with their BS put back: the live ones.
      const back = unit.id !== FUSILIERS ? entry : {...entry, groups: entry.groups.map((g) => ({...g, profiles: g.profiles.map((p) => ({...p, bs: p.bs - 3}))}))};
      assert.deepEqual(back, liveBy[id], `${unit.isc} in ${id}`);
    }
  }
  // Each other language's names as they are: withNames reads only the
  // names of what the army has.
  assert.deepEqual(Object.keys(files), ['army.json', 'names.es.json']);
  assert.equal(files['names.es.json'], live['names.es.json']);
});

test('the army checks pass on the test copy, as they do on the live data', () => {
  assert.deepEqual(armyInvariants(copy), {problems: [], failed: []});
});

test('a release without the sectorial, or with the unit only in it, has no test copy: the error says where to pick others', () => {
  const {[SHOCK_ARMY]: _, ...factions} = army.factions;
  const without = {...army, factions};
  assert.throws(() => testCopyFiles({...live, 'army.json': JSON.stringify(without)}), /^Error: The test copy has no faction 102 to leave out, or no unit 1 outside it: pick others in scripts\/army\/testCopy\.mjs$/);
  const onlyThere = {...army, units: army.units.map((u) => (u.id === FUSILIERS ? {...u, inFactions: [SHOCK_ARMY]} : u))};
  assert.throws(() => testCopyFiles({...live, 'army.json': JSON.stringify(onlyThere)}), /no unit 1 outside it/);
  assert.throws(() => testCopyFiles({...live, 'army.json': JSON.stringify({...army, units: army.units.filter((u) => u.id !== FUSILIERS)})}), /no unit 1 outside it/);
});

test('the test copy is a version with an id no snapshot has, the live one\'s date, and its files made from the live one\'s as they were built', async () => {
  assert.ok(!SNAPSHOT_ID.test(TEST_COPY_ID));
  let built = 0;
  const version = testCopy({date: '2026-12-17'}, async () => { built++; return live; });
  assert.equal(version.id, 'test-copy');
  assert.equal(version.date, '2026-12-17');
  assert.equal(built, 0, 'made only when its files are asked for');
  assert.deepEqual(await version.files(), files);
  assert.equal(built, 1);
});
