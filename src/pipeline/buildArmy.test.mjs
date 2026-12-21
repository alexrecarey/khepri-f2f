// Run with: yarn test:js
// buildArmy on a small cut of a real download (fixtures/raw.json: PanOceania,
// Neoterra and Nomads, English and Spanish, 2026-12-21, five or six units
// each: Fusiliers (a Fireteam), Alguaciles (BTS=3), Swiss Guard (CC=21, a
// statOverrides), Team-Ops and Spec-Ops charts, Peripherals, FTO loadouts, a
// mercenary, and units PanOceania and Neoterra share; only the weapons they
// carry).
// fixtures/army.json and names.es.json are what scripts/fetch-army.mjs wrote
// from those files before the pipeline moved here (`--offline 101 104 501`,
// with its stop on the army's problems taken out: three armies fail the
// checks that need the whole Army, so the tests that reach the files run
// finishArmy without those). The full download is too big to commit
// (22 MB); the PR that moved it shows buildArmy writes the committed army.json
// and names.es.json byte for byte from it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {armyInvariants} from '../data/invariants.js';
import {buildArmy, compactArmy, finishArmy} from './buildArmy.js';

/** @param {string} name */
const fixture = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
/** @type {Record<string, import('./raw.js').RawLanguage>} */
const raw = JSON.parse(fixture('raw.json'));
const {generatedAt} = JSON.parse(fixture('army.json'));
/** @param {Record<string, import('./raw.js').RawLanguage>} r */
const loader = (r) => async (/** @type {string} */ lang) => r[lang];

// A cut of the Army always fails the checks that need all of it: the ids
// the rules use must be on some trooper (army/invariants.js). buildArmy
// past the checks, with every other check's result as it came.
const WHOLE_ARMY = /is on no trooper any more|is not in the data any more/;
/** @param {Record<string, import('./raw.js').RawLanguage>} r */
function buildCut(r) {
  const compacted = compactArmy(r.en, {generatedAt});
  const checked = armyInvariants(compacted.army);
  return finishArmy(compacted, {...checked, problems: checked.problems.filter((p) => !WHOLE_ARMY.test(p))}, r.en, loader(r));
}

test('a passing army writes army.json and names.es.json as fetch-army did, byte for byte', async () => {
  const built = await buildCut(raw);
  assert.ok(built.files);
  assert.deepEqual(Object.keys(built.files), ['army.json', 'names.es.json']);
  assert.equal(built.files['army.json'], fixture('army.json'));
  assert.equal(built.files['names.es.json'], fixture('names.es.json'));
  assert.deepEqual(built.languages, {es: {problems: [], warnings: []}});
  assert.deepEqual([built.unresolved, built.problems, built.failed], [[], [], []]);
  assert.deepEqual(built.log, [
    'PanOceania (101): 5 units, version 7.26351.308, skipped 1 mercenary-pool units',
    'Neoterran Capitaline Army (104): 4 units, version 7.26351.308, skipped 1 mercenary-pool units',
    'Nomads (501): 4 units, version 7.26351.308, skipped 1 mercenary-pool units',
  ]);
});

test('a unit in several armies is one unit: its armies in id order, its first copy\'s upgrades', () => {
  const {army} = compactArmy(raw.en, {generatedAt});
  const shared = army.units.filter((u) => u.inFactions.length > 1);
  assert.deepEqual(shared.map((u) => [u.id, u.inFactions, Object.keys(u.byFaction)]), [
    [1, [101, 104], ['101', '104']],
    [1926, [101, 104], ['101', '104']],
    [1720, [101, 104], ['101', '104']],
    [9, [101, 104], ['101', '104']],
  ]);
  // The upgrades come from PanOceania's file, the first read.
  const mixed = structuredClone(raw.en);
  assert.ok(mixed.factions[104].units.find((u) => u.id === 1926)?.spectables?.specball?.items?.pop());
  assert.deepEqual(compactArmy(mixed, {generatedAt}).army.units.find((u) => u.id === 1926)?.upgrades,
    army.units.find((u) => u.id === 1926)?.upgrades);
});

test('a problem with the names: no files', async () => {
  const copy = structuredClone(raw);
  // One upgrade fewer on the Spanish Team-Ops chart than on the English.
  const unit = /** @type {import('./raw.js').RawUnit} */ (copy.es.factions[501].units.find((u) => u.id === 1931));
  assert.ok(unit.spectables?.specball?.items?.pop());
  const built = await buildCut(copy);
  assert.equal(built.files, null);
  assert.deepEqual(built.languages.es.problems, [`es upgrades of ${unit.isc} don't match English`]);
});

test('no files while the army has a problem; the other languages are never loaded', async () => {
  /** @type {string[]} */
  const asked = [];
  const built = await buildArmy(raw.en, async (lang) => {
    asked.push(lang);
    return raw[lang];
  }, {generatedAt});
  assert.ok(built.problems.length > 0);
  assert.ok(built.problems.every((p) => WHOLE_ARMY.test(p)), built.problems.join('\n'));
  assert.equal(built.files, null);
  assert.deepEqual(built.languages, {});
  assert.deepEqual(asked, []);
  assert.equal(built.army.units.length, 9);
});

test('a value normalize.js does not know is a problem', async () => {
  const copy = structuredClone(raw);
  const row = /** @type {import('./raw.js').RawWeapon} */ (copy.en.metadata.weapons.find((w) => w.type === 'WEAPON' && w.saving === 'ARM'));
  row.saving = 'ARM/3';
  const built = await buildArmy(copy.en, loader(copy), {generatedAt});
  assert.ok(built.problems.includes(`saving "ARM/3" (weapon ${row.id} ${row.name})`), built.problems.join('\n'));
  assert.equal(built.files, null);
});

test('mercs keeps the mercenary pool, folded onto one unit across armies', () => {
  const {army, log} = compactArmy(raw.en, {generatedAt, mercs: true});
  assert.equal(army.units.length, 10);
  assert.ok(log.every((l) => !l.includes('skipped')));
  // Beasthunters, 11570 in every file: the pool's id + 10000, back to 1570.
  assert.deepEqual(army.units.find((u) => u.id === 1570)?.inFactions, [101, 104, 501]);
});

test('a download that is not whole throws: an army with no units, a language missing an army', async () => {
  await assert.rejects(buildArmy({...raw.en, factions: {...raw.en.factions, 501: {...raw.en.factions[501], units: []}}}, loader(raw), {generatedAt}),
    /Faction 501 returned no units/);
  const {501: _, ...noNomads} = raw.es.factions;
  await assert.rejects(buildCut({...raw, es: {...raw.es, factions: noNomads}}), /Faction 501 has no es file/);
});
