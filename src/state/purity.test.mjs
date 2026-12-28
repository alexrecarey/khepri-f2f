// Run with: yarn test:js
// The state document and the army data are never written to: every reducer
// action, the army-reading action creators, the matchup derivation, the
// weapon names, the army data version's choice and names (a link's, the
// address's and a saved roll's too), the army invariants, the army data
// pipeline (and on a snapshot) and the search indexes run on deep-frozen
// inputs, where a write throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deepFreeze} from '../lib/deepFreeze.js';
import {openPicker, pickTrooper, pickerSide, setUpgrade} from './actions.js';
import {matchupView} from './matchupView.js';
import {armyAbout, armyNotice, armySetting, armyVersion, rollArmy, rollArmyNote, versionDateName, versionName, warmsLatest} from './armyVersion.js';
import {failed, loaded as loadedKey, needsLoad, retried, versionShown, wanting} from '../data/lazyState.js';
import {pinnedFiles} from '../data/keepPinned.js';
import {versionLoaders} from '../data/versionLoaders.js';
import {reduce} from './reduce.js';
import {rollToSave} from './rolls.js';
import {urlFromState} from './url.js';
import {EMPTY_SIDE, initialState} from './schema.js';
import {MODES} from './modes.js';
import {DEFAULT_PARAMS} from '../engine/params.js';
import {army as loaded} from '../army/testArmy.mjs';
import {loadoutWeaponName, loadoutWeaponNameMsg, weaponName, weaponNameMsg} from '../army/names.js';
import {tEn} from '../i18n/index.js';
import {armyInvariants} from '../data/invariants.js';
import {armyNames, buildArmy, compactArmy} from '../pipeline/buildArmy.js';
import {buildSnapshot, makeManifest} from '../pipeline/snapshot.js';
import {searchIndex} from '../search/indexes.js';

const army = deepFreeze(loaded);
const fennec = {...EMPTY_SIDE, unitId: 10, factionId: 101, groupId: 1, optionId: 2, weaponKey: 'w1', ftSize: 3};
const zhanshi = {...EMPTY_SIDE, unitId: 20, factionId: 201, groupId: 1, optionId: 1, weaponKey: 'none', inCover: true};
// A summary of the day it was saved: a deliberately partial fixture. Saved
// on an older army data version.
const roll = /** @type {import('../types.js').SavedRoll} */ ({id: 'r1', mode: MODES.matchup, savedAt: 1, setup: {A: fennec, B: zhanshi, rangeCm: 40}, summary: /** @type {import('../types.js').RollSummary} */ ({a: 'A', r: 'B'}),
  army: {id: '20261202T090000Z', date: '2026-12-02', time: '09:00'}});

// A state with every slice filled: picker open two screens deep, a split
// range, saved rolls, recents and scopes, a link's army data version.
const busy = () => deepFreeze(/** @type {import('../types.js').AppState} */ ({
  ...initialState(),
  matchup: {...initialState().matchup, A: fennec, B: zhanshi, rangeCmB: 80},
  ui: {...initialState().ui, overlay: 'picker', picker: {side: 'A', query: 'fus', scope: 101, stack: [{view: 'factions'}, {view: 'unit'}]}},
  scopes: {A: 101},
  prefs: {headline: 'win'},
  lists: {recents: [{unitId: 10, groupId: 1, optionId: 2, armyFactionId: 101, side: 'A'}], recentFactions: [101], saved: [roll]},
  linkArmy: '20261202T090000Z',
}));

// One action of every type reduce() knows.
/** @type {import('../types.js').Action[]} */
const ACTIONS = [
  {type: 'replace', state: {mode: MODES.basic}},
  {type: 'setMode', mode: MODES.basic},
  {type: 'setSide', side: 'B', sel: fennec},
  {type: 'patchSide', side: 'A', patch: {targeted: true}},
  {type: 'setCover', side: 'A', on: true},
  {type: 'setSapper', side: 'B', on: true},
  {type: 'pickWeapon', side: 'A', key: 'cc1', kind: 'cc'},
  {type: 'setRange', side: 'B', rangeCm: 100, open: true},
  {type: 'setRangeSplit', on: false},
  {type: 'setZone', zone: 'smoke', on: true},
  {type: 'setRangeOpen', open: true},
  {type: 'swapSides'},
  {type: 'clearSides'},
  {type: 'setEdit', edit: {side: 'A', chip: 'ftSize'}},
  {type: 'setClassic', key: 'burstA', value: 4},
  {type: 'openInClassic', params: DEFAULT_PARAMS},
  {type: 'setClassicSave', side: 'A', which: 'arm', total: 3},
  {type: 'openOverlay', overlay: 'menu'},
  {type: 'back'},
  {type: 'backTo', depth: 0},
  {type: 'saveRoll', roll: {...roll, id: 'r2'}},
  {type: 'deleteRoll', id: 'r1'},
  {type: 'loadRoll', id: 'r1'},
  {type: 'setSavedTab', tab: 'basic'},
  {type: 'setSwiped', id: 'r1'},
  {type: 'clearRecents'},
  {type: 'clearSaved'},
  {type: 'setPref', key: 'headline', value: 'wpo'},
  {type: 'chooseArmy', id: '20261202T090000Z'},
  {type: 'useChosenArmy'},
  {type: 'toast', text: 'Saved'},
  {type: 'openPicker', side: 'B', scope: null},
  {type: 'pickerQuery', query: 'zh'},
  {type: 'pickerCursor', cursor: {cursor: 2}},
  {type: 'pickerSide', side: 'B', scope: 201},
  {type: 'pickerScope', scope: 201},
  {type: 'pickerPush', view: {view: 'factions'}},
  {type: 'pickTrooper', side: 'A', sel: zhanshi, ftMax: 5, scope: 201, next: true,
    recent: {unitId: 20, groupId: 1, optionId: 1, armyFactionId: 201}},
];

test('every reducer action leaves a frozen state alone', () => {
  for (const action of ACTIONS) {
    assert.doesNotThrow(() => reduce(busy(), action), action.type);
    assert.doesNotThrow(() => reduce(deepFreeze(initialState()), action), action.type);
  }
});

test('the list above covers every action reduce() handles', () => {
  const source = readFileSync(new URL('./reduce.js', import.meta.url), 'utf8');
  const handled = [...source.matchAll(/^\s*case '(\w+)':/gm)].map((m) => m[1]);
  assert.deepEqual(handled.filter((type) => !ACTIONS.some((a) => a.type === type)), []);
});

// The first option of every 15th unit, in the first faction it is in.
const sample = army.units.filter((_, i) => i % 15 === 0).map((u) => {
  const [factionId, {groups}] = Object.entries(u.byFaction)[0];
  const g = groups[0];
  return {...EMPTY_SIDE, unitId: u.id, factionId: Number(factionId), groupId: g.id, profileId: g.profiles[0].id, optionId: g.options[0].id};
});

test('matchupView and the action creators never write to the army or the matchup', () => {
  const state = deepFreeze({...initialState(), matchup: {...initialState().matchup, A: sample[0], B: sample[1]}});
  for (const [i, a] of sample.entries()) {
    const b = sample[(i + 7) % sample.length];
    const base = deepFreeze({A: {...a, inCover: true, ftSize: 3}, B: {...b, sapper: true, suppressiveFire: true}, rangeCm: 40, rangeCmB: 80, smoke: i % 2 === 0, whiteNoise: false});
    // Each of A's weapons, so every kind of roll (shot, CC, Dodge, Reset, program) is derived,
    // against B in Suppressive Fire State where it can be.
    const view = matchupView(army, base);
    for (const g of view.A.groups) {
      for (const w of g.modes ?? [g.w]) {
        matchupView(army, deepFreeze({...base, A: {...base.A, weaponKey: w.key}}));
        // The one weapon name (army/names.js), on a frozen entry.
        weaponName(deepFreeze(w), tEn, {short: true, mode: true});
        weaponNameMsg(deepFreeze(w), {mode: true});
      }
    }
    // A loadout's weapons as the picker and the "not rolled" warning name
    // them (army/names.js), on the frozen army.
    const option = army.units.find((u) => u.id === a.unitId)?.byFaction[a.factionId].groups.find((g) => g.id === a.groupId)?.options.find((o) => o.id === a.optionId);
    for (const ref of option?.weapons ?? []) {
      loadoutWeaponName(ref, army.weapons, tEn);
      loadoutWeaponNameMsg(ref, army.weapons);
    }
    const hit = /** @type {import('../types.js').ProfileHit} */ ({unitId: a.unitId, armyFactionId: a.factionId, factionId: a.factionId, groupId: a.groupId, profileId: a.profileId, optionId: a.optionId});
    pickTrooper(army, 'A', hit, {next: true, state});
    setUpgrade(army, state, 'A', {upgrade: 0});
  }
  // An item the army has no chart for (SymbioBomb) is named by its own ref.
  loadoutWeaponNameMsg(deepFreeze({id: 144, name: 'SymbioBomb'}), army.weapons);
  openPicker(army, state, 'B');
  pickerSide(army, state, 'A');
  assert.ok(sample.length > 40);
});

// Every 15th unit, and the Alguacil and the Fusilier the checks shoot with.
// armyInvariants catches what a check throws: a write is in `failed`.
test('armyInvariants never writes to the army', () => {
  const units = army.units.filter((u, i) => i % 15 === 0 || u.id === 1 || u.id === 296);
  assert.deepEqual(armyInvariants(deepFreeze({...army, units})).failed, []);
});

// The Army API's files (a cut of a real download), never written to.
test('buildArmy never writes to the files it reads', async () => {
  const raw = JSON.parse(readFileSync(new URL('../pipeline/fixtures/raw.json', import.meta.url), 'utf8'));
  const options = {generatedAt: '2026-12-21T00:00:00.000Z', mercs: true};
  const build = (r) => buildArmy(r.en, async (lang) => r[lang], options);
  const names = (r) => armyNames('es', r.en, r.es, compactArmy(r.en, options).army);
  assert.deepEqual(await build(deepFreeze(raw)), await build(raw));
  assert.deepEqual(names(deepFreeze(raw)), names(raw));
});

// The same files as a snapshot holds them (pipeline/snapshot.js): the
// snapshot and its manifest are never written to either.
test('buildSnapshot never writes to the snapshot it builds', async () => {
  const raw = JSON.parse(readFileSync(new URL('../pipeline/fixtures/raw.json', import.meta.url), 'utf8'));
  const get = async (key) => {
    const [, lang, file] = /\/(?:infinity|units)\/([a-z]+)\/(\w+)\.json$/.exec(key) ?? [];
    return JSON.stringify(file === 'metadata' ? raw[lang].metadata : raw[lang].factions[file]);
  };
  const manifest = await makeManifest(get, {fetchedAt: '2026-12-21T00:00:00.000Z', languages: ['en', 'es'], factions: [101, 104, 501]});
  const snapshot = {id: '20261221T000000Z', manifest};
  assert.deepEqual(await buildSnapshot(get, deepFreeze(structuredClone(snapshot))), await buildSnapshot(get, snapshot));
});

// The build makes each language's search index from the army and its names
// file (vite.config.js armyModules), never writing to either.
test('searchIndex never writes to the army or the names', () => {
  const names = JSON.parse(readFileSync(new URL('../army/names.es.json', import.meta.url), 'utf8'));
  assert.deepEqual(searchIndex(army, 'en'), searchIndex(loaded, 'en'));
  assert.deepEqual(searchIndex(army, 'es', deepFreeze(structuredClone(names))), searchIndex(loaded, 'es', names));
});

// The build's list of army data versions (virtual:army-versions) and the
// choice in Settings: read, never written to.
test('the army data version\'s choice, names, Settings, Matchup line, About, address, a saved roll\'s and the files kept offline never write to the state or the list', () => {
  const files = {core: '/army/x/core.json', names: {en: '/army/x/names.en.json'}, search: {en: '/army/x/search.en.json'}};
  /** @type {[import('../types.js').ArmyVersion, ...import('../types.js').ArmyVersion[]]} */
  const list = [
    {id: '20261217T155616Z', date: '2026-12-17', time: '15:56', version: '7.26351.308'},
    {id: '20261202T090000Z', date: '2026-12-02', time: '09:00', version: '7.26336.300', files},
    {id: '20261202T180000Z', date: '2026-12-02', time: '18:00', version: '7.26336.300', files},
    {id: 'test-copy', date: '2026-12-17', time: '15:56', version: '7.26351.308', testCopy: true, files},
  ];
  const versions = deepFreeze(structuredClone(list));
  const ids = [undefined, null, '20261217T155616Z', '20261202T090000Z', 'test-copy', '20261101T090000Z'];
  // Each choice in Settings, with no link's version and with each one.
  for (const army of ids) for (const linkArmy of ids) {
    const state = deepFreeze({...busy(), prefs: {...busy().prefs, army}, linkArmy});
    const fresh = {...busy(), prefs: {...busy().prefs, army}, linkArmy};
    const what = `${army} ${linkArmy}`;
    assert.deepEqual(armyVersion(state, versions), armyVersion(fresh, list), what);
    assert.deepEqual(armySetting(state, versions), armySetting(fresh, list), what);
    assert.deepEqual(armyNotice(state, versions, tEn, true), armyNotice(fresh, list, tEn, true), what);
    assert.deepEqual(armyAbout(state, versions), armyAbout(fresh, list), what);
    assert.deepEqual(pinnedFiles(state, versions, 'es'), pinnedFiles(fresh, list, 'es'), what);
    assert.equal(urlFromState(state, versions), urlFromState(fresh, list), what);
    assert.equal(warmsLatest(state, versions), warmsLatest(fresh, list), what);
    assert.deepEqual(rollArmy(state, versions), rollArmy(fresh, list), what);
    // The roll Save makes (its id is random).
    assert.deepEqual({...rollToSave(state, roll.summary, versions, 1), id: ''}, {...rollToSave(fresh, roll.summary, list, 1), id: ''}, what);
  }
  // Each version on screen, against a roll saved on each, and on one no longer listed.
  const records = [...list.map(({id, date, time}) => ({id, date, time})), {id: '20261101T090000Z', date: '2026-11-01', time: '09:00'}];
  for (const [i, version] of versions.entries()) {
    assert.equal(versionName(version, versions), versionName(list[i], list));
    assert.equal(versionDateName(version, versions), versionDateName(list[i], list));
    for (const army of records) assert.equal(rollArmyNote(deepFreeze(structuredClone(army)), version, versions), rollArmyNote(army, list[i], list), `${army.id} on ${version.id}`);
  }
});

test('the army data\'s load steps (data/lazyState.js) never write to the state they step from', () => {
  const loaders = versionLoaders({id: 'x', date: '2026-12-17', time: '15:56', version: '7.26351.308'}, {en: async () => 'army'});
  const key = loaders.key('en');
  const make = () => failed(loadedKey('y/en', 'other army'), key, new Error('offline'));
  const state = deepFreeze(make());
  assert.deepEqual(wanting(state, 'y/en'), wanting(make(), 'y/en'));
  assert.deepEqual(retried(state), retried(make()));
  assert.deepEqual(failed(state, 'y/en', 'again'), failed(make(), 'y/en', 'again'));
  assert.deepEqual(versionShown(state, key, loaders, true), versionShown(make(), key, loaders, true));
  assert.equal(needsLoad(state, key, true), needsLoad(make(), key, true));
});
