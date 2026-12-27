// The army data version the Matchup side runs on (state/armyVersion.js):
// which one loads, how it is named, the Settings choice, the Matchup
// screen's line and About's; a share link's version, in its address and
// for the visit it opens; a saved roll's version, and its row's line; and
// a setup on another version, which may lack a unit, a weapon or a faction
// the setup names.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LATEST, USE_CHOSEN, armyAbout, armyNotice, armySetting, armyVersion, chooseArmy, rollArmyNote, versionDateName, versionName, warmsLatest} from './armyVersion.js';
import {scopeFor} from './actions.js';
import {matchupView} from './matchupView.js';
import {MODES} from './modes.js';
import {reduce} from './reduce.js';
import {currentSetup, rollToSave, setupKey} from './rolls.js';
import {EMPTY_SIDE, initialState} from './schema.js';
import {STORAGE_KEY, loadPersisted, savePersisted} from './storage.js';
import {bootState} from './store.js';
import {ARMY_PARAM, stateFromUrl, urlFromState} from './url.js';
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
/** @param {string | null | undefined} id the Settings choice; no link's version */
const choosing = (id) => ({prefs: id === undefined ? {} : {army: id}, linkArmy: undefined});
const tEs = translator(es, 'es');

test('the Latest loads by default and when chosen; a listed version when chosen; an id the build no longer lists loads the Latest, as gone', () => {
  assert.deepEqual(armyVersion(choosing(undefined), VERSIONS), {version: latest, gone: false, link: false});
  assert.deepEqual(armyVersion(choosing(null), VERSIONS), {version: latest, gone: false, link: false});
  assert.deepEqual(armyVersion(choosing(older.id), VERSIONS), {version: older, gone: false, link: false});
  assert.deepEqual(armyVersion(choosing(copy.id), VERSIONS), {version: copy, gone: false, link: false});
  assert.deepEqual(armyVersion(choosing(GONE), VERSIONS), {version: latest, gone: true, link: false});
  // An older version that a rollback made the newest: it loads, as the Latest.
  assert.deepEqual(armyVersion(choosing(latest.id), VERSIONS), {version: latest, gone: false, link: false});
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
    assert.equal(armyVersion({prefs, linkArmy: undefined}, VERSIONS).version, latest);
  }
});

test('Settings\' choice: the Latest is no pref, a version its id', () => {
  assert.equal(reduce(initialState(), chooseArmy(LATEST)).prefs.army, null);
  assert.equal(reduce(initialState(), chooseArmy(older.id)).prefs.army, older.id);
});

// `yarn typecheck` fails if setPref can set it: only chooseArmy, which
// drops a link's version too (types.js Action).
test('setPref can\'t set the army data version, only chooseArmy can', () => {
  // @ts-expect-error: the army pref is chooseArmy's
  /** @type {import('../types.js').Action} */ const bad = {type: 'setPref', key: 'army', value: older.id};
  assert.equal(bad.type, 'setPref');
  assert.deepEqual(chooseArmy(older.id), {type: 'chooseArmy', id: older.id});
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

// What Settings says under the choice, when it is what loads.
const HINT = 'Matchup runs on this version. Latest follows each Corvus Belli release; an older one stays as it was, for an event that still uses it.';

test('Settings hides the choice with one version; else the Latest, named by the newest, then each older one, then the test copy, with the one that loads picked', () => {
  assert.equal(armySetting(choosing(undefined), ONE), null);
  assert.equal(armySetting(choosing(older.id), ONE), null, 'one version: nothing to choose, whatever was chosen before');
  const choices = [
    {value: LATEST, name: 'Latest (17 Dec 2026 · 7.26351.308)'},
    {value: older.id, name: '2 Dec 2026 · 7.26336.300'},
    {value: copy.id, name: 'Test copy (preview only)'},
  ];
  assert.deepEqual(armySetting(choosing(undefined), VERSIONS), {choices, value: LATEST, note: HINT, back: null});
  assert.deepEqual(armySetting(choosing(older.id), VERSIONS), {choices, value: older.id, note: HINT, back: null});
  assert.deepEqual(armySetting(choosing(copy.id), VERSIONS), {choices, value: copy.id, note: HINT, back: null});
  assert.deepEqual(armySetting(choosing(GONE), VERSIONS), {choices, value: LATEST, note: 'The version you chose is no longer offered: Matchup runs on the latest.', back: null});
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
    note: HINT,
    back: null,
  });
  const unpinned = reduce({...initialState(), prefs: {army: latest.id}}, chooseArmy(LATEST));
  assert.equal(unpinned.prefs.army, null);
  assert.equal(armySetting(unpinned, VERSIONS)?.value, LATEST);
  assert.equal(armySetting(unpinned, VERSIONS)?.choices.length, 3);
  // It is the newest: it loads, and the Matchup screen says nothing.
  assert.equal(armyVersion(pinned, VERSIONS).version, latest);
  assert.equal(armyNotice(pinned, VERSIONS).text, null);
});

// The line's button back to the Latest, which chooses it in Settings.
const TO_LATEST = {label: 'Use latest', action: chooseArmy(LATEST)};

test('the Matchup screen\'s line: none on the Latest as chosen; the version and the way back to the Latest otherwise; a failed load names what it couldn\'t load', () => {
  assert.deepEqual(armyNotice(choosing(undefined), VERSIONS), {text: null, what: 'the army data', back: TO_LATEST, leave: false});
  assert.deepEqual(armyNotice(choosing(older.id), VERSIONS),
    {text: 'Army data: 2 Dec 2026 · 7.26336.300, chosen in Settings.', what: 'the army data (2 Dec 2026 · 7.26336.300)', back: TO_LATEST, leave: true});
  assert.deepEqual(armyNotice(choosing(copy.id), VERSIONS),
    {text: 'Army data: Test copy (preview only), chosen in Settings.', what: 'the army data (Test copy (preview only))', back: TO_LATEST, leave: true});
  // A choice the build no longer lists: the Latest loads, and the line says
  // so; a failed load is the Latest's, with nothing older to leave.
  assert.deepEqual(armyNotice(choosing(GONE), VERSIONS),
    {text: 'The army data chosen in Settings is no longer offered: this is the latest.', what: 'the army data', back: TO_LATEST, leave: false});
  assert.deepEqual(armyNotice(choosing(GONE), ONE).text, 'The army data chosen in Settings is no longer offered: this is the latest.');
  assert.deepEqual(armyNotice(choosing(undefined), ONE), {text: null, what: 'the army data', back: TO_LATEST, leave: false});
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

// ---- A share link's version (V3 a, V4 a, Alex, 2026-12-25): army=<id>
// when the version on screen isn't the Latest; opening a link uses its
// version for the visit, over the one chosen in Settings, which stays.

// A Matchup setup with a trooper on each side, and its address without a
// version: what a link made on the Latest is, as before versions.
const fennec = {...EMPTY_SIDE, unitId: 10, factionId: 101, groupId: 1, optionId: 2, weaponKey: 'w1'};
const zhanshi = {...EMPTY_SIDE, unitId: 20, factionId: 201, groupId: 1, optionId: 1};
const SETUP = '?mode=matchup&unitA=10&factionA=101&groupA=1&optionA=2&weaponA=w1&unitB=20&factionB=201&groupB=1&optionB=1&range=40&headline=wpo';
/** @param {import('../types.js').Prefs} prefs */
const withSetup = (prefs) => ({...initialState(), prefs, matchup: {...initialState().matchup, A: fennec, B: zhanshi}});
/** The device of a player who chose `id` in Settings (undefined: never chose). @param {string | null | undefined} id */
const deviceOf = (id) => {
  const store = new Map();
  const storage = {getItem: (/** @type {string} */ k) => store.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); }};
  savePersisted(storage, {...initialState(), prefs: choosing(id).prefs});
  return {storage, store};
};
/** What a player who chose `id` sees on opening `search`. @param {string | null | undefined} id @param {string} search */
const opening = (id, search) => bootState({search, storage: deviceOf(id).storage});
/** @param {string} search */
const armyOf = (search) => new URLSearchParams(search).get(ARMY_PARAM);

test('a link made on an older version carries army=<its id> and opens on it; one made on the Latest carries none, as before', () => {
  for (const version of [older, copy]) {
    const sent = urlFromState(withSetup({army: version.id}), VERSIONS);
    assert.equal(sent, `${SETUP}&army=${version.id}`);
    const read = opening(undefined, sent);
    assert.equal(read.linkArmy, version.id);
    assert.deepEqual(armyVersion(read, VERSIONS), {version, gone: false, link: true});
    assert.deepEqual(read.matchup, withSetup({}).matchup);
  }
  assert.equal(urlFromState(withSetup({}), VERSIONS), SETUP);
  assert.equal(urlFromState(withSetup({army: null}), VERSIONS), SETUP);
  assert.equal(urlFromState(withSetup({}), ONE), SETUP);
  // A version chosen by id that a rollback made the newest: the Latest's numbers.
  assert.equal(urlFromState(withSetup({army: latest.id}), VERSIONS), SETUP);
});

test('a link\'s version beats the one chosen in Settings for the visit, and the choice stays as it was, on the device too', () => {
  const {storage, store} = deviceOf(copy.id);
  const read = bootState({search: `${SETUP}&army=${older.id}`, storage});
  assert.equal(armyVersion(read, VERSIONS).version, older);
  assert.equal(read.prefs.army, copy.id);
  savePersisted(storage, read);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).prefs.army, copy.id);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).linkArmy, undefined, 'the link\'s version is never kept');
  // The next visit, without the link, is on the choice.
  assert.equal(armyVersion(bootState({storage}), VERSIONS).version, copy);
  assert.deepEqual(armyNotice(read, VERSIONS), {
    text: 'Army data: 2 Dec 2026 · 7.26336.300, from the link.',
    what: 'the army data (2 Dec 2026 · 7.26336.300)',
    back: {label: 'Use Test copy (preview only)', action: USE_CHOSEN},
    leave: true,
  });
  // A player on the Latest: the way back is to it, and the choice stays none.
  const onLatest = opening(undefined, `${SETUP}&army=${older.id}`);
  assert.deepEqual(armyNotice(onLatest, VERSIONS).back, {label: 'Use latest', action: USE_CHOSEN});
  assert.equal(armyNotice(onLatest, VERSIONS, tEs).text, 'Datos de Army: 2 dic 2026 · 7.26336.300, del enlace.');
  assert.equal(armyNotice(onLatest, VERSIONS, undefined, true).text, 'Loading the army data (2 Dec 2026 · 7.26336.300)…');
  assert.deepEqual(armyAbout(onLatest, VERSIONS), {name: '2 Dec 2026 · 7.26336.300', latest: '17 Dec 2026 · 7.26351.308'});
  // Settings shows the choice, not the link's, and says the link's is on screen.
  assert.equal(armySetting(onLatest, VERSIONS)?.value, LATEST);
  assert.equal(armySetting(read, VERSIONS)?.value, copy.id);
  assert.equal(armySetting(read, VERSIONS)?.note, 'This visit runs on 2 Dec 2026 · 7.26336.300, from a link. Choosing another version here replaces it.');
});

// M2 in the plan: a link from a sender on the Latest has no army=.
test('a player who chose an older version opens a link without army= on the Latest, for the visit; their choice stays', () => {
  const read = opening(older.id, SETUP);
  assert.equal(read.linkArmy, null);
  assert.deepEqual(armyVersion(read, VERSIONS), {version: latest, gone: false, link: true});
  assert.equal(read.prefs.army, older.id);
  assert.deepEqual(armyNotice(read, VERSIONS), {
    text: 'Army data: Latest (17 Dec 2026 · 7.26351.308), from the link.',
    what: 'the army data',
    back: {label: 'Use 2 Dec 2026 · 7.26336.300', action: USE_CHOSEN},
    leave: true,
  });
  assert.equal(armyNotice(read, VERSIONS, tEs).back.label, 'Usar 2 dic 2026 · 7.26336.300');
  assert.equal(armySetting(read, VERSIONS)?.note, 'This visit runs on Latest (17 Dec 2026 · 7.26351.308), from a link. Choosing another version here replaces it.');
  assert.equal(armySetting(read, VERSIONS)?.value, older.id);
  // Its address stays the sender's: no army=.
  assert.equal(urlFromState(read, VERSIONS), SETUP);
  // The way back: the choice loads, and the address now carries it.
  const back = reduce(read, USE_CHOSEN);
  assert.equal(armyVersion(back, VERSIONS).version, older);
  assert.equal(back.prefs.army, older.id);
  assert.equal(armyNotice(back, VERSIONS).text, 'Army data: 2 Dec 2026 · 7.26336.300, chosen in Settings.');
  assert.equal(armyOf(urlFromState(back, VERSIONS)), older.id);
  // An address without troopers isn't a link: the choice loads.
  for (const search of ['', '?mode=matchup']) {
    const app = opening(older.id, search);
    assert.equal(app.linkArmy, undefined, search);
    assert.equal(armyVersion(app, VERSIONS).version, older, search);
  }
});

test('a player\'s own address carries the version they chose, troopers or not, so a reload keeps it, with the same line', () => {
  for (const version of [older, copy]) {
    for (const state of [withSetup({army: version.id}), {...initialState(), prefs: {army: version.id}}]) {
      const reloaded = opening(version.id, urlFromState(state, VERSIONS));
      assert.deepEqual(armyVersion(reloaded, VERSIONS), {version, gone: false, link: false});
      assert.deepEqual(armyNotice(reloaded, VERSIONS), armyNotice(state, VERSIONS));
      assert.deepEqual(armySetting(reloaded, VERSIONS), armySetting(state, VERSIONS));
    }
  }
  assert.equal(urlFromState({...initialState(), prefs: {army: older.id}}, VERSIONS), `?mode=matchup&army=${older.id}`);
  // Chosen and no longer listed, or chosen by id and now the newest: the
  // Latest shows, its address carries none, and a reload says the same.
  for (const id of [GONE, latest.id]) {
    const state = withSetup({army: id});
    assert.equal(urlFromState(state, VERSIONS), SETUP);
    const reloaded = opening(id, SETUP);
    assert.deepEqual(armyVersion(reloaded, VERSIONS), armyVersion(state, VERSIONS), id);
    assert.deepEqual(armyNotice(reloaded, VERSIONS), armyNotice(state, VERSIONS), id);
  }
  // A link's version: a reload keeps it too, troopers or not.
  const linked = opening(undefined, `${SETUP}&army=${older.id}`);
  const cleared = reduce(linked, {type: 'clearSides'});
  assert.equal(urlFromState(cleared, VERSIONS), `?mode=matchup&army=${older.id}`);
  assert.equal(armyVersion(opening(undefined, urlFromState(cleared, VERSIONS)), VERSIONS).version, older);
});

test('picking another version in Settings drops the link\'s (a select offers no pick of the option it shows); so does the way back, which leaves the choice as it was', () => {
  const read = opening(copy.id, `${SETUP}&army=${older.id}`);
  // The select shows the test copy: the Latest and the older one are the picks it can fire.
  for (const value of [LATEST, older.id]) {
    const picked = reduce(read, chooseArmy(value));
    assert.equal(picked.linkArmy, undefined, value);
    assert.equal(picked.prefs.army, value === LATEST ? null : value);
    assert.equal(armyVersion(picked, VERSIONS).link, false);
  }
  const back = reduce(read, USE_CHOSEN);
  assert.equal(back.linkArmy, undefined);
  assert.equal(back.prefs, read.prefs);
  assert.equal(armyVersion(back, VERSIONS).version, copy);
  // Switching to Classic and back keeps the visit's version.
  assert.equal(reduce(reduce(read, {type: 'setMode', mode: MODES.basic}), {type: 'setMode', mode: MODES.matchup}).linkArmy, older.id);
});

// A select fires no change for the option it shows: a player pinned to the
// test copy, on a link's Latest, couldn't pick the test copy again there,
// nor a player on the Latest pick it back from a link's older version.
// Settings offers the Matchup line's own way back instead.
test('with a link\'s version on screen, Settings offers the Matchup line\'s way back, which loads the player\'s own choice; never otherwise', () => {
  const pinnedOnLatest = opening(copy.id, SETUP);
  const onOlder = opening(undefined, `${SETUP}&army=${older.id}`);
  const onGone = opening(copy.id, `${SETUP}&army=${GONE}`);
  for (const state of [pinnedOnLatest, onOlder, onGone]) {
    const setting = armySetting(state, VERSIONS);
    assert.deepEqual(setting?.back, armyNotice(state, VERSIONS).back);
    assert.deepEqual(armySetting(state, VERSIONS, tEs)?.back, armyNotice(state, VERSIONS, tEs).back);
  }
  assert.deepEqual(armySetting(pinnedOnLatest, VERSIONS)?.back, {label: 'Use Test copy (preview only)', action: USE_CHOSEN});
  assert.equal(armySetting(pinnedOnLatest, VERSIONS)?.value, copy.id, 'the option it shows is the one the way back loads');
  assert.equal(armyVersion(reduce(pinnedOnLatest, /** @type {import('../types.js').Action} */ (armySetting(pinnedOnLatest, VERSIONS)?.back?.action)), VERSIONS).version, copy);
  assert.deepEqual(armySetting(onOlder, VERSIONS)?.back, {label: 'Use latest', action: USE_CHOSEN});
  assert.equal(armySetting(onOlder, VERSIONS)?.value, LATEST);
  assert.equal(armyVersion(reduce(onOlder, /** @type {import('../types.js').Action} */ (armySetting(onOlder, VERSIONS)?.back?.action)), VERSIONS).version, latest);
  // No link's version on screen: nothing to go back to; the note as before.
  for (const state of [choosing(undefined), choosing(copy.id), choosing(GONE), opening(copy.id, `${SETUP}&army=${copy.id}`)]) {
    assert.equal(armySetting(state, VERSIONS)?.back, null);
  }
  assert.equal(armySetting(onOlder, VERSIONS)?.note, 'This visit runs on 2 Dec 2026 · 7.26336.300, from a link. Choosing another version here replaces it.');
  assert.equal(armySetting(onOlder, VERSIONS, tEs)?.note, 'En esta visita, Enfrentada usa 2 dic 2026 · 7.26336.300, de un enlace. Elegir otra versión aquí la sustituye.');
});

// No test renders a component (there is no DOM here): the Settings row is
// read as text, so that leaving the button out fails.
test('Settings\' version row renders that way back, its label and its action', () => {
  const source = readFileSync(new URL('../ui/SettingsPage.jsx', import.meta.url), 'utf8');
  const row = source.slice(source.indexOf('export function ArmyVersionSetting'), source.indexOf('\n}\n', source.indexOf('export function ArmyVersionSetting')));
  assert.match(row, /const \{back\} = setting;/);
  assert.match(row, /<button type="button" className="link-btn" onClick=\{\(\) => \{ dispatch\(back\.action\);/, 'the button dispatches the way back');
  assert.match(row, />\{back\.label\}<\/button>/, 'the button says where it goes');
});

// A first visit by a link on an older version never fetched the Latest's
// names and trooper list: "Use latest" offline would fail with no way back
// (ui/useWarmLatest.js loads them behind it).
test('the Latest\'s files load behind a link\'s older version when the way back is the Latest; not when it is on screen or the way back is another', () => {
  assert.equal(warmsLatest(opening(undefined, `${SETUP}&army=${older.id}`), VERSIONS), true);
  assert.equal(warmsLatest(opening(undefined, `${SETUP}&army=${copy.id}`), VERSIONS), true);
  assert.equal(warmsLatest(opening(GONE, `${SETUP}&army=${older.id}`), VERSIONS), true, 'a choice no longer listed: the way back is the Latest');
  assert.equal(warmsLatest(opening(copy.id, `${SETUP}&army=${older.id}`), VERSIONS), false, 'the way back is the test copy');
  for (const state of [opening(undefined, SETUP), opening(copy.id, SETUP), opening(undefined, `${SETUP}&army=${GONE}`), choosing(older.id), choosing(undefined)]) {
    assert.equal(warmsLatest(state, VERSIONS), false);
  }
});

test('a link\'s id the build doesn\'t list opens the Latest, with the line; its address then carries none', () => {
  const read = opening(undefined, `${SETUP}&army=${GONE}`);
  assert.deepEqual(armyVersion(read, VERSIONS), {version: latest, gone: true, link: true});
  assert.deepEqual(armyNotice(read, VERSIONS), {
    text: 'The link\'s army data is no longer offered: this is the latest.',
    what: 'the army data',
    back: {label: 'Use latest', action: USE_CHOSEN},
    leave: false,
  });
  assert.equal(armyNotice(read, VERSIONS, tEs).text, 'La versión de los datos de Army del enlace ya no está disponible: esta es la última.');
  assert.equal(urlFromState(read, VERSIONS), SETUP);
  // With one version, as production has today, the same.
  assert.equal(armyNotice(read, ONE).text, 'The link\'s army data is no longer offered: this is the latest.');
  // For a player who chose an older version: the Latest too, and the way back to theirs.
  const pinned = opening(older.id, `${SETUP}&army=${GONE}`);
  assert.equal(armyVersion(pinned, VERSIONS).version, latest);
  assert.deepEqual(armyNotice(pinned, VERSIONS).back, {label: 'Use 2 Dec 2026 · 7.26336.300', action: USE_CHOSEN});
  assert.equal(armyNotice(pinned, VERSIONS).leave, true);
  // An army= too long to be an id reads as none, as a pref does: the Latest, no line.
  const junk = opening(undefined, `${SETUP}&army=${'x'.repeat(33)}`);
  assert.equal(junk.linkArmy, null);
  assert.equal(armyNotice(junk, VERSIONS).text, null);
  // A link on the version chosen in Settings, or on the Latest for a player on it, changes nothing.
  assert.deepEqual(armyVersion(opening(older.id, `${SETUP}&army=${older.id}`), VERSIONS), {version: older, gone: false, link: false});
  assert.deepEqual(armyVersion(opening(undefined, SETUP), VERSIONS), {version: latest, gone: false, link: false});
});

test('Classic ignores a link\'s version: its links carry none, and one in a Classic address loads nothing', () => {
  assert.equal(stateFromUrl(`?mode=basic&burstA=4&army=${older.id}`).linkArmy, undefined);
  assert.equal(stateFromUrl(`?burstA=4&army=${older.id}`).linkArmy, undefined);
  assert.equal(opening(copy.id, `?mode=basic&burstA=4&army=${older.id}`).linkArmy, undefined);
  for (const state of [{...initialState(), mode: MODES.basic, prefs: {army: older.id}}, {...initialState(), mode: MODES.basic, linkArmy: older.id}]) {
    assert.equal(armyOf(urlFromState(state, VERSIONS)), null);
  }
});

// ---- A saved roll's version (V5 a): recorded when it is saved, named on
// its row when it isn't the one on screen, never loaded with the roll.

/** A summary as the row shows it (rolls.js matchupRollSummary). */
const SUMMARY = {a: 'Fennec · HMG', r: 'Zhanshi · Combi', ad: 'B4', rd: 'B1', setup: '8-16"', ap: '60%', rp: '30%'};
/** The roll the Save button makes of `state` (ui/useSaveRoll.js). @param {import('../types.js').AppState} state @param {readonly [ArmyVersion, ...ArmyVersion[]]} [versions] */
const saving = (state, versions = VERSIONS) => rollToSave(state, SUMMARY, versions, 1);
/** The record of `v`. @param {ArmyVersion} v */
const recordOf = ({id, date, time}) => ({id, date, time});
/** A device's storage, empty. */
const emptyDevice = () => {
  const store = new Map();
  return {store, storage: {getItem: (/** @type {string} */ k) => store.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => { store.set(k, v); }}};
};

test('a Matchup roll records the version on screen by id, date and time: the Latest\'s id too, a chosen one, a link\'s; a Classic roll none', () => {
  assert.deepEqual(saving(withSetup({})).army, {id: latest.id, date: '2026-12-17', time: '15:56'});
  assert.deepEqual(saving(withSetup({army: older.id})).army, recordOf(older));
  assert.deepEqual(saving(withSetup({army: copy.id})).army, recordOf(copy));
  // A link's version, over the one chosen; a link without army= is the Latest's.
  assert.deepEqual(saving(opening(copy.id, `${SETUP}&army=${older.id}`)).army, recordOf(older));
  assert.deepEqual(saving(opening(older.id, SETUP)).army, recordOf(latest));
  // A choice the build no longer lists: the Latest is on screen.
  assert.deepEqual(saving(withSetup({army: GONE})).army, recordOf(latest));
  // One version: its id, so a later build that adds one can tell.
  assert.deepEqual(saving(withSetup({}), ONE).army, recordOf(latest));
  const classic = saving({...withSetup({army: older.id}), mode: MODES.basic});
  assert.equal(classic.army, undefined);
  assert.equal('army' in classic, false, 'no key for a Classic roll');
});

test('a roll keeps its version through the device: saved, read back, saved again; one saved before rolls recorded it reads as before', () => {
  const {store, storage} = emptyDevice();
  const roll = saving(withSetup({army: older.id}));
  const old = {id: 'old', mode: MODES.matchup, savedAt: 1, setup: {A: fennec, B: zhanshi, rangeCm: 40}, summary: SUMMARY};
  const classic = saving({...withSetup({}), mode: MODES.basic});
  savePersisted(storage, {...initialState(), lists: {...initialState().lists, saved: [roll, old, classic]}});
  const back = loadPersisted(storage).lists.saved;
  assert.deepEqual(back, [roll, old, classic]);
  assert.equal('army' in back[1], false);
  // Saved again as read: the same text.
  const text = store.get(STORAGE_KEY);
  savePersisted(storage, {...initialState(), lists: {...initialState().lists, saved: back}});
  assert.equal(store.get(STORAGE_KEY), text);
});

test('a version that can\'t be read reads as none, and the roll and the others are kept', () => {
  const {store, storage} = emptyDevice();
  const roll = saving(withSetup({army: older.id}));
  const {army: _, ...rest} = roll;
  const bad = [null, 'x', 42, {}, {id: older.id}, {...recordOf(older), date: '2 Dec 2026'}, {...recordOf(older), time: '9am'}, {...recordOf(older), id: 'x'.repeat(33)}, {...recordOf(older), id: 7}];
  store.set(STORAGE_KEY, JSON.stringify({v: 1, lists: {saved: [...bad.map((army, i) => ({...rest, id: `r${i}`, army})), roll]}}));
  const back = loadPersisted(storage).lists.saved;
  assert.deepEqual(back.map((r) => r.id), [...bad.map((_, i) => `r${i}`), roll.id]);
  for (const [i, r] of back.slice(0, -1).entries()) {
    assert.equal(r.army, undefined, JSON.stringify(bad[i]));
    assert.deepEqual({...r, army: undefined}, {...rest, id: `r${i}`, army: undefined});
    assert.equal(rollArmyNote(r.army, latest, VERSIONS), null);
  }
  assert.deepEqual(back.at(-1), roll);
});

test('the row names the roll\'s version by its date when it isn\'t the one on screen; nothing when it is, for a Classic roll or one saved before', () => {
  assert.equal(rollArmyNote(recordOf(older), latest, VERSIONS), 'Army data: 2 Dec 2026');
  assert.equal(rollArmyNote(recordOf(older), latest, VERSIONS, tEs), 'Datos de Army: 2 dic 2026');
  assert.equal(rollArmyNote(recordOf(latest), older, VERSIONS), 'Army data: 17 Dec 2026');
  for (const v of [latest, older, copy]) assert.equal(rollArmyNote(recordOf(v), v, VERSIONS), null, v.id);
  assert.equal(rollArmyNote(undefined, older, VERSIONS), null);
  assert.equal(rollArmyNote(saving({...withSetup({}), mode: MODES.basic}).army, older, VERSIONS), null);
});

test('a roll saved on the Latest shows its date once a release makes it an older version, and none while it is the Latest', () => {
  const roll = saving(withSetup({}));
  assert.equal(rollArmyNote(roll.army, armyVersion(withSetup({}), VERSIONS).version, VERSIONS), null);
  // The next build: a newer Latest; the roll's is listed as older.
  const newer = {id: '20270110T080000Z', date: '2027-01-10', time: '08:00', version: '7.27010.320'};
  const later = /** @type {[ArmyVersion, ...ArmyVersion[]]} */ ([newer, {...latest, files: FILES}, older]);
  assert.equal(rollArmyNote(roll.army, armyVersion(withSetup({}), later).version, later), 'Army data: 17 Dec 2026');
  // The player who picks that version in Settings sees none again.
  assert.equal(rollArmyNote(roll.army, armyVersion(withSetup({army: latest.id}), later).version, later), null);
});

test('a version this build no longer lists is named by the date the roll recorded, never by its id', () => {
  const gone = {id: GONE, date: '2026-11-01', time: '09:00'};
  assert.equal(rollArmyNote(gone, latest, VERSIONS), 'Army data: 1 Nov 2026');
  assert.equal(rollArmyNote(gone, latest, VERSIONS, tEs), 'Datos de Army: 1 nov 2026');
  assert.equal(rollArmyNote(gone, latest, ONE), 'Army data: 1 Nov 2026');
  // A version that isn't a snapshot (a dev server's fixture), unlisted too.
  assert.equal(rollArmyNote({id: 'fixture', date: '2026-12-10', time: '12:00'}, latest, VERSIONS), 'Army data: 10 Dec 2026');
});

test('a version that shares its date with another the build lists adds its time (UTC), on screen or not; the test copy goes by its name and makes no twin', () => {
  // Saved on the morning of the Latest's day, on a version no longer listed.
  const morning = {id: '20261217T090000Z', date: '2026-12-17', time: '09:00'};
  assert.equal(rollArmyNote(morning, latest, VERSIONS), 'Army data: 17 Dec 2026, 09:00 UTC');
  assert.equal(rollArmyNote(morning, latest, VERSIONS, tEs), 'Datos de Army: 17 dic 2026, 09:00 UTC');
  assert.equal(rollArmyNote(morning, older, VERSIONS), 'Army data: 17 Dec 2026, 09:00 UTC');
  // Two listed versions of one day, neither on screen, read apart.
  const evening = {...older, id: '20261202T180000Z', time: '18:00'};
  const twins = /** @type {[ArmyVersion, ...ArmyVersion[]]} */ ([latest, evening, older]);
  assert.equal(rollArmyNote(recordOf(older), latest, twins), 'Army data: 2 Dec 2026, 09:00 UTC');
  assert.equal(rollArmyNote(recordOf(evening), latest, twins), 'Army data: 2 Dec 2026, 18:00 UTC');
  assert.equal(rollArmyNote(recordOf(evening), older, twins), 'Army data: 2 Dec 2026, 18:00 UTC');
  // Alone on its day, the date alone.
  assert.equal(rollArmyNote(recordOf(older), latest, VERSIONS), 'Army data: 2 Dec 2026');
  assert.equal(rollArmyNote(morning, older, /** @type {[ArmyVersion]} */ ([older])), 'Army data: 17 Dec 2026');
  // The test copy by its name; on screen, it makes no twin of the Latest's day.
  assert.equal(rollArmyNote(recordOf(copy), latest, VERSIONS), 'Army data: Test copy (preview only)');
  assert.equal(rollArmyNote(recordOf(copy), older, VERSIONS, tEs), 'Datos de Army: Copia de prueba (solo en vista previa)');
  assert.equal(rollArmyNote(recordOf(latest), copy, VERSIONS), 'Army data: 17 Dec 2026');
});

// A link's card on an older version (worker/linkCards.js) names it so too,
// from the build's list.
test('a listed version by its date alone, as a roll\'s row and a link\'s card name it: the time when another has its date; the test copy by its name', () => {
  assert.equal(versionDateName(older, VERSIONS), '2 Dec 2026');
  assert.equal(versionDateName(latest, VERSIONS), '17 Dec 2026');
  assert.equal(versionDateName(older, VERSIONS, tEs), '2 dic 2026');
  assert.equal(versionDateName(copy, VERSIONS), 'Test copy (preview only)');
  const evening = {...older, id: '20261202T180000Z', time: '18:00'};
  const twins = [latest, evening, older];
  assert.deepEqual([versionDateName(older, twins), versionDateName(evening, twins)], ['2 Dec 2026, 09:00 UTC', '2 Dec 2026, 18:00 UTC']);
});

test('loading a roll keeps the version on screen, never the roll\'s: the choice and a link\'s version stay', () => {
  const roll = saving(withSetup({army: older.id}));
  for (const state of [withSetup({}), withSetup({army: copy.id}), opening(copy.id, `${SETUP}&army=${older.id}`), opening(undefined, `${SETUP}&army=${copy.id}`)]) {
    const before = {...state, lists: {...state.lists, saved: [roll]}};
    const loaded = reduce({...before, matchup: initialState().matchup}, {type: 'loadRoll', id: roll.id});
    assert.deepEqual(loaded.matchup, roll.setup);
    assert.deepEqual(loaded.prefs, before.prefs);
    assert.equal(loaded.linkArmy, before.linkArmy);
    assert.equal(armyVersion(loaded, VERSIONS).version, armyVersion(before, VERSIONS).version);
    assert.deepEqual(loaded.lists.saved, [roll], 'the roll keeps its version');
  }
});

// The Save button (ui/useSaveRoll.js): on a setup already saved, a tap
// removes that roll; on one that isn't, it saves rollToSave's.
test('a roll loaded on another version shows as saved; a tap removes it, and the next saves it with the version on screen', () => {
  const first = saving(withSetup({army: older.id}));
  let state = reduce({...withSetup({}), matchup: initialState().matchup, lists: {...initialState().lists, saved: [first]}}, {type: 'loadRoll', id: first.id});
  assert.equal(setupKey(state.mode, currentSetup(state)), setupKey(first.mode, first.setup), 'the same roll: shown as saved');
  state = reduce(state, {type: 'deleteRoll', id: first.id});
  assert.deepEqual(state.lists.saved, []);
  state = reduce(state, {type: 'saveRoll', roll: rollToSave(state, SUMMARY, VERSIONS)});
  assert.equal(state.lists.saved.length, 1);
  assert.deepEqual(state.lists.saved[0].army, recordOf(latest));
  assert.equal(rollArmyNote(state.lists.saved[0].army, armyVersion(state, VERSIONS).version, VERSIONS), null);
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
