// The trooper search behind the picker. createSearch(index) builds the word
// list once; search() then runs on every keystroke, so it only scans that word
// list (under 2,000 distinct words) and never the rows themselves.
import {SKILL} from '../army/ids.js';
import {FIELD} from './buildIndex.js';
import {prefixDistance, soundKey, typoBudget, words} from './text.js';

// Match tiers, strongest first. A row's rank comes from its weakest typed word.
export const TIER = {EXACT: 0, PREFIX: 1, TYPO1: 2, SOUND: 3, TYPO2: 4};
const TIER_COST = [0, 1, 3, 4, 6];
/** @typedef {import('../types.js').IndexRow} IndexRow */
/** @typedef {import('../types.js').ProfileHit} ProfileHit */
/** One typed word's best match on a row.
 * @typedef {{tier: number, field: number, weapon: number, word: string, cost: number}} WordHit */
/** A row matching the whole query, scored (lower ranks higher).
 * @typedef {{row: IndexRow, score?: number, tier: number, weapon: number, matched: string[]}} RowMatch */
/** A word's postings: [rowId, field, weaponIndex] each.
 * @typedef {{postings: [number, number, number][], sound: string, best?: Map<number, [number, number, number]>}} Vocab */

/** @type {Record<number, number>} */
const FIELD_COST = {[FIELD.SHORT]: 0, [FIELD.NAME]: 1, [FIELD.LOADOUT]: 1, [FIELD.WEAPON]: 2, [FIELD.ALIAS]: 2, [FIELD.SKILL]: 3};
const MAX_PROFILES = 30;
// A peripheral riding in its controller's unit (a TAG's Crabbot, a Spec-Ops'
// SpecBots) is almost never what a search is for, but shares the unit's name:
// a cheap, weaponless Crabbot matching only "squalo" outranked the Squalo.
// The penalty is above any one word's tier and field cost, so it falls under
// every other match; a query only it matches still lists it. A unit that is
// only peripherals (Chaksa Servants, sold on their own) gets none.
const PERIPHERAL_COST = 80;

/**
 * @param {import('../types.js').SearchIndex} index
 * @returns {import('../types.js').Searcher}
 */
export function createSearch(index) {
  const rows = index.rows;
  // What the picker lists as a unit: the unit, or for a Team-Ops unit each
  // of its profile groups, keyed "unitId" or "unitId:groupId". buildIndex.js
  // decides which units split (army/traits.js isTeamOpsUnit); hits carry the
  // key and parent, so nothing downstream asks again.
  const split = new Set(index.units.filter((u) => u.groupId != null).map((u) => u.id));
  /**
   * @param {number} unitId
   * @param {number | null | undefined} groupId
   */
  const entryKey = (unitId, groupId) => (split.has(unitId) && groupId != null ? `${unitId}:${groupId}` : `${unitId}`);
  /** @param {IndexRow} row */
  const rowKey = (row) => entryKey(row.unitId, row.groupId);
  /** @param {import('../types.js').IndexUnit} u */
  const keyOfUnit = (u) => entryKey(u.id, u.groupId);
  const unitByKey = new Map(index.units.map((u) => [keyOfUnit(u), u]));
  // Peripherals (Crabbots, Auxbots...) score PERIPHERAL_COST more (matchRows).
  const peripheralSkill = index.skills.findIndex((sk) => sk.id === SKILL.PERIPHERAL);
  /** @param {IndexRow} row */
  const isPeripheral = (row) => row.skills.includes(peripheralSkill);
  const hasController = new Set(rows.filter((r) => !isPeripheral(r)).map(rowKey));
  /** @param {IndexRow} row */
  const ridesAlong = (row) => isPeripheral(row) && hasController.has(rowKey(row));
  const shortWords = new Map(index.units.map((u) => [keyOfUnit(u), words(u.short).length]));
  /** @param {IndexRow} row */
  const shortLength = (row) => shortWords.get(rowKey(row)) ?? 0;
  const factionName = new Map(index.factions.map((f) => [f.id, f.name]));

  // word -> postings [rowId, field, weaponIndex], plus its sound key. Unit and
  // weapon words are stored once in the index; here they fan out to rows.
  /** @type {Map<string, Vocab>} */
  const vocab = new Map();
  /**
   * @param {string} w
   * @param {number} rowId
   * @param {number} field
   * @param {number} weapon
   */
  const post = (w, rowId, field, weapon) => {
    let v = vocab.get(w);
    if (!v) vocab.set(w, v = {postings: [], sound: soundKey(w), best: new Map()});
    // One posting per row and word: the strongest field wins. `best` is
    // there while the vocabulary is built (deleted below).
    const had = /** @type {NonNullable<Vocab['best']>} */ (v.best).get(rowId);
    if (had && had[1] <= field) return;
    if (had) { had[1] = field; had[2] = weapon; return; }
    /** @type {[number, number, number]} */
    const p = [rowId, field, weapon];
    /** @type {NonNullable<Vocab['best']>} */ (v.best).set(rowId, p);
    v.postings.push(p);
  };
  // Rows by entry key: a Team-Ops trooper's under its own key, not its unit's.
  /** @type {Map<string, IndexRow[]>} */
  const rowsByEntry = new Map();
  for (const row of rows) {
    const key = rowKey(row);
    /** @type {IndexRow[]} */ (rowsByEntry.get(key) ?? rowsByEntry.set(key, []).get(key)).push(row);
  }
  for (const unit of index.units) {
    for (const row of rowsByEntry.get(keyOfUnit(unit)) ?? []) {
      for (const [w, field] of unit.words) post(w, row.id, field, -1);
      for (const w of row.loadoutWords) post(w, row.id, FIELD.LOADOUT, -1);
      row.weapons.forEach((at, i) => {
        for (const [w, field] of index.weapons[at].words) post(w, row.id, field, i);
      });
      for (const sid of row.skills ?? []) for (const w of index.skills[sid].words) post(w, row.id, FIELD.SKILL, -1);
    }
  }
  for (const v of vocab.values()) delete v.best;
  const vocabList = [...vocab.entries()];

  // Typed word -> Map(rowId -> best {tier, field, weapon, word}). Memoised, so
  // the words already typed cost nothing when the next one is added.
  /** @type {Map<string, Map<number, WordHit>>} */
  const memo = new Map();
  /**
   * @param {string} t
   * @returns {Map<number, WordHit>}
   */
  function matchWord(t) {
    if (memo.has(t)) return /** @type {Map<number, WordHit>} */ (memo.get(t));
    const budget = typoBudget(t.length);
    const tSound = t.length >= 3 ? soundKey(t) : null;
    /** @type {Map<number, WordHit>} */
    const hits = new Map();
    for (const [w, {postings, sound}] of vocabList) {
      /** @type {number | undefined} */
      let tier;
      if (w === t) tier = TIER.EXACT;
      else if (w.startsWith(t)) tier = TIER.PREFIX;
      else {
        // Typos are rarely in the first letter; requiring it (or a swap of
        // the first two) keeps short words from matching everything.
        if (budget && (w[0] === t[0] || (w[0] === t[1] && w[1] === t[0]))) {
          const d = prefixDistance(t, w, budget); // budget + 1 means "too far"
          if (d === 1) tier = TIER.TYPO1;
          else if (d === 2 && budget >= 2) tier = TIER.TYPO2;
        }
        if ((tier === undefined || tier > TIER.SOUND) && tSound && sound.startsWith(tSound)) tier = TIER.SOUND;
        if (tier === undefined) continue;
      }
      for (const [rowId, field, weapon] of postings) {
        // Skills are many and shared: no typo or sounds-like matches there,
        // or a misspelt unit name would pull in every trooper with a skill.
        if (field === FIELD.SKILL && tier > TIER.PREFIX) continue;
        // Weapon names are long and share their first word ("Fusil Combi",
        // "Fusil Breaker"): two typos away, a unit's name ("fusilero") would
        // pull in every trooper carrying one. One typo is still forgiven.
        if ((field === FIELD.WEAPON || field === FIELD.ALIAS) && tier >= TIER.SOUND) continue;
        // A prefix of the unit's name (10) beats an exact weapon word (12):
        // "mine" means Minescorp before it means every unit carrying mines.
        const cost = TIER_COST[tier] * 10 + FIELD_COST[field] * 6;
        const had = hits.get(rowId);
        if (!had || had.cost > cost) hits.set(rowId, {tier, field, weapon, word: w, cost});
      }
    }
    if (memo.size > 500) memo.clear();
    memo.set(t, hits);
    return hits;
  }

  // Rows matching every typed word, scored. Lower score ranks higher.
  /**
   * @param {string[]} tokens
   * @returns {RowMatch[]}
   */
  function matchRows(tokens) {
    const per = tokens.map(matchWord);
    per.sort((a, b) => a.size - b.size); // intersect from the rarest word
    /** @type {(RowMatch & {score: number})[]} */
    const out = [];
    for (const [rowId, first] of per[0]) {
      const parts = [first];
      let ok = true;
      for (let i = 1; i < per.length && ok; i++) {
        const h = per[i].get(rowId);
        if (h) parts.push(h); else ok = false;
      }
      if (!ok) continue;
      const row = rows[rowId];
      let score = parts.reduce((s, p) => s + p.cost, 0) + (ridesAlong(row) ? PERIPHERAL_COST : 0);
      const allInShort = parts.every((p) => p.field === FIELD.SHORT);
      // The whole query spells the unit's short name: rank it on top.
      if (allInShort && parts.every((p) => p.tier <= TIER.PREFIX)) score -= 5;
      // A query as long as the short name, all of it in the name, names that unit and
      // not a longer one: "kaizoku spec ops" is Kaizoku Spec-Ops, not Kaizoku-1 Spec-Ops.
      if (allInShort && parts.length >= shortLength(row)) score -= 1;
      const weaponPart = parts.find((p) => p.weapon >= 0);
      out.push({
        row,
        score,
        tier: Math.max(...parts.map((p) => p.tier)),
        weapon: weaponPart ? weaponPart.weapon : -1,
        matched: parts.map((p) => p.word),
      });
    }
    out.sort((a, b) => a.score - b.score || a.row.points - b.row.points
      || a.row.unit.localeCompare(b.row.unit) || a.row.id - b.row.id);
    return out;
  }

  /**
   * @param {IndexRow} row
   * @param {number | null} factionId
   */
  const inScope = (row, factionId) => factionId == null || factionId in row.factions;

  /**
   * @param {RowMatch} m
   * @param {number | null} factionId
   * @returns {ProfileHit}
   */
  function profileHit(m, factionId) {
    const {row} = m;
    const scope = factionId ?? Number(Object.keys(row.factions)[0]);
    // `shown`: the weapon as the picker names it (army/names.js loadoutWeaponName).
    const weapons = row.weapons.map((at) => index.weapons[at]);
    const weapon = weapons[m.weapon >= 0 ? m.weapon : 0] ?? null;
    const key = rowKey(row);
    return {
      rowId: row.id,
      key,
      parent: unitByKey.get(key)?.parent ?? null,
      teamOps: split.has(row.unitId),
      unitId: row.unitId,
      factionId: scope,
      armyFactionId: row.factions[scope],
      groupId: row.groupId,
      profileId: row.profileId,
      optionId: row.optionId,
      unit: row.unit,
      loadout: row.loadout,
      weapon: weapon?.shown ?? null,
      weaponId: m.weapon >= 0 ? weapon?.id ?? null : null,
      weapons: weapons.map((w) => w.shown),
      weaponIds: weapons.map((w) => w.id),
      type: row.type,
      bs: row.bs,
      points: row.points,
      swc: row.swc,
      tier: m.tier,
      loose: m.tier >= TIER.TYPO1,
      matched: m.matched,
    };
  }

  // Loadouts per unit entry, overall and per vanilla faction, counted once up front.
  /** @type {Map<string, Record<string, number>>} */
  const counts = new Map();
  for (const r of rows) {
    const key = rowKey(r);
    // set() then get(): the count is there.
    const c = /** @type {Record<string, number>} */ (counts.get(key) ?? counts.set(key, {all: 0}).get(key));
    c.all++;
    for (const f of Object.keys(r.factions)) c[f] = (c[f] ?? 0) + 1;
  }
  /**
   * @param {string} key
   * @param {number | null} factionId
   */
  const countInScope = (key, factionId) => counts.get(key)?.[factionId ?? 'all'] ?? 0;

  /**
   * @param {string} key an entryKey
   * @param {number | null} factionId
   * @returns {import('../types.js').UnitHit}
   */
  function unitHit(key, factionId) {
    // Every row's entry is in the index.
    const u = /** @type {import('../types.js').IndexUnit} */ (unitByKey.get(key));
    return {key, unitId: u.id, groupId: u.groupId ?? null, parent: u.parent ?? null,
      name: u.name, short: u.short, type: u.type, factionIds: u.factions, profileCount: countInScope(key, factionId)};
  }

  // {query, factionId, recentIds} -> {recent, profiles, units, elsewhere, total}
  /**
   * @param {{query?: string, factionId?: number | null, recentIds?: number[]}} [q]
   * @returns {import('../types.js').SearchResult}
   */
  function search({query = '', factionId = null, recentIds = []} = {}) {
    const tokens = words(query);
    if (!tokens.length) return {recent: [], profiles: [], units: [], elsewhere: [], total: 0};
    const all = matchRows(tokens);
    const scoped = all.filter((m) => inScope(m.row, factionId));

    const recentSet = new Set(recentIds);
    const recent = /** @type {RowMatch[]} */ (recentIds
      .map((id) => scoped.find((m) => m.row.id === id))
      .filter(Boolean))
      .map((m) => profileHit(m, factionId));

    /** @type {import('../types.js').UnitHit[]} */
    const units = [];
    const seen = new Set();
    // `scoped` is best first, so a unit's first match is its best loadout:
    // the one Enter on the unit row picks (the profiles list is capped).
    for (const m of scoped) {
      const key = rowKey(m.row);
      if (seen.has(key)) continue;
      seen.add(key);
      units.push({...unitHit(key, factionId), tier: m.tier, best: profileHit(m, factionId)});
    }

    /** @type {import('../types.js').SearchResult['elsewhere']} */
    let elsewhere = [];
    if (factionId != null && !scoped.length && all.length) {
      /** @type {Map<number, number>} */
      const counts = new Map();
      for (const m of all) for (const f of Object.keys(m.row.factions)) counts.set(Number(f), (counts.get(Number(f)) ?? 0) + 1);
      elsewhere = [...counts].sort((a, b) => b[1] - a[1])
        .map(([id, count]) => ({factionId: id, name: factionName.get(id), count}));
    }

    return {
      recent,
      profiles: scoped.filter((m) => !recentSet.has(m.row.id)).slice(0, MAX_PROFILES).map((m) => profileHit(m, factionId)),
      units,
      elsewhere,
      total: scoped.length,
    };
  }

  // The empty-box view: recents, unit-type tiles, every unit A-Z.
  /** @param {{factionId?: number | null, recentIds?: number[]}} [q] */
  function browse({factionId = null, recentIds = []} = {}) {
    const recent = recentIds.map((id) => rows[id]).filter((r) => r && inScope(r, factionId))
      .map((row) => asHit(row, factionId));
    const scopeUnits = index.units.filter((u) => factionId == null || u.factions.includes(factionId));
    /** @type {Map<string, number>} */
    const types = new Map();
    for (const u of scopeUnits) if (u.type) types.set(u.type, (types.get(u.type) ?? 0) + 1);
    return {
      recent,
      types: [...types].map(([type, count]) => ({type, count})),
      units: scopeUnits.map((u) => unitHit(keyOfUnit(u), factionId)).sort((a, b) => a.short.localeCompare(b.short)),
    };
  }

  /**
   * @param {IndexRow} row
   * @param {number | null} factionId
   */
  const asHit = (row, factionId) => profileHit({row, weapon: -1, tier: TIER.EXACT, matched: []}, factionId);

  // Every loadout of one listed unit in scope, cheapest first: the unit
  // drill-in page. A Team-Ops trooper's key gives only that trooper's.
  /**
   * @param {string | number} key a UnitHit's key (a unit's id, but for a Team-Ops trooper)
   * @param {number | null} [factionId]
   */
  function unitRows(key, factionId = null) {
    return (rowsByEntry.get(`${key}`) ?? []).filter((r) => inScope(r, factionId))
      .sort((a, b) => a.points - b.points || a.id - b.id)
      .map((r) => asHit(r, factionId));
  }

  // Units of one type (LI, HI, TAG...) in scope, A-Z: a browse tile's list.
  /**
   * @param {string} type
   * @param {number | null} [factionId]
   */
  function unitsOfType(type, factionId = null) {
    return index.units.filter((u) => u.type === type && (factionId == null || u.factions.includes(factionId)))
      .map((u) => unitHit(keyOfUnit(u), factionId))
      .sort((a, b) => a.short.localeCompare(b.short));
  }

  const findRow = rowFinder(index);

  // Units per vanilla faction, for the faction list.
  /** @type {Map<number, number>} */
  const unitCounts = new Map();
  for (const u of index.units) for (const f of u.factions) unitCounts.set(f, (unitCounts.get(f) ?? 0) + 1);
  /** @param {number} factionId */
  const unitCount = (factionId) => unitCounts.get(factionId) ?? 0;

  // The picker's scope as this index has it: a vanilla faction it lists,
  // else null, All factions. A side remembers its scope, and Settings a
  // starting faction, across army data versions (state/armyVersion.js):
  // one the loaded version lacks would list nothing under a name that says
  // All factions (ui/picker/useRecentIds.js factionNameOf).
  const listed = new Set(index.factions.map((f) => f.id));
  /** @param {number | null} factionId */
  const scopeOf = (factionId) => (factionId !== null && listed.has(factionId) ? factionId : null);

  return {search, browse, unitRows, unitsOfType, findRow, unitCount, scopeOf, factions: index.factions};
}

// A saved pick -> its row id today. Row ids are positions in the index and
// change whenever the army data is rebuilt, so recents store the real ids.
// A row names one real faction per vanilla (buildIndex.js), so the faction
// a pick was saved from can drop out of it: when a sectorial's unit joins
// its vanilla army, the row names the vanilla instead (Al Fasid: 404 ->
// 401 in army data 7.26351.308). The pick then falls back to the same
// loadout in that faction's vanilla, or else in any army that has it.
// On its own (not only in createSearch) for the army check that every pick
// comes back (data/invariants.js), which needs none of the search's words.
/**
 * @param {import('../types.js').SearchIndex} index
 * @returns {import('../types.js').Searcher['findRow']}
 */
export function rowFinder(index) {
  /** @type {Map<number, number>} real faction -> its vanilla */
  const vanillaOfFaction = new Map(index.factions.flatMap((f) => [f.id, ...f.sectorials].map((id) => [id, f.id])));
  /** @type {Map<string, IndexRow[]>} "unitId:groupId:optionId" -> its rows */
  const rowsByPick = new Map();
  for (const row of index.rows) {
    const key = `${row.unitId}:${row.groupId}:${row.optionId}`;
    let list = rowsByPick.get(key);
    if (!list) rowsByPick.set(key, list = []);
    list.push(row);
  }
  return ({unitId, groupId, optionId, armyFactionId}) => {
    const found = rowsByPick.get(`${unitId}:${groupId}:${optionId}`) ?? [];
    const vanilla = vanillaOfFaction.get(armyFactionId);
    return (found.find((r) => Object.values(r.factions).includes(armyFactionId))
      ?? found.find((r) => vanilla != null && vanilla in r.factions)
      ?? found[0])?.id ?? null;
  };
}
