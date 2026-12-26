// What changed between two army.json: one entry per unit, with the armies
// whose changes are identical merged into one entry, each change naming the
// profile or loadout it belongs to; then the weapons. Pure, so the
// army-changelog skill (.claude/skills/army-changelog, its page) and the
// updater Worker's report (updater/) read the same diff. Loadouts are
// labelled "NAME|pts · SWC · kit" because several loadouts of one unit often
// share a name.
//
// Each line carries a `key` saying what it is about (ChangeKey), so a
// summary counts lines by key and `op`, never by their text.

/** @typedef {import('../types.js').Army} Army */
/** @typedef {import('../types.js').TraitRef} TraitRef */
/** @typedef {import('../types.js').FactionEntry} FactionEntry */
/** @typedef {import('../types.js').OptionRow} OptionRow */
/** @typedef {import('../types.js').ProfileRow} ProfileRow */
/** @typedef {import('../types.js').WeaponRow} WeaponRow */
/**
 * What a line is about. A unit's: 'unit' (new to the data, or gone from it),
 * 'army' (added to an army, or no longer in it), 'group', 'category',
 * 'profile', 'loadout' (added or removed), 'name' (a profile or loadout
 * renamed), 'stat', 'skill', 'equipment', 'weapon' (on a profile or a
 * loadout), 'points', 'swc', 'override' (a loadout's stat override), 'fto'.
 * A weapon's: 'weapon' (new or removed), 'mode' (added or removed), 'field'
 * (a mode's value changed).
 * @typedef {'unit' | 'army' | 'group' | 'category' | 'profile' | 'loadout' | 'name' | 'stat' | 'skill' | 'equipment' | 'weapon' | 'points' | 'swc' | 'override' | 'fto' | 'mode' | 'field'} ChangeKey
 */
/**
 * One line of the changelog. `target`: the profile name, or the loadout's
 * "NAME|pts · SWC · kit" label (loadoutLabel), or null for the whole unit.
 * `kind` groups lines on the page.
 * @typedef {{kind: string, key: ChangeKey, target: string | null, op: 'add' | 'remove' | 'change' | 'up' | 'down', text: string}} Change
 */
/** @typedef {Omit<Change, 'target'>} WeaponChange */
/** @typedef {{unit: string, slug: string, crest: string | null, factions: number[], changes: Change[]}} UnitEntry */
/** @typedef {{weapon: string, factions: number[], changes: WeaponChange[]}} WeaponEntry */
/**
 * @typedef {object} Changelog
 * @property {{version: string, date: string}} from
 * @property {{version: string, date: string}} to
 * @property {{id: number, name: string, parent: number | null, logo: string | null}[]} factions every army of `after`, for the page's facets and logos
 * @property {UnitEntry[]} units by unit name
 * @property {WeaponEntry[]} weapons by weapon name
 */

/** @typedef {'type' | 'move' | 'cc' | 'bs' | 'ph' | 'wip' | 'arm' | 'bts' | 'w' | 'str' | 's' | 'ava'} ProfileStat */
// The profile fields compared, in the order the changelog lists them, with their labels.
/** @type {Record<ProfileStat, string>} */
const STAT_LABEL = {type: 'Type', move: 'MOV', cc: 'CC', bs: 'BS', ph: 'PH', wip: 'WIP', arm: 'ARM', bts: 'BTS', w: 'W/STR', str: 'STR flag', s: 'S', ava: 'AVA'};
const STATS = /** @type {ProfileStat[]} */ (Object.keys(STAT_LABEL));
// AVA -1 is Total.
const AVA_TOTAL = -1;

/** @param {TraitRef} trait "Name (extra, extra)" */
const traitText = (trait) => trait.name + (trait.extra?.length ? ` (${trait.extra.join(', ')})` : '');

/**
 * @param {ProfileStat} stat
 * @param {unknown} value
 */
function statText(stat, value) {
  if (value === undefined) return '—';
  if (stat === 'move') return /** @type {number[]} */ (value).join('-');
  if (stat === 'ava' && value === AVA_TOTAL) return 'T';
  if (stat === 'str') return value ? 'STR' : 'W';
  return String(value);
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The traits added and removed between two lists, as changes.
 * @param {TraitRef[] | undefined} oldList
 * @param {TraitRef[] | undefined} newList
 * @param {string} kind
 * @param {'skill' | 'equipment' | 'weapon'} key
 * @param {string} what the line's label: Skill, Equipment, Weapon
 * @param {string} target
 * @returns {Change[]}
 */
function listDiff(oldList = [], newList = [], kind, key, what, target) {
  const oldTexts = oldList.map(traitText);
  const newTexts = newList.map(traitText);
  return [
    ...newTexts.filter((text) => !oldTexts.includes(text)).map((text) => ({kind, key, target, op: /** @type {const} */ ('add'), text: `${what}: ${text}`})),
    ...oldTexts.filter((text) => !newTexts.includes(text)).map((text) => ({kind, key, target, op: /** @type {const} */ ('remove'), text: `${what}: ${text}`})),
  ];
}

// A loadout's label: its name, then (after "|") points, SWC and kit, since
// several loadouts of one unit often share a name.
/** @param {OptionRow} option */
function loadoutLabel(option) {
  const kit = [...option.weapons, ...option.skills, ...option.equip].map(traitText).join(', ') || 'no extras';
  return `${option.name}|${option.points} pts · ${option.swc} SWC · ${kit}`;
}

/**
 * One profile's changes.
 * @param {ProfileRow} oldProfile
 * @param {ProfileRow} newProfile
 * @returns {Change[]}
 */
function profileDiff(oldProfile, newProfile) {
  const target = newProfile.name;
  /** @type {Change[]} */
  const out = [];
  if (oldProfile.name !== newProfile.name) out.push({kind: 'other', key: 'name', target, op: 'change', text: `Renamed from ${oldProfile.name}`});
  for (const stat of STATS) {
    if (same(oldProfile[stat], newProfile[stat])) continue;
    out.push({kind: 'stats', key: 'stat', target, op: 'change', text: `${STAT_LABEL[stat]}: ${statText(stat, oldProfile[stat])} → ${statText(stat, newProfile[stat])}`});
  }
  out.push(...listDiff(oldProfile.skills, newProfile.skills, 'skills', 'skill', 'Skill', target));
  out.push(...listDiff(oldProfile.equip, newProfile.equip, 'skills', 'equipment', 'Equipment', target));
  out.push(...listDiff(oldProfile.weapons, newProfile.weapons, 'loadouts', 'weapon', 'Weapon', target));
  return out;
}

/**
 * One loadout's changes.
 * @param {OptionRow} oldOption
 * @param {OptionRow} newOption
 * @returns {Change[]}
 */
function loadoutDiff(oldOption, newOption) {
  const target = loadoutLabel(newOption);
  /** @type {Change[]} */
  const out = [];
  if (oldOption.name !== newOption.name) out.push({kind: 'other', key: 'name', target, op: 'change', text: `Loadout renamed from ${oldOption.name}`});
  if (oldOption.points !== newOption.points) {
    out.push({kind: 'points', key: 'points', target, op: newOption.points > oldOption.points ? 'up' : 'down', text: `Points: ${oldOption.points} → ${newOption.points}`});
  }
  if (oldOption.swc !== newOption.swc) {
    out.push({kind: 'points', key: 'swc', target, op: Number(newOption.swc) > Number(oldOption.swc) ? 'up' : 'down', text: `SWC: ${oldOption.swc} → ${newOption.swc}`});
  }
  out.push(...listDiff(oldOption.weapons, newOption.weapons, 'loadouts', 'weapon', 'Weapon', target));
  out.push(...listDiff(oldOption.skills, newOption.skills, 'skills', 'skill', 'Skill', target));
  out.push(...listDiff(oldOption.equip, newOption.equip, 'skills', 'equipment', 'Equipment', target));
  if (!same(oldOption.statOverrides, newOption.statOverrides)) {
    out.push({kind: 'stats', key: 'override', target, op: 'change', text: `Loadout stat override: ${JSON.stringify(oldOption.statOverrides ?? {})} → ${JSON.stringify(newOption.statOverrides ?? {})}`});
  }
  if (Boolean(oldOption.fto) !== Boolean(newOption.fto)) {
    out.push({kind: 'other', key: 'fto', target, op: 'change', text: newOption.fto ? 'Now an FTO loadout' : 'No longer FTO'});
  }
  return out;
}

/**
 * A unit's changes in one army. `labels`: the line for an army that gained or
 * lost the unit ('unit' when the unit itself is new or gone, 'army' when only
 * this army's list changed).
 * @param {FactionEntry | undefined} oldEntry
 * @param {FactionEntry | undefined} newEntry
 * @param {{added: {key: 'unit' | 'army', text: string}, removed: {key: 'unit' | 'army', text: string}}} labels
 * @returns {Change[]}
 */
function diffFaction(oldEntry, newEntry, labels) {
  if (!oldEntry) return [{kind: 'new', key: labels.added.key, target: null, op: 'add', text: labels.added.text}];
  if (!newEntry) return [{kind: 'removed', key: labels.removed.key, target: null, op: 'remove', text: labels.removed.text}];
  /** @type {Change[]} */
  const out = [];
  const oldGroups = new Map(oldEntry.groups.map((group) => [group.id, group]));
  const newGroups = new Map(newEntry.groups.map((group) => [group.id, group]));
  for (const [id, group] of newGroups) {
    if (!oldGroups.has(id)) out.push({kind: 'loadouts', key: 'group', target: group.isc, op: 'add', text: `New profile group: ${group.isc}`});
  }
  for (const [id, group] of oldGroups) {
    if (!newGroups.has(id)) out.push({kind: 'loadouts', key: 'group', target: group.isc, op: 'remove', text: `Profile group removed: ${group.isc}`});
  }
  for (const [id, newGroup] of newGroups) {
    const oldGroup = oldGroups.get(id);
    if (!oldGroup) continue;
    if (oldGroup.category !== newGroup.category) {
      out.push({kind: 'other', key: 'category', target: newGroup.isc, op: 'change', text: `Category: ${oldGroup.category ?? '—'} → ${newGroup.category ?? '—'}`});
    }
    const oldProfiles = new Map(oldGroup.profiles.map((profile) => [profile.id, profile]));
    for (const newProfile of newGroup.profiles) {
      const oldProfile = oldProfiles.get(newProfile.id);
      if (oldProfile) out.push(...profileDiff(oldProfile, newProfile));
      else out.push({kind: 'loadouts', key: 'profile', target: newProfile.name, op: 'add', text: `New profile: ${newProfile.name}`});
    }
    for (const oldProfile of oldGroup.profiles) {
      if (!newGroup.profiles.some((profile) => profile.id === oldProfile.id)) {
        out.push({kind: 'loadouts', key: 'profile', target: oldProfile.name, op: 'remove', text: `Profile removed: ${oldProfile.name}`});
      }
    }
    const oldOptions = new Map(oldGroup.options.map((option) => [option.id, option]));
    const newOptions = new Map(newGroup.options.map((option) => [option.id, option]));
    for (const [optionId, newOption] of newOptions) {
      const oldOption = oldOptions.get(optionId);
      if (oldOption) out.push(...loadoutDiff(oldOption, newOption));
      else out.push({kind: 'loadouts', key: 'loadout', target: loadoutLabel(newOption), op: 'add', text: 'New loadout'});
    }
    for (const [optionId, oldOption] of oldOptions) {
      if (!newOptions.has(optionId)) out.push({kind: 'loadouts', key: 'loadout', target: loadoutLabel(oldOption), op: 'remove', text: 'Loadout removed'});
    }
  }
  return out;
}

/** @param {{to: number, mod: number}[]} ranges '8":+3 16":0 ...' */
const rangesText = (ranges) => ranges.map((band) => `${band.to}":${band.mod > 0 ? '+' : ''}${band.mod}`).join(' ');

/**
 * A weapon field's value as the changelog writes it. A weapon without
 * ranges (CC, Deployable) has them null.
 * @param {string} field
 * @param {unknown} value
 */
function fieldText(field, value) {
  if (value === undefined) return '—';
  if (field === 'ranges') return value ? rangesText(/** @type {{to: number, mod: number}[]} */ (value)) : '—';
  if (Array.isArray(value)) return value.join(', ') || '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * A weapon's changes, mode by mode.
 * @param {WeaponRow[]} oldModes
 * @param {WeaponRow[]} newModes
 * @returns {WeaponChange[]}
 */
function weaponDiff(oldModes, newModes) {
  /** @type {WeaponChange[]} */
  const out = [];
  const oldByMode = new Map(oldModes.map((row) => [row.mode ?? '', row]));
  const newByMode = new Map(newModes.map((row) => [row.mode ?? '', row]));
  for (const [mode, newRow] of newByMode) {
    const oldRow = oldByMode.get(mode);
    if (!oldRow) {
      out.push({kind: 'weapons', key: 'mode', op: 'add', text: `New mode ${mode}`});
      continue;
    }
    const prefix = mode ? `${mode}: ` : '';
    const oldFields = /** @type {Record<string, unknown>} */ (oldRow);
    const newFields = /** @type {Record<string, unknown>} */ (newRow);
    for (const field of Object.keys({...oldRow, ...newRow})) {
      if (field === 'name' || field === 'mode' || same(oldFields[field], newFields[field])) continue;
      out.push({kind: 'weapons', key: 'field', op: 'change', text: `${prefix}${field}: ${fieldText(field, oldFields[field])} → ${fieldText(field, newFields[field])}`});
    }
  }
  for (const mode of oldByMode.keys()) {
    if (!newByMode.has(mode)) out.push({kind: 'weapons', key: 'mode', op: 'remove', text: `Mode removed: ${mode}`});
  }
  return out;
}

/** @param {string} version "7.26246.158" */
const versionParts = (version) => version.split('.').map(Number);
/**
 * @param {string} a
 * @param {string} b
 */
function compareVersions(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/**
 * The lowest and highest of Corvus Belli's versions of the data: each army
 * has its own. The same one twice when they agree.
 * @param {Army} army
 * @returns {[string, string]}
 */
export function versionBounds(army) {
  const versions = [...new Set(Object.values(army.factions).map((faction) => faction.version))].sort(compareVersions);
  return [versions[0], /** @type {string} */ (versions.at(-1))];
}

/**
 * Corvus Belli's version of the data, the lowest and highest
 * ("7.26351.308–7.26351.309"), or the one they agree on.
 * @param {Army} army
 */
export function versionRange(army) {
  const [low, high] = versionBounds(army);
  return low === high ? low : `${low}–${high}`;
}

/**
 * Units: diffed per army, then the armies whose change lists are identical
 * merged.
 * @param {Army} before
 * @param {Army} after
 */
function unitEntries(before, after) {
  /** @type {UnitEntry[]} */
  const units = [];
  const oldUnits = new Map(before.units.map((unit) => [unit.id, unit]));
  const newUnits = new Map(after.units.map((unit) => [unit.id, unit]));
  for (const id of new Set([...oldUnits.keys(), ...newUnits.keys()])) {
    const oldUnit = oldUnits.get(id);
    const newUnit = newUnits.get(id);
    const unit = /** @type {import('../types.js').UnitRow} */ (newUnit ?? oldUnit);
    const labels = {
      added: oldUnit ? {key: /** @type {const} */ ('army'), text: 'Added to this army'} : {key: /** @type {const} */ ('unit'), text: 'New unit'},
      removed: newUnit ? {key: /** @type {const} */ ('army'), text: 'No longer in this army'} : {key: /** @type {const} */ ('unit'), text: 'Unit removed'},
    };
    const armies = new Set([...Object.keys(oldUnit?.byFaction ?? {}), ...Object.keys(newUnit?.byFaction ?? {})]);
    /** @type {Map<string, {changes: Change[], factions: number[]}>} */
    const byChanges = new Map();
    for (const army of armies) {
      const changes = diffFaction(oldUnit?.byFaction[army], newUnit?.byFaction[army], labels);
      if (!changes.length) continue;
      const key = JSON.stringify(changes);
      const entry = byChanges.get(key) ?? {changes, factions: []};
      entry.factions.push(Number(army));
      byChanges.set(key, entry);
    }
    for (const {changes, factions} of byChanges.values()) {
      units.push({unit: unit.isc, slug: unit.slug, crest: unit.crest ?? null, factions: factions.sort((a, b) => a - b), changes});
    }
  }
  return units.sort((a, b) => a.unit.localeCompare(b.unit));
}

/**
 * Weapons: one list for every army, each entry tagged with the armies that
 * field a unit carrying the weapon (in `after`).
 * @param {Army} before
 * @param {Army} after
 */
function weaponEntries(before, after) {
  /** @type {Map<number, Set<number>>} */
  const carriers = new Map();
  for (const unit of after.units) {
    for (const [army, entry] of Object.entries(unit.byFaction)) {
      for (const group of entry.groups) {
        for (const holder of [...group.options, ...group.profiles]) {
          for (const weapon of holder.weapons) {
            const armies = carriers.get(weapon.id) ?? new Set();
            armies.add(Number(army));
            carriers.set(weapon.id, armies);
          }
        }
      }
    }
  }
  /** @type {WeaponEntry[]} */
  const weapons = [];
  for (const id of new Set([...Object.keys(before.weapons), ...Object.keys(after.weapons)])) {
    const oldModes = before.weapons[id];
    const newModes = after.weapons[id];
    if (same(oldModes, newModes)) continue;
    /** @type {WeaponChange[]} */
    const changes = !oldModes ? [{kind: 'weapons', key: 'weapon', op: 'add', text: 'New weapon'}]
      : !newModes ? [{kind: 'weapons', key: 'weapon', op: 'remove', text: 'Weapon removed'}]
      : weaponDiff(oldModes, newModes);
    const name = (newModes ?? oldModes)[0].name;
    weapons.push({weapon: name, factions: [...(carriers.get(Number(id)) ?? [])].sort((a, b) => a - b), changes});
  }
  return weapons.sort((a, b) => a.weapon.localeCompare(b.weapon));
}

/**
 * Everything that changed from `before` to `after`.
 * @param {Army} before
 * @param {Army} after
 * @returns {Changelog}
 */
export function armyChangelog(before, after) {
  return {
    from: {version: versionRange(before), date: before.generatedAt},
    to: {version: versionRange(after), date: after.generatedAt},
    // `logo`: CB's file name without .svg, under which the skill's page
    // publishes it.
    factions: Object.values(after.factions).map((faction) => ({
      id: faction.id,
      name: faction.name,
      parent: faction.parent,
      logo: faction.logo?.split('/').pop()?.replace(/\.svg$/, '') ?? null,
    })),
    units: unitEntries(before, after),
    weapons: weaponEntries(before, after),
  };
}
