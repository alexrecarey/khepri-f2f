// Army data invariants that need army/ alone: shapes the code assumes of any
// Army release, and the size the app can ship it at. Each check takes the
// army and returns the problems it finds (empty: fine); data/invariants.js
// armyInvariants runs them all, for src/pipeline/buildArmy.js and the
// updater Worker, and a test runs each on the committed army.json. Pure: no
// Node, no test runner.
import {PRECACHE_MAX_BYTES, megabytes} from '../lib/precache.js';
import {SKILL} from './ids.js';
import {splitNames} from './localize.js';
import {hasSkill, isTeamOpsUnit} from './traits.js';
import {parseWeaponMods} from './weapons.js';

/** @typedef {import('../types.js').Army} Army */

/** @param {string} extra a loadout weapon's bracketed value */
function isAmmoExtra(extra) {
  const mods = parseWeaponMods([extra]);
  return mods.forceAP || mods.ammo !== null;
}

// row.loadoutAmmo is one ammo: a loadout weapon with two would lose one from
// its name. Loadouts, and the weapons Team-Ops upgrades add to them.
/** @param {Army} army */
export const ammoExtraProblems = (army) => army.units.flatMap((u) => {
  const upgrades = [...(u.upgrades?.chart ?? []), ...(u.upgrades?.ball ?? [])].flatMap((i) => i.attrs.filter((a) => a.type === 'weapon'));
  const options = Object.values(u.byFaction).flatMap((e) => e.groups.flatMap((g) => g.options));
  return [...options.flatMap((o) => o.weapons), ...upgrades]
    .filter((w) => (w.extra ?? []).filter(isAmmoExtra).length > 1)
    .map((w) => `${u.isc}: ${w.name} (${(w.extra ?? []).join(', ')}) has more than one ammo extra`);
});

// The crest is a file name (CB's) and the R2 key (/crests/<slug>).
/** @param {Army} army */
export const crestSlugProblems = (army) => army.units
  .filter((u) => !/^[a-z0-9-]+$/.test(u.crest ?? ''))
  .map((u) => `${u.isc}: crest "${u.crest ?? ''}" is not a slug in CB's file-name form`);

// isTeamOpsUnit reads one faction's groups, and the picker lists each group
// of a Team-Ops unit on its own: a release putting Infinity Team-Ops on only
// some groups, or in only some factions, would list them wrongly.
/** @param {Army} army */
export const teamOpsGroupProblems = (army) => army.units
  .filter((u) => Object.values(u.byFaction).some((f) => f.groups.some((g) => g.profiles.some((p) => hasSkill(p, SKILL.TEAM_OPS)))))
  .flatMap((u) => [
    ...(isTeamOpsUnit(u) ? [] : [`${u.slug}: Infinity Team-Ops, but isTeamOpsUnit says no`]),
    ...Object.entries(u.byFaction)
      .filter(([, f]) => !(f.groups.length > 1 && f.groups.every((g) => g.profiles.some((p) => hasSkill(p, SKILL.TEAM_OPS)))))
      .map(([factionId]) => `${u.slug} in ${factionId}: Infinity Team-Ops is not on every one of two or more profile groups`),
  ]);

// A unit's armies point somewhere: each is in army.factions (its name, its
// vanilla for the picker and the search), and inFactions lists the armies
// byFaction has (resolveSelection and the Team-Ops check read one, the
// picker the other). A faction's parent may be outside the list (Non-Aligned
// Armies' 900): rootFaction stops there.
/** @param {Army} army */
export const factionIdProblems = (army) => army.units.flatMap((u) => {
  const listed = Object.keys(u.byFaction).map(Number);
  const sorted = (/** @type {number[]} */ ids) => JSON.stringify([...ids].sort((a, b) => a - b));
  return [
    ...listed.filter((f) => !army.factions[f]).map((f) => `${u.isc}: in faction ${f}, which army.factions doesn't list`),
    ...(sorted(u.inFactions) === sorted(listed) ? [] : [`${u.isc}: inFactions ${u.inFactions.join(', ')}, byFaction ${listed.join(', ')}`]),
  ];
});

// The army data chunk (vite.config.js army-core) is the core's JSON in one
// string literal, so its size is about the JSON's bytes. That holds because
// the minifier writes it in backticks: written in double quotes, each of
// the JSON's quotes (a fifth of its bytes) would be escaped, past the
// margin, and check-build would fail the build. On the
// 20261217T155616Z release: 1,868,360 bytes estimated, 1,869,346 built
// (+0.05%: the module's wrapper, and each backslash escaped once more). The
// 10% margin covers what the estimate doesn't see (more escapes, non-ASCII
// written as \u escapes) and still lets the core double: a release is held
// from an estimate of 3.81 MB. scripts/check-build.mjs fails a build whose
// chunk is over the estimate by more than the margin.
export const ARMY_CHUNK_MARGIN = 1.1;
/** @param {Army} army */
export const armyChunkBytes = (army) => new TextEncoder().encode(JSON.stringify(splitNames(army).core)).length;

// A release whose army chunk is too big for the precache would ship with
// offline use broken: it fails its checks instead, so the army updater
// holds it and mails it.
/** @param {Army} army */
export function armyChunkProblems(army) {
  const bytes = armyChunkBytes(army);
  return bytes * ARMY_CHUNK_MARGIN > PRECACHE_MAX_BYTES
    ? [`the army data chunk would be about ${megabytes(bytes)}: with its ${Math.round((ARMY_CHUNK_MARGIN - 1) * 100)}% margin, over the ${megabytes(PRECACHE_MAX_BYTES)} the PWA precaches for offline use (src/lib/precache.js)`]
    : [];
}

// The checks above, for data/invariants.js.
export const ARMY_CHECKS = [ammoExtraProblems, crestSlugProblems, teamOpsGroupProblems, factionIdProblems, armyChunkProblems];
