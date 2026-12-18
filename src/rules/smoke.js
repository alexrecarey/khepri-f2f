// Smoke and Eclipse Ammunition (wiki: Smoke Ammunition, Eclipse Ammunition,
// Multispectral Visor, Dodge): a BS Attack that puts a Zero Visibility Zone
// on the table instead of hitting anyone (Smoke Grenades, Smoke Grenade
// Launcher, Eclipse Grenades, Eclipse Grenade Launcher; army/weapons.js
// isSmoke, kind 'smoke').
// - Targetless: thrown at a point, so none of a target's MODs apply
//   (Mimetism, Albedo, cover, Targeted). Range MODs do (to the shared
//   distance), and so do the user's own: Fireteam +1 BS / +1 SD, the
//   loadout's, BS Attack (-X) on the opponent, Surprise Attack.
// - Non-lethal, no PS: no Saving Roll. Winning the Face to Face Roll keeps
//   the template on the table; losing it, or failing a Normal Roll, removes
//   it. A Critical does nothing more than win. The results show "Smoke
//   placed" in place of wounds (rules/woundStates.js).
// - Face to Face against every enemy attack that needs a Roll and LoF
//   through the template: a rolled BS Attack. Not a Direct Template (no
//   roll: the template hits, the smoke is a Normal Roll, matchup.js), a CC
//   Attack or a Comms Attack (no LoF needed): then each side rolls on its own
//   (params.unopposed). A trooper under the template Dodges or Resets with a
//   Normal Roll, not against the smoke: both roll on their own too (Alex,
//   2026-11-23), and a success shows as "Dodged" / "Reset" (EVADED).
// - A Multispectral Visor of any level draws LoF through Smoke, so its user
//   makes no Face to Face Roll against it. Eclipse is Reflective: it does.
// Not modelled: Speculative Attack (a Long Skill at -6 without LoF).
import {weaponNameMsg} from '../army/names.js';
import {ammoMsg, isEvasion, isReflective, isPseudo, needsLof, noSavingRoll, pseudoName, rolls, smokeAmmo, stateCaused} from '../army/weapons.js';
import {hasMsv, msvName} from '../army/traits.js';
import {msg} from '../i18n/message.js';
import {bestBandTo} from './ranges.js';
import {killsOutright} from './saves.js';

/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */
/** @typedef {import('../types.js').Message} Message */

/**
 * @param {ResolvedSide | null | undefined} x
 * @returns {x is ResolvedSide & {weapon: import('../types.js').WeaponEntry & {kind: 'smoke'}}}
 */
export const isSmokeAttack = (x) => x?.weapon?.kind === 'smoke';

// The ammunition's name (ammoMsg 'Smoke' / 'Eclipse') of x's smoke weapon.
/** @param {import('../types.js').WeaponEntry} w */
export const smokeName = (w) => ammoMsg(/** @type {string} */ (smokeAmmo(w.row)));

// Why y's roll is not opposed by x's smoke, as the matchup note says it; null
// when it is (a rolled attack that needs LoF, by a trooper the ammunition
// affects), or when there is no smoke or nothing rolled against it. A Dodge
// or Reset is a Normal Roll under the template, rolled on its own (Alex,
// 2026-11-23).
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {ResolvedSide | null | undefined} y
 * @returns {Message | null}
 */
export function smokeNotOpposed(x, y) {
  if (!isSmokeAttack(x) || !rolls(y?.weapon)) return null;
  const w = y.weapon;
  const ammo = smokeName(x.weapon);
  if (isPseudo(w)) return msg('note.smokeEvade', {choice: pseudoName(w), ammo});
  if (w.kind === 'cc') return msg('note.smokeNoLof', {by: msg('note.ccAttack'), ammo});
  if (!needsLof(w.row)) return msg('note.smokeNoLof', {by: weaponNameMsg(w), ammo});
  if (!isReflective(x.weapon.row) && hasMsv(y.traits)) return msg('note.smokeMsv', {msv: msvName(y.traits), ammo});
  return null;
}

// A smoke weapon has no target trooper, so by default it uses its best range
// band: picking one moves the user's own range there (state/reduce.js
// pickWeapon), the other trooper's stays. Smoke and Eclipse Grenades go to
// 0-8" (Alex, 2026-12-09), Smoke and Eclipse Grenade Launchers to 16-24", the
// far edge of their 0 MOD, even when picked closer (Alex, 2026-12-12). The
// calculator's default, not a game rule. Null for any other weapon: its pick
// leaves the range alone.
/**
 * @param {import('../types.js').WeaponEntry} w
 * @returns {number | null} the band's far edge in cm (rules/ranges.js RANGE_BANDS)
 */
export const smokeBand = (w) => (w.kind === 'smoke' ? bestBandTo(w.row) : null);

// A Dodge or Reset rolled on its own (rules/opposed.js): its success, shown
// in place of wounds the way a Smoke win is "Smoke placed" (rules/woundStates.js).
/** @type {Record<'dodge' | 'reset', string>} */
export const EVADED = {dodge: 'Dodged', reset: 'Reset'};

// What x's win shows in place of wounds (rules/woundStates.js): the State's
// English name, or null for wounds, and whether the win itself causes it.
// - A Jammer's or a Flash Pulse's State (army/weapons.js stateCaused) comes
//   with each failed Saving Roll, like a wound: onWin false. So does Dead,
//   from a State: Dead weapon, unless y is immune (saves.js killsOutright).
// - A Smoke or Eclipse throw rolls no Saving Roll: winning places the
//   template. A Forward Observer's hit is Targeted, with no Saving Roll
//   either (army/weapons.js noSavingRoll). So does a Dodge or Reset rolled
//   on its own (params.unopposed): winning is the evasion. onWin true.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {boolean} unopposed
 * @param {ResolvedSide | null | undefined} y x's target: its Immunity can
 *   ignore State: Dead, so every caller passes it
 * @returns {{state: string | null, onWin: boolean}}
 */
export function winState(x, unopposed, y) {
  const w = x?.weapon;
  if (isEvasion(w)) return unopposed ? {state: EVADED[w.kind], onWin: true} : {state: null, onWin: false};
  const row = w?.row;
  if (killsOutright(row, y)) return {state: 'Dead', onWin: false};
  return {state: stateCaused(row), onWin: noSavingRoll(row)};
}
