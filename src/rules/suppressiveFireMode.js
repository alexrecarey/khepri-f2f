// SF Mode: the profile a weapon with the Suppressive Fire Trait fires with in
// Suppressive Fire State (wiki, Suppressive Fire State; Alex, 2026-12-10).
// - B 3, kept in full in ARO, with no Burst MOD on top (the loadout's +1B,
//   BS Attack (+1B); Neurocinetics' +1B neither: proposed by Claude,
//   2026-12-10, awaiting Alex). Range 0 to 16" at 0, 16 to 24" at -3, out of
//   range beyond. PS, Ammunition and Traits are the weapon's.
// - The enemy takes -3 on its Face to Face Roll while within 24" of the
//   trooper: the trooper's own distance, the one its SF Mode shot is rolled
//   at, when the range is split.
// When the State applies is rules/suppressiveFire.js; this file is what it
// does to the roll, read by modifiers.js (so it imports no rules).
import {weaponLabel} from '../army/weapons.js';

/** @typedef {import('../types.js').Choice} Choice */
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */

// The SF Mode row of the weapon chart: |0|0|-3|--|--|--|--| B 3.
export const SUPPRESSIVE_FIRE_BURST = 3;
export const SUPPRESSIVE_FIRE_RANGES = Object.freeze([Object.freeze({to: 40, mod: 0}), Object.freeze({to: 60, mod: -3})]);
// Suppressive Fire Range (0 to 24"): the end of SF Mode's last band.
export const SUPPRESSIVE_FIRE_RANGE_CM = SUPPRESSIVE_FIRE_RANGES[SUPPRESSIVE_FIRE_RANGES.length - 1].to;
export const SUPPRESSIVE_FIRE_MOD = -3;

// The weapon as fired in SF Mode: its Burst and Range replaced, the rest kept.
/**
 * @param {WeaponEntry} w
 * @returns {WeaponEntry}
 */
export function sfMode(w) {
  const row = {...w.row, burst: SUPPRESSIVE_FIRE_BURST, ranges: [...SUPPRESSIVE_FIRE_RANGES]};
  return {...w, row, label: weaponLabel(row, w.mods), sf: true};
}

// x rolls in SF Mode (rules/suppressiveFire.js withSuppressiveFire).
/** @param {{weapon?: Choice | null} | null | undefined} x */
export const usesSuppressiveFire = (x) => Boolean(x?.weapon?.sf);

// The MOD x's Suppressive Fire puts on its enemy's Face to Face Roll, with x
// `rangeCm` from it (x's own distance): -3 within Suppressive Fire Range.
/**
 * @param {{weapon?: Choice | null} | null | undefined} x
 * @param {number} rangeCm
 */
export const suppressiveFireMod = (x, rangeCm) =>
  (usesSuppressiveFire(x) && rangeCm <= SUPPRESSIVE_FIRE_RANGE_CM ? SUPPRESSIVE_FIRE_MOD : 0);
