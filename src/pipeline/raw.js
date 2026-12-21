// What Corvus Belli's Army API serves (api.corvusbelli.com/army), as the
// pipeline reads it: the fields read are written down, the rest is left
// out. Types only; nothing here runs. The data is theirs and may change
// shape: a field that goes missing makes a check fail (data/invariants.js),
// not this file.

/**
 * An id -> name row of a lookup table (metadata.skills, a file's filters).
 * @typedef {{id: number, name?: string | null, type?: string, abbr?: string}} RawRow
 */

/**
 * A reference to a skill, equipment or weapon on a profile or loadout, or an
 * attr of a Team-Ops upgrade.
 * @typedef {{id: number, extra?: number[] | null, type?: string, stat?: string, q?: number}} RawRef
 */

/**
 * One row of metadata.weapons: a weapon's firing mode (or a non-WEAPON row).
 * @typedef {object} RawWeapon
 * @property {number} id
 * @property {string} type 'WEAPON', or another kind the pipeline skips
 * @property {string} [name]
 * @property {string | null} [mode]
 * @property {number | string | null} [ammunition]
 * @property {number | string | null} [burst]
 * @property {number | string | null} [damage]
 * @property {string | null} [saving]
 * @property {string | null} [savingNum]
 * @property {string[] | null} [properties]
 * @property {Record<string, {max: number | null, mod: number | string | null} | null> | null} [distance]
 */

/**
 * infinity/<lang>/metadata: the tables every faction file shares.
 * @typedef {object} RawMetadata
 * @property {{id: number, name?: string, slug?: string, parent?: number, logo?: string}[]} factions
 * @property {RawRow[]} [ammunitions]
 * @property {RawWeapon[]} weapons
 * @property {RawRow[]} [skills]
 * @property {RawRow[]} [equips]
 */

/**
 * @typedef {object} RawProfile
 * @property {number} id
 * @property {string} [name]
 * @property {number | null} [type]
 * @property {number[] | null} [move]
 * @property {number} cc
 * @property {number} bs
 * @property {number} ph
 * @property {number} wip
 * @property {number} arm
 * @property {number} bts
 * @property {number} w
 * @property {number | boolean} [str]
 * @property {number} s
 * @property {number} ava
 * @property {RawRef[]} [skills]
 * @property {RawRef[]} [equip]
 * @property {RawRef[]} [weapons]
 * @property {string} [logo] the crest's URL
 */

/**
 * @typedef {object} RawOption
 * @property {number} id
 * @property {string} [name]
 * @property {number} points
 * @property {number | string | null} [swc]
 * @property {RawRef[]} [weapons]
 * @property {RawRef[]} [skills]
 * @property {RawRef[]} [equip]
 */

/**
 * @typedef {object} RawGroup
 * @property {number} id
 * @property {string} [isc]
 * @property {number | null} [category]
 * @property {RawProfile[]} [profiles]
 * @property {RawOption[]} [options]
 */

/**
 * Team-Ops / Spec-Ops upgrade charts.
 * @typedef {{table?: {items?: {attrs?: RawRef[]}[]}, specball?: {items?: {attrs?: RawRef[]}[]}}} RawSpectables
 */

/**
 * @typedef {object} RawUnit
 * @property {number} id
 * @property {string} [isc]
 * @property {string} [name]
 * @property {string} [slug]
 * @property {number[]} [factions] the armies the unit is native to
 * @property {RawGroup[]} [profileGroups]
 * @property {RawSpectables | null} [spectables]
 */

/**
 * units/<lang>/<factionId>: one army's units, its lookup tables and its
 * fireteam chart.
 * @typedef {object} RawFaction
 * @property {string} [version]
 * @property {RawUnit[]} units
 * @property {Record<string, RawRow[] | undefined>} [filters]
 * @property {import('../army/fireteams.js').FireteamChart | null} [fireteamChart]
 */

/**
 * One language's download: its metadata and its faction files by id.
 * @typedef {{metadata: RawMetadata, factions: Record<string, RawFaction>}} RawLanguage
 */

/**
 * Everything buildArmy reads: each language's download, English first
 * among equals (the rules read English; the others only give names).
 * @typedef {{en: RawLanguage} & Record<string, RawLanguage>} RawArmy
 */

export {};
