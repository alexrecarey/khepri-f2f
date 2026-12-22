// army.json -> the search index: one row per loadout the picker can list, each
// with the words it can be found by. Runs at build time, per language
// (indexes.js searchIndex) so the app loads a small chunk instead of the whole
// army; tests call it directly on army.json.
import {SKILL} from '../army/ids.js';
import {rootFaction} from '../army/factions.js';
import {loadoutWeaponName, shortIsc, titleCase} from '../army/names.js';
import {isLieutenant, isTeamOpsUnit} from '../army/traits.js';
import {KIND_ALIASES, SEARCHABLE_SKILLS, UNIT_ALIASES, WEAPON_ALIASES} from './aliases.js';
import {indexWords, initials} from './text.js';

// Where a word came from. Lower is a stronger match: a hit on the unit's
// short name beats one on its weapon.
export const FIELD = {SHORT: 0, NAME: 1, LOADOUT: 2, WEAPON: 3, ALIAS: 4, SKILL: 5};

/** @typedef {import('../types.js').IndexRow} IndexRow */
/** @typedef {import('../types.js').TraitRef} TraitRef */

/**
 * @param {import('../types.js').Army} army
 * @param {import('../types.js').Translator} t the army's language, to name its weapons (army/names.js weaponName)
 * @returns {import('../types.js').SearchIndex}
 */
export function buildIndex(army, t) {
  const factions = army.factions;
  // The calculator only deals in vanilla factions: a sectorial is folded into its parent.
  /** @param {string | number} id */
  const vanillaOf = (id) => rootFaction(factions, id);
  // Each vanilla lists the sectorials folded into it: a recent saved from a
  // sectorial finds its vanilla even when no row names that sectorial now
  // (search.js findRow).
  const vanillas = Object.values(factions)
    .filter((f) => vanillaOf(f.id) === f.id)
    .map((f) => ({
      id: f.id,
      name: f.name,
      sectorials: Object.values(factions)
        .filter((s) => s.id !== f.id && vanillaOf(s.id) === f.id)
        .map((s) => s.id),
    }));

  /** @type {IndexRow[]} */
  const rows = [];
  /** @type {import('../types.js').IndexUnit[]} */
  const units = [];
  // Weapons as the picker names them, [{id, shown, words}], stored once; rows
  // refer to them by position. One per weapon and name: a Combi Rifle and
  // an AP Combi Rifle (a loadout's ammo extra) are two.
  /** @type {import('../types.js').SearchIndex['weapons']} */
  const weapons = [];
  /** @type {Map<string, number>} */
  const weaponAt = new Map();
  /** @param {TraitRef} ref */
  const weaponOf = (ref) => {
    const shown = loadoutWeaponName(ref, army.weapons, t);
    const key = `${ref.id}|${shown}`;
    if (!weaponAt.has(key)) weaponAt.set(key, weapons.push({id: ref.id, shown, words: weaponWords(shown, army.weapons[ref.id]?.[0])}) - 1);
    return /** @type {number} */ (weaponAt.get(key));
  };
  // Skills the same way: [{id, name, words}], rows refer to them by position.
  /** @type {import('../types.js').SearchIndex['skills']} */
  const skills = [];
  /** @type {Map<number, number>} */
  const skillIds = new Map();
  for (const unit of army.units) {
    const short = shortIsc(unit.isc);
    /** @type {Map<string, number>} */
    const unitWords = new Map(); // word -> field
    /**
     * @param {string[]} list
     * @param {number} field
     */
    const add = (list, field) => {
      for (const w of list) if (!unitWords.has(w) || /** @type {number} */ (unitWords.get(w)) > field) unitWords.set(w, field);
    };
    add(indexWords(short), FIELD.SHORT);
    add(UNIT_ALIASES[unit.isc] ?? [], FIELD.SHORT);
    add(indexWords(unit.isc), FIELD.NAME);
    add(indexWords(unit.name), FIELD.NAME);
    // In another language, the English ISC too: players know units by it.
    if (unit.code) add(indexWords(unit.code), FIELD.NAME);

    // What the picker lists: the unit, or a Team-Ops unit's troopers.
    const entries = unitEntries(unit, short, unitWords, vanillaOf);

    // The same loadout reached through several sectorials of one vanilla is
    // one row; `factions` remembers which real faction to load it from.
    /** @type {Map<string, IndexRow>} */
    const byKey = new Map();
    for (const [factionId, entry] of Object.entries(unit.byFaction)) {
      const vanilla = vanillaOf(factionId);
      for (const group of entry.groups) {
        const profile = group.profiles[0];
        // Keyed by group id for a Team-Ops unit, null for every other.
        const e = /** @type {UnitEntry} */ (entries.get(group.id) ?? entries.get(null));
        const ltTwins = lieutenantTwins(group.options);
        for (const option of group.options) {
          if (ltTwins.has(option.id)) continue;
          const key = [group.id, option.id, option.name, option.points, option.swc,
            option.weapons.map((w) => w.id).join('.')].join('|');
          let row = byKey.get(key);
          if (!row) {
            row = makeRow(rows.length, unit, e.unit.short, group, profile, option, e.words, weaponOf, ({id, name}) => {
              if (!skillIds.has(id)) skillIds.set(id, skills.push({id, name, words: indexWords(name)}) - 1);
              return /** @type {number} */ (skillIds.get(id));
            });
            byKey.set(key, row);
            rows.push(row);
          }
          if (!(vanilla in row.factions)) row.factions[vanilla] = Number(factionId);
        }
      }
    }
    for (const e of entries.values()) units.push(e.unit);
  }
  return {version: 2, factions: vanillas, units, weapons, skills, rows};
}

/** An index unit, and its words as a map for telling loadout words apart.
 * @typedef {{unit: import('../types.js').IndexUnit, words: Map<string, number>}} UnitEntry */

// What the picker lists for a unit: the unit itself (keyed null), or for a
// Team-Ops unit (army/traits.js) each profile group (keyed by its id), named
// and found by the group's name ("Kaizoku Heavy Spec-Ops"), then the unit's.
/**
 * @param {import('../types.js').UnitRow} unit
 * @param {string} short
 * @param {Map<string, number>} unitWords
 * @param {(id: string | number) => number} vanillaOf
 * @returns {Map<number | null, UnitEntry>}
 */
function unitEntries(unit, short, unitWords, vanillaOf) {
  const placed = Object.entries(unit.byFaction)
    .flatMap(([factionId, entry]) => entry.groups.map((group) => ({group, vanilla: vanillaOf(factionId)})));
  if (!isTeamOpsUnit(unit)) {
    const type = placed[0]?.group.profiles[0]?.type ?? null;
    const factions = [...new Set(Object.keys(unit.byFaction).map(vanillaOf))];
    return new Map([[null, {unit: {id: unit.id, name: unit.isc, short, type, factions, words: [...unitWords]}, words: unitWords}]]);
  }
  const groupIds = [...new Set(placed.map((p) => p.group.id))];
  return new Map(groupIds.map((groupId) => {
    const here = placed.filter((p) => p.group.id === groupId);
    const {group} = here[0];
    const full = trooperName(group, unit);
    const name = shortIsc(full);
    const own = indexWords(name);
    // Its own name first; the unit's words after, never stronger than a name.
    const words = new Map([...own.map((w) => /** @type {[string, number]} */ ([w, FIELD.SHORT])),
      ...[...unitWords].filter(([w]) => !own.includes(w)).map(([w, field]) => /** @type {[string, number]} */ ([w, Math.max(field, FIELD.NAME)]))]);
    return [groupId, {words, unit: {id: unit.id, groupId, parent: short, name: full, short: name,
      type: group.profiles[0]?.type ?? null, factions: [...new Set(here.map((p) => p.vanilla))], words: [...words]}}];
  }));
}

// A Team-Ops trooper's name: its group's, unless that only repeats the unit's
// (Ariadna's MI is "ARIADNA TEAM-OPS"), then its first profile's.
/**
 * @param {import('../types.js').GroupRow} group
 * @param {import('../types.js').UnitRow} unit
 */
function trooperName(group, unit) {
  /** @param {string} s */
  const bare = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const profile = group.profiles[0]?.name;
  if (group.isc && bare(group.isc) !== bare(unit.isc)) return group.isc;
  return profile ? titleCase(profile) : unit.isc;
}

// Lieutenant changes nothing on the table, so a Lieutenant loadout with the
// same weapons, equipment and other skills as a plain one (points and SWC may
// differ) is left out: the picker would list the same trooper twice.
/** @param {import('../types.js').OptionRow} o */
const kit = (o) => JSON.stringify([
  o.weapons.map((w) => w.id).sort(),
  (o.equip ?? []).map((e) => e.name).sort(),
  (o.skills ?? []).filter((s) => !isLieutenant(s)).map((s) => `${s.name}${(s.extra ?? []).join(',')}`).sort(),
]);
/** @param {import('../types.js').OptionRow[]} options */
export function lieutenantTwins(options) {
  const plain = new Set(options.filter((o) => !(o.skills ?? []).some(isLieutenant)).map(kit));
  return new Set(options.filter((o) => (o.skills ?? []).some(isLieutenant) && plain.has(kit(o))).map((o) => o.id));
}

// A weapon is found by the words of its name as the picker shows it, the
// loadout's ammo extra included ("ap combi"). Its initials and aliases are
// the chart's: "cr" finds an AP Combi Rifle too, and the aliases are
// players' shorthand for the English chart names ("hmg"), which they use in
// any language (`row.en` in another language).
/**
 * @param {string} shown the name as the picker shows it (army/names.js loadoutWeaponName)
 * @param {import('../types.js').WeaponRow} [row] the chart's first row; none for an item without one
 * @returns {[string, number][]}
 */
function weaponWords(shown, row) {
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const w of indexWords(shown)) out.set(w, FIELD.WEAPON);
  const chart = row?.name ?? shown;
  const init = initials(chart);
  if (init && !out.has(init)) out.set(init, FIELD.ALIAS);
  for (const a of WEAPON_ALIASES[row?.en ?? chart] ?? []) if (!out.has(a)) out.set(a, FIELD.ALIAS);
  return [...out];
}

/**
 * @param {number} id
 * @param {import('../types.js').UnitRow} unit
 * @param {string} short
 * @param {import('../types.js').GroupRow} group
 * @param {import('../types.js').ProfileRow | undefined} profile
 * @param {import('../types.js').OptionRow} option
 * @param {Map<string, number>} unitWords
 * @param {(weapon: TraitRef) => number} weaponOf its position in the index's weapons
 * @param {(skill: TraitRef) => number} skillId
 * @returns {IndexRow}
 */
function makeRow(id, unit, short, group, profile, option, unitWords, weaponOf, skillId) {
  // Loadout names are mostly the unit's name in capitals; keep only the words
  // they add ("BIPANDRA", "Hacker").
  const loadoutWords = indexWords(option.name).filter((w) => !unitWords.has(w));
  // Kind nicknames ("tr bot") and searchable skills ride with the loadout
  // words: the skill can come with the loadout, not the unit (Probots, Mulebots).
  const skillIds = new Set([...(profile?.skills ?? []), ...(option.skills ?? [])].map((s) => s.id));
  /** @param {string} w */
  const addWord = (w) => { if (!unitWords.has(w) && !loadoutWords.includes(w)) loadoutWords.push(w); };
  for (const k of KIND_ALIASES) {
    if (profile?.type === k.type && skillIds.has(k.skill)) k.words.forEach(addWord);
  }
  // Searchable skills by the name the data gives them, in its language.
  for (const s of [...(profile?.skills ?? []), ...(option.skills ?? [])]) {
    if (SEARCHABLE_SKILLS.includes(s.id)) indexWords(s.name).forEach(addWord);
  }
  // "+SD": a weapon or the BS Attack skill with Special Dice (reactive picks).
  /** @param {string[] | undefined} extra */
  const sd = (extra) => (extra ?? []).some((e) => /^\+\d+SD$/.test(e));
  const skills = [...(profile?.skills ?? []), ...(option.skills ?? [])];
  if (option.weapons.some((w) => sd(w.extra)) || skills.some((k) => k.id === SKILL.BS_ATTACK && sd(k.extra))) addWord('sd');
  // Every skill of the profile and loadout ("mimetism", "sixth sense"):
  // a weak field, found exactly or by prefix only (search.js).
  const skillList = [...new Map(skillsOf(profile, option).map((s) => [s.id, s])).values()].map(skillId);
  return {
    id,
    unitId: unit.id,
    groupId: group.id,
    profileId: profile?.id ?? null,
    optionId: option.id,
    factions: {},
    unit: short,
    loadout: option.name,
    weapons: option.weapons.map(weaponOf),
    type: profile?.type ?? null,
    bs: profile?.bs ?? null,
    points: option.points,
    swc: option.swc,
    loadoutWords,
    skills: skillList,
  };
}

/**
 * @param {import('../types.js').ProfileRow | undefined} profile
 * @param {import('../types.js').OptionRow} option
 */
const skillsOf = (profile, option) => [...(profile?.skills ?? []), ...(option.skills ?? [])];
