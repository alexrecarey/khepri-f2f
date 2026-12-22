// Weapon names: one formatter (weaponName) puts the loadout's ammo, the
// chart's name and the fire mode together, in the language's order.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {SKILL, SKILL_NAME} from './ids.js';
import {splitNames, withNames} from './localize.js';
import {loadoutWeaponName, loadoutWeaponNameMsg, modeName, weaponName, weaponNameMsg, weaponNameParts} from './names.js';
import {army} from './testArmy.mjs';
import {bsWeapons, firstMode} from './weapons.js';
import {translator, tEn} from '../i18n/index.js';
import esMessages from '../i18n/es.js';
import {render} from '../i18n/message.js';
import {pseudoWeapons, resolveSelection, trooperWeaponLists} from '../rules/trooper.js';
import {vulnerabilityTo} from '../rules/saves.js';
import {withModeLabels} from '../rules/weaponModes.js';
import {W, bsAttack} from '../rules/testMatchups.mjs';
import {option} from '../rules/testFixtures.mjs';
import {matchupView} from '../state/matchupView.js';
import {searchIndex} from '../search/indexes.js';
import {EMPTY_SIDE} from '../state/schema.js';

/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */

const namesEs = JSON.parse(readFileSync(new URL('./names.es.json', import.meta.url), 'utf8'));
const es = withNames(splitNames(army).core, namesEs, 'es');
const tEs = translator(esMessages, 'es', es.terms);

// The loadout weapon `id` with `extra`, as fired, from the English or
// Spanish army; its modes labelled as a side's are (withModeLabels).
/**
 * @param {number} id
 * @param {string[] | null} extra
 * @param {import('../types.js').Army} [data]
 */
const fired = (id, extra, data = army) => withModeLabels([bsWeapons(option([{id, name: '', ...(extra && {extra})}]), data.weapons)])[0];

test('the parts: the loadout\'s ammo, the chart\'s name, the mode as its button says it', () => {
  // Combi Rifle 33 with AP; Missile Launcher 58, Hit Mode first.
  assert.deepEqual(weaponNameParts(fired(33, ['AP'])[0]), {ammo: 'AP', weapon: 'Combi Rifle', mode: null});
  assert.deepEqual(weaponNameParts(fired(33, null)[0]), {ammo: null, weapon: 'Combi Rifle', mode: null});
  const ml = weaponNameParts(fired(58, null)[0]);
  assert.deepEqual([ml.ammo, ml.weapon, ml.mode && render(tEn, ml.mode)], [null, 'Missile Launcher', 'Hit']);
});

test('the mode is the word its button says, in English and Spanish (Alex, 2026-12-18)', () => {
  // MULTI HMG 4, MULTI Marksman 169, MULTI Red Fury 210 have the Army's long
  // anti-materiel mode names; their buttons, and so their names, say its ammo.
  /** @param {WeaponEntry[]} list @param {import('../types.js').Translator} t */
  const named = (list, t) => list.map((w) => weaponName(w, t, {short: true, mode: true})).sort();
  assert.deepEqual(named(fired(4, null), tEn), ['HMG (AP)', 'HMG (EXP)', 'HMG (Shock)'].map((m) => `MULTI ${m}`));
  assert.deepEqual(named(fired(169, null), tEn), ['MULTI Marksman (AP)', 'MULTI Marksman (DA)', 'MULTI Marksman (Shock)']);
  assert.deepEqual(named(fired(210, null), tEn), ['MULTI Red Fury (AP)', 'MULTI Red Fury (DA)', 'MULTI Red Fury (Shock)']);
  for (const id of [4, 58, 169, 210, 212, 221]) {
    for (const [data, t] of /** @type {const} */ ([[army, tEn], [es, tEs]])) {
      // The name's mode is the button's word (modeName), in both languages.
      for (const w of fired(id, null, data)) assert.ok(weaponName(w, t, {mode: true}).endsWith(`(${modeName(w, t)})`), `${id} ${t.lang}`);
    }
  }
});

test('the ammo goes where the language\'s Army puts it: "AP Combi Rifle", "Fusil Combi AP"', () => {
  for (const [extra, en, sp] of [['AP', 'AP Combi Rifle', 'Fusil Combi AP'], ['T2', 'T2 Combi Rifle', 'Fusil Combi T2'],
    ['Shock', 'Shock Combi Rifle', 'Fusil Combi Shock'], ['Viral', 'Viral Combi Rifle', 'Fusil Combi Viral']]) {
    assert.equal(weaponName(fired(33, [extra])[0], tEn), en);
    assert.equal(weaponName(fired(33, [extra], es)[0], tEs), sp);
  }
  // Thunderbolt 207: no Spanish name of its own.
  assert.equal(weaponName(fired(207, ['AP'], es)[0], tEs), 'Thunderbolt AP');
});

test('the row keeps the chart\'s name and its English name', () => {
  const row = fired(33, ['AP'], es)[0].row;
  assert.deepEqual([row.name, row.en, row.loadoutAmmo], ['Fusil Combi', 'Combi Rifle', 'AP']);
  assert.deepEqual([fired(33, ['AP'])[0].row.name, fired(33, ['AP'])[0].row.en], ['Combi Rifle', undefined]);
});

test('short and mode are options of the one name; a Spanish short name is shortened before the ammo', () => {
  const ml = fired(58, null);
  assert.deepEqual(ml.map((w) => weaponName(w, tEn, {short: true, mode: true})), ['Missile L. (Hit)', 'Missile L. (Blast)']);
  assert.deepEqual(ml.map((w) => weaponName(w, tEn, {mode: true})), ['Missile Launcher (Hit)', 'Missile Launcher (Blast)']);
  assert.deepEqual(ml.map((w) => weaponName(w, tEn, {short: true})), ['Missile L.', 'Missile L.']);
  assert.deepEqual(fired(58, null, es).map((w) => weaponName(w, tEs, {short: true, mode: true})), ['Lanzamisiles (Impacto)', 'Lanzamisiles (Expansivo)']);
  // Marksman Rifle 85 is "Fusil de Precisión": "F. Precisión" in short, its ammo after it.
  const marksman = fired(85, ['AP'], es)[0];
  assert.equal(weaponName(marksman, tEs), 'Fusil de Precisión AP');
  assert.equal(weaponName(marksman, tEs, {short: true}), 'F. Precisión AP');
  assert.equal(weaponName(fired(85, ['AP'])[0], tEn, {short: true}), 'AP Marksman Rifle');
});

test('the message for the rules says the same name; a choice that is not a weapon is named as itself', () => {
  const w = fired(33, ['AP'], es)[0];
  assert.equal(render(tEs, weaponNameMsg(w)), weaponName(w, tEs));
  const ml = fired(58, null)[1];
  assert.equal(render(tEn, weaponNameMsg(ml, {mode: true})), 'Missile Launcher (Blast)');
  const dodge = pseudoWeapons({skills: [], equip: []}, 'B').find((p) => p.kind === 'dodge');
  assert.ok(dodge);
  assert.equal(weaponName(dodge, tEn, {short: true, mode: true}), 'Dodge');
});

test('ammo a skill adds is not in the name (Alex, 2026-12-18)', () => {
  // BS Attack (T2) and BS Attack (AP) fire the Combi Rifle with T2 / AP; it is still a Combi Rifle.
  for (const extra of ['T2', 'AP']) {
    const [w] = trooperWeaponLists(option([{id: 1, name: 'Combi Rifle'}]), W, {skills: [bsAttack(extra)], equip: []}).weapons;
    assert.equal(weaponName(w, tEn), 'Combi Rifle', extra);
  }
  // With the loadout's AP too, the loadout's is the name's.
  const [ap] = trooperWeaponLists(option([{id: 1, name: 'Combi Rifle', extra: ['AP']}]), W, {skills: [bsAttack('T2')], equip: []}).weapons;
  assert.equal(weaponName(ap, tEn), 'AP Combi Rifle');
});

// The tag per weapon (Alex, 2026-12-18).
test('a MULTI weapon with the loadout\'s AP: every mode is "AP MULTI Rifle", one group of buttons', () => {
  // Fixture MULTI Rifle 2: its AP Mode fires AP already, its Shock Mode doesn't.
  const modes = withModeLabels([bsWeapons(option([{id: 2, name: 'MULTI Rifle', extra: ['AP']}]), W)])[0];
  assert.deepEqual(modes.map((w) => weaponName(w, tEn, {mode: true})), ['AP MULTI Rifle (AP)', 'AP MULTI Rifle (Shock)']);
  // Agent Dukash's MULTI Rifle (41) with AP: its modes stay one group (by the weapon's id).
  const dukash = army.units.find((u) => u.id === 1514);
  assert.ok(dukash);
  const withAp = structuredClone(dukash);
  const loadout = withAp.byFaction['603'].groups[0].options.find((o) => o.id === 2);
  assert.ok(loadout);
  loadout.weapons = loadout.weapons.map((w) => (w.id === 41 ? {...w, extra: ['AP']} : w));
  const data = {...army, units: army.units.map((u) => (u.id === 1514 ? withAp : u))};
  const side = {...EMPTY_SIDE, unitId: 1514, factionId: 603, groupId: 1, optionId: 2};
  const v = matchupView(data, {A: side, B: side, rangeCm: 40});
  const multi = v.A.groups.filter((g) => g.id === 41);
  assert.equal(multi.length, 1);
  assert.deepEqual(multi[0].modes?.map((w) => w.row.loadoutAmmo), ['AP', 'AP', 'AP']);
});

test('the picker names every loadout\'s weapons as its side card does, in English and Spanish', () => {
  // The indexes as the build makes them (search/indexes.js), here from the
  // test fixture, every row: each weapon the side card offers is in the
  // picker's list under the same name.
  for (const [lang, data, t, names] of /** @type {const} */ ([['en', army, tEn, undefined], ['es', es, tEs, namesEs]])) {
    const index = searchIndex(army, lang, names);
    let named = 0;
    for (const row of index.rows) {
      const shown = new Set(row.weapons.map((at) => index.weapons[at].shown));
      const r = resolveSelection(data, {unitId: row.unitId, factionId: Object.values(row.factions)[0], groupId: row.groupId, optionId: row.optionId});
      for (const w of [...(r?.weapons ?? []), ...(r?.ccWeapons ?? [])]) {
        if (typeof w.id !== 'number') continue; // Forward Observer: a skill, not a loadout weapon
        assert.ok(shown.has(weaponName(w, t)), `${lang} ${row.unit} ${weaponName(w, t)} not in ${[...shown].join(', ')}`);
        named++;
      }
    }
    assert.ok(named > 5000, `${lang}: ${named}`);
  }
});

test('a weapon the calculator can\'t roll is named by the same formatter: "Shock Mine Dispenser", "Minas Shock"', () => {
  // The Mine Dispenser (176) with its loadout's Shock.
  const dispenser = {id: 176, name: '', extra: ['Shock']};
  assert.equal(weaponName(/** @type {WeaponEntry} */ (firstMode(dispenser, army.weapons)), tEn), 'Shock Mine Dispenser');
  assert.equal(weaponName(/** @type {WeaponEntry} */ (firstMode(dispenser, es.weapons)), tEs), 'Dispersador de Minas Shock');
  // Combined Army Team-Ops (1932) with Minelayer, Shock Mine: the warning names the mine in the player's language.
  const unit = army.units.find((u) => u.id === 1932);
  assert.ok(unit?.upgrades);
  const upgrade = unit.upgrades.chart.findIndex((i) => i.label === 'Minelayer, Shock Mine');
  const f = unit.inFactions[0];
  const group = unit.byFaction[f].groups[0];
  const sel = {unitId: unit.id, factionId: f, groupId: group.id, optionId: group.options[0].id, upgrade};
  for (const [data, t, name] of /** @type {const} */ ([[army, tEn, 'Shock Mine'], [es, tEs, 'Minas Shock']])) {
    assert.deepEqual(resolveSelection(data, sel)?.unsupportedUpgradeWeapons.map((m) => render(t, m)), [name]);
  }
});

test('a loadout\'s weapon is named one way, in the picker and the "not rolled" warning; an item with no chart by its own name', () => {
  // Acmon's Combi Rifle (33) with AP: its first mode by the formatter.
  const ap = {id: 33, name: 'Combi Rifle', extra: ['AP']};
  assert.deepEqual(loadoutWeaponNameMsg(ap, army.weapons), weaponNameMsg(/** @type {WeaponEntry} */ (firstMode(ap, army.weapons))));
  assert.equal(loadoutWeaponName(ap, army.weapons, tEn), 'AP Combi Rifle');
  assert.equal(loadoutWeaponName(ap, es.weapons, tEs), 'Fusil Combi AP');
  // SymbioBomb (144) has no chart: the loadout's own name for it.
  const symbio = {id: 144, name: 'SymbioBomb'};
  assert.equal(army.weapons[144], undefined);
  assert.equal(loadoutWeaponNameMsg(symbio, army.weapons), 'SymbioBomb');
  assert.equal(loadoutWeaponName(symbio, army.weapons, tEn), 'SymbioBomb');
  // An upgrade weapon with no chart is still in the warning (the Shock Mine
  // upgrade of Combined Army Team-Ops 1932, given a SymbioBomb as well).
  const unit = /** @type {import('../types.js').UnitRow} */ (structuredClone(army.units.find((u) => u.id === 1932)));
  const chart = /** @type {NonNullable<typeof unit.upgrades>} */ (unit.upgrades).chart;
  const upgrade = chart.findIndex((i) => i.label === 'Minelayer, Shock Mine');
  chart[upgrade] = {...chart[upgrade], attrs: [...chart[upgrade].attrs, {type: 'weapon', ...symbio}]};
  const data = {...army, units: army.units.map((u) => (u.id === 1932 ? unit : u))};
  const f = unit.inFactions[0];
  const group = unit.byFaction[f].groups[0];
  const sel = {unitId: unit.id, factionId: f, groupId: group.id, optionId: group.options[0].id, upgrade};
  assert.deepEqual(resolveSelection(data, sel)?.unsupportedUpgradeWeapons.map((m) => render(tEn, m)), ['Shock Mine', 'SymbioBomb']);
});

test('Vulnerability (Viral) reads the loadout\'s Viral, not the name shown', () => {
  const vulnerable = {skills: [{id: SKILL.VULNERABILITY, name: SKILL_NAME.VULNERABILITY, extra: ['Viral']}], equip: []};
  // A Combi Rifle with Viral, in Spanish ("Fusil Combi Viral"): the tag says Viral.
  assert.equal(vulnerabilityTo(vulnerable, fired(33, ['Viral'], es)[0].row), 'Viral');
  assert.equal(vulnerabilityTo(vulnerable, fired(33, ['Viral'])[0].row), 'Viral');
  // The chart's Viral Combi Rifle (83), by its English name.
  assert.equal(vulnerabilityTo(vulnerable, fired(83, null, es)[0].row), 'Viral');
  assert.equal(vulnerabilityTo(vulnerable, fired(33, null)[0].row), null);
});

// Weapon names are put together only by weaponName / weaponNameMsg: no other
// module reads a weapon's name to show it. This test is a tripwire, not a
// proof. It reads src/ and worker/ line by line for a `.name` / `.en` /
// `['name']` read, or a `{name}` / `{en}` destructuring, on an expression
// that looks like a weapon (WEAPONISH: `weapons`, `row`, `rows`, `w`, `r`,
// `wpn`, `entry`...), and fails on any line not pinned below, with why it
// is left. A read it can't see (another variable name, over two lines)
// still gets past it: a review looks for those.
/** @type {Record<string, {why: string, lines: string[]}>} */
const NAME_READS = {
  'src/army/names.js': {why: 'weaponNameParts: the one place that reads the chart name for display',
    lines: ['export const weaponNameParts = (w) => ({ammo: w.row.loadoutAmmo ?? null, weapon: w.row.name, mode: w.modeLabel ?? null});']},
  'src/army/localize.js': {why: 'builds the rows: the Spanish name, the English one kept as `en`', lines: [
    'for (const [id, rows] of Object.entries(army.weapons)) names.weapons[id] ??= /** @type {string} */ (rows[0]?.name);',
    'return name && name !== row.name ? {...row, name, en: row.name} : row;',
  ]},
  'src/rules/saves.js': {why: 'Vulnerability matches the English chart name (and the loadout tag), never the name shown',
    lines: ['const name = [row?.loadoutAmmo, row?.en ?? row?.name].filter(Boolean).join(\' \').toLowerCase();']},
  'src/army/fireteams.js': {why: 'a loadout entry, not a weapon (FTO)',
    lines: ['const isFto = (entry) => /\\bFTO\\b/.test(entry.name) || /^\\s*FTO/.test(entry.comment ?? \'\');']},
  'src/army/invariants.js': {why: 'a problem the army invariants report to the maintainer, never shown in the app',
    lines: ['.map((w) => `${u.isc}: ${w.name} (${(w.extra ?? []).join(\', \')}) has more than one ammo extra`);']},
  'src/pipeline/buildArmy.js': {why: 'builds army.json\'s weapon rows from the Army API\'s', lines: ['name: clean(w.name),']},
  'src/pipeline/compact.js': {why: 'the Army API\'s id -> name tables, which army.json\'s names come from', lines: [
    'if (!map.has(row.id)) map.set(row.id, clean(row.name) ?? String(row.id));',
  ]},
  'src/pipeline/localNames.js': {why: 'a warning to the maintainer, never shown in the app', lines: [
    "if (!lw) warnings.push(`${lang} weapon ${w.id} ${w.name} (${w.mode ?? 'one mode'}) has no matching row; its mode stays in English`);",
  ]},
  'src/rules/invariants.js': {why: 'the army invariants: a loadout\'s ref to a chart weapon, as the army writes one, and the Combi Rifle a check shoots with; never shown in the app', lines: [
    'const chartRef = (army, id) => ({id: Number(id), name: army.weapons[id][0].name});',
    'const combi = shooterWith((r) => r.name === \'Combi Rifle\');',
  ]},
  'src/rules/validateArmy.js': {why: 'problems the army invariants report to the maintainer, never shown in the app', lines: [
    'for (const a of r.ammo ?? []) if (!KNOWN_AMMO.includes(a)) once(`ammunition "${a}" (${r.name}, weapon ${id})`);',
    'for (const p of r.props) if (!KNOWN_PROPS.includes(p)) once(`weapon property "${p}" (${r.name}, weapon ${id})`);',
    'for (const e of unreadWeaponExtras(w.extra)) once(`weapon extra "${e}" on ${w.name} (${h.where})`);',
  ]},
  'src/search/buildIndex.js': {why: 'search words, never shown: the chart\'s name gives a weapon\'s initials ("cr"), its English name keys the players\' aliases ("hmg"); the picker shows loadoutWeaponName\'s', lines: [
    'const chart = row?.name ?? shown;',
    'for (const a of WEAPON_ALIASES[row?.en ?? chart] ?? []) if (!out.has(a)) out.set(a, FIELD.ALIAS);',
  ]},
};
const WEAPONISH = /\b(?:weapons?|rows?|wpn|w|r|entry|entries|incoming|base)\b/;
// `x.name`, `x?.name`, `x['name']`, `x?.['en']`; not a call (`x.name()`).
const ACCESS = /\??\.(?:name|en)\b(?!\s*\()|\??\.?\[\s*(['"`])(?:name|en)\1\s*\]/g;
// `{name} = x`, `{id, en} = x`, `{name: n} = x`.
const DESTRUCTURE = /\{([^{}]*)\}\s*=\s*([^;]*)/g;

// The expression a property is read on: `army.weapons[id]?.[0]` in
// `army.weapons[id]?.[0]?.name`, brackets and calls included.
/**
 * @param {string} line
 * @param {number} end
 */
function receiver(line, end) {
  let i = end;
  while (i > 0) {
    const c = line[i - 1];
    if (/[\w$.?]/.test(c)) i--;
    else if (c === ')' || c === ']') {
      const open = c === ')' ? '(' : '[';
      let depth = 0;
      for (i -= 1; i >= 0; i--) {
        if (line[i] === c) depth++;
        else if (line[i] === open && --depth === 0) break;
      }
      if (i < 0) return line.slice(0, end);
    } else break;
  }
  return line.slice(i, end);
}

/** @param {string} line */
const readsWeaponName = (line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && (
  [...line.matchAll(ACCESS)].some((m) => WEAPONISH.test(receiver(line, m.index ?? 0)))
  || [...line.matchAll(DESTRUCTURE)].some((m) => /(^|[\s,])(?:name|en)\b/.test(m[1]) && WEAPONISH.test(m[2])));

test('the tripwire sees a weapon\'s name read however it is written', () => {
  for (const l of ['const {name} = w.row;', 'const {id, en} = row;', 'f(row[\'name\']);', 'f(row?.["en"]);', 'f(rows[0].name);',
    'rows.map((r) => r.name)', 'f(wpn.name)', 'f(army.weapons[id]?.[0]?.name)', 'f(x.row.en)', 'f(weapon?.name)', 'const {name: n} = entry;']) {
    assert.ok(readsWeaponName(l), l);
  }
  for (const l of ['f(unit.name)', 'f(profile.name)', 'f(skill.name)', '// w.name in a comment', 'f(row.nameOf())', 'const {name} = unit;']) {
    assert.ok(!readsWeaponName(l), l);
  }
});

test('weapon names: only army/names.js reads a weapon\'s name to show it', () => {
  const root = new URL('../../', import.meta.url);
  /** @param {string} dir @returns {string[]} */
  const files = (dir) => readdirSync(new URL(dir, root), {withFileTypes: true}).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return path === 'src/engine/wasm' ? [] : files(path);
    return /\.(js|jsx)$/.test(e.name) ? [path] : [];
  });
  const found = Object.fromEntries([...files('src'), ...files('worker')].sort()
    .map((f) => [f, readFileSync(new URL(f, root), 'utf8').split('\n').filter(readsWeaponName).map((l) => l.trim())])
    .filter(([, lines]) => lines.length > 0));
  const pinned = Object.fromEntries(Object.keys(NAME_READS).sort().map((f) => [f, NAME_READS[f].lines]));
  assert.deepEqual(found, pinned);
});
