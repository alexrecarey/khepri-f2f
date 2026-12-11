// Actions whose payload needs the army data. The reducer stays pure; these
// work out the payload first and return a plain action to dispatch.
import {vanillaOf} from '../army/factions.js';
import {hasBerserk} from '../rules/closeCombat.js';
import {hasNoCover} from '../rules/modifiers.js';
import {resolveSelection, trooperWeapons} from '../rules/trooper.js';
import {EMPTY_SIDE, other} from './schema.js';

// A search hit -> a side's selection. The weapon the query matched ("fus ml")
// is preselected; otherwise weaponKey stays null and matchupView derives the
// default for the side's role, so it follows the trooper when sides swap.
/** @typedef {import('../types.js').Army} Army */
/** @typedef {import('../types.js').AppState} AppState */
/** @typedef {import('../types.js').ProfileHit} ProfileHit */
/** @typedef {import('../types.js').Side} Side */

/**
 * @param {Army | null | undefined} army
 * @param {ProfileHit} hit
 * @returns {import('../types.js').Selection}
 */
export function selectionFromHit(army, hit) {
  const sel = {
    ...EMPTY_SIDE,
    unitId: hit.unitId,
    factionId: hit.armyFactionId,
    groupId: hit.groupId,
    profileId: hit.profileId,
    optionId: hit.optionId,
  };
  const resolved = army ? resolveSelection(army, sel) : null;
  if (!resolved?.option) return sel;
  // Resolved, so the army is there.
  const weapons = trooperWeapons(resolved.option, /** @type {Army} */ (army).weapons, resolved.traits);
  const matched = hit.weaponId != null ? weapons.find((w) => w.id === hit.weaponId) : null;
  return matched ? {...sel, weaponKey: matched.key} : sel;
}

// Which faction a side's picker shows: the one last chosen for that side,
// else the faction of its trooper, else its starting faction (Settings), else
// All. Never the other side's: each side keeps its own.
/**
 * @param {Army | null | undefined} army
 * @param {AppState} state
 * @param {Side} side
 * @returns {number | null}
 */
export function scopeFor(army, state, side) {
  // `in`: the side's scope is set (a faction id or null for All).
  if (state.scopes && side in state.scopes) return /** @type {number | null} */ (state.scopes[side]);
  return vanillaOf(army, state.matchup[side].factionId) ?? state.prefs.startFaction?.[side] ?? null;
}

// The picked trooper's faction becomes its side's scope. `next`: the picker
// stays open on the other side, with that side's scope.
// ftMax: the new trooper's largest fireteam, so a kept fireteam size shrinks
// to fit (or goes) when the new trooper can't match it.
// A new trooper starts in cover when cover can help it (not No Cover), or in
// its Foxhole when it has Sapper (the Foxhole is its cover).
/**
 * @param {Army | null | undefined} army
 * @param {Side} side
 * @param {ProfileHit} hit
 * @param {{next?: boolean, state?: AppState | null}} [opts]
 * @returns {Extract<import('../types.js').Action, {type: 'pickTrooper'}>}
 */
export function pickTrooper(army, side, hit, {next = false, state = null} = {}) {
  const otherSide = other(side);
  const base = selectionFromHit(army, hit);
  const r = resolveSelection(army, base);
  const sapper = Boolean(r?.canSapper);
  // r has traits, so r is there.
  const sel = {...base, sapper, inCover: !sapper && Boolean(r?.traits) && !hasNoCover(r)};
  return {
    type: 'pickTrooper',
    side,
    sel,
    ftMax: r?.ftMax ?? 1,
    recent: {unitId: hit.unitId, groupId: hit.groupId, optionId: hit.optionId, armyFactionId: hit.armyFactionId},
    scope: hit.factionId ?? null,
    ...(next ? {next: true, nextScope: state ? scopeFor(army, state, otherSide) : null} : {}),
  };
}

/**
 * @param {Army | null | undefined} army
 * @param {AppState} state
 * @param {Side} side
 * @returns {import('../types.js').Action}
 */
export const openPicker = (army, state, side) => ({type: 'openPicker', side, scope: scopeFor(army, state, side)});

// Desktop picker: switch sides, each with its own scope.
/**
 * @param {Army | null | undefined} army
 * @param {AppState} state
 * @param {Side} side
 * @returns {import('../types.js').Action}
 */
export const pickerSide = (army, state, side) => ({type: 'pickerSide', side, scope: scopeFor(army, state, side)});

// A Team-Ops chart or TacBall pick ({upgrade} or {ball}: an index, or null).
// Dropping an upgrade can take away the weapon in use (it falls back to the
// default) or the Berserk it gave.
/**
 * @param {Army | null | undefined} army
 * @param {AppState} state
 * @param {Side} side
 * @param {{upgrade?: number | null, ball?: number | null}} pick
 * @returns {import('../types.js').Action}
 */
export function setUpgrade(army, state, side, pick) {
  const sel = {...state.matchup[side], ...pick};
  const r = resolveSelection(army, sel);
  /** @type {Partial<import('../types.js').Selection>} */
  const patch = {...pick};
  if (sel.weaponKey && !r?.weapon) patch.weaponKey = null;
  if (sel.berserk && !hasBerserk(r?.traits)) patch.berserk = false;
  return {type: 'patchSide', side, patch};
}

// A weapon button's pick. It keeps Suppressive Fire State only while the
// side is in it now (`sfOn`: the view's suppressiveFireOn) and the weapon has
// the Trait: a chip left on where it can't apply (a shared link's sfB=1 with
// a Dodge, a saved roll, No LoF lifted by a team of 5) is dropped, not woken
// by the next pick (rules/suppressiveFire.js).
/**
 * @param {Side} side
 * @param {import('../types.js').Choice} w
 * @param {boolean} sfOn
 * @returns {import('../types.js').Action}
 */
export const pickWeapon = (side, w, sfOn) => ({type: 'pickWeapon', side, key: w.key, kind: w.kind, zoc: Boolean(w.zoc), throwsClose: Boolean(w.throwsClose),
  keepsSuppressiveFire: sfOn && Boolean(w.suppressive)});

// The No LoF chip switched. A Suppressive Fire chip that No LoF already hides
// (`sfChip`: the view's suppressiveFireChip, rules/suppressiveFire.js
// suppressiveFireHelps; a team of 5 lifting No LoF) is stale: it is dropped,
// so switching No LoF off doesn't wake the State.
/**
 * @param {Side} side
 * @param {boolean} on
 * @param {boolean} sfChip
 * @returns {import('../types.js').Action}
 */
export const setNoLof = (side, on, sfChip) => ({type: 'patchSide', side, patch: {noLof: on, ...(!sfChip && {suppressiveFire: false})}});
