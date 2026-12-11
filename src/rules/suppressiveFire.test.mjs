// Suppressive Fire State: when the chip applies, SF Mode, the -3, and each
// chip and skill that touches the same roll.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {SKILL} from '../army/ids.js';
import {MOD_CAP} from './modifiers.js';
import {attackerInZoc, fireteamChipHelps} from './noLof.js';
import {enhancedReactionHelps} from './supportware.js';
import {derive, option, profile} from './testFixtures.mjs';
import {SUPPRESSIVE_FIRE_BURST, SUPPRESSIVE_FIRE_RANGES, suppressiveFireMod, usesSuppressiveFire} from './suppressiveFireMode.js';
import {suppressiveFireHelps, withSuppressiveFire} from './suppressiveFire.js';
import {combi, flamer, mimetic, side} from './testMatchups.mjs';

/** @typedef {import('../types.js').Trooper} Trooper */
/** @typedef {import('../types.js').ProfileRow} ProfileRow */

// A Combi Rifle (Suppressive Fire), a Heavy Pistol (not), a CC Weapon.
const armed = option([{id: 1, name: 'Combi Rifle'}, {id: 6, name: 'Heavy Pistol'}, {id: 8, name: 'CC Weapon'}]);
const shot = side(profile(), combi, '1:');
const charge = side(profile({cc: 15}), combi, '8:');
/** @param {Trooper} t */
const sf = (t) => ({...t, suppressiveFire: true});
/** @param {Partial<ProfileRow>} [over] @param {import('../types.js').OptionRow} [o] */
const rifleSf = (over, o = combi) => sf(side(profile(over), o, '1:'));
// The reactive as the view leaves it (state/matchupView.js), then the roll.
/**
 * @param {Trooper} a
 * @param {Trooper} b
 * @param {number} rangeCm
 * @param {{rangeCmB?: number | null, zones?: Partial<import('../types.js').Zones>}} [more]
 */
const run = (a, b, rangeCm, {rangeCmB = null, zones} = {}) =>
  derive({active: a, reactive: withSuppressiveFire(b, a.weapon, attackerInZoc('B', rangeCm, rangeCmB)), rangeCm, rangeCmB, zones});
/** @param {ReturnType<typeof run>} r @param {'A' | 'B'} s */
const svLine = (r, s) => /** @type {import('../types.js').Section} */ (/** @type {import('../types.js').LedgerSide} */ (r.ledger[s]).sv).lines.find((l) => l.label === 'Suppressive Fire');
/** @param {ReturnType<typeof run>} r */
const svAB = (r) => [r.inputs.successValueA, r.inputs.successValueB];

test('Suppressive Fire: the chip is the reactive\'s, while its pick is a weapon with the Trait', () => {
  /** @param {string} key */
  const x = (key) => side(profile(), armed, key);
  assert.equal(suppressiveFireHelps(x('1:'), shot.weapon, true, false), true);
  assert.equal(suppressiveFireHelps(x('1:'), null, true, false), true);
  assert.equal(suppressiveFireHelps(x('1:'), shot.weapon, false, false), false, 'declaring an Order cancels it');
  // Any other ARO cancels the State: no chip on it.
  for (const key of ['6:', '8:', 'dodge', 'none']) assert.equal(suppressiveFireHelps(x(key), shot.weapon, true, false), false, key);
  assert.equal(suppressiveFireHelps(side(profile(), flamer, '3:'), shot.weapon, true, false), false);
  // A CC Attack charging in: it shoots before it is Engaged (Alex, 2026-12-10).
  assert.equal(suppressiveFireHelps(x('1:'), charge.weapon, true, true), true);
});

test('Suppressive Fire: its pick in SF Mode, the weapon\'s PS and ammo kept; other picks stay open and roll as they are', () => {
  const x = withSuppressiveFire(rifleSf(), shot.weapon, false);
  assert.ok(usesSuppressiveFire(x));
  const row = /** @type {import('../types.js').WeaponEntry} */ (x.weapon).row;
  assert.equal(row.burst, SUPPRESSIVE_FIRE_BURST);
  assert.deepEqual(row.ranges, SUPPRESSIVE_FIRE_RANGES);
  assert.equal(row.dmg, 7);
  // Chip off, or a pick that cancels the State: unchanged.
  const plain = side(profile(), armed, '1:');
  assert.equal(withSuppressiveFire(plain, shot.weapon, false), plain);
  for (const key of ['6:', '8:', 'dodge', 'none']) {
    const other = sf(side(profile(), armed, key));
    assert.equal(withSuppressiveFire(other, shot.weapon, false), other, key);
  }
  assert.equal(usesSuppressiveFire(side(profile(), armed, '1:')), false);
});

test('Suppressive Fire: B 3 in ARO, SF Mode\'s Range, and -3 to the attacker within 24"', () => {
  const b = side(profile(), combi, '1:');
  // Chip off: one die, the rifle's +3 at 8-16", nothing on the attacker.
  const off = run(shot, b, 40);
  assert.deepEqual([off.inputs.burstB, ...svAB(off)], [1, 15, 15]);
  // 8-16": B 3 at BS 12 + 0; the attacker BS 12 + 3 - 3.
  const near = run(shot, sf(b), 40);
  assert.deepEqual([near.inputs.burstB, ...svAB(near)], [3, 12, 12]);
  assert.deepEqual(svLine(near, 'A'), {value: -3, label: 'Suppressive Fire', by: 'B'});
  // 16-24": SF Mode's -3; the attacker's rifle -3, and the State's -3.
  const edge = run(shot, sf(b), 60);
  assert.deepEqual([edge.inputs.burstB, ...svAB(edge)], [3, 6, 9]);   // A 12 -3 -3, B 12 -3
  // Beyond 24": out of SF Mode's range, and no -3 on the attacker.
  const far = run(shot, sf(b), 80);
  assert.deepEqual(svAB(far), [9, 0]);
  assert.equal(svLine(far, 'A'), undefined);
});

test('Suppressive Fire: beyond 24" a Dodge is still open, with no -3', () => {
  const dodging = sf(side(profile({ph: 12}), combi, 'dodge'));
  const r = run(shot, dodging, 80);
  assert.equal(r.inputs.successValueA, 9);              // BS 12, rifle -3
  assert.equal(svLine(r, 'A'), undefined);
  assert.deepEqual(r.inputs, run(shot, {...dodging, suppressiveFire: false}, 80).inputs, 'as with the chip off');
});

test('Suppressive Fire: the split range is the reactive\'s own distance, for the bands and the -3 (Alex, 2026-12-10)', () => {
  const b = rifleSf();
  // The attacker shoots from 24-32", the reactive at 8-16": SF band 0, and the -3.
  assert.deepEqual(svAB(run(shot, b, 80, {rangeCmB: 40})), [6, 12]);   // A 12 -3 -3, B 12 + 0
  // The attacker at 8-16", the reactive beyond 24": out of range, no -3.
  assert.deepEqual(svAB(run(shot, b, 40, {rangeCmB: 80})), [15, 0]);
  assert.equal(suppressiveFireMod(withSuppressiveFire(b, shot.weapon, false), 60), -3);
  assert.equal(suppressiveFireMod(withSuppressiveFire(b, shot.weapon, false), 80), 0);
  assert.equal(suppressiveFireMod(b, 40), 0, 'not rolling in SF Mode');
});

test('Suppressive Fire against a CC Attack: the CC roll takes -3, against the SF shot at base contact', () => {
  // The reducer closes the range to 0-8" for a CC Attack (state/reduce.js).
  const r = run(charge, rifleSf(), 20);
  assert.equal(r.inputs.successValueA, 12);   // CC 15 -3
  assert.deepEqual(svLine(r, 'A'), {value: -3, label: 'Suppressive Fire', by: 'B'});
  assert.deepEqual([r.inputs.burstB, r.inputs.successValueB], [3, 12]);   // SF Mode 0-16": BS 12 + 0
  assert.equal(r.inputs.unopposed, false);
});

test('Suppressive Fire: -3 to a Dodge too, unless it has Sixth Sense', () => {
  const b = rifleSf();
  assert.equal(run(side(profile({ph: 12}), combi, 'dodge'), b, 40).inputs.successValueA, 9);
  const sixth = run(side(profile({ph: 12, skills: [{id: SKILL.SIXTH_SENSE, name: 'Sixth Sense'}]}), combi, 'dodge'), b, 40);
  assert.equal(sixth.inputs.successValueA, 12);
  assert.deepEqual(svLine(sixth, 'A'), {value: -3, label: 'Suppressive Fire', by: 'B', struck: 'Sixth Sense (Dodge)'});
});

test('Suppressive Fire: B 3 with no Burst MOD on top; Total Reaction keeps its own outside the State (Alex, 2026-12-10)', () => {
  // Combi Rifle (+1B) and BS Attack (+1B).
  const plus = option([{id: 1, name: 'Combi Rifle', extra: ['+1B']}]);
  const bsPlus = {id: SKILL.BS_ATTACK, name: 'BS Attack', extra: ['+1B']};
  assert.equal(run(shot, rifleSf({}, plus), 40).inputs.burstB, 3);
  assert.equal(run(shot, rifleSf({skills: [bsPlus]}), 40).inputs.burstB, 3);
  // Total Reaction keeps its full Burst and its MODs in ARO; in the State, SF Mode's B 3.
  const tr = {id: SKILL.TOTAL_REACTION, name: 'Total Reaction'};
  assert.equal(run(shot, side(profile({skills: [tr]}), plus, '1:'), 40).inputs.burstB, 4);
  assert.equal(run(shot, rifleSf({skills: [tr]}, plus), 40).inputs.burstB, 3);
  // Neurocinetics' +1B in ARO: none on SF Mode either (Alex, 2026-12-11; Chaksa Auxiliars).
  const neuro = {id: SKILL.NEUROCINETICS, name: 'Neurocinetics', extra: ['+1B']};
  assert.equal(run(shot, side(profile({skills: [neuro]}), combi, '1:'), 40).inputs.burstB, 4);
  assert.equal(run(shot, rifleSf({skills: [neuro]}), 40).inputs.burstB, 3);
});

test('Suppressive Fire: Enhanced Reaction is not offered, SF Mode\'s B 3 is kept already', () => {
  const b = {...rifleSf(), supportware: /** @type {const} */ ('enhancedReaction')};
  const x = withSuppressiveFire(b, shot.weapon, false);
  assert.equal(enhancedReactionHelps(x, 'B'), false);
  assert.equal(run(shot, b, 40).inputs.burstB, 3);
  assert.equal(enhancedReactionHelps(side(profile(), combi, '1:'), 'B'), true, 'outside the State');
});

test('Suppressive Fire: out of its Fireteam, no Fireteam chip, and the ledger says why (Alex, 2026-12-10)', () => {
  const team = {...rifleSf(), ftSize: 4, ftMax: 5};
  const plain = {...team, suppressiveFire: false};
  // In a team of 4: +1 SD, +1 BS.
  const inTeam = run(shot, plain, 40);
  assert.deepEqual([inTeam.inputs.bonusBurstB, inTeam.inputs.successValueB], [1, 16]);
  assert.ok(fireteamChipHelps(plain, shot.weapon, true, false));
  const solo = withSuppressiveFire(team, shot.weapon, false);
  assert.deepEqual([solo.ftSize, solo.leftFireteam], [1, 4]);
  assert.equal(fireteamChipHelps(solo, shot.weapon, true, false), false);
  const r = run(shot, team, 40);
  assert.deepEqual([r.inputs.burstB, r.inputs.bonusBurstB, r.inputs.successValueB], [3, 0, 12]);
  assert.ok(r.notes.includes('Reactive: Suppressive Fire State: out of its Fireteam of 4, no Fireteam bonus'));
  assert.ok(!run(shot, rifleSf(), 40).notes.some((n) => /Fireteam/.test(n)), 'no team, no note');
});

test('Suppressive Fire x No LoF: No LoF wins, and a Fireteam of 5 doesn\'t lift it for a trooper in the State', () => {
  const blind = {...rifleSf(), noLof: true};
  // Beyond the ZoC No LoF leaves only No ARO: no chip, nothing in SF Mode.
  assert.equal(suppressiveFireHelps(blind, shot.weapon, true, false), false);
  assert.equal(withSuppressiveFire(blind, shot.weapon, false), blind);
  // A team of 5 (Sixth Sense) lifts No LoF, but in the State it'd be out of it.
  const five = {...blind, ftSize: 5, ftMax: 5};
  assert.equal(suppressiveFireHelps(five, shot.weapon, true, false), false);
  assert.equal(withSuppressiveFire(five, shot.weapon, false).ftSize, 5);
});

test('Suppressive Fire x cover: the attacker takes both -3s; the reactive\'s cover still counts', () => {
  const r = run(shot, {...rifleSf(), inCover: true}, 40);
  assert.equal(r.inputs.successValueA, 9);    // BS 12 +3 range -3 cover -3 SF
  assert.equal(run({...shot, inCover: true}, rifleSf(), 40).inputs.successValueB, 9);   // BS 12 +0 SF Mode -3 cover
});

test('Suppressive Fire x Mimetism and the MOD cap: the -3 counts toward the ±12 cap', () => {
  // Mimetism (-6), cover (-3), the rifle at 16-24" (-3), SF (-3): -15, capped at -12.
  const r = run(shot, {...sf(side(mimetic(-6), combi, '1:')), inCover: true}, 60);
  assert.equal(r.inputs.successValueA, 12 + MOD_CAP[0]);
  // Without the State: -12, the cap exactly.
  assert.equal(run(shot, {...side(mimetic(-6), combi, '1:'), inCover: true}, 60).inputs.successValueA, 0);
  // Mimetism alone with SF at 8-16": +3 -6 -3.
  assert.equal(run(shot, sf(side(mimetic(-6), combi, '1:')), 40).inputs.successValueA, 6);
});

test('Suppressive Fire x a Direct Template: the template rolls nothing, the SF shot is B 3', () => {
  const r = run(side(profile(), flamer, '3:'), rifleSf(), 20);
  assert.equal(r.inputs.templateA, true);
  assert.deepEqual([r.inputs.burstB, r.inputs.successValueB], [3, 12]);
});
