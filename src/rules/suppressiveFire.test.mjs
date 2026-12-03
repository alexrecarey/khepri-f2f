// Suppressive Fire State: the chip, the choices it leaves, SF Mode and the -3.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {SKILL} from '../army/ids.js';
import {derive, option, profile} from './testFixtures.mjs';
import {
  SUPPRESSIVE_FIRE_BURST, SUPPRESSIVE_FIRE_RANGES, outOfFireteam, suppressiveFireChoices, suppressiveFireHelps, suppressiveFireMod, usesSuppressiveFire, withSuppressiveFire,
} from './suppressiveFire.js';
import {combi, flamer, side} from './testMatchups.mjs';

/** @typedef {import('../types.js').Trooper} Trooper */

// A Combi Rifle (Suppressive Fire) and a Heavy Pistol (not).
const armed = option([{id: 1, name: 'Combi Rifle'}, {id: 6, name: 'Heavy Pistol'}, {id: 8, name: 'CC Weapon'}]);
const shot = side(profile(), combi, '1:');
/** @param {Trooper} t */
const sf = (t) => ({...t, suppressiveFire: true});
// The reactive's pick as the view leaves it (matchupView.js), then the roll.
/** @param {Trooper} a @param {Trooper} b @param {number} rangeCm @param {number | null} [rangeCmB] */
const run = (a, b, rangeCm, rangeCmB = null) => derive({active: a, reactive: withSuppressiveFire(b, a.weapon), rangeCm, rangeCmB});
/** @param {ReturnType<typeof run>} r @param {'A' | 'B'} s */
const svLine = (r, s) => /** @type {import('../types.js').Section} */ (/** @type {import('../types.js').LedgerSide} */ (r.ledger[s]).sv).lines.find((l) => l.label === 'Suppressive Fire');

test('Suppressive Fire: the chip is the reactive\'s, with a weapon that has the Trait, not against a CC Attack', () => {
  const x = side(profile(), armed, 'dodge');
  assert.equal(suppressiveFireHelps(x, shot.weapon, true), true);
  assert.equal(suppressiveFireHelps(x, null, true), true);
  assert.equal(suppressiveFireHelps(x, shot.weapon, false), false, 'declaring an Order cancels it');
  assert.equal(suppressiveFireHelps(x, side(profile(), combi, '8:').weapon, true), false, 'Engaged cancels it');
  assert.equal(suppressiveFireHelps(side(profile(), option([{id: 6, name: 'Heavy Pistol'}]), '6:'), shot.weapon, true), false);
  assert.equal(suppressiveFireHelps(side(profile(), flamer, '3:'), shot.weapon, true), false);
  // The chip shows exactly when switching it on limits the choices.
  for (const reactive of [true, false]) for (const w of [shot.weapon, side(profile(), combi, '8:').weapon, null]) {
    assert.equal(suppressiveFireHelps(x, w, reactive), suppressiveFireChoices(sf(x), w, reactive) !== null);
    assert.equal(suppressiveFireChoices(x, w, reactive), null, 'chip off');
  }
});

test('Suppressive Fire: only its weapons with the Trait are left; another pick reads as one, in SF Mode', () => {
  assert.deepEqual(suppressiveFireChoices(sf(side(profile(), armed, 'dodge')), shot.weapon, true), ['1:']);
  for (const key of ['1:', '6:', '8:', 'dodge', 'none']) {
    const x = withSuppressiveFire(sf(side(profile(), armed, key)), shot.weapon);
    assert.equal(x.weapon?.key, '1:', key);
    assert.ok(usesSuppressiveFire(x));
    // Burst and Range are the SF Mode's; the rest is the weapon's.
    const row = /** @type {import('../types.js').WeaponEntry} */ (x.weapon).row;
    assert.equal(row.burst, SUPPRESSIVE_FIRE_BURST);
    assert.deepEqual(row.ranges, SUPPRESSIVE_FIRE_RANGES);
    assert.equal(row.dmg, 7);
  }
  // Chip off, or the active side's leftover: nothing changes.
  const plain = side(profile(), armed, 'dodge');
  assert.equal(withSuppressiveFire(plain, shot.weapon), plain);
  assert.equal(usesSuppressiveFire(plain), false);
  assert.equal(usesSuppressiveFire(side(profile(), armed, '1:')), false);
});

test('Suppressive Fire: B 3 in ARO, SF Mode\'s Range, and -3 to the attacker within 24"', () => {
  const b = side(profile(), combi, '1:');
  // Chip off: one die, the rifle's +3 at 8-16", nothing on the attacker.
  const off = run(shot, b, 40);
  assert.deepEqual([off.inputs.burstB, off.inputs.successValueB, off.inputs.successValueA], [1, 15, 15]);
  // 8-16": B 3 at BS 12 + 0; the attacker BS 12 + 3 - 3.
  const near = run(shot, sf(b), 40);
  assert.deepEqual([near.inputs.burstB, near.inputs.successValueB, near.inputs.successValueA], [3, 12, 12]);
  assert.deepEqual(svLine(near, 'A'), {value: -3, label: 'Suppressive Fire', by: 'B'});
  // 16-24": SF Mode's -3; the attacker's rifle -3, and the State's -3.
  const edge = run(shot, sf(b), 60);
  assert.deepEqual([edge.inputs.burstB, edge.inputs.successValueB, edge.inputs.successValueA], [3, 9, 6]);
  // Beyond 24": out of SF Mode's range, and no -3 on the attacker.
  const far = run(shot, sf(b), 80);
  assert.deepEqual([far.inputs.successValueB, far.inputs.successValueA], [0, 9]);
  assert.equal(svLine(far, 'A'), undefined);
});

test('Suppressive Fire: B 3 with no Burst bonus, and out of its Fireteam', () => {
  // Combi Rifle (+1B), in a Fireteam of 4 (+1 SD, +1 BS).
  const plus = side(profile(), option([{id: 1, name: 'Combi Rifle', extra: ['+1B']}]), '1:');
  const team = {...plus, ftSize: 4, ftMax: 5};
  const inTeam = run(shot, team, 40);
  assert.deepEqual([inTeam.inputs.burstB, inTeam.inputs.bonusBurstB, inTeam.inputs.successValueB], [1, 1, 16]);
  const solo = outOfFireteam(sf(team), shot.weapon, true);
  assert.equal(solo.ftSize, 1);
  assert.equal(outOfFireteam(team, shot.weapon, true), team, 'chip off');
  assert.equal(outOfFireteam(sf(team), shot.weapon, false).ftSize, 4, 'the active side');
  const r = run(shot, solo, 40);
  assert.deepEqual([r.inputs.burstB, r.inputs.bonusBurstB, r.inputs.successValueB], [3, 0, 12]);
});

test('Suppressive Fire: the -3 follows the attacker\'s own distance when the range is split', () => {
  const b = sf(side(profile(), combi, '1:'));
  // The attacker beyond 24", the reactive shooting at 8-16": no -3.
  assert.equal(run(shot, b, 80, 40).inputs.successValueA, 9);
  // The attacker at 8-16", the reactive's own target beyond 24": -3, and its shot out of range.
  const r = run(shot, b, 40, 80);
  assert.deepEqual([r.inputs.successValueA, r.inputs.successValueB], [12, 0]);
  assert.equal(suppressiveFireMod(withSuppressiveFire(b, shot.weapon), 60), -3);
  assert.equal(suppressiveFireMod(withSuppressiveFire(b, shot.weapon), 80), 0);
  assert.equal(suppressiveFireMod(b, 40), 0, 'not rolling in SF Mode');
});

test('Suppressive Fire: -3 to a Dodge too, unless it has Sixth Sense', () => {
  const b = sf(side(profile(), combi, '1:'));
  assert.equal(run(side(profile({ph: 12}), combi, 'dodge'), b, 40).inputs.successValueA, 9);
  const sixth = run(side(profile({ph: 12, skills: [{id: SKILL.SIXTH_SENSE, name: 'Sixth Sense'}]}), combi, 'dodge'), b, 40);
  assert.equal(sixth.inputs.successValueA, 12);
  assert.deepEqual(svLine(sixth, 'A'), {value: -3, label: 'Suppressive Fire', by: 'B', struck: 'Sixth Sense (Dodge)'});
});
