// The classic calculator's rules: what each side's inputs show, and the save
// it forces as one number. Pure; used by the reducer, the URL and the screen.
import {AMMO, isUnopposed} from '../engine/calculate.js';
import {LIMITS} from '../engine/params.js';
import {clamp} from '../lib/clamp.js';
import {SIDES} from '../lib/side.js';
import {dodgesByAmmo} from '../rules/evade.js';
import {EVADED} from '../rules/smoke.js';
import {woundStates} from '../rules/woundStates.js';
import {tEn} from '../i18n/index.js';
import {render} from '../i18n/message.js';
import {other} from './schema.js';

/** @typedef {import('../types.js').Params} Params */
/** @typedef {import('../types.js').Side} Side */
/** @typedef {import('../types.js').Ammo} Ammo */

// Every ammunition's label (its src/i18n key), on the buttons and on a saved
// roll's line. NONE and STATE have no button: a Matchup or an old link brings
// them (an attack with no effect, Forward Observer's win with no Saving
// Roll). SMOKE never reaches Classic (toClassic makes it a Dodge): its entry
// is here because Record<Ammo, string> needs every key.
/** @type {Record<Ammo, string>} */
export const CLASSIC_AMMO_LABEL = {
  N: 'ammo.N', DA: 'ammo.DA', EXP: 'ammo.EXP', T2: 'ammo.T2', PLASMA: 'classic.plasma', DODGE: 'pseudo.dodge',
  SMOKE: 'ammo.SMOKE', NONE: 'ledger.noEffect', STATE: 'classic.noSave',
};
// Ammunition buttons, in order: [calculator ammo, its label's src/i18n key].
/** @type {[Ammo, string][]} */
export const CLASSIC_AMMO = /** @type {Ammo[]} */ (['N', 'DA', 'EXP', 'T2', 'PLASMA', 'DODGE']).map((a) => [a, CLASSIC_AMMO_LABEL[a]]);

// The highest Opponent Save the unified steppers reach: weapon PS + ARM (or BTS) limits.
/** @type {Record<'arm' | 'bts', readonly [number, number]>} */
export const SAVE_LIMIT = {arm: [0, LIMITS.damage[1] + LIMITS.arm[1]], bts: [0, LIMITS.damage[1] + LIMITS.bts[1]]};

// The save the opponent makes against side s: weapon PS + their ARM (cover
// included), and + their BTS for Plasma's second save.
/**
 * @param {Params} c
 * @param {Side} s
 */
export const armSave = (c, s) => c[`damage${s}`] + c[`arm${other(s)}`];
/**
 * @param {Params} c
 * @param {Side} s
 */
export const btsSave = (c, s) => c[`damage${s}`] + c[`bts${other(s)}`];

// Which of side s's inputs mean anything: burst 0 rolls nothing; a Direct
// Template hits automatically (no roll, so no Success Value); an ammunition
// with no Saving Rolls (a Dodge; Smoke, NONE and STATE from a Matchup or an
// old link) has no PS, and the opponent's ARM does nothing.
/**
 * @param {Params} c
 * @param {Side} s
 */
export function classicSide(c, s) {
  const burst = c[`burst${s}`];
  return {
    rollsDice: burst !== 0 && !c[`template${s}`],
    causesSaves: burst !== 0 && AMMO[c[`ammo${s}`]].saves > 0,
    plasma: c[`ammo${s}`] === 'PLASMA',
  };
}

// The fixed die (AC2) only does something in a Face to Face Roll: with Not
// opposed on each roll is its own and calculate.js alone() turns it off. So
// its chip hides then (Alex, 2026-12-03); the player's choice is kept and
// comes back with the chip. But Not opposed against a side that rolls nothing
// is one roll after all (isUnopposed): with the active side out the fixed die
// still counts, so the chip stays, but only if the reactive rolls dice: out,
// or firing a Direct Template (no roll), it has nothing to fix.
/** @param {Params} c */
export const fixedDieHelps = (c) => !c.unopposed || (!isUnopposed(c) && classicSide(c, 'B').rollsDice);

// A roll as Classic shows it. Classic has no Smoke button: a Smoke or
// Eclipse throw is a Dodge there (Alex, 2026-12-03). Both win without a
// Saving Roll. But the engine counts Smoke as an attack and a Dodge not
// (calculate.js isUnopposed): Smoke against a Direct Template is two rolls,
// a Dodge one. So Not opposed is set from whether the roll really was two
// rolls, and Classic rolls the same dice. Every way into Classic goes
// through here: "Modify in Classic", a link, a saved roll.
/**
 * @param {Params} c
 * @returns {Params}
 */
export function toClassic(c) {
  if (!SIDES.some((s) => c[`ammo${s}`] === 'SMOKE')) return c;
  let out = {...c, unopposed: isUnopposed(c)};
  for (const s of SIDES) if (out[`ammo${s}`] === 'SMOKE') out = {...out, [`ammo${s}`]: 'DODGE'};
  return out;
}

// What each side's win shows in place of wounds (results/summary.js): Classic
// has no troopers, so only a Dodge rolled on its own has one, "Dodged", as in
// the Matchup (rules/smoke.js winState). null: wounds. On its own means the
// engine really makes two rolls (calculate.js isUnopposed), not only that
// Not opposed is on: against burst 0 the Dodge is one roll, and its win is
// no wound.
/**
 * @param {Params} c
 * @param {import('../types.js').Translator} [t]
 * @returns {{active: import('../types.js').WoundStep[] | null, reactive: import('../types.js').WoundStep[] | null} | null}
 */
export function classicTargets(c, t = tEn) {
  if (!isUnopposed(c)) return null;
  /** @param {import('../types.js').Side} s */
  const evaded = (s) => (dodgesByAmmo(c, s)
    ? woundStates(null, null, {state: EVADED.dodge, onWin: true}).map((st) => ({...st, label: render(t, st.label)})) : null);
  return {active: evaded('A'), reactive: evaded('B')};
}

// Classic: the save the opponent makes against side s, as one number (the
// engine only reads PS + ARM and PS + BTS). Moves the weapon PS first and
// spills into the target's ARM past its limits; a Plasma BTS total below the
// PS lowers the PS and gives the difference to ARM, so the ARM total holds.
/**
 * @param {Params} c
 * @param {Side} s
 * @param {'arm' | 'bts'} which
 * @param {number} total
 * @returns {Params}
 */
export function classicSave(c, s, which, total) {
  const t = other(s);
  const dmg = c[`damage${s}`];
  if (which === 'arm') {
    const armT = c[`arm${t}`];
    const want = clamp(SAVE_LIMIT.arm, total);
    const damage = clamp(LIMITS.damage, want - armT);
    return {...c, [`damage${s}`]: damage, [`arm${t}`]: clamp(LIMITS.arm, want - damage)};
  }
  const want = clamp(SAVE_LIMIT.bts, total);
  if (want >= dmg) return {...c, [`bts${t}`]: clamp(LIMITS.bts, want - dmg)};
  return {...c, [`damage${s}`]: want, [`arm${t}`]: clamp(LIMITS.arm, c[`arm${t}`] + dmg - want), [`bts${t}`]: 0};
}
