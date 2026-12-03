// Suppressive Fire State (a chip on the reactive; Brandon, 2026-12-02; wiki,
// Suppressive Fire State).
// - The SF Mode profile replaces the weapon's Burst and Range (B 3; 0 to 16",
//   -3 to 24", out of range beyond); its PS, Ammunition and Traits stay.
// - It reacts in ARO with the full B 3, and no Burst bonus on top (the
//   loadout's or BS Attack's +1B: Brandon, 2026-12-02).
// - Entering the State drops the trooper out of its Fireteam: with the chip
//   on it rolls as if in none, whatever it ends up doing.
// - Enemies within 24" take -3 on every Face to Face Roll against it.
// - Any ARO but a BS Attack with a Suppressive Fire weapon cancels the State,
//   so with the chip on those are its only choices: another pick reads as
//   one of them (derived, like a default weapon: the chip off gives it back).
// - Declaring an Order cancels it: the active trooper gets no chip. So does
//   the Engaged State: no chip against a CC Attack.
// Imports nothing from modifiers.js, which reads this file.
import {hasSuppressiveFire, weaponLabel} from '../army/weapons.js';
import {defaultWeapon} from './defaultWeapon.js';

/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */
/** @typedef {import('../types.js').Choice} Choice */
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */

// The SF Mode row of the weapon chart: |0|0|-3|--|--|--|--| B 3.
export const SUPPRESSIVE_FIRE_BURST = 3;
export const SUPPRESSIVE_FIRE_RANGES = Object.freeze([Object.freeze({to: 40, mod: 0}), Object.freeze({to: 60, mod: -3})]);
// Suppressive Fire Range: 0-24".
export const SUPPRESSIVE_FIRE_RANGE_CM = 60;
export const SUPPRESSIVE_FIRE_MOD = -3;

// The weapons x can keep the State with: a BS Attack with the Trait.
/** @param {ResolvedSide | null | undefined} x */
const suppressiveWeapons = (x) => (x?.weapons ?? []).filter((w) => w.kind === 'bs' && hasSuppressiveFire(w.row));

// Can the chip change x's roll? The chip shows only then: the reactive, with
// a Suppressive Fire weapon, not against a CC Attack.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming the other side's pick
 * @param {boolean} reactive x is the reactive side
 */
export const suppressiveFireHelps = (x, incoming, reactive) => reactive && incoming?.kind !== 'cc' && suppressiveWeapons(x).length > 0;

// With the chip on, the only choices x has left (weapon keys); null when
// Suppressive Fire limits nothing.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive
 * @returns {string[] | null}
 */
export function suppressiveFireChoices(x, incoming, reactive) {
  if (!x?.suppressiveFire || !suppressiveFireHelps(x, incoming, reactive)) return null;
  return suppressiveWeapons(x).map((w) => w.key);
}

// x in the State is out of its Fireteam: the chip on, where it shows. Before
// anything reads the team's size (No LoF and a Fireteam of 5's Sixth Sense).
/**
 * @template {ResolvedSide | null} T
 * @param {T} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive
 * @returns {T}
 */
export const outOfFireteam = (x, incoming, reactive) =>
  (x && suppressiveFireChoices(x, incoming, reactive) ? /** @type {T} */ ({...x, ftSize: 1}) : x);

// The weapon as fired in SF Mode: its Burst and Range replaced, the rest kept.
/**
 * @param {WeaponEntry} w
 * @returns {WeaponEntry}
 */
function sfMode(w) {
  const row = {...w.row, burst: SUPPRESSIVE_FIRE_BURST, ranges: [...SUPPRESSIVE_FIRE_RANGES]};
  return {...w, row, label: weaponLabel(row, w.mods), sf: true};
}

// The reactive x in Suppressive Fire: its own pick while it keeps the State,
// else its best Suppressive Fire weapon, fired in SF Mode. Applied where the
// default weapon is (state/matchupView.js), before deriveInputs; never
// written to the document.
/**
 * @template {ResolvedSide | null} T
 * @param {T} x
 * @param {Choice | null | undefined} incoming
 * @returns {T}
 */
export function withSuppressiveFire(x, incoming) {
  const only = suppressiveFireChoices(x, incoming, true);
  if (!x || !only) return x;
  const list = suppressiveWeapons(x);
  const pick = list.find((w) => w.key === x.weapon?.key) ?? defaultWeapon(list, 'reactive') ?? list[0];
  return /** @type {T} */ ({...x, weapon: sfMode(pick)});
}

// x rolls in SF Mode (withSuppressiveFire).
/** @param {{weapon?: Choice | null} | null | undefined} x */
export const usesSuppressiveFire = (x) => Boolean(x?.weapon && 'sf' in x.weapon && x.weapon.sf);

// The MOD x's Suppressive Fire puts on its enemy's Face to Face Roll, the
// enemy `enemyRangeCm` away: -3 within Suppressive Fire Range.
/**
 * @param {{weapon?: Choice | null} | null | undefined} x
 * @param {number | null | undefined} enemyRangeCm
 */
export const suppressiveFireMod = (x, enemyRangeCm) =>
  (usesSuppressiveFire(x) && enemyRangeCm != null && enemyRangeCm <= SUPPRESSIVE_FIRE_RANGE_CM ? SUPPRESSIVE_FIRE_MOD : 0);
