// A Dodge or a Reset as calculator inputs: one roll that causes no Saving
// Rolls, as the lines it adds up to (lines.js); and the empty inputs of a
// side that rolls nothing. ctx: matchup.js deriveInputs.
import {weaponNameMsg} from '../army/names.js';
import {ZERO_PAIN} from '../army/hacking.js';
import {isEvasion} from '../army/weapons.js';
import {
  LIMITS, bangbombMod, dodgeExtras, evades, fireteamBonuses, hackedResetMod, immADodgeMod, targetedResetMod,
} from './modifiers.js';
import {attackerInZoc, noLofDodgeMods} from './noLof.js';
import {SIDES, other} from '../lib/side.js';
import {clamp} from '../lib/clamp.js';
import {msg} from '../i18n/message.js';
import {compact, line, note, section, statLabel, svSection} from './lines.js';

/** @typedef {import('../types.js').Side} Side */
/** @typedef {import('../types.js').Ctx} Ctx */
/** @typedef {import('../types.js').Trooper} Trooper */
/** @typedef {import('../types.js').Attacker} Attacker */
/** @typedef {import('../types.js').Line} Line */
/** @typedef {import('../types.js').Params} Params */
/** @typedef {import('../types.js').Evader} Evader */

// Why a Dodge MOD is struck: the reason keys its rules return, worded.
const STRUCK_BY = {template: msg('ledger.templateWeapon'), sixthSense: msg('skill.sixthSenseDodge')};
/** @param {keyof typeof STRUCK_BY | null} key */
const struckBy = (key) => (key ? STRUCK_BY[key] : null);

// A Dodge: one PH roll (Dodge MODs, Bangbomb, IMM-A, No LoF and the Fireteam's +1 included,
// Dodge (+1SD) as Special Dice) that causes no Saving Rolls. `incoming`: the
// weapon being Dodged, if any (null when the attacker has no line of fire).
/**
 * @param {Evader} x
 * @param {Trooper | null} y
 * @param {Side} side
 * @param {import('../types.js').Choice | null | undefined} incoming
 * @param {Ctx} ctx
 * @returns {import('../types.js').Roll}
 */
function dodgeInputs(x, y, side, incoming, ctx) {
  const d = dodgeExtras(x.traits);
  const ft = fireteamBonuses(x.ftSize).dodge;
  const o = other(side);
  // Bangbomb on: struck where it can't help (a template).
  const bang = bangbombMod(x, incoming);
  // No LoF reads the declared attack, even one a zone blocks (Alex,
  // 2026-12-03): the chip, its limits and this -3 agree. The blocked
  // attacker's opposing MODs stay off (incoming is null then).
  const noLof = noLofDodgeMods(x, y?.weapon, side === 'B', attackerInZoc(side, ctx.rangeCm, ctx.rangeCmB));
  const lines = compact([
    // Dodge (PH=14) replaces the Attribute, so it isn't a MOD (MOD_CAP).
    d.ph !== null ? line(d.ph, msg('ledger.dodgePh', {ph: d.ph}), side) : line(x.profile.ph ?? 0, statLabel(x, 'ph'), null),
    d.mod && line(d.mod, msg('skill.dodgeMod', {mod: `+${d.mod}`}), side),
    ft && line(ft, msg('ledger.fireteam', {size: x.ftSize}), side),
    bang && line(bang.value, msg('equip.bangbombMod', {mod: `+${bang.value}`}), side, struckBy(bang.struckBy)),
    immADodgeMod(x) && line(immADodgeMod(x), msg('chip.immA'), side),
    noLof.lof && line(noLof.lof, msg('chip.noLof'), side, struckBy(noLof.struckBy)),
    noLof.silent && line(noLof.silent, msg('trait.silentMod', {mod: noLof.silent}), o, struckBy(noLof.struckBy)),
    ...(y && incoming ? ctx.opposing[side] : []),
  ]);
  const {sv, notes} = svSection(lines, side);
  const sd = section(d.sd ? [line(d.sd, msg('ledger.dodgeSd'), side)] : []);
  // Computed keys: tsc sees an index signature, so the shape is stated.
  const inputs = /** @type {Partial<Params>} */ ({
    [`ammo${side}`]: 'DODGE',
    [`burst${side}`]: 1,
    [`bonusBurst${side}`]: clamp(LIMITS.bonusBurst, /** @type {number} */ (sd.total)),
    [`successValue${side}`]: sv.total,
    [`cont${side}`]: false,
    [`shock${side}`]: false,
    [`template${side}`]: false,
  });
  return {inputs, lines: {kind: 'dodge', sv, sd}, notes};
}

// A Reset: one WIP roll against a Comms Attack (the opponent's BS Attack
// (-X), Surprise Attack, Targeted and the Hacked chip included) that causes no Saving
// Rolls, like a Dodge. Zero Pain: two WIP rolls, in either turn.
/**
 * @param {Evader} x
 * @param {Trooper | null} y
 * @param {Side} side
 * @param {Ctx} ctx
 * @returns {import('../types.js').Roll}
 */
function resetInputs(x, y, side, ctx) {
  const lines = compact([
    line(x.profile.wip ?? 0, statLabel(x, 'wip'), null),
    targetedResetMod(x) && line(targetedResetMod(x), msg('chip.targeted'), side),
    hackedResetMod(x) && line(hackedResetMod(x), msg('chip.hacked'), side),
    ...(y ? ctx.opposing[side] : []),
  ]);
  const {sv, notes} = svSection(lines, side);
  const inputs = /** @type {Partial<Params>} */ ({
    [`ammo${side}`]: 'DODGE',
    [`burst${side}`]: x.weapon.zeroPain ? ZERO_PAIN.burst : 1,
    [`bonusBurst${side}`]: 0,
    [`successValue${side}`]: sv.total,
    [`cont${side}`]: false,
    [`shock${side}`]: false,
    [`template${side}`]: false,
  });
  return {inputs, lines: {kind: 'reset', sv}, notes};
}

// A Dodge or Reset that can't evade the attack it faces (modifiers.js
// evades) isn't rolled against it: the attack is a Normal Roll. Against
// Smoke it is rolled, on its own next to the throw (rules/smoke.js
// smokeNotOpposed), so with no opposing MODs.
/**
 * @param {Evader} x
 * @param {Trooper | null} y
 * @param {Side} side
 * @param {import('../types.js').Choice | null | undefined} incoming the other side's weapon, null when it has no line of fire
 * @param {Ctx} ctx
 * @returns {import('../types.js').Roll}
 */
export function evadeInputs(x, y, side, incoming, ctx) {
  const reset = x.weapon.kind === 'reset';
  if (!evades(x, incoming)) {
    // Only an attack (a weapon) can't be evaded.
    const weapon = weaponNameMsg(/** @type {import('../types.js').WeaponEntry} */ (incoming));
    return {
      inputs: noLofInputs(side),
      lines: {kind: 'none', reason: msg(reset ? 'ledger.resetOnlyComms' : 'ledger.dodgeNotComms')},
      notes: [note(side, reset ? 'note.resetOnlyComms' : 'note.dodgeNotComms', {weapon})],
    };
  }
  if (reset) return resetInputs(x, y, side, ctx);
  return dodgeInputs(x, y, side, incoming, ctx);
}

// No LoF through Smoke / White Noise, or a program the target isn't a valid
// target for: the side's attack never happens, so it rolls nothing (like No ARO).
/**
 * @param {Side} side
 * @returns {Partial<Params>}
 */
export function noLofInputs(side) {
  return /** @type {Partial<Params>} */ ({[`burst${side}`]: 0, [`bonusBurst${side}`]: 0, [`shock${side}`]: false, [`template${side}`]: false});
}

// Whether side's Dodge succeeds when nobody wins: against a Direct Template
// the Dodge rolls alone and only cancels the template's hits, which the
// engine scores as neither side winning (engine-rs template_roll).
/**
 * @param {Partial<Params> | null | undefined} p the engine params
 * @param {Side} side the Dodging side
 */
export const dodgeWinsByNone = (p, side) => Boolean(p?.[`template${other(side)}`]);

// The side that Dodges the other's Direct Template, or null. Its chance to
// dodge is the chance nobody wins (dodgeWinsByNone).
/**
 * @param {Partial<Params> | null | undefined} p the engine params
 * @returns {Side | null}
 */
export const templateDodger = (p) => SIDES.find((side) => dodgesByAmmo(p, side) && dodgeWinsByNone(p, side)) ?? null;

// Side evades by its engine params: a Dodge or a Reset rolls DODGE
// ammunition (dodgeInputs, resetInputs), and so does Classic's Dodge button.
/**
 * @param {Partial<Params> | null | undefined} p the engine params
 * @param {Side} side
 */
export const dodgesByAmmo = (p, side) => p?.[`ammo${side}`] === 'DODGE';

// What side's roll is, as the not-opposed results title it: a Dodge, a
// Reset, or null (an attack). The Matchup's ledger says which; Classic has
// none, so a side with DODGE ammunition is a Dodge there.
/**
 * @param {Partial<Params> | null | undefined} p the engine params
 * @param {Side} side
 * @param {import('../types.js').Ledger | null | undefined} sides the ledger's sides, or null (Classic)
 * @returns {'dodge' | 'reset' | null}
 */
export function evasionOf(p, side, sides) {
  const l = sides?.[side];
  if (isEvasion(l)) return l.kind;
  return !sides && dodgesByAmmo(p, side) ? 'dodge' : null;
}
