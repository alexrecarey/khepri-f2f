// Run with: yarn test:js
// Two rolls that don't oppose each other (rules/opposed.js): Smoke against a
// roll it doesn't oppose, or two evasions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {effectiveTraits} from '../army/traits.js';
import {army} from '../army/testArmy.mjs';
import {isEvasion} from '../army/weapons.js';
import {notOpposed} from './opposed.js';
import {option, profile} from './testFixtures.mjs';
import {pseudoWeapons, trooperCcWeapons, trooperWeapons} from './trooper.js';

/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */

// A side over army.json's weapon rows, with the pick `key`.
/**
 * @param {{id: number, name: string}[]} weapons
 * @param {string} key
 * @returns {ResolvedSide}
 */
const sideWith = (weapons, key) => {
  const p = profile();
  const o = option(weapons);
  const traits = effectiveTraits(p, o);
  const all = [...trooperWeapons(o, army.weapons, traits), ...trooperCcWeapons(o, army.weapons, traits), ...pseudoWeapons(traits)];
  const weapon = all.find((w) => w.key === key);
  assert.ok(weapon, key);
  return /** @type {ResolvedSide} */ (/** @type {unknown} */ ({profile: p, option: o, traits, weapon}));
};
// A Reset needs a hacker; the rules only read the pick's kind.
const reset = /** @type {ResolvedSide} */ (/** @type {unknown} */ ({weapon: {kind: 'reset'}}));

const rifle = sideWith([{id: 1, name: 'Combi Rifle'}], '1:');
const dodge = sideWith([{id: 1, name: 'Combi Rifle'}], 'dodge');
const smoke = sideWith([{id: 45, name: 'Smoke Grenades'}], '45:');

test('isEvasion: a Dodge or a Reset, nothing else', () => {
  assert.equal(isEvasion(dodge.weapon), true);
  assert.equal(isEvasion(reset.weapon), true);
  assert.equal(isEvasion(rifle.weapon), false);
  assert.equal(isEvasion(smoke.weapon), false);
  assert.equal(isEvasion(null), false);
});

test('two evasions: nobody attacks, so nothing is opposed (Dodge or Reset against Dodge or Reset)', () => {
  for (const a of [dodge, reset]) {
    for (const b of [dodge, reset]) assert.deepEqual(notOpposed(a, b), {key: 'note.nobodyAttacks'});
  }
});

test('Smoke against a Dodge is not opposed, whichever side throws; against a shot it is', () => {
  assert.equal(/** @type {{key: string}} */ (notOpposed(smoke, dodge)).key, 'note.smokeEvade');
  assert.equal(/** @type {{key: string}} */ (notOpposed(dodge, smoke)).key, 'note.smokeEvade');
  assert.equal(notOpposed(smoke, rifle), null);
  assert.equal(notOpposed(rifle, smoke), null);
});

test('an attack against an evasion, or against nobody, is opposed', () => {
  assert.equal(notOpposed(rifle, dodge), null);
  assert.equal(notOpposed(reset, rifle), null);
  assert.equal(notOpposed(dodge, null), null);
  assert.equal(notOpposed(null, null), null);
});
