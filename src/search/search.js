// The trooper search behind the picker. createSearch(index) builds the word
// list once; search() then runs on every keystroke, so it only scans that word
// list (under 2,000 distinct words) and never the rows themselves.
import {SKILL} from '../army/ids.js';
import {FIELD} from './buildIndex.js';
import {sharedLoadoutName} from '../army/shortNames.js';
import {initials, prefixDistance, soundKey, typoBudget, words} from './text.js';

// Match tiers, strongest first. A row's rank comes from its weakest typed word.
export const TIER = {EXACT: 0, PREFIX: 1, TYPO1: 2, SOUND: 3, TYPO2: 4};
const TIER_COST = [0, 1, 3, 4, 6];
/** @typedef {import('../types.js').IndexRow} IndexRow */
/** @typedef {import('../types.js').ProfileHit} ProfileHit */
/** @typedef {import('../types.js').ResultItem} ResultItem */
/** One typed word's best match on a row.
 * @typedef {{tier: number, field: number, weapon: number, word: string, cost: number}} WordHit */
/** A row matching the whole query, scored (lower ranks higher). `named`: some
 * typed word matched the unit's name, not only its kit.
 * @typedef {{row: IndexRow, score?: number, tier: number, weapon: number, matched: string[], named?: boolean}} RowMatch */

// The result list (search().items). Two loadouts or fewer: just those. One
// unit: the unit, then its loadouts. Several units by name ("fus"): just the
// units, the loadout is picked on the unit's page. A weapon or skill and no
// unit name ("hmg"): the loadouts, then the units. Caps keep a one-letter
// query from rendering hundreds of rows.
export const FEW_LOADOUTS = 2;
export const MAX_ITEMS = 40;

// Faction words narrow a query to that faction ("jsa hmg"). Whole words only:
// a prefix would turn "ca" into Combined Army while typing "caledonian".
// Keyed by vanilla faction id; each faction's own name (glued) counts too.
/** @type {Record<number, string[]>} */
const FACTION_ALIASES = {101: ['pano'], 201: ['yj'], 401: ['haqq'], 901: ['na2', 'naa'], 1001: ['o12']};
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
  // Faction word -> vanilla faction id ("jsa", "panoceania", "pano").
  /** @type {Map<string, number>} */
  const factionWord = new Map();
  for (const f of index.factions) {
    factionWord.set(words(f.name).join(''), f.id);
    for (const a of FACTION_ALIASES[f.id] ?? []) factionWord.set(a, f.id);
  }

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
  // Rows by entry key. A Team-Ops unit's are also all filed under its bare
  // id, so unitRows(unitId) is the whole unit for any unit (by section).
  /** @type {Map<string, IndexRow[]>} */
  const rowsByEntry = new Map();
  /**
   * @param {string} key
   * @param {IndexRow} row
   */
  const file = (key, row) => /** @type {IndexRow[]} */ (rowsByEntry.get(key) ?? rowsByEntry.set(key, []).get(key)).push(row);
  for (const row of rows) {
    file(rowKey(row), row);
    if (split.has(row.unitId)) file(`${row.unitId}`, row);
  }
  for (const unit of index.units) {
    for (const row of rowsByEntry.get(keyOfUnit(unit)) ?? []) {
      for (const [w, field] of unit.words) post(w, row.id, field, -1);
      for (const w of row.loadoutWords) post(w, row.id, FIELD.LOADOUT, -1);
      row.weapons.forEach((wid, i) => {
        for (const [w, field] of index.weapons[wid].words) post(w, row.id, field, i);
      });
      for (const sid of row.skills ?? []) for (const w of index.skills[sid].words) post(w, row.id, FIELD.SKILL, -1);
    }
  }
  for (const v of vocab.values()) delete v.best;
  const vocabList = [...vocab.entries()];

  // What a row is called in the list: the name its loadouts share ("FUSILIER",
  // "FUSILIER HACKER" -> "Fusilier"), never the long ISC. A unit whose
  // loadouts share nothing (a TAG and its pilot) keeps its short ISC, and so
  // does a Team-Ops trooper: its loadouts can be named after the whole unit
  // ("ARIADNA TEAM-OPS"), its short name is its own (buildIndex.js).
  /** @type {Map<string, string>} */
  const unitTitle = new Map(index.units.map((u) => [keyOfUnit(u), (u.groupId != null ? null
    : sharedLoadoutName((rowsByEntry.get(keyOfUnit(u)) ?? []).map((r) => r.loadout))) ?? u.short]));
  /** @param {IndexRow} row */
  const rowTitle = (row) => (split.has(row.unitId) ? null : sharedLoadoutName([row.loadout])) ?? unitTitle.get(rowKey(row)) ?? row.unit;
  // A weapon's label on a loadout's art ("HMG", "BSG", "SF"): its shortest
  // shorthand players type (aliases.js), else its initials ("CR"), else its
  // name when short ("RIFLE"), else its first letters.
  /** @type {Map<number, string>} */
  const codes = new Map();
  /** @param {number} wid */
  const weaponCode = (wid) => {
    if (!codes.has(wid)) {
      const w = index.weapons[wid];
      const init = initials(w.name);
      const alias = w.words.filter(([word, field]) => field === FIELD.ALIAS && word !== init && word.length <= 4)
        .map(([word]) => word).sort((a, b) => a.length - b.length)[0];
      const name = words(w.name);
      const code = alias ?? (init && init.length <= 4 ? init : null)
        ?? (name.length === 1 && name[0].length <= 6 ? name[0] : name.join('').slice(0, 4));
      codes.set(wid, code.toUpperCase());
    }
    return /** @type {string} */ (codes.get(wid));
  };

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
        named: parts.some((p) => p.field === FIELD.SHORT || p.field === FIELD.NAME),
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
    const wid = row.weapons[m.weapon >= 0 ? m.weapon : 0];
    const weapon = wid != null ? {id: wid, name: index.weapons[wid].name} : null;
    const key = rowKey(row);
    return {
      rowId: row.id,
      key,
      parent: unitByKey.get(key)?.parent ?? null,
      unitId: row.unitId,
      factionId: scope,
      armyFactionId: row.factions[scope],
      groupId: row.groupId,
      profileId: row.profileId,
      optionId: row.optionId,
      unit: row.unit,
      title: rowTitle(row),
      loadout: row.loadout,
      weapon: weapon?.name ?? null,
      weaponId: m.weapon >= 0 ? weapon?.id ?? null : null,
      weapons: row.weapons.map((id) => index.weapons[id].name),
      weaponIds: row.weapons,
      code: wid != null ? weaponCode(wid) : null,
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
      name: u.name, short: u.short, title: /** @type {string} */ (unitTitle.get(key)), type: u.type,
      factionIds: u.factions, profileCount: countInScope(key, factionId)};
  }

  // A typed word that is exactly some weapon, skill or kit shorthand.
  /** @type {Map<string, boolean>} */
  const kitWords = new Map();
  /** @param {string} t */
  const isKitWord = (t) => {
    if (!kitWords.has(t)) {
      const v = vocab.get(t);
      kitWords.set(t, !!v && v.postings.some(([, field]) => field > FIELD.NAME));
    }
    return /** @type {boolean} */ (kitWords.get(t));
  };

  // Faction words out of the query: "jsa hmg" -> JSA and ["hmg"]. Two
  // typed words can spell one faction ("yu jing").
  /** @param {string[]} tokens */
  function splitFaction(tokens) {
    /** @type {number | null} */
    let faction = null;
    const rest = [];
    for (let i = 0; i < tokens.length; i++) {
      const pair = i + 1 < tokens.length ? factionWord.get(tokens[i] + tokens[i + 1]) : undefined;
      if (pair != null) { faction = pair; i++; continue; }
      const one = factionWord.get(tokens[i]);
      if (one != null) faction = one;
      else rest.push(tokens[i]);
    }
    return {faction, rest};
  }

  // {query, factionId, recentIds} -> {items, recent, profiles, units, elsewhere, total}
  /**
   * @param {{query?: string, factionId?: number | null, recentIds?: number[]}} [q]
   * @returns {import('../types.js').SearchResult}
   */
  function search({query = '', factionId = null, recentIds = []} = {}) {
    const typed = words(query);
    if (!typed.length) return {items: [], recent: [], profiles: [], units: [], elsewhere: [], total: 0};
    const {faction, rest: tokens} = splitFaction(typed);
    const scope = faction ?? factionId;
    // Only a faction ("ariadna"): its units, A-Z.
    if (!tokens.length) {
      const units = index.units.filter((u) => u.factions.includes(/** @type {number} */ (scope)))
        .map((u) => unitHit(keyOfUnit(u), scope)).sort((a, b) => a.title.localeCompare(b.title));
      return {items: units.map((u) => ({kind: 'unit', u})), recent: [], profiles: [], units, elsewhere: [], total: 0};
    }
    const all = matchRows(tokens);
    const scoped = all.filter((m) => inScope(m.row, scope));

    const recentSet = new Set(recentIds);
    const recent = /** @type {RowMatch[]} */ (recentIds
      .map((id) => scoped.find((m) => m.row.id === id))
      .filter(Boolean))
      .map((m) => profileHit(m, scope));

    /** @type {import('../types.js').UnitHit[]} */
    const units = [];
    const seen = new Set();
    // `scoped` is best first, so a unit's first match is its best loadout:
    // the one Enter on the unit row picks (the profiles list is capped).
    for (const m of scoped) {
      const key = rowKey(m.row);
      if (seen.has(key)) continue;
      seen.add(key);
      units.push({...unitHit(key, scope), tier: m.tier, best: profileHit(m, scope)});
    }

    /** @type {import('../types.js').SearchResult['elsewhere']} */
    let elsewhere = [];
    if (scope != null && !scoped.length && all.length) {
      /** @type {Map<number, number>} */
      const counts = new Map();
      for (const m of all) for (const f of Object.keys(m.row.factions)) counts.set(Number(f), (counts.get(Number(f)) ?? 0) + 1);
      elsewhere = [...counts].sort((a, b) => b[1] - a[1])
        .map(([id, count]) => ({factionId: id, name: factionName.get(id), count}));
    }

    // Kit, not a unit: every typed word is exactly a weapon, skill or their
    // shorthand ("hmg", "sf", "tr", "hacker"), even when it also starts a
    // unit's name (Sforza, S.T.R.S.). Then the kit's loadouts lead.
    const kit = tokens.every(isKitWord);
    const others = scoped.filter((m) => !recentSet.has(m.row.id));
    // The list keeps typo and sound-alike matches only when nothing matches
    // as typed: "senku" is one letter off Aragoto Senkenbutai and Sekudroids,
    // which crowded Senku's own row; "zhnashi" still finds Zhanshi.
    const strict = scoped.some((m) => m.tier <= TIER.PREFIX);
    const pool = strict ? scoped.filter((m) => m.tier <= TIER.PREFIX) : scoped;
    const poolOthers = pool.filter((m) => !recentSet.has(m.row.id));
    const poolKeys = new Set(pool.map((m) => rowKey(m.row)));
    const poolUnits = units.filter((u) => poolKeys.has(u.key));
    /** @type {(m: RowMatch) => ResultItem} */
    const loadout = (m) => ({kind: 'loadout', hit: profileHit(m, scope)});
    /** @type {(u: import('../types.js').UnitHit) => ResultItem} */
    const unit = (u) => ({kind: 'unit', u});
    /** @type {ResultItem[]} */
    let items;
    if (pool.length <= FEW_LOADOUTS) items = poolOthers.map(loadout);
    else if (poolUnits.length === 1) items = [unit(poolUnits[0]), ...poolOthers.map(loadout)];
    // Kit: its loadouts, then the units (those the words name first: "mine" still finds Minescorp).
    else if (kit || !pool.some((m) => m.named)) {
      const named = new Set(pool.filter((m) => m.named).map((m) => rowKey(m.row)));
      const byName = [...poolUnits.filter((u) => named.has(u.key)), ...poolUnits.filter((u) => !named.has(u.key))];
      items = [...poolOthers.filter((m) => !m.named).slice(0, MAX_ITEMS).map(loadout), ...byName.slice(0, MAX_ITEMS).map(unit)];
    }
    else items = poolUnits.slice(0, MAX_ITEMS).map(unit);
    // Recent picks that match go first, whatever the rule above.
    items = [...recent.map((hit) => /** @type {ResultItem} */ ({kind: 'loadout', hit, recent: true})), ...items];

    return {
      items,
      recent,
      profiles: others.slice(0, MAX_PROFILES).map((m) => profileHit(m, scope)),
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
      units: scopeUnits.map((u) => unitHit(keyOfUnit(u), factionId)).sort((a, b) => a.title.localeCompare(b.title)),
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
   * @param {string | number} key a UnitHit's key, or a unit id (the whole unit)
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
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  // A saved pick -> its row id today. Row ids are positions in the index and
  // change whenever the army data is rebuilt, so recents store the real ids.
  /** @param {{unitId: number, groupId: number, optionId: number, armyFactionId: number}} pick */
  function findRow({unitId, groupId, optionId, armyFactionId}) {
    return rows.find((r) => r.unitId === unitId && r.groupId === groupId && r.optionId === optionId
      && Object.values(r.factions).includes(armyFactionId))?.id ?? null;
  }

  // Units per vanilla faction, for the faction list.
  /** @type {Map<number, number>} */
  const unitCounts = new Map();
  for (const u of index.units) for (const f of u.factions) unitCounts.set(f, (unitCounts.get(f) ?? 0) + 1);
  /** @param {number} factionId */
  const unitCount = (factionId) => unitCounts.get(factionId) ?? 0;

  return {search, browse, unitRows, unitsOfType, findRow, unitCount, factions: index.factions};
}
