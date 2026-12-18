// Close combat: CC weapons, Martial Arts, Natural Born Warrior, and what
// shooting MODs don't do to a CC Attack. Every case also checks that "How the
// dice were built" adds up to the same numbers, line by line.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EQUIP, SKILL} from '../army/ids.js';
import {effectiveTraits} from '../army/traits.js';
import {bsWeapons, ccWeapons} from '../army/weapons.js';
import {ccAttackMods} from './closeCombat.js';
import {tEn} from '../i18n/index.js';
import {render} from '../i18n/message.js';
import {deriveInputs as deriveRaw} from './matchup.js';
import {winState} from './smoke.js';
import {woundStates} from './woundStates.js';
import {derive as checked, deriveInputs, profile as baseProfile} from './testFixtures.mjs';
import {label} from './testMatchups.mjs';

/** @typedef {import('../types.js').WeaponRow} WeaponRow */
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */
/** @typedef {import('../types.js').ProfileRow} ProfileRow */
/** @typedef {import('../types.js').OptionRow} OptionRow */
/** @typedef {import('../types.js').TraitRef} TraitRef */
/** @typedef {import('../types.js').Trooper} Trooper */
/** @typedef {import('../types.js').Side} Side */
/** @typedef {import('../types.js').Line} Line */
/** @typedef {import('../types.js').Ledger} Ledger */
/** @typedef {import('../types.js').LedgerSide} LedgerSide */
/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */

import {pseudoWeapons, trooperCcWeapons, trooperWeapons} from './trooper.js';

// Rows in army.json form (the columns the rules read).
const RIFLE = [{to: 40, mod: 3}, {to: 80, mod: -3}, {to: 120, mod: -6}];
const W = /** @type {Record<string, WeaponRow[]>} */ ({
  1: [{name: 'Combi Rifle', mode: null, burst: 3, dmg: 7, ranges: RIFLE, ammo: ['N'], save: {attr: 'ARM'}, saveRolls: 1, props: []}],
  5: [{name: 'CC Weapon', mode: null, burst: 1, dmg: 8, ranges: null, ammo: ['N'], save: {attr: 'ARM'}, saveRolls: 1, props: ['CC']}],
  11: [{name: 'DA CC Weapon', mode: null, burst: 1, dmg: 8, ranges: null, ammo: ['DA'], save: {attr: 'ARM'}, saveRolls: 2, props: ['Anti-materiel', 'CC']}],
  6: [{name: 'AP CC Weapon', mode: null, burst: 1, dmg: 8, ranges: null, ammo: ['AP'], save: {attr: 'ARM', halved: true}, saveRolls: 1, props: ['CC']}],
  8: [{name: 'EXP CC Weapon', mode: null, burst: 1, dmg: 8, ranges: null, ammo: ['Exp'], save: {attr: 'ARM'}, saveRolls: 3, props: ['Anti-materiel', 'CC']}],
  227: [{name: 'AP + EXP CC Weapon', mode: null, burst: 1, dmg: 8, ranges: null, ammo: ['AP', 'Exp'], save: {attr: 'ARM', halved: true}, saveRolls: 3, props: ['Anti-materiel', 'CC']}],
  17: [{name: 'D-Charges', mode: 'CC Mode', burst: 1, dmg: 6, ranges: null, ammo: ['AP', 'Exp'], save: {attr: 'ARM', halved: true}, saveRolls: 3, props: ['Anti-materiel', 'CC', 'Disposable (3)', 'Improvised', '[*]']}],
  71: [{name: 'PARA CC Weapon', mode: null, burst: 1, dmg: null, ranges: null, ammo: ['PARA'], save: {attr: 'PH', mod: -6}, saveRolls: 1, props: ['CC', 'Non-lethal', 'State: IMM-A']}],
  149: [
    {name: 'Vorpal CC Weapon', mode: 'BS Mode', burst: 1, dmg: 8, ranges: [{to: 20, mod: 3}], ammo: ['N'], save: {attr: 'ARM', armZero: true}, saveRolls: 1, props: ['BS Weapon (PH)', 'State: Dead', '[*]']},
    {name: 'Vorpal CC Weapon', mode: 'CC Mode', burst: 1, dmg: 8, ranges: null, ammo: ['N'], save: {attr: 'ARM', armZero: true}, saveRolls: 1, props: ['CC', 'State: Dead', '[*]']},
  ],
});

/**
 * @param {number} id
 * @param {...string} extra
 * @returns {TraitRef}
 */
const skill = (id, ...extra) => ({id, name: String(id), ...(extra.length ? {extra} : {})});
// By level; there is no level 0.
const MA = /** @type {number[]} */ ([null, SKILL.MARTIAL_ARTS_L1, SKILL.MARTIAL_ARTS_L2, SKILL.MARTIAL_ARTS_L3, SKILL.MARTIAL_ARTS_L4, SKILL.MARTIAL_ARTS_L5]);
// A fighter: CC 15 so a CC Attack rolls.
/**
 * @param {Partial<ProfileRow>} [over]
 * @returns {ProfileRow}
 */
const profile = (over = {}) => baseProfile({cc: 15, ...over});
/** @type {TraitRef[]} */
const LOADOUT = [{id: 1, name: 'Combi Rifle'}, {id: 11, name: 'DA CC Weapon', extra: ['PS=6']}];
/**
 * A trooper using `key`: a weapon key, 'cc' for its first CC weapon, 'dodge'.
 * @param {string} key
 * @param {Partial<ProfileRow> & {weapons?: TraitRef[]}} [stats] the profile's, plus the loadout's weapons
 * @param {Partial<ResolvedSide>} [over]
 * @returns {Trooper}
 */
function trooper(key, {skills = [], weapons = LOADOUT, ...rest} = {}, over = {}) {
  const p = profile({skills, ...rest});
  const o = /** @type {OptionRow} */ ({id: 1, name: 'O', weapons, skills: /** @type {TraitRef[]} */ ([]), equip: /** @type {TraitRef[]} */ ([])});
  const traits = effectiveTraits(p, o);
  const all = [...trooperWeapons(o, W, traits), ...trooperCcWeapons(o, W, traits), ...pseudoWeapons(traits)];
  const weapon = key === 'cc' ? trooperCcWeapons(o, W, traits)[0] : all.find((w) => w.key === key);
  return /** @type {Trooper} */ ({profile: p, option: o, traits, weapon, inCover: false, ftSize: 1, ...over});
}

// Both sides roll in every case here, at the default distance; the ledger
// is checked against every number (testFixtures.mjs derive).
/** @param {Partial<Parameters<typeof deriveRaw>[0]> & {active: Trooper, reactive: Trooper}} args */
function derive(args) {
  const r = checked({rangeCm: 40, ...args});
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r;
}

test('CC weapons are listed apart from BS weapons, a CC Mode included', () => {
  // A loadout's weapons, by id (the names the rows carry).
  const o = /** @type {OptionRow} */ ({weapons: [{id: 1}, {id: 5}, {id: 149}, {id: 71, extra: ['-6']}]});
  assert.deepEqual(bsWeapons(o, W).map((w) => w.key), ['1:', '149:BS Mode']);
  const cc = ccWeapons(o, W);
  assert.deepEqual(cc.map((w) => w.key), ['5:', '149:CC Mode', '71:']);
  assert.ok(cc.every((w) => w.kind === 'cc'));
  // PARA CC Weapon (-6): the opponent's MOD, not the user's.
  assert.equal(cc[2].mods.opponent, -6);
  assert.equal(cc[2].mods.sv, 0);
});

test('a CC Attack rolls CC with the loadout PS; Martial Arts L2 gives +3 and -3 to the opponent', () => {
  const {inputs} = derive({active: trooper('cc', {cc: 20, skills: [skill(MA[2])]}), reactive: trooper('cc', {cc: 14})});
  assert.equal(inputs.successValueA, 23);
  assert.equal(inputs.successValueB, 11);
  assert.equal(inputs.damageA, 6);
  assert.equal(inputs.ammoA, 'DA');
  assert.equal(inputs.burstA, 1);
  assert.equal(inputs.bonusBurstA, 0);
});

test('Martial Arts L3 / L4 / L5 dice, in both turns', () => {
  /**
   * @param {number} lvl
   * @param {Side} side
   */
  const ma = (lvl, side) => {
    const x = trooper('cc', {skills: [skill(MA[lvl])]});
    const y = trooper('cc');
    return side === 'A' ? derive({active: x, reactive: y}).inputs : derive({active: y, reactive: x}).inputs;
  };
  assert.deepEqual([ma(3, 'A').burstA, ma(3, 'A').bonusBurstA], [1, 1]);
  assert.deepEqual([ma(4, 'A').burstA, ma(4, 'A').bonusBurstA], [2, 0]);
  assert.deepEqual([ma(5, 'B').burstB, ma(5, 'B').bonusBurstB], [2, 1]);
  assert.equal(ma(1, 'A').successValueA, 15);
  assert.equal(ma(1, 'A').successValueB, 12);
});

test('in ARO a CC Attack is one die: loadout and CC Attack +B count only in the Active Turn', () => {
  const weapons = [{id: 11, name: 'DA CC Weapon', extra: ['+1B']}];
  const x = () => trooper('cc', {weapons, skills: [skill(SKILL.CC_ATTACK, '+1B')]});
  assert.equal(derive({active: x(), reactive: trooper('cc')}).inputs.burstA, 3);
  assert.equal(derive({active: trooper('cc'), reactive: x()}).inputs.burstB, 1);
});

test('range, cover and Mimetism do not touch a CC Attack; the shooter keeps its range and the target its Mimetism', () => {
  const ninja = trooper('cc', {cc: 20, skills: [skill(SKILL.MIMETISM, '-6')]}, {inCover: true});
  const shooter = trooper('1:', {}, {inCover: true});
  const {inputs} = derive({active: ninja, reactive: shooter, rangeCm: 120});
  // Ninja: CC 20, nothing from range, cover or the shooter.
  assert.equal(inputs.successValueA, 20);
  // Shooter: BS 12, -6 at 80-120, -6 Mimetism, -3 cover (it's a BS Attack).
  assert.equal(inputs.successValueB, 0);
  const near = derive({active: ninja, reactive: shooter, rangeCm: 40}).inputs;
  assert.equal(near.successValueB, 12 + 3 - 6 - 3);
  // The shooter in cover gets no +3 to its save against the CC Attack;
  // the Ninja in cover keeps it against the shot.
  assert.equal(near.armB, 2);
  assert.equal(near.armA, 2 + 3);
});

test('both sides in CC: the distance changes nothing', () => {
  /** @param {number} rangeCm */
  const at = (rangeCm) => derive({active: trooper('cc', {skills: [skill(MA[3])]}), reactive: trooper('cc'), rangeCm}).inputs;
  assert.deepEqual(at(20), at(240));
});

test('Natural Born Warrior ignores the attacker negative MODs only when it answers in CC', () => {
  const ninja = () => trooper('cc', {skills: [skill(MA[3]), skill(SKILL.SURPRISE_ATTACK, '-3')]}, {surpriseAttack: true});
  /** @param {string} key */
  const nbw = (key) => trooper(key, {cc: 16, skills: [skill(SKILL.NATURAL_BORN_WARRIOR)]});
  const r = derive({active: ninja(), reactive: nbw('cc')});
  assert.equal(r.inputs.successValueB, 16);
  assert.deepEqual(/** @type {import('../types.js').Section} */ (/** @type {LedgerSide} */ (r.ledger.B).sv).lines.filter((l) => l.struck).map((l) => l.struck), ['Natural Born Warrior', 'Natural Born Warrior']);
  // Dodging or shooting, NBW does nothing.
  assert.equal(derive({active: ninja(), reactive: nbw('dodge')}).inputs.successValueB, 12 - 6);
  assert.equal(derive({active: ninja(), reactive: nbw('1:')}).inputs.successValueB, 12 + 3 - 6);
  // It only protects the target of a CC Attack: a shot gets no such help.
  const shot = trooper('1:', {skills: [skill(SKILL.SURPRISE_ATTACK, '-3')]}, {surpriseAttack: true});
  assert.equal(derive({active: shot, reactive: nbw('cc')}).inputs.successValueB, 16 - 3);
});

test('Martial Arts -3 applies to a Dodge, unless the dodger has Sixth Sense', () => {
  const ma = trooper('cc', {skills: [skill(MA[2])]});
  assert.equal(derive({active: ma, reactive: trooper('dodge')}).inputs.successValueB, 9);
  assert.equal(derive({active: ma, reactive: trooper('dodge', {skills: [skill(SKILL.SIXTH_SENSE)]})}).inputs.successValueB, 12);
});

test('BS Attack (-X) is for shots: not on the opponent of the trooper CC attacking', () => {
  /** @param {string} key */
  const x = (key) => trooper(key, {skills: [skill(SKILL.BS_ATTACK, '-3')]});
  assert.equal(derive({active: x('cc'), reactive: trooper('cc')}).inputs.successValueB, 15);
  assert.equal(derive({active: x('1:'), reactive: trooper('cc')}).inputs.successValueB, 12);
});

test('CC Attack skill: +X to itself, -X to the opponent, AP on every CC weapon', () => {
  const x = trooper('cc', {skills: [skill(SKILL.CC_ATTACK, '+3'), skill(SKILL.CC_ATTACK, '-6'), skill(SKILL.CC_ATTACK, 'AP')]});
  const {inputs, ledger} = derive({active: x, reactive: trooper('cc', {arm: 5})});
  assert.equal(inputs.successValueA, 18);
  assert.equal(inputs.successValueB, 9);
  assert.equal(inputs.armB, 3);
  assert.ok(/** @type {import('../types.js').Section} */ (/** @type {LedgerSide} */ (ledger.A).ammo).lines.some((l) => l.label === 'AP' && l.by === 'A'));
});

test('MODs to a CC Attack are capped at -12', () => {
  const x = trooper('cc', {skills: [skill(MA[2]), skill(SKILL.CC_ATTACK, '-6'), skill(SKILL.SURPRISE_ATTACK, '-6')]}, {surpriseAttack: true});
  const weapons = [{id: 17, name: 'D-Charges'}];
  // D-Charges are Improvised: -6, then -3 -6 -6 from the opponent = -21, capped.
  assert.equal(derive({active: x, reactive: trooper('cc', {cc: 20, weapons})}).inputs.successValueB, 8);
});

test('PARA CC Weapon: the target saves on PH-6, and its (-X) goes on the opponent', () => {
  const para = trooper('cc', {weapons: [{id: 71, name: 'PARA CC Weapon', extra: ['-3']}]});
  const {inputs} = derive({active: para, reactive: trooper('cc', {ph: 14})});
  assert.equal(inputs.damageA, 0);
  assert.equal(inputs.armB, 8);
  assert.equal(inputs.successValueB, 12);
});

test('State: Dead (Vorpal CC Weapon, both modes): a failed save is Dead, unless Immunity (ARM) / (Enhanced) ignores the Trait', () => {
  const weapons = [{id: 149, name: 'Vorpal CC Weapon'}];
  const immunity = (/** @type {string} */ kind) => ({arm: 5, skills: [skill(SKILL.IMMUNITY, kind)]});
  const dead = 'Active: Vorpal CC Weapon; a failed save is Dead, whatever the VITA or STR (no Unconscious, NWI or Dogged)';
  for (const key of ['149:CC Mode', '149:BS Mode']) {
    /** @param {Parameters<typeof trooper>[1]} target */
    const vs = (target) => {
      const [active, reactive] = [trooper(key, {weapons}), trooper('cc', target)];
      const r = derive({active, reactive, rangeCm: 20});
      return {state: winState(active, false, reactive).state, notes: r.notes, arm: r.inputs.armB};
    };
    for (const target of [{arm: 5}, {arm: 5, w: 3, str: true}, immunity('BTS'), immunity('Shock')]) {
      assert.deepEqual(vs(target), {state: 'Dead', notes: [dead], arm: 0}, `${key} ${JSON.stringify(target)}`);
    }
    for (const kind of ['ARM', 'Enhanced']) {
      assert.deepEqual(vs(immunity(kind)), {state: null, notes: [`Active: target has Immunity (${kind}); ARM=0, State: Dead ignored`], arm: 5}, `${key} ${kind}`);
    }
  }
});

// What the target's results show: the whole chain, winState into
// woundStates, as the Matchup screen builds it.
/**
 * @param {Trooper} active
 * @param {Trooper} reactive
 */
const statesFor = (active, reactive) =>
  woundStates(reactive.profile, reactive.traits, winState(active, false, reactive)).map((s) => render(tEn, s.label));
const VORPAL = [{id: 149, name: 'Vorpal CC Weapon'}];

test('State: Dead: Dead with No Wound Incapacitation, Dogged or Remote Presence, which a plain CC Weapon goes through (Alex, 2026-12-18)', () => {
  const vorpal = trooper('149:CC Mode', {weapons: VORPAL});
  const plain = trooper('cc', {weapons: [{id: 5, name: 'CC Weapon'}]});
  for (const id of [SKILL.NWI, SKILL.DOGGED, SKILL.REMOTE_PRESENCE]) {
    for (const w of [1, 2]) {
      const target = trooper('cc', {arm: 3, w, skills: [skill(id)]});
      assert.notDeepEqual(statesFor(plain, target), ['Dead'], `${id} W${w}, CC Weapon`);
      assert.deepEqual(statesFor(vorpal, target), ['Dead'], `${id} W${w}`);
    }
  }
});

test('State: Dead: Vulnerability to the weapon cancels Immunity (ARM), so a failed save is Dead again', () => {
  const vorpal = trooper('149:CC Mode', {weapons: VORPAL});
  const immune = [skill(SKILL.IMMUNITY, 'ARM')];
  assert.deepEqual(statesFor(vorpal, trooper('cc', {arm: 3, skills: immune})), ['Unconscious', 'Dead']);
  const target = trooper('cc', {arm: 3, skills: [...immune, skill(SKILL.VULNERABILITY, 'Vorpal')]});
  assert.deepEqual(statesFor(vorpal, target), ['Dead']);
  const r = derive({active: vorpal, reactive: target, rangeCm: 20});
  assert.equal(r.inputs.armB, 0);
  assert.ok(r.notes.includes('Active: Vorpal CC Weapon; a failed save is Dead, whatever the VITA or STR (no Unconscious, NWI or Dogged)'), r.notes.join(' | '));
});

test('Smoke does not stop a CC Attack', () => {
  const r = derive({active: trooper('cc'), reactive: trooper('cc'), zones: {smoke: true}});
  assert.equal(r.inputs.burstA, 1);
  assert.equal(r.inputs.successValueA, 15);
});

test('allies in contact: +1 B each, in both turns', () => {
  /** @param {number} n */
  const x = (n) => trooper('cc', {}, {ccAllies: n});
  assert.equal(derive({active: x(2), reactive: trooper('cc')}).inputs.burstA, 3);
  // In ARO too, on top of the one die.
  assert.equal(derive({active: trooper('cc'), reactive: x(2)}).inputs.burstB, 3);
});

test('allies in contact: at most 3 around a 25 mm base (S1-S2), 5 around a larger one', () => {
  const x = trooper('cc', {}, {ccAllies: 5});
  assert.equal(derive({active: x, reactive: trooper('cc', {s: 2})}).inputs.burstA, 4);
  assert.equal(derive({active: x, reactive: trooper('cc', {s: 3})}).inputs.burstA, 6);
});

test('allies and Martial Arts L4 together are capped at B6', () => {
  const x = trooper('cc', {skills: [skill(MA[4])]}, {ccAllies: 5});
  const r = derive({active: x, reactive: trooper('cc', {s: 6})});
  assert.equal(r.inputs.burstA, 6);
  assert.ok(/** @type {import('../types.js').Section} */ (/** @type {LedgerSide} */ (r.ledger.A).burst).lines.some((l) => /caps at 6/.test(/** @type {string} */ (l.label))));
});

test('a shot with BS Attack (-3) at a trooper charging in CC: -3 applies, Natural Born Warrior or not', () => {
  // NBW needs the trooper to be the target of a CC Attack; this is a shot.
  const shooter = trooper('1:', {skills: [skill(SKILL.BS_ATTACK, '-3')]});
  const charger = trooper('cc', {cc: 16, skills: [skill(SKILL.NATURAL_BORN_WARRIOR)]});
  const r = derive({active: charger, reactive: shooter});
  assert.equal(r.inputs.successValueA, 13);
  assert.ok(/** @type {import('../types.js').Section} */ (/** @type {LedgerSide} */ (r.ledger.A).sv).lines.some((l) => l.label === 'BS Attack (-3)' && !l.struck));
});

test('AP, DA, EXP and AP + EXP CC Weapons: labels and what their hits do', () => {
  /** @type {[number, string, string, string, string, number][]} */
  const cases = [
    // [weapon id, name, label ammo, dice tag, engine ammo, target ARM 5 after AP]
    [6, 'AP CC Weapon', 'AP', ' AP', 'N', 3],
    [11, 'DA CC Weapon', 'DA', ' DA', 'DA', 5],
    [8, 'EXP CC Weapon', 'EXP', ' EXP', 'EXP', 5],
    [227, 'AP + EXP CC Weapon', 'AP+EXP', ' AP EXP', 'EXP', 3],
  ];
  for (const [id, name, ammo, tag, engine, arm] of cases) {
    const x = trooper('cc', {weapons: [{id, name, extra: ['PS=5']}]});
    assert.equal(label(/** @type {WeaponEntry} */ (x.weapon)), `${name} · B1 · PS5 · ${ammo}`);
    const {inputs, ledger} = derive({active: x, reactive: trooper('cc', {arm: 5})});
    assert.equal(/** @type {LedgerSide} */ (ledger.A).dice, `CC B1 SV15 PS${5 + arm}${tag}`, name);
    assert.equal(inputs.ammoA, engine, name);
    assert.equal(inputs.armB, arm, name);
  }
});

test('Berserk (+X): the MOD goes on the CC Attack, in the Active Turn only', () => {
  /**
   * @param {string} key
   * @param {boolean} [berserk]
   */
  const x = (key, berserk = true) => trooper(key, {skills: [skill(SKILL.BERSERK, '+6'), skill(MA[3])]}, {berserk});
  const r = derive({active: x('cc'), reactive: trooper('cc')});
  assert.equal(r.inputs.successValueA, 15 + 6 + 3);
  // +1 SD (Martial Arts L3) still applies.
  assert.equal(r.inputs.bonusBurstA, 1);
  assert.ok(/** @type {import('../types.js').Section} */ (/** @type {LedgerSide} */ (r.ledger.A).sv).lines.some((l) => l.label === 'Berserk (+6)'));
  // Not declared, in ARO, or with a gun: nothing.
  assert.equal(derive({active: x('cc', false), reactive: trooper('cc')}).inputs.successValueA, 18);
  assert.equal(derive({active: trooper('cc'), reactive: x('cc')}).inputs.successValueB, 15 + 3);
  assert.equal(derive({active: x('1:'), reactive: trooper('cc')}).inputs.successValueA, 12 + 3);
});

test('plain Berserk changes nothing on the roll', () => {
  const x = trooper('cc', {skills: [skill(SKILL.BERSERK)]}, {berserk: true});
  const r = derive({active: x, reactive: trooper('cc')});
  assert.equal(r.inputs.successValueA, 15);
  assert.ok(/** @type {import('../types.js').Section} */ (/** @type {LedgerSide} */ (r.ledger.A).sv).lines.some((l) => l.label === 'Berserk' && l.value === 0));
  // ccAttackMods itself speaks in descriptors.
  assert.deepEqual(ccAttackMods(/** @type {import('../types.js').Attacker} */ (x), true), [{value: 0, label: {key: 'skill.berserk'}}]);
});

test('MSV3 always ignores a CC Surprise Attack; MSV1 and MSV2 do not', () => {
  const infiltrator = {...trooper('cc', {skills: [skill(SKILL.SURPRISE_ATTACK, '-3')]}), surpriseAttack: true};
  /** @param {1 | 2 | 3} level */
  const target = (level) => trooper('cc', {equip: [{id: EQUIP[`MSV${level}`], name: `Multispectral Visor L${level}`}]});
  const r = derive({active: infiltrator, reactive: target(3)});
  assert.equal(r.inputs.successValueB, 15);                    // CC 15, no -3
  assert.ok(r.notes.includes("Reactive: MSV3; the opponent's Surprise Attack (-3) has no effect"), r.notes.join(' | '));
  assert.equal(derive({active: infiltrator, reactive: target(2)}).inputs.successValueB, 12);
  assert.equal(derive({active: infiltrator, reactive: target(1)}).inputs.successValueB, 12);
});
