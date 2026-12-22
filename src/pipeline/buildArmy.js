// The Army data pipeline, pure: buildArmy turns Corvus Belli's Army API files
// (src/pipeline/raw.js) into army.json and the names files, as values and as
// text. Every build runs it on a snapshot of those files
// (src/pipeline/snapshot.js, vite.config.js); scripts/fetch-army.mjs
// downloads one and checks it, and the updater Worker (to come) will do the
// same from R2. So nothing here reads the network, the disk, the clock or the
// process (src/layering.test.mjs checks what it loads).
//
// Steps:
//   1. compact   resolve ids to names, keep what the calculator uses
//   2. normalize Army encodings -> army.json fields (src/army/normalize.js):
//                misspelt names fixed (RENAMES), ammo as a list, the Saving
//                Roll as {attr, halved, armZero, alsoBts}, "BS=12"-style
//                loadout skills as option.statOverrides
//   3. validate  the army invariants (src/data/invariants.js armyInvariants):
//                every value the rules read is one they understand
//                (src/rules/validateArmy.js), and every shape and bound the
//                code assumes holds; a check that could not run on the
//                release is listed apart (fix the check)
//   4. crests    each profile's unit crest as a slug (unit.crest, or
//                profile.crest where a profile has its own)
//   5. names     the other languages' names (localNames.js), checked
//                against this army; their downloads are asked for one at
//                a time, only now
// The files come out only when every step passed: any problem, or a check
// that could not run, leaves `files` null with the list of what to look at.

import {UnknownValue, normalizeWeaponRow, statOverrides} from '../army/normalize.js';
import {armyInvariants} from '../data/invariants.js';
import {fireteamLimits} from '../army/fireteams.js';
import {clean, compactUpgrades, int, resolvers} from './compact.js';
import {localNames} from './localNames.js';

/** @typedef {import('./raw.js').RawLanguage} RawLanguage */
/** @typedef {import('./raw.js').RawRef} RawRef */
/** @typedef {import('./compact.js').Resolve} Resolve */

/**
 * A unit while it is put together from every army that lists it; army.json's
 * UnitRow once done (a name or slug the files leave out stays null).
 * @typedef {object} BuildingUnit
 * @property {number} id
 * @property {string} isc
 * @property {string | null} name
 * @property {string | null} slug
 * @property {number[]} inFactions
 * @property {Record<string, {groups: {profiles: {crest?: string | null}[]}[]}>} byFaction
 * @property {ReturnType<typeof compactUpgrades>} [upgrades]
 * @property {string | null} [crest]
 * @property {{all: number, fto: number}} [fireteam]
 */

// Languages besides English whose names are written next to army.json
// (src/army/names.<lang>.json; see src/army/localize.js). The raw input
// carries each one's download beside the English.
export const LANGUAGES = ['es'];

const SOURCE = 'https://api.corvusbelli.com/army (Corvus Belli, Infinity Army). Unofficial snapshot.';

// "https://assets.corvusbelli.net/army/img/logo/units/scouts-1-1.svg" -> "scouts-1-1"
/** @param {unknown} url */
const crestSlug = (url) => (typeof url === 'string' ? /\/units\/([a-z0-9-]+)\.svg$/.exec(url)?.[1] ?? null : null);

// The unit's crest is its first profile's; a profile only keeps its own when
// it differs, so army.json doesn't repeat the same slug on every profile.
/** @param {BuildingUnit} unit */
function hoistCrests(unit) {
  const groups = Object.values(unit.byFaction).flatMap((f) => f.groups);
  unit.crest = groups.flatMap((g) => g.profiles).find((p) => p.crest)?.crest ?? null;
  for (const p of groups.flatMap((g) => g.profiles)) if (p.crest === unit.crest || !p.crest) delete p.crest;
  if (!unit.crest) delete unit.crest;
}

/**
 * The weapon chart by id, one row per firing mode.
 * @param {import('./raw.js').RawWeapon[]} rows
 * @param {Resolve} ammoName
 * @param {<T>(where: string, fn: () => T, fallback: T) => T} normalizing
 */
function compactWeapons(rows, ammoName, normalizing) {
  /** @type {Record<string, import('../types.js').WeaponRow[]>} */
  const table = {};
  for (const w of rows) {
    if (w.type !== 'WEAPON') continue;
    const dist = w.distance ?? {};
    const ranges = ['short', 'med', 'long', 'max']
      .map((band) => dist[band])
      .filter((b) => b && b.max !== null && b.max !== undefined)
      .map((b) => ({to: /** @type {number} */ (b?.max), mod: int(b?.mod) ?? 0}))
      .sort((a, b) => a.to - b.to);
    const raw = {
      name: clean(w.name),
      mode: clean(w.mode),
      ammo: Number(w.ammunition) > 0 ? ammoName(/** @type {number} */ (w.ammunition)) : null,
      burst: int(w.burst),
      dmg: int(w.damage),
      saving: clean(w.saving) ?? '',
      saves: clean(w.savingNum) ?? '',
      props: w.properties ?? [],
      ranges: ranges.length > 0 ? ranges : null,
    };
    // A row normalize.js can't read is kept as it came (save null); it is
    // reported, so it never reaches a written army.json.
    const fallback = /** @type {ReturnType<typeof normalizeWeaponRow>} */ (/** @type {unknown} */ ({...raw, save: null}));
    const row = normalizing(`weapon ${w.id} ${raw.name}`, () => normalizeWeaponRow(raw), fallback);
    (table[w.id] ??= []).push(/** @type {import('../types.js').WeaponRow} */ (/** @type {unknown} */ (row)));
  }
  return table;
}

/**
 * @param {RawRef[] | null | undefined} list
 * @param {Resolve} resolve
 * @param {Resolve} extraName
 * @returns {import('../types.js').TraitRef[]}
 */
function refs(list, resolve, extraName) {
  return (list ?? [])
    .filter((x) => x && x.id !== null && x.id !== undefined)
    .map((x) => {
      /** @type {import('../types.js').TraitRef} */
      const ref = {id: x.id, name: resolve(x.id)};
      const extra = (x.extra ?? []).map(extraName).filter(Boolean);
      if (extra.length > 0) ref.extra = extra;
      return ref;
    });
}

// One language's faction files by id, in id order (an object's integer
// keys come in that order): the first copy of a unit read is the one kept.
/** @param {import('./raw.js').RawLanguage} language */
const byId = (language) => new Map(Object.entries(language.factions).map(([id, file]) => [Number(id), file]));

/**
 * Steps 1, 2 and 4: the English download as army.json's Army, before it is
 * checked. `unknownValues` are the values normalize.js doesn't recognise,
 * kept as they came; buildArmy reports them with the invariants' problems.
 * @param {import('./raw.js').RawLanguage} en
 * @param {{generatedAt: string, mercs?: boolean}} options
 */
export function compactArmy(en, {generatedAt, mercs = false}) {
  const {metadata} = en;
  const factionFiles = byId(en);
  const enFiles = [...factionFiles.values()];

  /** @type {Set<string>} */
  const unresolved = new Set();
  /** @type {Set<string>} */
  const unknownValues = new Set();
  /** @type {<T>(where: string, fn: () => T, fallback: T) => T} */
  const normalizing = (where, fn, fallback) => {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof UnknownValue)) throw e;
      unknownValues.add(`${e.message} (${where})`);
      return fallback;
    }
  };

  const {skillName, equipName, extraName, ammoName, typeName, categoryName, weaponName} = resolvers(metadata, enFiles, unresolved);
  const weapons = compactWeapons(metadata.weapons, ammoName, normalizing);
  const metaFactions = new Map(metadata.factions.map((f) => [f.id, f]));

  /** @type {Record<string, unknown>} */
  const factions = {};
  /** @type {Map<number, BuildingUnit>} */
  const units = new Map();
  /** @type {string[]} */
  const log = [];
  for (const [fid, file] of factionFiles) {
    const meta = metaFactions.get(fid);
    const name = clean(meta?.name) ?? `Faction ${fid}`;
    factions[fid] = {
      id: fid,
      name,
      slug: meta?.slug ?? null,
      parent: meta?.parent ?? null,
      logo: meta?.logo ?? null,
      version: file.version ?? null,
    };

    const ids = new Set(file.units.map((u) => u.id));
    let dropped = 0;
    for (const u of file.units) {
      // Every faction file also carries the ~50-unit mercenary pool the Army
      // app offers as hireable extras (factions: [], canonical: 1, id >=
      // 10000, slug "merc-..."). Those are not part of the faction's roster;
      // they are skipped unless `mercs`.
      const native = (u.factions ?? []).includes(fid);
      if (!native && !mercs) {
        dropped += 1;
        continue;
      }
      // A mercenary-pool copy of a native unit lives under id + 10000; fold it
      // onto the base id so it merges with the real unit.
      const isMercCopy = !native && u.id >= 10000;
      if (isMercCopy && ids.has(u.id - 10000)) continue;
      const unitId = isMercCopy ? u.id - 10000 : u.id;
      const groups = (u.profileGroups ?? []).map((g) => ({
        id: g.id,
        isc: clean(g.isc),
        category: g.category ? categoryName(g.category) : null,
        profiles: (g.profiles ?? []).map((p) => ({
          id: p.id,
          name: clean(p.name),
          type: p.type === null || p.type === undefined ? null : typeName(p.type),
          move: p.move ?? null,
          cc: p.cc,
          bs: p.bs,
          ph: p.ph,
          wip: p.wip,
          arm: p.arm,
          bts: p.bts,
          w: p.w,
          str: Boolean(p.str),
          s: p.s,
          ava: p.ava,
          skills: refs(p.skills, skillName, extraName),
          equip: refs(p.equip, equipName, extraName),
          weapons: refs(p.weapons, weaponName, extraName),
          crest: crestSlug(p.logo),
        })),
        options: (g.options ?? []).map((o) => {
          const skills = refs(o.skills, skillName, extraName);
          const overrides = normalizing(`${u.isc} ${o.name}`, () => statOverrides(skills), null);
          return {
            id: o.id,
            name: clean(o.name),
            points: o.points,
            swc: clean(o.swc === null || o.swc === undefined ? null : String(o.swc)) ?? '0',
            weapons: refs(o.weapons, weaponName, extraName),
            skills,
            equip: refs(o.equip, equipName, extraName),
            ...(overrides ? {statOverrides: overrides} : {}),
            // FTO loadouts reach bigger fireteams (src/army/fireteams.js); a
            // flag, so the rules don't read the loadout's name.
            ...(/\bFTO\b/.test(o.name ?? '') ? {fto: true} : {}),
          };
        }),
      }));

      const existing = units.get(unitId);
      /** @type {BuildingUnit} */
      const unit = existing ?? {
        id: unitId,
        isc: clean(u.isc) ?? clean(u.name) ?? String(unitId),
        name: clean(u.name),
        slug: u.slug ?? null,
        inFactions: [],
        byFaction: {},
      };
      // Identical in every faction file the unit appears in; keep the first.
      if (!existing) {
        const upgrades = compactUpgrades(u.spectables, {
          skill: skillName, equip: equipName, weapon: weaponName, extra: extraName,
        });
        if (upgrades) unit.upgrades = upgrades;
      }
      unit.inFactions.push(fid);
      unit.byFaction[fid] = {groups};
      units.set(unitId, unit);
    }
    log.push(`${name} (${fid}): ${file.units.length - dropped} units, version ${file.version}` +
      (dropped ? `, skipped ${dropped} mercenary-pool units` : ''));
  }

  // The largest fireteam each unit can join in any army read (vanilla or
  // sectorial; src/army/fireteams.js): {all, fto}, absent when it can't.
  const fireteams = fireteamLimits(enFiles.map((f) => f.fireteamChart));
  for (const unit of units.values()) {
    hoistCrests(unit);
    const ft = unit.slug ? fireteams[unit.slug] : null;
    if (ft && (ft.all || ft.fto)) unit.fireteam = ft;
  }

  // The snapshot is the Army, plus where and when it came from.
  const army = /** @type {import('../types.js').Army} */ (/** @type {unknown} */ ({
    generatedAt,
    source: SOURCE,
    factions,
    units: [...units.values()].sort((a, b) => a.isc.localeCompare(b.isc, 'en')),
    weapons,
  }));

  return {army, log, unresolved: [...unresolved], unknownValues: [...unknownValues]};
}

/**
 * Step 5: one other language's names for `army`, from its download of the
 * same armies: problems stop the build, warnings don't (localNames.js).
 * Throws when the download is missing one of the armies.
 * @param {string} lang
 * @param {RawLanguage} en
 * @param {RawLanguage} local `lang`'s download
 * @param {import('../types.js').Army} army
 */
export function armyNames(lang, en, local, army) {
  const enFiles = byId(en);
  for (const id of enFiles.keys()) if (!local.factions[id]) throw new Error(`Faction ${id} has no ${lang} file`);
  return localNames(lang, army, {
    enMetadata: en.metadata,
    enFiles,
    metadata: local.metadata,
    files: new Map([...enFiles.keys()].map((id) => [id, local.factions[id]])),
  });
}

/**
 * The files, by name, as fetch-army has always written them to src/army/
 * (now the test fixture) and the build ships them.
 * @param {import('../types.js').Army} army
 * @param {Record<string, import('../types.js').NamesFile>} names by language
 * @returns {Record<string, string>}
 */
export const armyFiles = (army, names) => ({
  'army.json': JSON.stringify(army, null, 1) + '\n',
  ...Object.fromEntries(Object.entries(names).map(([lang, n]) => [`names.${lang}.json`, JSON.stringify(n) + '\n'])),
});

/**
 * @typedef {object} BuiltArmy
 * @property {import('../types.js').Army} army
 * @property {Record<string, string> | null} files army.json and the names files (armyFiles), null when anything below stops them
 * @property {string[]} log a line per army: its units and version
 * @property {string[]} unresolved ids no name was found for (`skill:123`)
 * @property {string[]} problems what the calculator can't take yet: values normalize.js doesn't know, and the invariants' problems
 * @property {string[]} failed the invariants' checks that could not run on this release
 * @property {Record<string, {problems: string[], warnings: string[]}>} languages each other language's names; not looked at (empty) while the army has problems
 */

/**
 * Gives a language's download (Spanish...) when buildArmy asks for it: the
 * caller reads it from the disk, the network or R2.
 * @callback LoadLanguage
 * @param {string} lang
 * @returns {Promise<RawLanguage>}
 */

/**
 * Every step. The files come out only when the army has no problem, every
 * check ran and every language's names line up. Throws on a download that
 * is not whole (an army with no units, a language missing an army).
 *
 * The other languages are asked for one at a time, and only once English
 * has passed the checks: a broken release never loads them, and the
 * invariants never run with a second download in memory (the updater
 * Worker has 128 MB).
 * @param {RawLanguage} en the English download, faction files keyed by id
 * @param {LoadLanguage} loadLanguage each other language's download (LANGUAGES)
 * @param {{generatedAt: string, mercs?: boolean}} options `generatedAt` is
 *   the time army.json says it was made (the caller's clock); `mercs` keeps
 *   the mercenary pool every faction file carries (see compactArmy)
 * @returns {Promise<BuiltArmy>}
 */
export async function buildArmy(en, loadLanguage, options) {
  for (const [id, file] of byId(en)) {
    if (!Array.isArray(file.units) || file.units.length === 0) {
      throw new Error(`Faction ${id} returned no units (unknown faction id?)`);
    }
  }
  const compacted = compactArmy(en, options);
  return finishArmy(compacted, armyInvariants(compacted.army), en, loadLanguage);
}

/**
 * buildArmy past the checks: their result (step 3, with the unknown values
 * of step 2) decides, then each other language's names (step 5). A step of
 * its own so the tests can reach the written files from a cut of the data,
 * which the whole-Army checks always fail.
 * @param {ReturnType<typeof compactArmy>} compacted
 * @param {{problems: string[], failed: string[]}} checked armyInvariants(compacted.army)
 * @param {RawLanguage} en
 * @param {LoadLanguage} loadLanguage
 * @returns {Promise<BuiltArmy>}
 */
export async function finishArmy({army, log, unresolved, unknownValues}, checked, en, loadLanguage) {
  const problems = [...unknownValues, ...checked.problems];
  const report = {army, log, unresolved, problems, failed: checked.failed};
  if (problems.length > 0 || checked.failed.length > 0) return {...report, files: null, languages: {}};

  // The other languages' names, checked against this army before anything
  // is written. Only what armyNames returns is kept: each download can go.
  /** @type {BuiltArmy['languages']} */
  const languages = {};
  /** @type {Record<string, import('../types.js').NamesFile>} */
  const names = {};
  for (const lang of LANGUAGES) {
    const local = armyNames(lang, en, await loadLanguage(lang), army);
    languages[lang] = {problems: local.problems, warnings: local.warnings};
    names[lang] = local.names;
  }
  const ok = Object.values(languages).every((l) => l.problems.length === 0);
  return {...report, files: ok ? armyFiles(army, names) : null, languages};
}
