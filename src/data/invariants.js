// The army data invariants, all in one place: armyInvariants(army) lists
// every problem a new Army release has for the code, and every check that
// could not run on it (both empty: fine). The one entry point
// scripts/fetch-army.mjs (and the updater Worker, to come) call before the
// data goes live. The checks live with the layer they need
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
import {createSearch} from '../search/search.js';
import {matchupView} from '../state/matchupView.js';
import {EMPTY_SIDE} from '../state/schema.js';

/** @typedef {import('../types.js').Army} Army */
/** @typedef {import('../types.js').Params} Params */

// The opponent in the checks below, and in the tests of Suppressive Fire
// (state/matchupView.test.mjs): an Alguacil with a Combi Rifle, a Fusilier
// with an HMG.
export const ALGUACIL = {...EMPTY_SIDE, unitId: 296, factionId: 501, groupId: 1, optionId: 1};
export const FUSILIER = {...EMPTY_SIDE, unitId: 1, factionId: 101, groupId: 1, optionId: 2};

/**
 * The problem if a check's opponent is gone from the data: its unit, or its
 * loadout (a release renumbering the options), which resolveSelection
 * leaves null.
 * @param {Army} army
 * @param {typeof ALGUACIL} sel
 * @param {string} name
 */
function missing(army, sel, name) {
  const r = resolveSelection(army, sel);
  return r?.profile && r.option ? []
    : [`the check's opponent, ${name} (unit ${sel.unitId}, group ${sel.groupId}, option ${sel.optionId} in faction ${sel.factionId}), is not in the data: pick another in data/invariants.js`];
}

// Every loadout, in every faction, as a selection on its first profile.
/** @param {Army} army */
const everyLoadout = (army) => army.units.flatMap((u) => Object.entries(u.byFaction).flatMap(([f, {groups}]) =>
  groups.flatMap((g) => g.options.map((o) => ({
    where: `${u.isc} ${o.name}`, fid: f, o,
    sel: {...EMPTY_SIDE, unitId: u.id, factionId: Number(f), groupId: g.id, profileId: g.profiles[0].id, optionId: o.id},
  })))));

// Every weapon with the Suppressive Fire Trait is a BS Attack that fires in
// SF Mode on the reactive: the chip shows, is on, and the Burst is SF Mode's 3.
/** @param {Army} army */
export function suppressiveFireProblems(army) {
  const gone = missing(army, ALGUACIL, 'Alguacil');
  if (gone.length) return gone;
  return everyLoadout(army).flatMap(({where, sel}) => {
    const plain = matchupView(army, {A: ALGUACIL, B: sel, rangeCm: 40});
    return plain.B.weapons.filter((x) => x.row.props.includes('Suppressive Fire')).flatMap((w) => {
      const v = matchupView(army, {A: ALGUACIL, B: {...sel, weaponKey: w.key, suppressiveFire: true}, rangeCm: 40});
      return [
        ...(w.kind === 'bs' ? [] : [`${where} ${w.key}: Suppressive Fire on a ${w.kind}, not a BS Attack`]),
        ...(w.suppressive ? [] : [`${where} ${w.key}: Suppressive Fire Trait, but not fired in SF Mode`]),
        ...(v.B.suppressiveFireChip && v.B.suppressiveFireOn ? [] : [`${where} ${w.key}: no Suppressive Fire chip, or it isn't on`]),
        ...(v.params?.burstB === 3 ? [] : [`${where} ${w.key}: Burst ${v.params?.burstB} in SF Mode, not 3`]),
      ];
    });
  });
}

// Every trooper with Forward Observer gets the choice, never as its default,
// rolled within LIMITS at every range band; a profile with no WIP (a
// Seed-Embryo's "-") can't roll it, as with any BS Weapon (WIP), and
// rules/matchup.js names the profile.
/** @param {Army} army */
export function forwardObserverProblems(army) {
  const gone = missing(army, FUSILIER, 'Fusilier');
  if (gone.length) return gone;
  return everyLoadout(army).flatMap(({where, fid, sel}) => {
    const at = `${where} (${fid})`;
    const plain = matchupView(army, {A: sel, B: FUSILIER, rangeCm: 40});
    const has = Boolean(plain.A.resolved?.traits?.skills.some((k) => k.id === SKILL.FORWARD_OBSERVER));
    const offered = plain.A.weapons.filter((w) => w.key === 'fo').length;
    if (offered !== (has ? 1 : 0)) return [`${at}: Forward Observer offered ${offered} times, the trooper ${has ? 'has' : 'hasn\'t'} the skill`];
    if (!has) return [];
    return [
      ...(plain.A.resolved?.weapon?.key === 'fo' ? [`${at}: Forward Observer is the default`] : []),
      ...[20, 60, 120, 240, 300].flatMap((rangeCm) => {
        const v = matchupView(army, {A: {...sel, weaponKey: 'fo'}, B: FUSILIER, rangeCm});
        if (/** @type {number} */ (plain.A.resolved?.profile?.wip) <= 0) {
          const errors = (v.derived?.errors ?? []).map((e) => render(tEn, e));
          return v.params === null && JSON.stringify(errors) === JSON.stringify(['Active: this profile cannot make BS attacks; pick Dodge'])
            ? [] : [`${at} at ${rangeCm} cm: no WIP, but not refused as a BS attack (${errors.join('; ')})`];
        }
        const p = /** @type {Params} */ (v.params);
        return [
          ...(p.successValueA >= LIMITS.successValue[0] && p.successValueA <= LIMITS.successValue[1] ? [] : [`${at} at ${rangeCm} cm: SV ${p.successValueA} outside LIMITS.successValue`]),
          ...(p.ammoA === 'STATE' ? [] : [`${at} at ${rangeCm} cm: ammo ${p.ammoA}, not STATE`]),
        ];
      }),
    ];
  });
}

// A saved pick finds its row again (search findRow): every indexed loadout,
// from every faction it appears in, as the variant that faction has (name,
// points, SWC, weapons; one loadout can have two rows under one vanilla,
// Apsaras 701/703 differ in SWC), listed under its vanilla.
/** @param {Army} army */
export function findRowProblems(army) {
  const index = buildIndex(army, tEn);
  const searcher = createSearch(index);
  const indexed = new Set(index.rows.map((r) => `${r.unitId}:${r.groupId}:${r.optionId}`));
  return army.units.flatMap((unit) => Object.entries(unit.byFaction).flatMap(([factionId, entry]) => entry.groups.flatMap((group) => group.options
    // Not indexed: a Lieutenant twin.
    .filter((option) => indexed.has(`${unit.id}:${group.id}:${option.id}`))
    .flatMap((option) => {
      const where = `${unit.isc} ${group.id}/${option.id} from ${factionId}`;
      const id = searcher.findRow({unitId: unit.id, groupId: group.id, optionId: option.id, armyFactionId: Number(factionId)});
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
