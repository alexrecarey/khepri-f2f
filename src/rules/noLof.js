// No LoF (a chip; Alex, 2026-10-31 and 2026-11-22): the attacker is outside
// the trooper's LoF (wiki: ARO, Dodge, Template Weapons, Traits).
// - In ARO it can react only to an attacker inside its ZoC, or to a Template
//   Weapon it is under: beyond the ZoC against a shot, No ARO is its only
//   choice. Without LoF it can't shoot back either: it Dodges or does nothing.
// - Its Dodge takes -3 (in ARO, or against a template in either turn; one -3
//   however many apply), and the weapon's Silent (X) while the attacker is
//   inside its ZoC, on top of the -3 (an active Dodger takes Silent alone).
// Sixth Sense has a 360° LoF against attackers: never out of it. A trooper
// with the skill gets no chip. One that gets it from a Fireteam of 5 keeps
// the chip, which then limits nothing and its MODs are struck: the team's
// size is a chip too, and either can be set first (Alex, 2026-11-23).
// A Deployable's -3 (Mines) isn't modelled.
import {SKILL} from '../army/ids.js';
import {hasSkill} from '../army/traits.js';
import {isCommsAttack, isTemplateWeapon, silentMod} from '../army/weapons.js';
import {FIRETEAM_MAX, evades, fireteamHelps, hasSixthSense} from './modifiers.js';
import {usesSuppressiveFire} from './suppressiveFireMode.js';
import {ZOC_CM, rangeOf} from './ranges.js';
import {withWeapon} from './trooper.js';
import {other} from '../lib/side.js';

/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */
/** @typedef {import('../types.js').Choice} Choice */

export const NO_LOF_DODGE_MOD = -3;

// Is side s's attacker (the other side) inside s's ZoC? It attacks from its
// own distance (a split range: the reactive's).
/**
 * @param {import('../types.js').Side} s
 * @param {number} rangeCm
 * @param {number | null | undefined} rangeCmB
 */
export const attackerInZoc = (s, rangeCm, rangeCmB) => rangeOf(other(s), rangeCm, rangeCmB) <= ZOC_CM;

// A shot or a template: what LoF decides whether x may react to. Not a
// Comms Attack (the Hacking Area, not LoF) or a CC Attack (base contact).
/** @param {Choice | null | undefined} incoming */
const lofAttack = (incoming) => Boolean(incoming?.row) && (incoming?.kind === 'bs' || incoming?.kind === 'template')
  && !isCommsAttack(incoming?.row);

// What No LoF does to x against `incoming` (the other side's pick), whether
// the chip is on or not. The one place the rule's conditions are written:
// the chip (noLofHelps), the reactive's choices (noLofChoices) and the Dodge
// MODs (noLofDodgeMods) all read it.
// - choices: what the reactive may still do (pseudo-weapon keys, which are
//   also their kinds), the first being what its pick reads as otherwise;
//   null for the active trooper, which always acts.
// - lof, silent: the MODs on x's Dodge of it, 0 when x doesn't Dodge it.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive x is the reactive side
 * @param {boolean} inZoc the attacker is inside x's ZoC
 * @returns {{choices: ('none' | 'dodge')[] | null, lof: number, silent: number}}
 */
function noLofEffect(x, incoming, reactive, inZoc) {
  if (!x || hasSkill(x.traits, SKILL.SIXTH_SENSE) || !lofAttack(incoming)) return {choices: null, lof: 0, silent: 0};
  const row = incoming?.row;
  const template = isTemplateWeapon(row);
  const dodges = evades(x, incoming);
  return {
    choices: reactive ? (inZoc || template ? ['dodge', 'none'] : ['none']) : null,
    lof: dodges && (reactive || template) ? NO_LOF_DODGE_MOD : 0,
    silent: dodges && inZoc ? silentMod(row) : 0,
  };
}

// Can the No LoF chip change x's roll? The chip shows only then. In ARO it
// always does (it limits the choices); in the Active Turn only a Dodge of a
// template, or of a Silent weapon inside the ZoC.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive
 * @param {boolean} inZoc
 */
export function noLofHelps(x, incoming, reactive, inZoc) {
  const e = noLofEffect(x, incoming, reactive, inZoc);
  return e.choices !== null || e.lof !== 0 || e.silent !== 0;
}

// With the chip on, the only choices x (the reactive) has left; null when
// No LoF limits nothing. A Fireteam of 5 lifts it all.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive
 * @param {boolean} inZoc
 * @returns {('none' | 'dodge')[] | null}
 */
export function noLofChoices(x, incoming, reactive, inZoc) {
  if (!x?.noLof || hasSixthSense(x)) return null;
  return noLofEffect(x, incoming, reactive, inZoc).choices;
}

// The two MODs on x's Dodge with the chip on: the -3 (`lof`) and the
// weapon's Silent (X) (`silent`), 0 where they don't apply; struckBy
// 'sixthSense' when a Fireteam of 5's cancels them (its Dodge takes no
// negative MODs).
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive
 * @param {boolean} inZoc
 */
export function noLofDodgeMods(x, incoming, reactive, inZoc) {
  if (!x?.noLof) return {lof: 0, silent: 0, struckBy: null};
  const {lof, silent} = noLofEffect(x, incoming, reactive, inZoc);
  return {lof, silent, struckBy: hasSixthSense(x) ? /** @type {const} */ ('sixthSense') : null};
}

// Would a Fireteam of 5 (its Sixth Sense) lift the limits No LoF puts on x,
// the reactive? Then the Fireteam chip shows even while the pick No LoF
// leaves it (No ARO) gets no other bonus from the team.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} inZoc
 */
export const fireteamLiftsNoLof = (x, incoming, inZoc) => Boolean(x) && (x?.ftMax ?? 1) >= FIRETEAM_MAX
  && noLofChoices(x && {...x, ftSize: 1}, incoming, true, inZoc) !== null;

// The Fireteam chip shows while x's pick gets a bonus from the team
// (fireteamHelps), or, for the reactive, while a team of 5 would lift No LoF:
// the pick No LoF forces (No ARO) gets nothing, so only fireteamHelps says
// the team is in play (state/rolls.js names it only then). Never in
// Suppressive Fire State: it is out of its Fireteam, and the ledger says so
// (rules/suppressiveFire.js).
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive
 * @param {boolean} inZoc
 */
export const fireteamChipHelps = (x, incoming, reactive, inZoc) => !usesSuppressiveFire(x)
  && (fireteamHelps(x) || (reactive && fireteamLiftsNoLof(x, incoming, inZoc)));

// Is the team of 5 (its Sixth Sense) what lets x, the reactive, make its pick
// under No LoF? True when No LoF alone would not allow the pick (a CC
// Attack, a Direct Template, a Hacking Program from beyond reach...).
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} inZoc
 */
const teamAllowsPick = (x, incoming, inZoc) => {
  if (!x || (x.ftSize ?? 1) < FIRETEAM_MAX) return false;
  const alone = noLofChoices({...x, ftSize: 1}, incoming, true, inZoc);
  return alone !== null && !(/** @type {string[]} */ (alone)).includes(/** @type {string} */ (x.weapon?.kind));
};

// Do the saved roll and the share card name x's Fireteam? Only when the team
// does something for a pick that is rolled: a Fireteam bonus (fireteamHelps),
// or, for the reactive, the team of 5 is what allows the pick under No LoF.
// A No ARO never names it, though the chip may show (fireteamChipHelps): it
// gets no bonus, and No LoF always leaves it, so the team never allows it.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} reactive
 * @param {boolean} inZoc
 */
export const fireteamNamed = (x, incoming, reactive, inZoc) => (x?.ftSize ?? 1) > 1
  && (fireteamHelps(x) || (reactive && teamAllowsPick(x, incoming, inZoc)));

// Does No LoF leave x (the reactive) nothing but No ARO?
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} inZoc
 */
export const noLofForcesNoAro = (x, incoming, inZoc) => noLofChoices(x, incoming, true, inZoc)?.[0] === 'none';

// The reactive x with the pick No LoF leaves it: its own while still allowed,
// else the first choice left (No ARO, or a Dodge). Applied where the default
// weapon is (state/matchupView.js), before deriveInputs; never written to the
// document, so switching the chip off gives the pick back.
/**
 * @template {ResolvedSide | null} T
 * @param {T} x
 * @param {Choice | null | undefined} incoming
 * @param {boolean} inZoc
 * @returns {T}
 */
export function withNoLofPick(x, incoming, inZoc) {
  const only = noLofChoices(x, incoming, true, inZoc);
  return x && only && !only.includes(/** @type {'none' | 'dodge'} */ (x.weapon?.kind)) ? /** @type {T} */ (withWeapon(x, only[0])) : x;
}
