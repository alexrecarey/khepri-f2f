// Forward Observer (army/forwardObserver.js): the skill as a BS Attack on WIP
// whose hit is Targeted, with no Saving Roll.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {trooperForwardObserver} from '../army/forwardObserver.js';
import {effectiveTraits} from '../army/traits.js';
import {noSavingRoll, parseWeaponMods, stateCaused} from '../army/weapons.js';
import {calculate, engineInput, isUnopposed} from '../engine/calculate.js';
import {initSync, calculate as runEngine} from '../engine/wasm/khepri_engine.js';
import {fullParams} from '../engine/params.js';
import {render} from '../i18n/message.js';
import {summarize} from '../results/summary.js';
import {tEn} from '../i18n/index.js';
import {defaultWeapon} from './defaultWeapon.js';
import {fireteamHelps, targetedHelps} from './modifiers.js';
import {attackerInZoc, noLofHelps, withNoLofPick} from './noLof.js';
import {assistedFireTraits} from './supportware.js';
import {winState} from './smoke.js';
import {derive, option, profile} from './testFixtures.mjs';
import {SMOKE, W, bsAttack, combi, flamer, immune, label, mimetic, minus3, side, surprise, using, zoneDuel} from './testMatchups.mjs';
import {trooperWeaponLists} from './trooper.js';
import {woundStates} from './woundStates.js';

/** @typedef {import('../types.js').LedgerSide} LedgerSide */
/** @typedef {import('../types.js').Trooper} Trooper */

initSync({module: readFileSync(new URL('../engine/wasm/khepri_engine_bg.wasm', import.meta.url))});

const FO = {id: 59, name: 'Forward Observer'};
/**
 * A WIP 13 Forward Observer with a Combi Rifle, on its skill.
 * @param {Partial<import('../types.js').ProfileRow>} [over]
 */
const observer = (over = {}) => side(profile({wip: 13, ...over, skills: [FO, ...(over.skills ?? [])]}), combi, 'fo');
/** @param {Partial<import('../types.js').ProfileRow>} [over] */
const rifle = (over = {}) => side(profile(over), combi, '1:');
/**
 * @param {import('../types.js').Trooper} a
 * @param {import('../types.js').Trooper} b
 * @param {number} [rangeCm]
 */
const at = (a, b, rangeCm = 40) => derive({active: a, reactive: b, rangeCm});

test('the skill is a weapon choice: B2, no PS, Targeted, no MODs of its own', () => {
  const traits = effectiveTraits(profile({skills: [FO]}), combi);
  const [fo, ...rest] = trooperForwardObserver(traits);
  assert.deepEqual(rest, []);
  assert.deepEqual([fo.key, fo.kind, label(fo)], ['fo', 'bs', 'Forward Observer · B2 · Targeted']);
  assert.deepEqual([noSavingRoll(fo.row), stateCaused(fo.row)], [true, 'Targeted']);
  // After the loadout's weapons in the list.
  assert.deepEqual(trooperWeaponLists(combi, W, traits).weapons.map((w) => w.key), ['1:', 'fo']);
  assert.deepEqual(trooperForwardObserver(effectiveTraits(profile(), combi)), [], 'no skill, no choice');
  assert.deepEqual(fo.mods, parseWeaponMods(), 'no bracketed value read (rules/validateArmy.js stops on one)');
  // The army's own name, the English kept for the rules.
  const es = trooperForwardObserver({skills: [{id: 59, name: 'Observador de Artillería'}], equip: []})[0];
  assert.deepEqual([es.row.name, es.row.en], ['Observador de Artillería', 'Forward Observer']);
});

test('a BS Attack on WIP: Range MODs, the target\'s MODs, B2 in the Active Turn, no Saving Roll', () => {
  const r = at(observer(), rifle());
  assert.equal(r.ok, true);
  const p = r.inputs;
  assert.deepEqual([p.successValueA, p.burstA, p.bonusBurstA, p.ammoA, p.damageA, p.templateA, p.unopposed], [13, 2, 0, 'STATE', 0, false, false]);
  const l = /** @type {LedgerSide} */ (r.ledger.A);
  assert.equal(l.dice, 'B2 SV13');
  assert.equal(l.save, undefined, 'no Saving Roll to explain');
  assert.equal(/** @type {import('../types.js').Section} */ (l.ammo).total, 'Targeted');
  assert.deepEqual(r.notes, ['Active: Forward Observer; a hit leaves the target Targeted, with no Saving Roll']);
  assert.deepEqual(r.warnings, [], 'no Non-lethal warning: the results say Targeted');
  // 0 to 24", -3 to 48", -6 to 96", then out of range.
  assert.deepEqual([60, 61, 120, 121, 240].map((cm) => at(observer(), rifle(), cm).inputs.successValueA), [13, 10, 10, 7, 7]);
  // Mimetism (-3) and cover (-3): it has a target, unlike Smoke.
  assert.equal(at(observer(), side(mimetic(-3), combi, '1:', true)).inputs.successValueA, 7);
});

test('in ARO it is one die, Face to Face against the shot', () => {
  const r = at(rifle(), observer());
  assert.deepEqual([r.inputs.successValueB, r.inputs.burstB, r.inputs.ammoB, r.inputs.unopposed], [13, 1, 'STATE', false]);
  assert.equal(/** @type {LedgerSide} */ (r.ledger.B).dice, 'B1 SV13');
});

test('a Dodge evades it, Face to Face; a Reset doesn\'t', () => {
  const dodge = at(observer(), side(profile(), combi, 'dodge'));
  assert.deepEqual([dodge.inputs.burstA, dodge.inputs.burstB, dodge.inputs.ammoB, dodge.inputs.unopposed], [2, 1, 'DODGE', false]);
  const reset = at(observer(), side(profile({wip: 13}), combi, 'reset'));
  assert.deepEqual([reset.inputs.burstA, reset.inputs.burstB], [2, 0]);
});

test('a hit is Targeted: the win itself, no Saving Roll, so the results read the win chance', () => {
  const a = observer();
  // No save: none per hit, and a Critical only wins (engine/calculate.js).
  const e = engineInput(fullParams(at(a, rifle()).inputs));
  assert.deepEqual([e.savesA, e.critSaveA], [0, false]);
  assert.deepEqual(winState(a, false, null), {state: 'Targeted', onWin: true});
  const [step, ...rest] = woundStates(profile(), null, winState(a, false, null));
  assert.deepEqual(rest, []);
  // Targeted takes nobody out of the fight.
  assert.deepEqual([step.key, render(tEn, step.label), step.onWin, step.outOfFight], ['targeted', 'Targeted', true, false]);
});

test('it is a BS Attack: Fireteam, BS Attack (-X) and Targeted count; no Immunity stops it', () => {
  const team = {...observer(), ftSize: 4};
  const r = at(team, rifle()).inputs;
  assert.deepEqual([r.successValueA, r.bonusBurstA], [14, 1]);
  assert.equal(fireteamHelps(team), true);
  // BS Attack (-3) goes on the opponent's roll, as with any BS Attack: BS 12, +3 range, -3.
  assert.equal(at(observer({skills: [minus3]}), rifle()).inputs.successValueB, 12);
  // Wiki, Targeted State: +3 to any BS Attack against the trooper.
  assert.equal(targetedHelps(observer()), true);
  assert.equal(at(observer(), {...rifle(), targeted: true}).inputs.successValueA, 16);
  // No Saving Roll: Immunity (ARM) / (BTS) have nothing to treat as Normal.
  for (const kind of ['ARM', 'BTS', 'Enhanced']) {
    const i = at(observer(), side(immune(kind), combi, '1:'));
    assert.equal(i.inputs.ammoA, 'STATE', kind);
    assert.deepEqual(i.warnings, [], kind);
  }
});

test('its MODs are capped like any roll\'s: -6 range, Mimetism (-6), cover -3 is -12', () => {
  // 96": -6. WIP 13 - 12 = 1, and the ledger says the cap bit.
  const r = at(observer(), side(mimetic(-6), combi, '1:', true), 240);
  assert.equal(r.inputs.successValueA, 1);
  assert.equal(r.notes[0], 'Active: MODs add up to -15, capped at -12');
  // The target's save MODs don't reach it: nothing to save.
  assert.equal(/** @type {LedgerSide} */ (r.ledger.A).save, undefined);
});

test('never the default weapon while there is another', () => {
  const traits = effectiveTraits(profile({skills: [FO]}), combi);
  for (const role of /** @type {const} */ (['active', 'reactive'])) {
    assert.equal(defaultWeapon(trooperWeaponLists(combi, W, traits).weapons, role)?.key, '1:', role);
    assert.equal(defaultWeapon(trooperWeaponLists(option([]), W, traits).weapons, role)?.key, 'fo', role);
  }
});

// Ruling 2 (Alex, 2026-12-13): a BS Attack, so
// every rule of one reaches it. One case per rule that touches the roll.

test('BS Attack (+1B): B3 in the Active Turn, still B1 in ARO; Surprise Attack\'s MOD goes on the target', () => {
  const plusB = observer({skills: [bsAttack('+1B')]});
  assert.equal(at(plusB, rifle()).inputs.burstA, 3);
  assert.equal(at(rifle(), plusB).inputs.burstB, 1);
  // BS Attack (+1SD): a Special Die.
  assert.equal(at(observer({skills: [bsAttack('+1SD')]}), rifle()).inputs.bonusBurstA, 1);
  // Surprise Attack (-3) on the opponent's roll: BS 12, +3 range, -3.
  const r = at(using(observer({skills: [surprise('-3')]})), rifle());
  assert.equal(r.inputs.successValueB, 12);
});

/**
 * A REM running a Supportware, as resolveSelection leaves it.
 * @param {Trooper} s
 * @param {'assistedFire' | 'enhancedReaction'} id
 * @returns {Trooper}
 */
const running = (s, id) => ({
  ...s, canSupportware: true, supportware: id,
  ...(id === 'assistedFire' && {traits: assistedFireTraits(/** @type {import('../types.js').Traits} */ (s.traits))}),
});

test('Supportware: Enhanced Reaction makes it B2 in ARO (Alex, 2026-12-04: always B2); Assisted Fire ignores cover', () => {
  const rem = observer({type: 'REM'});
  assert.equal(at(rifle(), running(rem, 'enhancedReaction')).inputs.burstB, 2);
  // Marksmanship from Assisted Fire: no -3 for the target's cover. WIP 13.
  assert.equal(at(running(rem, 'assistedFire'), side(profile(), combi, '1:', true)).inputs.successValueA, 13);
  assert.equal(at(rem, side(profile(), combi, '1:', true)).inputs.successValueA, 10);
});

test('No LoF: the target out of its LoF Dodges at -3 or takes No ARO; an observer out of LoF can\'t pick it in ARO', () => {
  const fo = observer();
  const blind = {...side(profile({ph: 12}), combi, 'dodge'), noLof: true};
  assert.equal(noLofHelps(blind, fo.weapon, true, true), true, 'it needs LoF, like any shot');
  // Inside the ZoC: the Dodge at -3 (PH 12).
  assert.equal(derive({active: fo, reactive: withNoLofPick(blind, fo.weapon, attackerInZoc('B', 20, null)), rangeCm: 20}).inputs.successValueB, 9);
  // Beyond it: No ARO is all it has.
  const far = derive({active: fo, reactive: withNoLofPick(blind, fo.weapon, attackerInZoc('B', 40, null)), rangeCm: 40});
  assert.equal(far.inputs.burstB, 0);
  // Forward Observer picked in ARO with the chip on reads as the Dodge it may still make.
  const observing = {...observer(), noLof: true};
  assert.equal(withNoLofPick(observing, rifle().weapon, true).weapon?.kind, 'dodge');
});

test('Smoke zone: no LoF through it, so it can\'t be declared', () => {
  const r = zoneDuel(observer(), rifle(), SMOKE);
  assert.equal(r.inputs.burstA, 0);
  assert.ok(r.notes.includes("Active: no line of fire through Smoke; its attack can't be declared"), r.notes.join(' | '));
});

test('Direct Template against it: not Face to Face; each rolls on its own, and Targeted is the observer\'s own success', () => {
  const fo = observer();
  const r = at(fo, side(profile(), flamer, '3:'), 20);
  const p = fullParams(r.inputs);
  assert.equal(isUnopposed(p), true);
  const targets = {active: woundStates(profile(), null, winState(fo, true, null)), reactive: woundStates(profile(), null)};
  const s = /** @type {import('../types.js').Summary} */ (summarize(calculate(p, runEngine), targets, p));
  const own = /** @type {NonNullable<typeof s.attacks>} */ (s.attacks).active;
  assert.equal(render(tEn, /** @type {import('../types.js').Message} */ (own.state)), 'Targeted');
  // Every success is Targeted: no Saving Roll to pass.
  assert.ok(own.wounded > 0);
  assert.equal(own.saved, 0);
  assert.equal(own.wounded, 1 - own.miss);
});
