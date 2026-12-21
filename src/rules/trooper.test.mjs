// A side resolved from a selection (rules/trooper.js resolveSelection), on
// the committed army data: what its BS and CC lists hold for real loadouts.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {army} from '../army/testArmy.mjs';
import {unitById} from '../army/lookup.js';
import {tEn} from '../i18n/index.js';
import {render} from '../i18n/message.js';
import {resolveSelection} from './trooper.js';

/** @typedef {import('../types.js').Trooper} Trooper */
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */

/**
 * A real loadout, by ids; the unit's ISC is checked, so a data rename fails
 * here and not as a wrong list.
 * @param {number} unitId @param {string} isc @param {number} factionId
 * @param {number} groupId @param {number} profileId @param {number} optionId
 */
function loadout(unitId, isc, factionId, groupId, profileId, optionId) {
  assert.equal(unitById(army, unitId)?.isc, isc, `unit ${unitId} in army.json`);
  return /** @type {Trooper} */ (resolveSelection(army, {unitId, factionId, groupId, profileId, optionId, upgrade: null}));
}

/** @param {WeaponEntry[]} list */
const ammoByName = (list) => list.map((w) => [w.row.name, w.row.ammo]);

// The values below pin what the side card and the roll get. They pass on
// main before the loadout's modes were built once (#130).

test('resolveSelection: CC Attack (Shock) adds Shock to every CC weapon (Carmen Johns)', () => {
  const r = loadout(1153, 'Carmen Johns, Mercenary Biker', 303, 2, 1, 1);
  assert.deepEqual(ammoByName(r.ccWeapons), [['Trench-Hammer', ['DA', 'Shock']], ['AP CC Weapon', ['AP', 'Shock']]]);
  // BS Attack has no Shock: the BS Mode of the same weapon keeps its DA.
  assert.deepEqual(r.weapons.find((w) => w.row.name === 'Trench-Hammer')?.row.ammo, ['DA']);
});

test('resolveSelection: BS Attack (T2) adds T2 to every BS weapon (Kyosot)', () => {
  const r = loadout(1574, 'Kyosot Killing Platoon', 602, 1, 1, 1);
  assert.deepEqual(ammoByName(r.weapons), [['AP Marksman Rifle', ['AP', 'T2']], ['AP Heavy Pistol', ['AP', 'T2']]]);
  // Not to its CC weapons.
  assert.deepEqual(ammoByName(r.ccWeapons), [['Shock CC Weapon', ['Shock']]]);
});

test('resolveSelection: BS Attack (AP) forces AP on every BS weapon, ammo unchanged (Bashi Bazouks)', () => {
  const r = loadout(325, 'Bashi Bazouks', 401, 1, 1, 2);
  assert.deepEqual(r.weapons.map((w) => [w.key, w.mods.forceAP]), [['27:', true], ['212:Hit Mode', true], ['212:Blast Mode', true]]);
  assert.deepEqual(ammoByName(r.weapons), [['T2 Boarding Shotgun', ['T2']], ['Boarding Pistol', ['N']], ['Boarding Pistol', ['N']]]);
  assert.ok(r.ccWeapons.every((w) => !w.mods.forceAP), 'BS Attack (AP) is not on CC weapons');
});

test('resolveSelection: BS Attack (SR-2) takes 2 off the PS of every BS weapon (Gecko)', () => {
  const r = loadout(432, "'Gecko' Squad", 501, 1, 1, 2);
  assert.deepEqual(r.weapons.map((w) => [w.row.name, w.mods.psMod]), [['Mk12', -2], ['Chain Rifle', -2], ['Blitzen', -2]]);
});

test('resolveSelection: a Kobra Pistol\'s modes are labelled "BS" in the BS list and "CC" in the CC list (Corregidor Jaguars)', () => {
  const r = loadout(404, 'Corregidor Jaguars', 502, 1, 1, 1);
  /** @param {WeaponEntry[]} list */
  const labels = (list) => list.filter((w) => w.row.name === 'Kobra Pistol').map((w) => [w.key, w.modeLabel && render(tEn, w.modeLabel)]);
  assert.deepEqual(labels(r.weapons), [['221:BS Mode', 'BS']]);
  assert.deepEqual(labels(r.ccWeapons), [['221:CC Mode', 'CC']]);
});
