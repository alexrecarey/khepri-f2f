// Run with: yarn test:js
// buildArmy on a small cut of a real download (fixtures/raw.json: PanOceania
// and Nomads, English and Spanish, 2026-12-21, five units each: Fusiliers,
// Alguaciles (BTS=3), Team-Ops and Spec-Ops charts, Peripherals, FTO
// loadouts, a mercenary; only the weapons they carry).
// fixtures/army.json and names.es.json are what scripts/fetch-army.mjs wrote
// from those files before the pipeline moved here (`--offline 101 501`,
// with its stop on the army's problems taken out: two armies fail the
// checks that need the whole Army). The full download is too big to commit
// (22 MB); the PR that moved it shows buildArmy writes the committed army.json
// and names.es.json byte for byte from it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {armyFiles, armyNames, buildArmy, compactArmy} from './buildArmy.js';

/** @param {string} name */
const fixture = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
/** @type {import('./raw.js').RawArmy} */
const raw = JSON.parse(fixture('raw.json'));
const {generatedAt} = JSON.parse(fixture('army.json'));

test('the steps write army.json and names.es.json as fetch-army did, byte for byte', () => {
  const {army, log, unresolved, unknownValues} = compactArmy(raw.en, {generatedAt});
  const local = armyNames(raw, army);
  const files = armyFiles(army, {es: local.es.names});
  assert.equal(files['army.json'], fixture('army.json'));
  assert.equal(files['names.es.json'], fixture('names.es.json'));
  assert.deepEqual(Object.keys(files), ['army.json', 'names.es.json']);
  assert.deepEqual(log, [
    'PanOceania (101): 4 units, version 7.26351.308, skipped 1 mercenary-pool units',
    'Nomads (501): 4 units, version 7.26351.308, skipped 1 mercenary-pool units',
  ]);
  assert.deepEqual([unresolved, unknownValues, local.es.problems, local.es.warnings], [[], [], [], []]);
});

test('no files while the army has a problem; the names are not looked at', () => {
  // Two armies: ids the rules use are on no trooper of them.
  const built = buildArmy(raw, {generatedAt});
  assert.ok(built.problems.length > 0);
  assert.ok(built.problems.every((p) => /is on no trooper any more|is not in the data any more/.test(p)), built.problems.join('\n'));
  assert.equal(built.files, null);
  assert.deepEqual(built.languages, {});
  assert.equal(built.army.units.length, 8);
});

test('a value normalize.js does not know is a problem', () => {
  const copy = structuredClone(raw);
  const row = /** @type {import('./raw.js').RawWeapon} */ (copy.en.metadata.weapons.find((w) => w.type === 'WEAPON' && w.saving === 'ARM'));
  row.saving = 'ARM/3';
  const built = buildArmy(copy, {generatedAt});
  assert.ok(built.problems.includes(`saving "ARM/3" (weapon ${row.id} ${row.name})`), built.problems.join('\n'));
  assert.equal(built.files, null);
});

test('mercs keeps the mercenary pool, folded onto one unit across armies', () => {
  const {army, log} = compactArmy(raw.en, {generatedAt, mercs: true});
  assert.equal(army.units.length, 9);
  assert.ok(log.every((l) => !l.includes('skipped')));
  // Beasthunters, 11570 in every file: the pool's id + 10000, back to 1570.
  assert.deepEqual(army.units.find((u) => u.id === 1570)?.inFactions, [101, 501]);
});

test('a download that is not whole throws: an army with no units, a language missing an army', () => {
  assert.throws(() => buildArmy({...raw, en: {...raw.en, factions: {...raw.en.factions, 501: {...raw.en.factions[501], units: []}}}}, {generatedAt}),
    /Faction 501 returned no units/);
  const {501: _, ...noNomads} = raw.es.factions;
  assert.throws(() => buildArmy({...raw, es: {...raw.es, factions: noNomads}}, {generatedAt}), /Faction 501 has no es file/);
});
