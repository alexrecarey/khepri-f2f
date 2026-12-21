// Helpers shared by scripts/fetch-army.mjs (the English army.json) and
// localNames.js (the names in other languages): both read the same Army API
// files, one language each.
import {fixName} from '../army/normalize.js';

/** @typedef {import('./raw.js').RawRow} RawRow */
/** @typedef {import('./raw.js').RawRef} RawRef */

/** @param {unknown} s */
export const clean = (s) => (typeof s === 'string' ? fixName(s.replace(/\s+/g, ' ').trim()) || null : null);
/** @param {unknown} s */
export const int = (s) => {
  if (s === null || s === undefined || s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** @typedef {(id: number) => string} Resolve */

/**
 * @param {Set<string>} unresolved
 * @param {string} label
 * @param {...(RawRow[] | null | undefined)} tables
 * @returns {Resolve}
 */
function makeResolver(unresolved, label, ...tables) {
  /** @type {Map<number, string>} */
  const map = new Map();
  for (const table of tables) {
    for (const row of table ?? []) {
      if (!map.has(row.id)) map.set(row.id, clean(row.name) ?? String(row.id));
    }
  }
  return (id) => {
    const name = map.get(id);
    if (name !== undefined) return name;
    unresolved.add(`${label}:${id}`);
    return String(id);
  };
}


/**
 * Id -> name lookups over one language's metadata and faction files; ids that
 * don't resolve are added to `unresolved`.
 * @param {import('./raw.js').RawMetadata} metadata
 * @param {import('./raw.js').RawFaction[]} files
 * @param {Set<string>} unresolved
 */
export function resolvers(metadata, files, unresolved) {
  /** @param {string} key */
  const filterTables = (key) => files.map((f) => f.filters?.[key]);
  /** @param {string} label @param {...(RawRow[] | null | undefined)} tables */
  const makeResolverIn = (label, ...tables) => makeResolver(unresolved, label, ...tables);
  const skillName = makeResolverIn('skill', metadata.skills, ...filterTables('skills'));
  const equipName = makeResolverIn('equip', metadata.equips, ...filterTables('equip'));
  // DISTANCE extras are centimetres (e.g. Dodge "+5"); show them in inches so
  // they are not mistaken for attribute MODs.
  const extraRows = filterTables('extras').flat().filter((e) => e != null).map((e) => {
    const name = clean(e.name);
    if (e.type !== 'DISTANCE') return {id: e.id, name};
    const cm = Number(name);
    const inches = Number.isFinite(cm) && cm % 2.5 === 0 ? `${cm > 0 ? '+' : ''}${cm / 2.5}"` : `${name}cm`;
    return {id: e.id, name: inches};
  });
  const extraName = makeResolverIn('extra', extraRows);
  const ammoName = makeResolverIn('ammo', metadata.ammunitions, ...filterTables('ammunition'));
  const typeName = makeResolverIn('type', ...filterTables('type'));
  const categoryName = makeResolverIn('category', ...filterTables('category'));
  const weaponRows = metadata.weapons.filter((w) => w.type === 'WEAPON');
  const weaponName = makeResolverIn('weapon', weaponRows, ...filterTables('weapons'));

  return {skillName, equipName, extraName, ammoName, typeName, categoryName, weaponName};
}

// Spec-Ops / Team-Ops upgrade charts (`spectables`): `table` is the Spec-Ops or
// Team-Ops chart, `specball` the SpecBall / TacBall chart. Each item is a few
// attrs: a stat change ({stat, q}; MOV is move0/move1 in cm and replaces MOV,
// the rest are deltas) or a skill / equip / weapon to add.
/** @type {Record<string, string>} */
export const STAT_LABELS = {cc: 'CC', bs: 'BS', ph: 'PH', wip: 'WIP', arm: 'ARM', bts: 'BTS', w: 'W', s: 'S'};
/** @param {number} cm */
const inches = (cm) => (cm % 2.5 === 0 ? cm / 2.5 : `${cm}cm`);

/** @typedef {import('../types.js').UpgradeAttr} UpgradeAttr */

/**
 * @param {UpgradeAttr[]} attrs
 * @param {Record<string, string>} statLabels
 */
function upgradeLabel(attrs, statLabels) {
  const parts = [];
  const move = attrs.flatMap((a) => (a.type === 'stat' && a.stat.startsWith('move') ? [inches(a.q)] : []));
  if (move.length > 0) parts.push(`MOV ${move.join('-')}"`);
  for (const a of attrs) {
    if (a.type === 'stat' && !a.stat.startsWith('move')) parts.push(`${statLabels[a.stat] ?? a.stat.toUpperCase()}+${a.q}`);
    else if (a.type !== 'stat') parts.push(a.extra ? `${a.name} (${a.extra.join(', ')})` : a.name);
  }
  return parts.join(', ');
}

/**
 * @param {import('./raw.js').RawSpectables | null | undefined} spectables
 * @param {Record<'skill' | 'equip' | 'weapon' | 'extra', Resolve>} names
 * @param {Record<string, string>} [statLabels]
 * @returns {{chart: import('../types.js').UpgradeItem[], ball: import('../types.js').UpgradeItem[]} | null}
 */
export function compactUpgrades(spectables, names, statLabels = STAT_LABELS) {
  if (!spectables) return null;
  /** @param {{attrs?: RawRef[]}} it */
  const item = (it) => {
    const attrs = (it.attrs ?? []).flatMap((a) => {
      /** @type {UpgradeAttr[]} */
      const none = [];
      if (a.type === 'stat') return [/** @type {UpgradeAttr} */ ({type: 'stat', stat: a.stat, q: a.q})];
      if (a.type !== 'skill' && a.type !== 'equip' && a.type !== 'weapon') return none;
      /** @type {UpgradeAttr} */
      const out = {type: a.type, id: a.id, name: names[a.type](a.id)};
      const extra = (a.extra ?? []).map(names.extra).filter(Boolean);
      if (extra.length > 0) out.extra = extra;
      return [out];
    });
    return {label: upgradeLabel(attrs, statLabels), attrs};
  };
  const chart = (spectables.table?.items ?? []).map(item);
  const ball = (spectables.specball?.items ?? []).map(item);
  return chart.length > 0 || ball.length > 0 ? {chart, ball} : null;
}
