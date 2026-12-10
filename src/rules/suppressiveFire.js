// Suppressive Fire State (a chip on the reactive; Alex, 2026-12-10; wiki,
// Suppressive Fire State).
// - In the State the trooper reacts with a BS Attack in SF Mode, with a
//   weapon that has the Suppressive Fire Trait (rules/suppressiveFireMode.js:
//   B 3, its Range, -3 to the enemy within 24").
// - Any other ARO (a Dodge, No ARO, another weapon or Fire Mode) cancels the
//   State: they stay open, and picking one drops the chip (state/reduce.js,
//   as a gun drops Berserk). The chip shows only while the pick keeps it.
// - Entering the State takes the trooper out of its Fireteam: it rolls as in
//   none, and the ledger says why (attack.js).
// - No LoF wins: without LoF it can't shoot, so while No LoF limits its
//   choices the State does nothing. A Fireteam of 5 doesn't lift No LoF for
//   it: in the State it is out of the team.
// - Declaring an Order cancels it: the active trooper gets no chip. Against
//   a CC Attack it shoots the trooper charging in, before it is Engaged: the
//   CC Attack against the SF Mode shot, at base contact (state/reduce.js
//   closes the range to 0-8" for a CC Attack).
// Not modelled: a failed Guts Roll, Loss of Lieutenant and the States that
// cancel it.
import {noLofChoices} from './noLof.js';
import {sfMode} from './suppressiveFireMode.js';

/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */
/** @typedef {import('../types.js').Choice} Choice */
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */

// Can the chip change x's roll? The chip shows only then: x is the reactive,
// its pick is a weapon with the Trait (army/weapons.js `suppressive`), and
// No LoF, as for a trooper out of its Fireteam, leaves it its shot.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming the other side's pick
 * @param {boolean} reactive x is the reactive side
 * @param {boolean} inZoc the attacker is inside x's ZoC
 */
export const suppressiveFireHelps = (x, incoming, reactive, inZoc) => reactive && Boolean(x?.weapon?.suppressive)
  && noLofChoices(x && {...x, ftSize: 1}, incoming, true, inZoc) === null;

// The reactive x in Suppressive Fire State: its pick in SF Mode, out of its
// Fireteam (`leftFireteam`: the size it left, for the ledger). x unchanged
// with the chip off or where it can't apply. Applied where No LoF's pick is
// (state/matchupView.js), before deriveInputs.
/**
 * @template {ResolvedSide | null} T
 * @param {T} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} inZoc
 * @returns {T}
 */
export function withSuppressiveFire(x, incoming, inZoc) {
  if (!x?.suppressiveFire || !suppressiveFireHelps(x, incoming, true, inZoc)) return x;
  return /** @type {T} */ ({...x, ftSize: 1, ...(x.ftSize > 1 && {leftFireteam: x.ftSize}), weapon: sfMode(/** @type {WeaponEntry} */ (x.weapon))});
}
