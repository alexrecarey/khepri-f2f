// Run with: yarn test:js
// Trooper search: the index builder, the matcher's tiers, what search() and
// browse() return, and the scoreboard floors (see scripts/search-eval.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildIndex} from './buildIndex.js';
import {createSearch, TIER} from './search.js';
import {prefixDistance, soundKey, words, indexWords} from './text.js';
import {buildCorpus} from './eval/corpus.js';
import {score} from './eval/score.js';
import {splitNames, withNames} from '../army/localize.js';
import {army} from '../army/testArmy.mjs';
import {translator, tEn} from '../i18n/index.js';
import esMessages from '../i18n/es.js';
import {rootFaction} from '../army/factions.js';

const hard = JSON.parse(readFileSync(new URL('./eval/hard-cases.json', import.meta.url), 'utf8'));
const index = buildIndex(army, tEn);
const searcher = createSearch(index);
const PANO = 101;
const YUJING = 201;
const firstUnit = (query, factionId = null) => searcher.search({query, factionId}).units[0]?.short;

test('words: accents, hyphens, apostrophes and CamelCase', () => {
  assert.deepEqual(words('Índigo Spec-Ops'), ['indigo', 'spec', 'ops']);
  assert.deepEqual(words('RacerBots'), ['racer', 'bots']);
  assert.deepEqual(words("'Iguana' Squadron"), ['iguana', 'squadron']);
  assert.deepEqual(words('Nøkken'), ['nokken']);
  assert.ok(indexWords('Hac Tao Special Unit').includes('hactao'));
  assert.ok(indexWords('PSI-Cops').includes('psicops'));
});

test('prefixDistance counts typos against the start of a word', () => {
  assert.equal(prefixDistance('zhnashi', 'zhanshi', 1), 1); // neighbour swap is one typo
  assert.equal(prefixDistance('fusil', 'fusiliers', 1), 0); // still typing
  assert.equal(prefixDistance('fusilers', 'fusiliers', 1), 1);
  assert.equal(prefixDistance('hexas', 'hassassin', 1), 2); // gives up: budget + 1
});

test('soundKey merges transliteration spellings', () => {
  assert.equal(soundKey('gulam'), soundKey('ghulam'));
  assert.equal(soundKey('asawirah'), soundKey('asawira'));
});

test('index: one row per loadout, sectorials folded into their vanilla', () => {
  assert.ok(index.rows.length > 2500 && index.rows.length < 4500, `${index.rows.length} rows`);
  // The ten vanilla armies plus Non-Aligned Armies (the mercenary companies).
  assert.equal(index.factions.length, 11);
  assert.ok(index.rows.every((r) => Object.keys(r.factions).every((f) => index.factions.some((v) => v.id === Number(f)))));
  // 'Iguana' Squadron exists only in sectorials (403 and 502), so it is listed
  // under their vanillas and loaded from the sectorial that has it.
  const iguana = index.units.find((u) => u.short === "'Iguana' Squadron");
  assert.ok(iguana);
  assert.deepEqual(iguana.factions.sort(), [401, 501]);
  const row = index.rows.find((r) => r.unitId === iguana.id);
  assert.ok(row);
  assert.equal(row.factions[401], 403);
});

test('the committed index.json is up to date with army.json', () => {
  const committed = readFileSync(new URL('./index.json', import.meta.url), 'utf8');
  assert.equal(committed, JSON.stringify(index), 'run: yarn build-search-index');
});

test('unit and weapon together: "fus ml"', () => {
  const res = searcher.search({query: 'fus ml'});
  assert.deepEqual(res.units.map((u) => u.short).sort(), ['Fennec Fusiliers', 'Fusiliers']);
  assert.ok(res.profiles.every((p) => p.weapon === 'Missile Launcher'));
  assert.ok(res.profiles.every((p) => p.weaponId != null)); // the weapon to preselect
});

test('faction scope, and matches elsewhere when the scope has none', () => {
  const pano = searcher.search({query: 'fusiliers', factionId: PANO});
  assert.ok(pano.units.length > 0);
  const yj = searcher.search({query: 'fusiliers', factionId: YUJING});
  assert.equal(yj.units.length, 0);
  assert.ok(yj.elsewhere.some((e) => e.factionId === PANO && e.count > 0));
  assert.ok(searcher.search({query: 'hmg', factionId: YUJING}).profiles
    .every((p) => p.factionId === YUJING && p.armyFactionId != null));
});

test('exact and prefix matches outrank typo matches', () => {
  assert.equal(firstUnit('hexas'), 'Hexas');
  assert.equal(firstUnit('mine'), 'Minescorp Jackals'); // unit name before the Mines weapon
  const res = searcher.search({query: 'fusilers'});
  assert.ok(res.profiles[0].tier === TIER.TYPO1 && res.profiles[0].loose);
});

test('short words never match through typos', () => {
  // "ml" must not drag in "mal...", "mel..." names.
  assert.ok(searcher.search({query: 'ml'}).profiles.every((p) => p.weapon === 'Missile Launcher'));
});

test('recent picks that match come first and are not repeated', () => {
  const pick = searcher.search({query: 'fus ml'}).profiles[1];
  const res = searcher.search({query: 'fus', recentIds: [pick.rowId]});
  assert.equal(res.recent[0].rowId, pick.rowId);
  assert.ok(!res.profiles.some((p) => p.rowId === pick.rowId));
});

test('browse: type tiles and units A-Z for a faction', () => {
  const b = searcher.browse({factionId: PANO});
  assert.ok(b.types.some((t) => t.type === 'HI' && t.count > 0));
  assert.ok(b.types.every((t) => t.count > 0));
  const names = b.units.map((u) => u.short);
  assert.deepEqual(names, [...names].sort((a, c) => a.localeCompare(c)));
});

// The scoreboard floors. Raise them when the matcher improves; a drop means a
// change made search worse for some names. (English 98.7%, Spanish 98.0%
// when a query several units are named by counted for any of them.)
const TOP1_FLOOR = 0.975;
test('scoreboard: generated typos and hard cases', () => {
  const typo = score(searcher, buildCorpus(index.units));
  assert.equal(typo.all.found, typo.all.n, 'every generated query finds its unit');
  assert.ok(typo.all.top5 / typo.all.n >= 0.99, `top5 ${typo.all.top5}/${typo.all.n}`);
  assert.ok(typo.all.top1 / typo.all.n >= TOP1_FLOOR, `top1 ${typo.all.top1}/${typo.all.n}`);
  const h = score(searcher, hard.map((c) => ({...c, kind: 'hard'})));
  assert.deepEqual(h.misses, [], 'hand-written hard cases all in the top 5');
});

// Spanish: the same floors over the Spanish names, and its own hard cases.
const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const esArmy = withNames(splitNames(army).core, read('../army/names.es.json'), 'es');
const esIndex = buildIndex(esArmy, translator(esMessages, 'es', esArmy.terms));
const esSearcher = createSearch(esIndex);

test('scoreboard in Spanish: generated typos and hard cases', () => {
  const typo = score(esSearcher, buildCorpus(esIndex.units));
  assert.equal(typo.all.found, typo.all.n, 'every generated query finds its unit');
  assert.ok(typo.all.top5 / typo.all.n >= 0.99, `top5 ${typo.all.top5}/${typo.all.n}`);
  assert.ok(typo.all.top1 / typo.all.n >= TOP1_FLOOR, `top1 ${typo.all.top1}/${typo.all.n}`);
  const h = score(esSearcher, read('./eval/hard-cases.es.json').map((c) => ({...c, kind: 'hard'})));
  assert.deepEqual(h.misses, [], 'hand-written hard cases all in the top 5');
});

// A unit's name two typos from a weapon's ("fusilero" / "Fusil Combi") once
// listed every unit carrying the weapon.
test('a unit name doesn\'t match weapons two typos away', () => {
  const r = esSearcher.search({query: 'fusilero', factionId: null});
  assert.equal(r.units[0].short, 'Fusilero');
  assert.ok(r.units.length <= 5, `${r.units.length} units`);
});

test('speed: typing stays well under a frame', () => {
  for (const q of ['a', 'fus', 'hmg']) searcher.search({query: q}); // warm up
  const times = [];
  for (const q of ['f', 'fu', 'fus', 'fus m', 'fus ml', 'zhan', 'zhnashi', 'gulam', 'hmg', 'shasvast', 'knights of']) {
    const t = performance.now();
    searcher.search({query: q});
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  // Generous for slow CI machines; on a laptop these run in ~0.5 ms.
  assert.ok(/** @type {number} */ (times.at(-2)) < 8, `slowest queries: ${times.slice(-3).map((t) => t.toFixed(1))} ms`);
});

test('unit drill-in, units of a type, and finding a saved pick again', () => {
  const fus = index.units.find((u) => u.short === 'Fusiliers');
  assert.ok(fus);
  const rowsP = searcher.unitRows(fus.id, PANO);
  assert.ok(rowsP.length > 3);
  assert.ok(rowsP.every((r, i) => i === 0 || rowsP[i - 1].points <= r.points));
  assert.ok(rowsP.every((r) => r.weapons.length > 0));
  const li = searcher.unitsOfType('LI', PANO);
  assert.ok(li.some((u) => u.short === 'Fusiliers'));
  assert.ok(li.every((u) => u.type === 'LI'));
  const hit = rowsP[2];
  assert.equal(searcher.findRow(hit), hit.rowId);
});

const HAQQ = 401;
const RAMAH = 404; // a Haqqislam sectorial

test('findRow: a recent saved from a sectorial is found after its unit joins the vanilla', () => {
  // Army data 7.26351.308 added Al Fasid to vanilla Haqqislam: its rows now
  // name 401, not the Ramah Taskforce (404) the recents were saved from.
  const alFasid = index.units.find((u) => u.short.startsWith('Al Fasid'));
  assert.ok(alFasid);
  const rowsH = index.rows.filter((r) => r.unitId === alFasid.id);
  assert.ok(rowsH.length > 0 && rowsH.every((r) => r.factions[HAQQ] === HAQQ));
  for (const r of rowsH) {
    const found = searcher.findRow({unitId: r.unitId, groupId: r.groupId, optionId: r.optionId, armyFactionId: RAMAH});
    assert.equal(found, r.id);
  }
  // Each vanilla lists its sectorials.
  assert.ok(index.factions.find((f) => f.id === HAQQ)?.sectorials.includes(RAMAH));
});

test('findRow: exact faction first, then the saved faction\'s vanilla, then any army', () => {
  // One loadout in three variants (different points): a mercenary row, a
  // Haqqislam row loaded from the vanilla, and a Haqqislam row loaded from
  // 405, another of its sectorials.
  const row = (id, factions) => ({id, unitId: 1, groupId: 1, profileId: 1, optionId: 1, factions,
    unit: 'U', loadout: 'L', weapons: [], type: 'LI', bs: 11, points: 10 + id, swc: '0', loadoutWords: [], skills: []});
  const fixture = {version: 1, weapons: [], skills: [],
    factions: [{id: HAQQ, name: 'H', sectorials: [RAMAH, 405]}, {id: 901, name: 'NA', sectorials: [904]}],
    units: [{id: 1, name: 'U', short: 'U', type: 'LI', factions: [HAQQ, 901], words: []}],
    rows: [row(0, {901: 904}), row(1, {[HAQQ]: HAQQ}), row(2, {[HAQQ]: 405})]};
  const s = createSearch(fixture);
  const pick = (armyFactionId) => s.findRow({unitId: 1, groupId: 1, optionId: 1, armyFactionId});
  assert.equal(pick(405), 2); // exact
  assert.equal(pick(904), 0); // exact
  assert.equal(pick(RAMAH), 1); // no row names 404: Haqqislam's, not the first row
  assert.equal(pick(101), 0); // another army altogether: any row that has it
  assert.equal(s.findRow({unitId: 1, groupId: 1, optionId: 2, armyFactionId: HAQQ}), null); // gone
});

// The row found must be the variant that faction has (name, points, SWC,
// weapons): one loadout can have two rows under one vanilla (Apsaras 701/703
// differ in SWC), and the vanilla fallback must not swap them.
test('findRow sweep: every indexed loadout resolves from every faction it appears in', () => {
  const indexed = new Set(index.rows.map((r) => `${r.unitId}:${r.groupId}:${r.optionId}`));
  let checked = 0;
  for (const unit of army.units) {
    for (const [factionId, entry] of Object.entries(unit.byFaction)) {
      for (const group of entry.groups) {
        for (const option of group.options) {
          if (!indexed.has(`${unit.id}:${group.id}:${option.id}`)) continue; // a Lieutenant twin
          const id = searcher.findRow({unitId: unit.id, groupId: group.id, optionId: option.id, armyFactionId: Number(factionId)});
          const where = `${unit.isc} ${group.id}/${option.id} from ${factionId}`;
          assert.ok(id != null, where);
          const r = index.rows[id];
          assert.deepEqual([r.unitId, r.groupId, r.optionId], [unit.id, group.id, option.id], where);
          assert.ok(rootFaction(army.factions, factionId) in r.factions, `${where}: listed under its vanilla`);
          assert.deepEqual([r.loadout, r.points, r.swc, r.weapons.map((i) => index.weapons[i].id)],
            [option.name, option.points, option.swc, option.weapons.map((w) => w.id)], `${where}: the variant it has there`);
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 5000, `${checked} picks checked`);
});

test('"tr bot" finds REMs with Total Reaction, loadout or profile skill', () => {
  for (const q of ['tr bot', 'trbot', 'tr bots']) {
    const res = searcher.search({query: q});
    const units = res.units.map((u) => u.short);
    for (const u of ['Probots', 'Mulebots', 'Q-Drones', 'Zayin Rebots']) assert.ok(units.includes(u), `${q}: ${u}`);
    assert.ok(!units.includes('Atalanta'), `${q}: Atalanta is not a REM`);
    // Only the TR loadout of a mixed unit.
    assert.ok(res.profiles.filter((p) => p.unit === 'Probots').every((p) => /PROBOT/.test(p.loadout)), q);
  }
});

test('skill names find their troopers: total reaction, neurocinetics', () => {
  const units = (q) => searcher.search({query: q}).units.map((u) => u.short);
  assert.ok(units('total reaction').includes('Atalanta'));
  assert.ok(units('total reaction').includes('Probots'));
  for (const u of ['Teucer', 'Tunguska Triggermen', 'Black A.I.R.']) assert.ok(units('neurocinetics').includes(u), u);
});

test('"+SD" finds loadouts with a +SD weapon or BS Attack (+1SD)', () => {
  const rows = (q) => searcher.search({query: q}).total;
  assert.ok(rows('+SD') > 30);
  assert.equal(rows('+SD'), rows('sd'));
  const sdRow = index.rows.find((r) => r.loadoutWords.includes('sd'));
  assert.ok(sdRow);
});

test("each unit carries its best match: the loadout Enter picks, past the profiles cap", () => {
  // "spitfire" matches more units than the profiles list holds; each unit's
  // pick must be a Spitfire loadout (Marauders' first loadout is an HRL).
  const {units} = searcher.search({query: 'spitfire'});
  assert.ok(units.length > 30, `${units.length} units`);
  for (const u of units) {
    assert.ok(u.best);
    assert.equal(u.best.unitId, u.unitId);
    assert.ok(u.best.weapons.some((w) => /spitfire/i.test(w)), `${u.short} -> ${u.best.weapons}`);
  }
});

test("a TAG's own loadout ranks above its Crabbot peripheral", () => {
  // The Crabbot (2 pts, no weapons) used to be the cheapest match, so Enter or the unit row picked it and the
  // trooper could only Dodge. Peripherals score PERIPHERAL_COST more than any other match.
  for (const [query, want] of [['squalo', 'SQUALO Mk-II'], ['jotum', 'JOTUM'], ['cutter', 'CUTTER']]) {
    const r = searcher.search({query});
    assert.equal(r.profiles[0]?.loadout, want, `${query}: top profile`);
    assert.equal(r.units[0]?.best?.loadout, want, `${query}: the unit row's pick`);
    assert.ok(r.profiles.some((h) => h.loadout === 'CRABBOT'), `${query}: the Crabbot is still listed`);
  }
});

test('a Team-Ops unit is three troopers, each listed on its own', () => {
  // JSA Team-Ops (MI, HI, a remote) was one unit row, typed by its first group (MI).
  const heavy = (query) => searcher.search({query}).units.find((u) => u.short === 'Kaizoku Heavy Spec-Ops');
  for (const query of ['kaizoku heavy', 'jsa team ops heavy']) {
    const u = searcher.search({query}).units[0];
    assert.equal(u?.short, 'Kaizoku Heavy Spec-Ops', `${query}: top unit`);
    assert.equal(u.type, 'HI');
    assert.equal(u.parent, 'JSA Team-Ops');
    assert.equal(u.profileCount, 4);
    assert.equal(u.best?.groupId, u.groupId, `${query}: Enter picks the HI`);
  }
  assert.ok(heavy('kaizoku'), '"kaizoku" lists the HI too');
  // The unit's name lists all three, in the army's order: not the 7-point SpecBot first.
  assert.deepEqual(searcher.search({query: 'jsa team ops'}).units.map((u) => [u.short, u.type]),
    [['Kaizoku-1 Spec-Ops', 'MI'], ['Kaizoku Heavy Spec-Ops', 'HI'], ['Kobaruto SpecBots', 'REM']]);
  // Its page holds only its own loadouts.
  const u = /** @type {import('../types.js').UnitHit} */ (heavy('kaizoku heavy'));
  const rows = searcher.unitRows(u.key);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.groupId === u.groupId && r.unit === 'Kaizoku Heavy Spec-Ops'));
  // Browsing by type finds it under HI.
  assert.ok(searcher.unitsOfType('HI').some((x) => x.short === 'Kaizoku Heavy Spec-Ops'));
  // A Spec-Ops' SpecBots are its peripherals: still one unit.
  const specOps = searcher.search({query: 'kaizoku spec ops'}).units.find((x) => x.short === 'Kaizoku Spec-Ops');
  assert.ok(specOps);
  assert.equal(specOps.groupId, null);
  assert.equal(specOps.parent, null);
  assert.equal(specOps.profileCount, 8);
  // Its loadouts say which listed unit they belong to.
  assert.ok(rows.every((r) => r.key === u.key && r.parent === 'JSA Team-Ops'));
  assert.ok(searcher.unitRows(specOps.key).every((r) => r.key === specOps.key && r.parent === null));
});

// Ariadna's MI group is named after its unit ("ARIADNA TEAM-OPS"): its row
// would read the unit twice, so it takes its profile's name.
test("a Team-Ops trooper named after its unit takes its profile's name", () => {
  const troopers = index.units.filter((u) => u.groupId != null && u.parent === 'AriadnaTeam-Ops');
  assert.deepEqual(troopers.map((u) => [u.short, u.type]), [['Intel-1 Spec-Ops', 'MI'], ['Intel Heavy Spec-Ops', 'HI'], ['B2M SpecBots', 'REM']]);
  assert.equal(searcher.search({query: 'intel 1'}).units[0]?.short, 'Intel-1 Spec-Ops');
});

// A tie-break putting each Team-Ops trooper in the army's order applied to every
// equal score, so Team-Ops HIs sank below the capped profile list: "hmg" in
// PanOceania lost the Confessor and Indigo Heavy HMGs.
test("a Team-Ops HI's HMG is listed for a weapon search", () => {
  const hmg = searcher.search({query: 'hmg', factionId: PANO}).profiles;
  for (const unit of ['Confessor Heavy Spec-Ops', 'Indigo Heavy Spec-Ops']) {
    assert.ok(hmg.some((h) => h.unit === unit), `${unit} in "hmg"`);
  }
});

// "kaizoku" is the first word of three troopers' names: whichever is listed
// first, the query found what it named.
test('scoreboard: a query several units are named by is a top 1 for any of them', () => {
  const fake = /** @type {import('../types.js').Searcher} */ (/** @type {unknown} */ ({
    search: () => ({units: [{short: 'Kaizoku Heavy Spec-Ops'}, {short: 'Kaizoku-1 Spec-Ops'}]}),
  }));
  const cases = [{query: 'kaizoku', kind: 'firstWord', expect: 'kaizoku 1 spec ops'}, {query: 'kaizoku', kind: 'firstWord', expect: 'kaizoku heavy spec ops'}];
  assert.equal(score(fake, cases).all.top1, 2);
  assert.equal(score(fake, cases.slice(0, 1)).all.top1, 0, 'alone, only its own unit counts');
});

// Only a peripheral riding in its controller's unit is pushed down: a unit
// that is only peripherals is still found by its own name.
test('a unit of peripherals alone is found by its name', () => {
  assert.equal(searcher.search({query: 'chaksa servants'}).units[0]?.short, 'Chaksa Servants');
  assert.equal(searcher.search({query: 'chak'}).units.some((u) => u.short === 'Chaksa Servants'), true);
});

// With its SpecBots no longer winning on points, Kaizoku Spec-Ops tied with
// the cheaper Team-Ops trooper Kaizoku-1 Spec-Ops, whose name also holds every
// word typed. The query that spells a whole short name lists that unit first.
test('a query spelling a whole short name beats a longer name holding it', () => {
  for (const query of ['kaizoku spec ops', 'kaezoku spec ops', 'indigo spec ops']) {
    assert.equal(firstUnit(query), query.startsWith('indigo') ? 'Índigo Spec-Ops' : 'Kaizoku Spec-Ops', query);
  }
  assert.equal(firstUnit('kaizoku 1 spec ops'), 'Kaizoku-1 Spec-Ops');
});

// The picker names a loadout's weapons as every screen does (army/names.js
// loadoutWeaponName): Acmon's Combi Rifle with AP is "AP Combi Rifle",
// "Fusil Combi AP", and "ap" finds it (Acmon is unit 744).
test('a loadout\'s ammo extra is in the picker\'s weapon name and found by it', () => {
  for (const [s, query, name] of /** @type {const} */ ([[searcher, 'acmon ap', 'AP Combi Rifle'], [esSearcher, 'acmon ap', 'Fusil Combi AP']])) {
    const hit = s.search({query, factionId: null}).profiles.find((h) => h.unitId === 744);
    assert.ok(hit, query);
    assert.equal(hit.weapon, name);
    assert.ok(hit.weapons.includes(name));
  }
  // A Combi Rifle and an AP Combi Rifle are two of the index's weapons, the same id.
  const combi = index.weapons.filter((w) => w.id === 33).map((w) => w.shown).sort();
  assert.deepEqual(combi, ['AP Combi Rifle', 'Combi Rifle', 'T2 Combi Rifle', 'Viral Combi Rifle']);
});
