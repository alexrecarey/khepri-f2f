// The army data version the Matchup side runs on (state/armyVersion.js):
// which one loads, how it is named, the Settings choice, the Matchup
// screen's line and About's; and a setup on another version, which may lack
// a unit, a weapon or a faction the setup names.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {LATEST, armyAbout, armyNotice, armySetting, armyVersion, chooseArmy, versionName} from './armyVersion.js';
import {scopeFor} from './actions.js';
import {matchupView} from './matchupView.js';
import {reduce} from './reduce.js';
import {EMPTY_SIDE, initialState} from './schema.js';
import {STORAGE_KEY, loadPersisted, savePersisted} from './storage.js';
import {translator} from '../i18n/index.js';
import es from '../i18n/es.js';
import {paramsKey} from '../engine/params.js';
import {nextRequest, replyCounts} from '../engine/latestRequest.js';
import {shownScope} from '../ui/picker/useRecentIds.js';
import {army} from '../army/testArmy.mjs';
import {searchIndex} from '../search/indexes.js';
import {createSearch} from '../search/search.js';
import {ALGUACIL, FUSILIER} from '../data/invariants.js';
import {TEST_COPY, testCopyFiles} from '../../scripts/army/testCopy.mjs';

/** @typedef {import('../types.js').ArmyVersion} ArmyVersion */

// A build's list, as `virtual:army-versions` gives it: the Latest, an older
// version, a preview's test copy (the live data, so its date and version).
const FILES = {core: '/army/x/core.AbCd1234.json', names: {en: '/army/x/names.en.AbCd1234.json'}, search: {en: '/army/x/search.en.AbCd1234.json'}};
/** @type {ArmyVersion} */
const latest = {id: '20261217T155616Z', date: '2026-12-17', time: '15:56', version: '7.26351.308'};
/** @type {ArmyVersion} */
const older = {id: '20261202T090000Z', date: '2026-12-02', time: '09:00', version: '7.26336.300', files: FILES};
/** @type {ArmyVersion} */
const copy = {id: 'test-copy', date: '2026-12-17', time: '15:56', version: '7.26351.308', testCopy: true, files: FILES};
/** @type {[ArmyVersion, ...ArmyVersion[]]} */
const VERSIONS = [latest, older, copy];
/** @type {[ArmyVersion]} */
const ONE = [latest];
// What a later build no longer lists (past the cap, or left out).
const GONE = '20261101T090000Z';
/** @param {string | null | undefined} id the Settings choice */
const choosing = (id) => ({prefs: id === undefined ? {} : {army: id}});
const tEs = translator(es, 'es');

test('the Latest loads by default and when chosen; a listed version when chosen; an id the build no longer lists loads the Latest, as gone', () => {
  assert.deepEqual(armyVersion(choosing(undefined), VERSIONS), {version: latest, gone: false});
  assert.deepEqual(armyVersion(choosing(null), VERSIONS), {version: latest, gone: false});
  assert.deepEqual(armyVersion(choosing(older.id), VERSIONS), {version: older, gone: false});
  assert.deepEqual(armyVersion(choosing(copy.id), VERSIONS), {version: copy, gone: false});
  assert.deepEqual(armyVersion(choosing(GONE), VERSIONS), {version: latest, gone: true});
  // An older version that a rollback made the newest: it loads, as the Latest.
  assert.deepEqual(armyVersion(choosing(latest.id), VERSIONS), {version: latest, gone: false});
});

test('the choice is kept on the device and read back; one that can\'t be an id reads as the Latest, and the other settings stay', () => {
  const store = new Map();
  const storage = {getItem: (/** @type {string} */ k) => store.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); }};
  const chosen = reduce(reduce(initialState(), {type: 'setPref', key: 'language', value: 'es'}), chooseArmy(older.id));
  savePersisted(storage, chosen);
  assert.deepEqual(loadPersisted(storage).prefs, {language: 'es', army: older.id});
  savePersisted(storage, reduce(chosen, chooseArmy(LATEST)));
  assert.deepEqual(loadPersisted(storage).prefs, {language: 'es', army: null});
  const saved = JSON.parse(/** @type {string} */ (store.get(STORAGE_KEY)));
  for (const bad of [42, {id: older.id}, 'x'.repeat(33)]) {
    store.set(STORAGE_KEY, JSON.stringify({...saved, prefs: {language: 'es', army: bad}}));
    const {prefs} = loadPersisted(storage);
    assert.deepEqual(prefs, {language: 'es', army: null}, JSON.stringify(bad));
    assert.equal(armyVersion({prefs}, VERSIONS).version, latest);
  }
});

test('Settings\' choice: the Latest is no pref, a version its id', () => {
  assert.equal(reduce(initialState(), chooseArmy(LATEST)).prefs.army, null);
  assert.equal(reduce(initialState(), chooseArmy(older.id)).prefs.army, older.id);
});

test('a version is named by its date and Corvus Belli\'s version, with the time (UTC) when another has both; the test copy by its flag', () => {
  assert.equal(versionName(older, VERSIONS), '2 Dec 2026 · 7.26336.300');
  assert.equal(versionName(older, VERSIONS, tEs), '2 dic 2026 · 7.26336.300');
  // The copy has the Latest's date and version, and doesn't make it a twin.
  assert.equal(versionName(latest, VERSIONS), '17 Dec 2026 · 7.26351.308');
  assert.equal(versionName(copy, VERSIONS), 'Test copy (preview only)');
  assert.equal(versionName(copy, VERSIONS, tEs), 'Copia de prueba (solo en vista previa)');
  // Two snapshots of one day with one version (a change of metadata only).
  const twin = {...older, id: '20261202T180000Z', time: '18:00'};
  const twins = /** @type {[ArmyVersion, ...ArmyVersion[]]} */ ([latest, twin, older]);
  assert.equal(versionName(twin, twins), '2 Dec 2026, 18:00 UTC · 7.26336.300');
  assert.equal(versionName(older, twins), '2 Dec 2026, 09:00 UTC · 7.26336.300');
  assert.equal(versionName(latest, twins), '17 Dec 2026 · 7.26351.308');
  // Each month of the year by its name.
  assert.equal(versionName({...older, date: '2027-01-31'}, VERSIONS), '31 Jan 2027 · 7.26336.300');
  assert.equal(versionName({...older, date: '2027-09-05'}, VERSIONS, tEs), '5 sep 2027 · 7.26336.300');
});

test('Settings hides the choice with one version; else the Latest, named by the newest, then each older one, then the test copy, with the one that loads picked', () => {
  assert.equal(armySetting(choosing(undefined), ONE), null);
  assert.equal(armySetting(choosing(older.id), ONE), null, 'one version: nothing to choose, whatever was chosen before');
  const choices = [
    {value: LATEST, name: 'Latest (17 Dec 2026 · 7.26351.308)'},
    {value: older.id, name: '2 Dec 2026 · 7.26336.300'},
    {value: copy.id, name: 'Test copy (preview only)'},
  ];
  assert.deepEqual(armySetting(choosing(undefined), VERSIONS), {choices, value: LATEST, gone: false});
  assert.deepEqual(armySetting(choosing(older.id), VERSIONS), {choices, value: older.id, gone: false});
  assert.deepEqual(armySetting(choosing(copy.id), VERSIONS), {choices, value: copy.id, gone: false});
  assert.deepEqual(armySetting(choosing(GONE), VERSIONS), {choices, value: LATEST, gone: true});
  assert.equal(armySetting(choosing(undefined), VERSIONS, tEs)?.choices[0].name, 'Última (17 dic 2026 · 7.26351.308)');
});

// A release rolled back onto the version a player chose by id: it is the
// newest now, but stays chosen, as it won't follow the next release.
test('a version chosen by id that a rollback made the newest shows under its own name, chosen; choosing the Latest unpins it', () => {
  const pinned = choosing(latest.id);
  assert.deepEqual(armySetting(pinned, VERSIONS), {
    choices: [
      {value: LATEST, name: 'Latest (17 Dec 2026 · 7.26351.308)'},
      {value: latest.id, name: '17 Dec 2026 · 7.26351.308'},
      {value: older.id, name: '2 Dec 2026 · 7.26336.300'},
      {value: copy.id, name: 'Test copy (preview only)'},
    ],
    value: latest.id,
    gone: false,
  });
  const unpinned = reduce({...initialState(), prefs: {army: latest.id}}, chooseArmy(LATEST));
  assert.equal(unpinned.prefs.army, null);
  assert.equal(armySetting(unpinned, VERSIONS)?.value, LATEST);
  assert.equal(armySetting(unpinned, VERSIONS)?.choices.length, 3);
  // It is the newest: it loads, and the Matchup screen says nothing.
  assert.equal(armyVersion(pinned, VERSIONS).version, latest);
  assert.equal(armyNotice(pinned, VERSIONS).text, null);
});

test('the Matchup screen\'s line: none on the Latest as chosen; the version and the way back to the Latest otherwise; a failed load names what it couldn\'t load', () => {
  assert.deepEqual(armyNotice(choosing(undefined), VERSIONS), {text: null, what: 'the army data', older: false});
  assert.deepEqual(armyNotice(choosing(older.id), VERSIONS),
    {text: 'Army data: 2 Dec 2026 · 7.26336.300, chosen in Settings.', what: 'the army data (2 Dec 2026 · 7.26336.300)', older: true});
  assert.deepEqual(armyNotice(choosing(copy.id), VERSIONS),
    {text: 'Army data: Test copy (preview only), chosen in Settings.', what: 'the army data (Test copy (preview only))', older: true});
  // A choice the build no longer lists: the Latest loads, and the line says
  // so; a failed load is the Latest's, with nothing older to leave.
  assert.deepEqual(armyNotice(choosing(GONE), VERSIONS),
    {text: 'The army data chosen in Settings is no longer offered: this is the latest.', what: 'the army data', older: false});
  assert.deepEqual(armyNotice(choosing(GONE), ONE).text, 'The army data chosen in Settings is no longer offered: this is the latest.');
  assert.deepEqual(armyNotice(choosing(undefined), ONE), {text: null, what: 'the army data', older: false});
  assert.equal(armyNotice(choosing(older.id), VERSIONS, tEs).text, 'Datos de Army: 2 dic 2026 · 7.26336.300, elegidos en Ajustes.');
  // While an older version loads (fetched: seconds on a slow network, the
  // sides empty), the line says so; the Latest's load says nothing, as
  // before a version could be chosen.
  assert.equal(armyNotice(choosing(older.id), VERSIONS, undefined, true).text, 'Loading the army data (2 Dec 2026 · 7.26336.300)…');
  assert.equal(armyNotice(choosing(older.id), VERSIONS, tEs, true).text, 'Cargando los datos de Army (2 dic 2026 · 7.26336.300)…');
  assert.equal(armyNotice(choosing(undefined), VERSIONS, undefined, true).text, null);
});

test('About and the menu: with one version, its date, as before a version could be chosen; else the version by name, and the Latest\'s when another loads', () => {
  assert.deepEqual(armyAbout(choosing(undefined), ONE), {name: '2026-12-17', latest: null});
  assert.deepEqual(armyAbout(choosing(GONE), ONE), {name: '2026-12-17', latest: null});
  assert.deepEqual(armyAbout(choosing(undefined), VERSIONS), {name: '17 Dec 2026 · 7.26351.308', latest: null});
  assert.deepEqual(armyAbout(choosing(older.id), VERSIONS), {name: '2 Dec 2026 · 7.26336.300', latest: '17 Dec 2026 · 7.26351.308'});
  assert.deepEqual(armyAbout(choosing(copy.id), VERSIONS), {name: 'Test copy (preview only)', latest: '17 Dec 2026 · 7.26351.308'});
});

// ---- A setup on another version: the test copy of the fixture
// (scripts/army/testCopy.mjs), without Shock Army of Acontecimento (102)
// and its own units, and with the Fusiliers' BS 3 higher.
/** @type {import('../types.js').Army} */
const copyArmy = JSON.parse(testCopyFiles({'army.json': JSON.stringify(army)})['army.json']);
// Acontecimento Regulars, a unit only Shock Army fields.
const REGULARS = {...EMPTY_SIDE, unitId: 21, factionId: TEST_COPY.sectorial, groupId: 1, optionId: 1};

// The screens show a result only for a complete matchup (MatchupScreen.jsx).
test('a unit the other version lacks leaves its side empty, never another unit, and no result shows; on a version that has it, it is back', () => {
  const setup = {A: REGULARS, B: ALGUACIL, rangeCm: 40};
  const onCopy = matchupView(copyArmy, setup);
  assert.equal(onCopy.A.resolved, null);
  assert.equal(onCopy.complete, false);
  assert.equal(onCopy.ledger, null);
  // The setup keeps its ids: the Latest still has the unit.
  const onLatest = matchupView(army, setup);
  assert.equal(onLatest.A.resolved?.unit.id, REGULARS.unitId);
  assert.ok(onLatest.complete);
});

test('a weapon the other version\'s loadout lacks picks no weapon, never another: the side doesn\'t roll', () => {
  const key = /** @type {string} */ (matchupView(army, {A: FUSILIER, B: ALGUACIL, rangeCm: 40}).A.sel.weaponKey);
  const weaponId = Number(key.split(':')[0]);
  // The Fusiliers' loadouts without that weapon, as another release might have them.
  const without = {...army, units: army.units.map((u) => (u.id !== FUSILIER.unitId ? u : {
    ...u,
    byFaction: Object.fromEntries(Object.entries(u.byFaction).map(([f, entry]) => [f, {
      ...entry,
      groups: entry.groups.map((g) => ({...g, options: g.options.map((o) => ({...o, weapons: o.weapons.filter((w) => w.id !== weaponId)}))})),
    }])),
  }))};
  const v = matchupView(without, {A: {...FUSILIER, weaponKey: key}, B: ALGUACIL, rangeCm: 40});
  assert.ok(v.A.resolved?.unit, 'the trooper is there');
  assert.equal(v.A.resolved?.weapon ?? null, null);
  assert.equal(v.complete, false);
  assert.equal(v.params, null);
});

// The matchup's params (their paramsKey, null for none) on an army.
/** @param {import('../types.js').Army | null} on @param {Parameters<typeof matchupView>[1]} setup */
const paramsOn = (on, setup) => {
  const p = matchupView(on, setup).params;
  return p ? paramsKey(p) : null;
};
/** useEngine's request ids for a run of paramsKeys (engine/latestRequest.js) @param {(string | null)[]} keys */
const requestIds = (keys) => keys.reduce((/** @type {number[]} */ ids, key) => [...ids, nextRequest(ids.at(-1) ?? 0, key).id], []);

// useEngine counts only the reply to its newest request, and asks again
// whenever the params change; null params cancel the one in flight. While
// a version loads, no army shows (data/lazyState.js versionShown): the
// matchup then has no params. A version already in memory shows at once:
// its own params straight after the old ones.
test('switching version mid-roll drops the old version\'s reply on its way, whether the new one loads first or is in memory; its own stats then make its own params', () => {
  const setup = {A: FUSILIER, B: ALGUACIL, rangeCm: 40};
  assert.equal(matchupView(army, setup).A.resolved?.profile?.bs, 12);
  assert.equal(matchupView(copyArmy, setup).A.resolved?.profile?.bs, 15); // 12 + TEST_COPY.bs
  const [onLatest, loading, onCopy] = [paramsOn(army, setup), paramsOn(null, setup), paramsOn(copyArmy, setup)];
  assert.equal(loading, null);
  assert.ok(onLatest && onCopy && onCopy !== onLatest);
  for (const keys of [[onLatest, loading, onCopy], [onLatest, onCopy]]) {
    const ids = requestIds(keys);
    const newest = /** @type {number} */ (ids.at(-1));
    assert.equal(replyCounts(newest, ids[0]), false, 'the Latest\'s reply, arriving after the switch');
    assert.equal(replyCounts(newest, newest), true, 'the test copy\'s');
  }
});

// An army without Tohaa (801), the vanilla faction, its sectorials and the
// units only they field: an older release that hadn't it, say.
const TOHAA = 801;
const tohaaGone = new Set(Object.values(army.factions).filter((f) => f.parent === TOHAA).map((f) => f.id));
const withoutTohaa = {
  ...army,
  factions: Object.fromEntries(Object.entries(army.factions).filter(([id]) => !tohaaGone.has(Number(id)))),
  units: army.units.flatMap((u) => {
    const inFactions = u.inFactions.filter((id) => !tohaaGone.has(id));
    return inFactions.length ? [{...u, inFactions, byFaction: Object.fromEntries(Object.entries(u.byFaction).filter(([id]) => !tohaaGone.has(Number(id))))}] : [];
  }),
};

test('a scope or a starting faction the loaded version lacks is All factions, which the picker lists, as its name says', () => {
  const searcher = createSearch(searchIndex(withoutTohaa, 'en'));
  const startOnTohaa = {...initialState(), prefs: {startFaction: {A: TOHAA, B: null}}};
  const scoped = {...initialState(), scopes: {A: TOHAA}};
  for (const state of [startOnTohaa, scoped]) {
    const asked = scopeFor(withoutTohaa, state, 'A');
    assert.equal(asked, TOHAA);
    assert.equal(searcher.scopeOf(asked), null);
    // What both pickers show (ui/picker/useRecentIds.js).
    assert.equal(shownScope(searcher, asked), null);
  }
  assert.equal(shownScope(searcher, 101), 101);
  // No index yet: the scope as asked.
  assert.equal(shownScope(null, TOHAA), TOHAA);
  // On that scope the picker would list nothing; on All, every unit.
  assert.equal(searcher.browse({factionId: TOHAA}).units.length, 0);
  assert.ok(searcher.browse({factionId: searcher.scopeOf(TOHAA)}).units.length > 0);
  // A faction it has, and All, are kept.
  assert.equal(searcher.scopeOf(101), 101);
  assert.equal(searcher.scopeOf(null), null);
  assert.equal(createSearch(searchIndex(army, 'en')).scopeOf(TOHAA), TOHAA);
});
