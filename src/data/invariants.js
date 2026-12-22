// The army data invariants, all in one place: armyInvariants(army) lists
// every problem a new Army release has for the code, and every check that
// could not run on it (both empty: fine). The one entry point the army
// data pipeline (src/pipeline/buildArmy.js, for scripts/fetch-army.mjs, the
// build and the updater Worker, updater/) calls before the data goes live. The checks
// live with the layer they need
// (army/invariants.js, rules/invariants.js); the ones here read the
// screens' view (state/) or the picker's search (search/), and data/ is a
// layer that may import both (and nothing below it imports data/).
// Pure, and importable by a Worker: no Node, React, ui/ or test runner
// (src/layering.test.mjs checks).
// What is a check: a sweep over the army is in CHECKS when some change to
// the data can make it fail, and its test runs it on army.json and on such
// a broken copy. A sweep only a code change can fail (two code paths that
// agree by construction: Enhanced Reaction's chip and roll, resolveSelection's
// lists; pinned values) stays a test.
import {rootFaction} from '../army/factions.js';
import {SKILL} from '../army/ids.js';
import {LIMITS} from '../engine/params.js';
import {tEn} from '../i18n/index.js';
import {render} from '../i18n/message.js';
import {RULES_CHECKS} from '../rules/invariants.js';
import {resolveSelection} from '../rules/trooper.js';
import {buildIndex} from '../search/buildIndex.js';
import {rowFinder} from '../search/search.js';
import {matchupView} from '../state/matchupView.js';
import {EMPTY_SIDE} from '../state/schema.js';

/** @typedef {import('../types.js').Army} Army */
/** @typedef {import('../types.js').Params} Params */
/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */

// The opponent in the checks below, and in the tests of Suppressive Fire
// (state/matchupView.test.mjs): an Alguacil with a Combi Rifle, a Fusilier
// with an HMG.
export const ALGUACIL = {...EMPTY_SIDE, unitId: 296, factionId: 501, groupId: 1, optionId: 1};
export const FUSILIER = {...EMPTY_SIDE, unitId: 1, factionId: 101, groupId: 1, optionId: 2};

/**
 * The problem if a check's opponent is gone from the data (its unit, or
 * its loadout: a release renumbering the options, which resolveSelection
 * leaves null) or can't be rolled against (a BS 0, no weapon): mirrored
 * against itself, it gives no params.
 * @param {Army} army
 * @param {typeof ALGUACIL} sel
 * @param {string} name
 */
function opponentProblems(army, sel, name) {
  const r = resolveSelection(army, sel);
  const who = `the check's opponent, ${name} (unit ${sel.unitId}, group ${sel.groupId}, option ${sel.optionId} in faction ${sel.factionId})`;
  if (!(r?.profile && r.option)) return [`${who}, is not in the data: pick another in data/invariants.js`];
  const v = matchupView(army, {A: sel, B: sel, rangeCm: 40});
  return v.params ? []
    : [`${who}, can't be rolled against (${(v.derived?.errors ?? []).map((e) => render(tEn, e)).join(' / ')}): pick another in data/invariants.js`];
}

// Every loadout, in every faction, as a selection on its first profile.
/** @param {Army} army */
const everyLoadout = (army) => army.units.flatMap((u) => Object.entries(u.byFaction).flatMap(([f, {groups}]) =>
  groups.flatMap((g) => g.options.map((o) => ({
    where: `${u.isc} ${o.name}`, fid: f, o,
    sel: {...EMPTY_SIDE, unitId: u.id, factionId: Number(f), groupId: g.id, profileId: g.profiles[0].id, optionId: o.id},
  })))));

// What the checks below read of a trooper: troopers alike in profile,
// traits and loadout weapons roll alike, so each is derived once, and its
// report goes to every loadout that has it (in each army, under its own
// name). The unit and the army decide besides only what no check here
// turns on (a Supportware, a Fireteam, a Team-Ops pick).
/** @param {ResolvedSide} r */
const trooperKey = (r) => JSON.stringify([r.profile, r.traits, r.option?.weapons]);

/**
 * derive() the first time `key` is asked for, then what it gave.
 * @param {Map<string, string[]>} seen
 * @param {string} key
 * @param {() => string[]} derive
 */
function once(seen, key, derive) {
  if (!seen.has(key)) seen.set(key, derive());
  return /** @type {string[]} */ (seen.get(key));
}

// Every weapon with the Suppressive Fire Trait is a BS Attack that fires in
// SF Mode on the reactive: the chip shows, is on, and the Burst is SF Mode's 3.
// The weapon list is resolveSelection's, which the side card shows as it is.
/** @param {Army} army */
export function suppressiveFireProblems(army) {
  const gone = opponentProblems(army, ALGUACIL, 'Alguacil');
  if (gone.length) return gone;
  /** @type {Map<string, string[]>} */
  const seen = new Map();
  return everyLoadout(army).flatMap(({where, sel}) => {
    const r = resolveSelection(army, sel, 'B');
    const sf = (r?.weapons ?? []).filter((x) => x.row.props.includes('Suppressive Fire'));
    if (!r || !sf.length) return [];
    const trooper = trooperKey(r);
    return sf.flatMap((w) => once(seen, `${trooper} ${w.key}`, () => {
      const v = matchupView(army, {A: ALGUACIL, B: {...sel, weaponKey: w.key, suppressiveFire: true}, rangeCm: 40});
      return [
        ...(w.kind === 'bs' ? [] : [`Suppressive Fire on a ${w.kind}, not a BS Attack`]),
        ...(w.suppressive ? [] : ['Suppressive Fire Trait, but not fired in SF Mode']),
        ...(v.B.suppressiveFireChip && v.B.suppressiveFireOn ? [] : ['no Suppressive Fire chip, or it isn\'t on']),
        ...(v.params?.burstB === 3 ? [] : [`Burst ${v.params?.burstB} in SF Mode, not 3`]),
      ];
    }).map((p) => `${where} ${w.key}: ${p}`));
  });
}

// Every trooper with Forward Observer gets the choice, never as its default,
// rolled within LIMITS at every range band; a profile with no WIP (a
// Seed-Embryo's "-") can't roll it, as with any BS Weapon (WIP), and
// rules/matchup.js names the profile.
/** @param {Army} army */
export function forwardObserverProblems(army) {
  const gone = opponentProblems(army, FUSILIER, 'Fusilier');
  if (gone.length) return gone;
  /** @type {Map<string, string[]>} */
  const seen = new Map();
  return everyLoadout(army).flatMap(({where, fid, sel}) => {
    const at = `${where} (${fid})`;
    const r = resolveSelection(army, sel, 'A');
    const has = Boolean(r?.traits?.skills.some((k) => k.id === SKILL.FORWARD_OBSERVER));
    const offered = (r?.weapons ?? []).filter((w) => w.key === 'fo').length;
    if (offered !== (has ? 1 : 0)) return [`${at}: Forward Observer offered ${offered} times, the trooper ${has ? 'has' : 'hasn\'t'} the skill`];
    // The skill means a resolved trooper.
    if (!r || !has) return [];
    return once(seen, trooperKey(r), () => [
      ...(matchupView(army, {A: sel, B: FUSILIER, rangeCm: 40}).A.resolved?.weapon?.key === 'fo' ? [': Forward Observer is the default'] : []),
      ...[20, 60, 120, 240, 300].flatMap((rangeCm) => {
        const v = matchupView(army, {A: {...sel, weaponKey: 'fo'}, B: FUSILIER, rangeCm});
        if (/** @type {number} */ (r.profile?.wip) <= 0) {
          const errors = (v.derived?.errors ?? []).map((e) => render(tEn, e));
          return v.params === null && JSON.stringify(errors) === JSON.stringify(['Active: this profile cannot make BS attacks; pick Dodge'])
            ? [] : [` at ${rangeCm} cm: no WIP, but not refused as a BS attack (${errors.join('; ')})`];
        }
        const p = /** @type {Params} */ (v.params);
        return [
          ...(p.successValueA >= LIMITS.successValue[0] && p.successValueA <= LIMITS.successValue[1] ? [] : [` at ${rangeCm} cm: SV ${p.successValueA} outside LIMITS.successValue`]),
          ...(p.ammoA === 'STATE' ? [] : [` at ${rangeCm} cm: ammo ${p.ammoA}, not STATE`]),
        ];
      }),
    ]).map((p) => at + p);
  });
}

// A saved pick finds its row again (search findRow): every indexed loadout,
// from every faction it appears in, as the variant that faction has (name,
// points, SWC, weapons; one loadout can have two rows under one vanilla,
// Apsaras 701/703 differ in SWC), listed under its vanilla.
/** @param {Army} army */
export function findRowProblems(army) {
  const index = buildIndex(army, tEn);
  // The finder alone: the search's word lists would double the memory.
  const findRow = rowFinder(index);
  const indexed = new Set(index.rows.map((r) => `${r.unitId}:${r.groupId}:${r.optionId}`));
  return army.units.flatMap((unit) => Object.entries(unit.byFaction).flatMap(([factionId, entry]) => entry.groups.flatMap((group) => group.options
    // Not indexed: a Lieutenant twin.
    .filter((option) => indexed.has(`${unit.id}:${group.id}:${option.id}`))
    .flatMap((option) => {
      const where = `${unit.isc} ${group.id}/${option.id} from ${factionId}`;
      const id = findRow({unitId: unit.id, groupId: group.id, optionId: option.id, armyFactionId: Number(factionId)});
      if (id == null) return [`${where}: not found`];
      const r = index.rows[id];
      const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a) === JSON.stringify(b);
      return [
        ...(same([r.unitId, r.groupId, r.optionId], [unit.id, group.id, option.id]) ? [] : [`${where}: found row ${r.unitId}/${r.groupId}/${r.optionId}`]),
        ...(rootFaction(army.factions, factionId) in r.factions ? [] : [`${where}: not listed under its vanilla`]),
        ...(same([r.loadout, r.points, r.swc, r.weapons.map((i) => index.weapons[i].id)], [option.name, option.points, option.swc, option.weapons.map((w) => w.id)])
          ? [] : [`${where}: not the variant it has there`]),
      ];
    }))));
}

// Every check, in the order a problem is best read: unknown values first.
export const CHECKS = [...RULES_CHECKS, suppressiveFireProblems, forwardObserverProblems, findRowProblems];

/**
 * Every check on the army. Never throws: a check that throws on a release
 * (a shape it doesn't expect) is in `failed`, by name, and the others still
 * run. `problems` are the data's; `failed`, checks that could not tell.
 * The data is fine only when both are empty.
 * @param {Army} army
 * @returns {{problems: string[], failed: string[]}}
 */
export function armyInvariants(army) {
  /** @param {(army: Army) => string[]} check */
  const run = (check) => {
    try {
      return {problems: check(army), failed: []};
    } catch (e) {
      return {problems: [], failed: [`check ${check.name} could not run: ${e instanceof Error ? e.message : String(e)}`]};
    }
  };
  const runs = CHECKS.map(run);
  return {problems: runs.flatMap((r) => r.problems), failed: runs.flatMap((r) => r.failed)};
}
