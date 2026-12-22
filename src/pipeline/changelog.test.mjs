// armyChangelog (changelog.js) on the cut of a real army.json the pipeline
// tests use (fixtures/army.json), changed by hand.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {armyChangelog, versionRange} from './changelog.js';

/** @type {import('../types.js').Army} */
const army = JSON.parse(readFileSync(new URL('fixtures/army.json', import.meta.url), 'utf8'));
/** A copy of the army to change. */
const copy = () => /** @type {import('../types.js').Army} */ (structuredClone(army));
const FUSILIERS = 1;
const fusiliers = (/** @type {import('../types.js').Army} */ a) => /** @type {import('../types.js').UnitRow} */ (a.units.find((u) => u.id === FUSILIERS));
/** Each line as key/op: text, for one entry. */
const lines = (/** @type {{changes: {key: string, op: string, text: string}[]}} */ entry) => entry.changes.map((c) => `${c.key}/${c.op}: ${c.text}`);

test('the same army: nothing changed', () => {
  const log = armyChangelog(army, copy());
  assert.deepEqual([log.units, log.weapons], [[], []]);
  assert.equal(log.from.version, log.to.version);
});

test('points and SWC up on a loadout: one line each, on the loadout, keyed points and swc', () => {
  const after = copy();
  for (const entry of Object.values(fusiliers(after).byFaction)) {
    const option = entry.groups[0].options[0];
    option.points += 2;
    option.swc = '0.5';
  }
  const [entry, ...rest] = armyChangelog(army, after).units;
  assert.equal(rest.length, 0);
  // The same change in PanOceania and Neoterra: one entry for both.
  assert.deepEqual(entry.factions, [101, 104]);
  assert.deepEqual(lines(entry), ['points/up: Points: 10 → 12', 'swc/up: SWC: 0 → 0.5']);
  assert.match(/** @type {string} */ (entry.changes[0].target), /^FUSILIER\|12 pts · 0\.5 SWC · /);
});

test('a unit gone from the data is keyed unit; one that only leaves an army is keyed army', () => {
  const gone = copy();
  gone.units = gone.units.filter((u) => u.id !== FUSILIERS);
  assert.deepEqual(armyChangelog(army, gone).units.map((e) => [e.unit, e.factions, lines(e)]),
    [['Fusiliers', [101, 104], ['unit/remove: Unit removed']]]);
  assert.deepEqual(armyChangelog(gone, army).units.map((e) => lines(e)), [['unit/add: New unit']]);
  const left = copy();
  delete fusiliers(left).byFaction[104];
  assert.deepEqual(armyChangelog(army, left).units.map((e) => [e.factions, lines(e)]), [[[104], ['army/remove: No longer in this army']]]);
});

test('a profile and a loadout added: keyed profile and loadout', () => {
  const after = copy();
  const group = fusiliers(after).byFaction[101].groups[0];
  group.profiles.push({...group.profiles[0], id: 99, name: 'FUSILIER HACKER'});
  group.options.push({...group.options[0], id: 99});
  assert.deepEqual(armyChangelog(army, after).units.flatMap(lines), ['profile/add: New profile: FUSILIER HACKER', 'loadout/add: New loadout']);
});

// A CC Weapon has no ranges (null): one that gains them changed a field.
// The page's script threw on it before (rangesText of null).
test('a weapon whose ranges go from none to some is a field change, not an error', () => {
  const after = copy();
  after.weapons[5] = after.weapons[5].map((row) => ({...row, ranges: [{to: 20, mod: 3}]}));
  assert.equal(army.weapons[5][0].ranges, null);
  const [weapon] = armyChangelog(army, after).weapons;
  assert.equal(weapon.weapon, 'CC Weapon');
  assert.deepEqual(lines(weapon), ['field/change: ranges: — → 20":+3']);
  assert.deepEqual(lines(armyChangelog(after, army).weapons[0]), ['field/change: ranges: 20":+3 → —']);
});

test('a weapon new, removed, or with a mode more: keyed weapon and mode', () => {
  const after = copy();
  const [first, second] = Object.keys(army.weapons);
  delete after.weapons[first];
  after.weapons[second] = [...after.weapons[second], {...after.weapons[second][0], mode: 'Test Mode'}];
  after.weapons[99999] = [{...army.weapons[first][0], name: 'Test Gun'}];
  assert.deepEqual(armyChangelog(army, after).weapons.map((w) => [w.weapon, lines(w)]), [
    [army.weapons[first][0].name, ['weapon/remove: Weapon removed']],
    [army.weapons[second][0].name, ['mode/add: New mode Test Mode']],
    ['Test Gun', ['weapon/add: New weapon']],
  ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
});

test('the version is the lowest and highest of the armies\'', () => {
  const after = copy();
  after.factions[104] = {...after.factions[104], version: '7.26400.1'};
  after.factions[101] = {...after.factions[101], version: '7.26399.12'};
  after.factions[501] = {...after.factions[501], version: '7.26399.12'};
  assert.equal(versionRange(after), '7.26399.12–7.26400.1');
});
