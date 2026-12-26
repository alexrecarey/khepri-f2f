// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '@tanstack/store';
import {DEFAULT_PARAMS} from '../engine/params.js';
import {classicSave} from './classicView.js';
import {reduce, uiDepth} from './reduce.js';
import {EMPTY_SIDE, MAX_RECENTS, MatchupSchema, initialState, recentsFor} from './schema.js';
import {parseOr} from '../lib/parse.js';
import {STORAGE_KEY, loadPersisted, savePersisted} from './storage.js';
import {bootState} from './store.js';
import {startSync} from './sync.js';
import {stateFromUrl, urlFromState} from './url.js';
import {ONE_VERSION} from './testVersions.mjs';
import {MODES} from './modes.js';

/** @typedef {import('../types.js').AppState} AppState */
/** @typedef {import('../types.js').Params} Params */

const run = (state, ...actions) => actions.reduce(reduce, state);
const memStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return {getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m};
};
const fennec = {...EMPTY_SIDE, unitId: 10, factionId: 101, groupId: 1, optionId: 2, weaponKey: 'w1'};
const zhanshi = {...EMPTY_SIDE, unitId: 20, factionId: 201, groupId: 1, optionId: 1, weaponKey: 'none', inCover: true};

test('unknown actions return the same object', () => {
  const s0 = initialState();
  // An action type reduce() doesn't know.
  assert.equal(reduce(s0, /** @type {import('../types.js').Action} */ (/** @type {unknown} */ ({type: 'nope'}))), s0);
});

test('swapSides drops No ARO, Surprise Attack and Suppressive Fire, carries fireteam and cover', () => {
  const s = run(initialState(),
    {type: 'setSide', side: 'A', sel: {...fennec, surpriseAttack: true, ftSize: 3, suppressiveFire: true}},
    {type: 'setSide', side: 'B', sel: {...zhanshi, suppressiveFire: true}},
    {type: 'swapSides'});
  assert.equal(s.matchup.A.suppressiveFire, false);  // an Order cancels the State
  assert.equal(s.matchup.B.suppressiveFire, false);  // a stale sfA=1 doesn't come back on
  assert.equal(s.matchup.A.unitId, 20);
  assert.equal(s.matchup.A.weaponKey, null);       // No ARO -> default weapon
  assert.equal(s.matchup.A.inCover, true);
  assert.equal(s.matchup.B.unitId, 10);
  assert.equal(s.matchup.B.surpriseAttack, false);
  assert.equal(s.matchup.B.ftSize, 3);
});

test('Cover and the Foxhole are one or the other', () => {
  const dug = run(initialState(), {type: 'setSide', side: 'A', sel: {...fennec, inCover: true}}, {type: 'setSapper', side: 'A', on: true});
  assert.deepEqual([dug.matchup.A.sapper, dug.matchup.A.inCover], [true, false]);
  const covered = run(dug, {type: 'setCover', side: 'A', on: true});
  assert.deepEqual([covered.matchup.A.sapper, covered.matchup.A.inCover], [false, true]);
  const open = run(covered, {type: 'setCover', side: 'A', on: false});
  assert.deepEqual([open.matchup.A.sapper, open.matchup.A.inCover], [false, false]);
  assert.equal(open.matchup.A.unitId, fennec.unitId);   // the rest of the side stays
});

test('setRange can open the selector in the same step', () => {
  const s = run(initialState(), {type: 'setRange', rangeCm: 100, open: true});
  assert.equal(s.matchup.rangeCm, 100);
  assert.equal(s.ui.rangeOpen, true);
  assert.equal(run(s, {type: 'setRange', rangeCm: 60}).ui.rangeOpen, true);   // open left alone
});

test('split range: starts at the shared distance, B picks its own, joining keeps the active\'s', () => {
  const s = run(initialState(), {type: 'setRange', rangeCm: 80}, {type: 'setRangeSplit', on: true});
  assert.equal(s.matchup.rangeCmB, 80);
  const t = run(s, {type: 'setRange', side: 'B', rangeCm: 100}, {type: 'setRange', side: 'A', rangeCm: 60});
  assert.deepEqual([t.matchup.rangeCm, t.matchup.rangeCmB], [60, 100]);
  // Each trooper keeps its distance when the sides swap.
  const swapped = run(t, {type: 'swapSides'});
  assert.deepEqual([swapped.matchup.rangeCm, swapped.matchup.rangeCmB], [100, 60]);
  const joined = run(t, {type: 'setRangeSplit', on: false});
  assert.deepEqual([joined.matchup.rangeCm, joined.matchup.rangeCmB], [60, null]);
  // Not split, side B moves the shared distance.
  assert.deepEqual(run(initialState(), {type: 'setRange', side: 'B', rangeCm: 100}).matchup, {...initialState().matchup, rangeCm: 100});
  // Swapping an unsplit range leaves it alone.
  assert.equal(run(initialState(), {type: 'swapSides'}).matchup.rangeCmB, null);
});

test('a split range round-trips through the URL', () => {
  const s = run(initialState(), {type: 'setSide', side: 'A', sel: fennec}, {type: 'setRange', rangeCm: 80},
    {type: 'setRangeSplit', on: true}, {type: 'setRange', side: 'B', rangeCm: 120});
  assert.deepEqual(stateFromUrl(urlFromState(s, ONE_VERSION)).matchup, s.matchup);
});

test('picker: open, drill in, back one screen at a time', () => {
  let s = run(initialState(), {type: 'openPicker', side: 'B', scope: 101});
  assert.equal(uiDepth(s.ui), 1);
  s = run(s, {type: 'pickerQuery', query: 'fus'}, {type: 'pickerPush', view: {view: 'factions'}});
  assert.equal(uiDepth(s.ui), 2);
  // Choosing a faction leaves the faction list and remembers the faction.
  s = run(s, {type: 'pickerScope', scope: 201});
  assert.deepEqual(s.ui.picker.stack, []);
  assert.equal(s.ui.picker.scope, 201);
  assert.equal(s.ui.picker.query, 'fus');
  assert.deepEqual(s.lists.recentFactions, [201]);
  s = run(s, {type: 'pickerPush', view: {view: 'type', type: 'LI'}}, {type: 'pickerPush', view: {view: 'unit', unitId: 10}});
  assert.equal(uiDepth(s.ui), 3);
  s = run(s, {type: 'back'});
  assert.equal(s.ui.picker.stack.at(-1).view, 'type');
  s = run(s, {type: 'backTo', depth: 0});
  assert.equal(s.ui.overlay, null);
  assert.equal(s.ui.picker, null);
});

test("pickTrooper fills the side, takes the new trooper's cover, records a recent and closes", () => {
  let s = run(initialState(), {type: 'patchSide', side: 'B', patch: {inCover: true}}, {type: 'openPicker', side: 'B'});
  const recent = {unitId: 10, groupId: 1, optionId: 2, armyFactionId: 101};
  s = run(s, {type: 'pickTrooper', side: 'B', sel: fennec, recent});
  assert.equal(s.matchup.B.unitId, 10);
  assert.equal(s.matchup.B.inCover, false); // actions.js decides cover for the new trooper
  assert.equal(s.ui.overlay, null);
  assert.deepEqual(s.lists.recents, [{...recent, side: 'B'}]);
  // Picked for the other side it gets its own entry; again on the same side
  // it moves to the front instead of duplicating.
  s = run(s, {type: 'pickTrooper', side: 'A', sel: zhanshi, recent: {...recent, unitId: 20}},
    {type: 'pickTrooper', side: 'A', sel: fennec, recent});
  assert.deepEqual(s.lists.recents.map((r) => `${r.unitId}${r.side}`), ['10A', '20A', '10B']);
  s = run(s, {type: 'pickTrooper', side: 'A', sel: zhanshi, recent: {...recent, unitId: 20}});
  assert.deepEqual(recentsFor(s.lists.recents, 'A').map((r) => r.unitId), [20, 10]);
  assert.deepEqual(recentsFor(s.lists.recents, 'B').map((r) => r.unitId), [10]);
});

test('recents are capped per side', () => {
  let s = run(initialState(), {type: 'pickTrooper', side: 'B', sel: fennec, recent: {unitId: 99, groupId: 1, optionId: 1}});
  for (let i = 0; i < MAX_RECENTS + 3; i++) s = run(s, {type: 'pickTrooper', side: 'A', sel: fennec, recent: {unitId: i, groupId: 1, optionId: 1}});
  assert.equal(recentsFor(s.lists.recents, 'A').length, MAX_RECENTS);
  assert.equal(s.lists.recents[0].unitId, MAX_RECENTS + 2);
  // A busy Active side doesn't push Reactive's picks out.
  assert.deepEqual(recentsFor(s.lists.recents, 'B').map((r) => r.unitId), [99]);
});

test('untagged recents from before the side tag belong to both sides', () => {
  const old = /** @type {import('../types.js').Recent} */ ({unitId: 7, groupId: 1, optionId: 1});
  /** @type {AppState} */
  let s = {...initialState(), lists: {recents: [old], recentFactions: [], saved: []}};
  assert.deepEqual(recentsFor(s.lists.recents, 'A'), [old]);
  assert.deepEqual(recentsFor(s.lists.recents, 'B'), [old]);
  // Picking it again tags it for that side; the other side no longer sees it.
  s = run(s, {type: 'pickTrooper', side: 'A', sel: fennec, recent: old});
  assert.deepEqual(s.lists.recents, [{...old, side: 'A'}]);
});

test('setMode closes every overlay and ignores unknown modes', () => {
  const s = run(initialState(), {type: 'openOverlay', overlay: 'menu'}, {type: 'setMode', mode: 'basic'});
  assert.equal(s.mode, 'basic');
  assert.equal(s.ui.overlay, null);
  assert.equal(run(s, {type: 'setMode', mode: 'other'}).mode, 'basic');
});

test('openInClassic copies the matchup roll into classic and keeps the matchup', () => {
  const params = {...DEFAULT_PARAMS, burstA: 4, successValueA: 15, damageA: 13, armB: 3, ammoB: 'DODGE'};
  const before = run(initialState(), {type: 'setRange', rangeCm: 40}, {type: 'openOverlay', overlay: 'menu'});
  const s = run(before, {type: 'openInClassic', params: {burstA: 4, successValueA: 15, damageA: 13, armB: 3, ammoB: 'DODGE'}});
  assert.equal(s.mode, 'basic');
  assert.deepEqual(s.classic, params);
  assert.deepEqual(s.matchup, before.matchup);
  assert.equal(s.ui.overlay, null);
});

test('matchup state round-trips through the URL', () => {
  const s = run(initialState(),
    {type: 'setSide', side: 'A', sel: {...fennec, ftSize: 3, surpriseAttack: true}},
    {type: 'setSide', side: 'B', sel: zhanshi},
    {type: 'setRange', rangeCm: 80});
  const back = stateFromUrl(urlFromState(s, ONE_VERSION));
  assert.equal(back.mode, 'matchup');
  assert.deepEqual(back.matchup, s.matchup);
});

test('a Matchup address carries the headline the player sees; opening one keeps their own', () => {
  const s = run(initialState(), {type: 'setSide', side: 'A', sel: fennec});
  assert.equal(new URLSearchParams(urlFromState(s, ONE_VERSION)).get('headline'), 'wpo');
  const win = run(s, {type: 'setPref', key: 'headline', value: 'win'});
  assert.equal(new URLSearchParams(urlFromState(win, ONE_VERSION)).get('headline'), 'win');
  assert.equal(/** @type {Partial<AppState>} */ (stateFromUrl(urlFromState(win, ONE_VERSION))).prefs, undefined);
});

test('classic state round-trips through the URL, defaults left out', () => {
  const s = run(initialState(), {type: 'setMode', mode: 'basic'},
    {type: 'setClassic', key: 'burstA', value: 5}, {type: 'setClassic', key: 'ammoB', value: 'EXP'});
  const url = urlFromState(s, ONE_VERSION);
  assert.equal(url, '?mode=basic&burstA=5&ammoB=EXP');
  assert.deepEqual(stateFromUrl(url).classic, s.classic);
});

test('classic links carry weapon PS, ARM and BTS apart, and come back the same', () => {
  const c = /** @type {Params} */ ({...DEFAULT_PARAMS, ammoA: 'PLASMA', damageA: 10, armB: 3, btsB: 2, damageB: 13, armA: 1});
  const s = run(initialState(), {type: 'setMode', mode: 'basic'}, {type: 'replace', state: {mode: 'basic', classic: c}});
  const url = urlFromState(s, ONE_VERSION);
  assert.doesNotMatch(url, /ps[AB]|psBts/);
  assert.match(url, /damageA=10/);
  assert.match(url, /armB=3/);
  assert.match(url, /btsB=2/);
  // The split survives: PS 10 + ARM 3 does not come back as PS 13 + ARM 0.
  assert.deepEqual(stateFromUrl(url).classic, c);
});

test('links with the save as one number (psA, psBtsA) still load', () => {
  const back = stateFromUrl('?mode=basic&ammoA=PLASMA&psA=14&psBtsA=11&psB=9').classic;
  assert.ok(back);
  assert.equal(back.damageA + back.armB, 14);
  assert.equal(back.damageA + back.btsB, 11);
  assert.equal(back.damageB + back.armA, 9);
  // ...and come back out with each number apart.
  assert.doesNotMatch(urlFromState({...initialState(), mode: 'basic', classic: back}, ONE_VERSION), /ps[AB]/);
});

test('a unified-save pref is kept and defaults to split', () => {
  assert.equal(initialState().prefs.classicUnifiedSave, undefined);
  const s = run(initialState(), {type: 'setPref', key: 'classicUnifiedSave', value: true});
  assert.equal(s.prefs.classicUnifiedSave, true);
});

test('an old classic link without a mode opens the classic calculator', () => {
  const out = stateFromUrl('?burstA=4&successValueA=15');
  assert.equal(out.mode, 'basic');
  assert.equal(out.classic?.burstA, 4);
  assert.equal(stateFromUrl('?mode=matchup&unitA=10').mode, 'matchup');
  assert.deepEqual(stateFromUrl(''), {});
});

test('storage: saves the persisted slices and reads them back', () => {
  const storage = memStorage();
  const s = run(initialState(), {type: 'setMode', mode: 'basic'},
    {type: 'pickTrooper', side: 'A', sel: fennec, recent: {unitId: 10, groupId: 1, optionId: 2, armyFactionId: 101}});
  savePersisted(storage, s);
  const saved = JSON.parse(storage.map.get(STORAGE_KEY));
  assert.equal(saved.ui, undefined);                // ephemeral, never stored
  assert.equal(saved.matchup, undefined);           // lives in the URL
  const back = loadPersisted(storage);
  assert.equal(back.mode, 'basic');
  assert.equal(back.lists.recents[0].unitId, 10);
});

test('storage: reads the keys older builds wrote, survives junk', () => {
  const legacy = memStorage({calculatorMode: '"basic"'});
  assert.equal(loadPersisted(legacy).mode, 'basic');
  const junk = memStorage({[STORAGE_KEY]: '{not json', calculatorMode: 'nope'});
  assert.deepEqual(loadPersisted(junk), {scopes: {}, prefs: {}, lists: {recents: [], recentFactions: [], saved: []}});
  assert.deepEqual(loadPersisted(null).lists.recents, []);
});

test('boot: the URL beats the remembered mode', () => {
  const storage = memStorage({[STORAGE_KEY]: JSON.stringify({v: 1, mode: 'basic', lists: {recents: [{unitId: 3, groupId: 1, optionId: 1, armyFactionId: 101}]}})});
  const s = bootState({search: '?mode=matchup&unitA=10&rangeA=1', storage});
  assert.equal(s.mode, 'matchup');
  assert.equal(s.matchup.A.unitId, 10);
  assert.equal(s.lists.recents[0].unitId, 3);
  assert.deepEqual(s.classic, DEFAULT_PARAMS);
  assert.equal(bootState({storage}).mode, 'basic');
});

// A fake window: history entries with {state, url}, popstate on go().
function fakeWindow(url = '/?x=1') {
  const listeners = {};
  const on = (type) => (listeners[type] ??= []);
  const win = {
    fire: (type, e = {}) => on(type).forEach((f) => f(e)),
    entries: [{state: null, url}], index: 0,
    get location() {
      const u = new URL(win.entries[win.index].url, 'https://x.test');
      return {pathname: u.pathname, search: u.search, hash: u.hash};
    },
    history: {
      pushState: (state, _, u) => { win.entries.splice(win.index + 1, Infinity, {state, url: u}); win.index++; },
      replaceState: (state, _, u) => { win.entries[win.index] = {state, url: u}; },
      go: (n) => { win.index += n; win.fire('popstate', {state: win.entries[win.index].state}); },
    },
    addEventListener: (type, f) => on(type).push(f),
    removeEventListener: (type, f) => { listeners[type] = on(type).filter((g) => g !== f); },
  };
  return win;
}

test('sync: a share link (/s?<setup>&card=..) opens the app at /?<setup>, without the card', () => {
  const link = `/s?mode=matchup&unitA=10&factionA=101&groupA=1&optionA=2&card=eyJrIjoid3BvIn0`;
  const store = createStore(bootState({search: new URL(link, 'https://x.test').search, storage: null}));
  const dispatch = (a) => store.setState((s) => reduce(s, a));
  const win = fakeWindow(link);
  const stop = startSync(store, dispatch, ONE_VERSION, {win});
  assert.equal(win.entries.length, 1);   // replaced, not a new history entry
  assert.match(win.entries[0].url, /^\/\?mode=matchup&unitA=10&/);
  assert.doesNotMatch(win.entries[0].url, /card=/);
  stop();
});

test('sync: the URL follows the state, each overlay layer is a history entry', () => {
  const store = createStore(initialState());
  const dispatch = (a) => store.setState((s) => reduce(s, a));
  const win = fakeWindow('/old-route');
  const stop = startSync(store, dispatch, ONE_VERSION, {win});
  assert.equal(win.entries[0].url, '/?mode=matchup');
  dispatch({type: 'setSide', side: 'A', sel: fennec});
  assert.match(win.entries[win.index].url, /unitA=10/);
  dispatch({type: 'openPicker', side: 'B'});
  dispatch({type: 'pickerPush', view: {view: 'factions'}});
  assert.equal(win.index, 2);
  // Browser Back closes one layer.
  win.history.go(-1);
  assert.equal(store.get().ui.overlay, 'picker');
  assert.deepEqual(store.get().ui.picker?.stack, []);
  // Closing inside the app steps history back too.
  dispatch({type: 'back'});
  assert.equal(win.index, 0);
  assert.equal(store.get().ui.overlay, null);
  assert.match(win.entries[0].url, /unitA=10/);
  stop();
});

test('replace fills missing slices and keeps this device\'s lists', () => {
  const s0 = run(initialState(), {type: 'pickTrooper', side: 'A', sel: fennec, recent: {unitId: 10, groupId: 1, optionId: 2, armyFactionId: 101}});
  const s = reduce(s0, {type: 'replace', state: {mode: 'basic', classic: {burstA: 5}, ui: {overlay: 'results'}}});
  assert.equal(s.classic.burstA, 5);
  assert.equal(s.classic.burstB, DEFAULT_PARAMS.burstB);
  assert.equal(s.ui.overlay, 'results');
  assert.equal(s.ui.rangeOpen, false);
  assert.equal(s.lists.recents.length, 1);
  assert.equal(s.matchup.rangeCm, 40);
});

test('every fixture is a valid partial state', async () => {
  const {readdirSync, readFileSync: read} = await import('node:fs');
  const dir = new URL('../ui/fixtures/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const s = reduce(initialState(), {type: 'replace', state: JSON.parse(read(new URL(f, dir), 'utf8'))});
    assert.ok(['matchup', 'basic'].includes(s.mode), f);
    assert.equal(stateFromUrl(urlFromState(s, ONE_VERSION)).mode, s.mode, f);
  }
});

test('saved rolls: save once per setup, load the whole setup, delete', async () => {
  const {makeRoll} = await import('./rolls.js');
  let s = run(initialState(), {type: 'setSide', side: 'A', sel: fennec}, {type: 'setRange', rangeCm: 80});
  const roll = makeRoll({mode: 'matchup', setup: s.matchup, summary: /** @type {import('../types.js').RollSummary} */ ({a: 'x'}), now: 1});
  s = run(s, {type: 'saveRoll', roll}, {type: 'saveRoll', roll: {...roll, id: 'again'}});
  assert.equal(s.lists.saved.length, 1);
  assert.equal(s.lists.saved[0].id, 'again');
  s = run(s, {type: 'clearSides'}, {type: 'setMode', mode: 'basic'}, {type: 'openOverlay', overlay: 'saved'},
    {type: 'loadRoll', id: 'again'});
  assert.equal(s.mode, 'matchup');
  assert.equal(s.matchup.A.unitId, 10);
  assert.equal(s.matchup.rangeCm, 80);
  assert.equal(s.ui.overlay, null);
  s = run(s, {type: 'deleteRoll', id: 'again'});
  assert.deepEqual(s.lists.saved, []);
});

test('settings: start faction pref, clearing data', () => {
  let s = run(initialState(), {type: 'setPref', key: 'startFaction', value: {A: 101, B: null}});
  assert.equal(s.prefs.startFaction.A, 101);
  s = run(s, {type: 'pickTrooper', side: 'A', sel: fennec, recent: {unitId: 1}}, {type: 'clearRecents'});
  assert.deepEqual(s.lists.recents, []);
  assert.equal(uiDepth(run(s, {type: 'openOverlay', overlay: 'settings'}).ui), 1);
});

test('classic: the Opponent Save stepper keeps PS + ARM and PS + BTS right', async () => {
  const c = {...DEFAULT_PARAMS, damageA: 7, armB: 2, btsB: 3};
  let n = classicSave(c, 'A', 'arm', 12);
  assert.equal(n.damageA + n.armB, 12);
  assert.equal(n.armB, 2);                         // the PS moved, not the ARM
  n = classicSave(c, 'A', 'arm', 40);
  assert.equal(n.damageA, 30);
  assert.equal(n.armB, 10);
  n = classicSave(c, 'A', 'arm', 1);                // below the ARM: the ARM drops too
  assert.equal(n.damageA, 0);
  assert.equal(n.armB, 1);
  assert.equal(classicSave(c, 'A', 'arm', -5).armB, 0);
  n = classicSave(c, 'A', 'bts', 12);
  assert.equal(n.damageA + n.btsB, 12);
  n = classicSave(c, 'A', 'bts', 5);               // below the PS: PS drops, ARM total holds
  assert.equal(n.damageA + n.btsB, 5);
  assert.equal(n.damageA + n.armB, 9);
});

test('desktop picker: cursor resets on a new query; pick then the other side', () => {
  let s = run(initialState(), {type: 'openPicker', side: 'A', scope: 101},
    {type: 'pickerCursor', cursor: {cursor: 3, pane: 'loadouts', lcursor: 2}});
  assert.equal(s.ui.picker.lcursor, 2);
  s = run(s, {type: 'pickerQuery', query: 'x'});
  assert.equal(s.ui.picker.cursor, 0);
  assert.equal(s.ui.picker.pane, 'list');
  s = run(s, {type: 'pickTrooper', side: 'A', sel: fennec, recent: {unitId: 10}, next: true});
  assert.equal(s.matchup.A.unitId, 10);
  assert.equal(s.ui.overlay, 'picker');
  assert.equal(s.ui.picker.side, 'B');
  assert.equal(s.ui.picker.query, '');
  s = run(s, {type: 'pickerSide', side: 'A'});
  assert.equal(s.ui.picker.side, 'A');
});

test('each side keeps its own picker faction; clearing the troopers forgets both', async () => {
  const {openPicker, pickTrooper, pickerSide, scopeFor} = await import('./actions.js');
  const hit = (factionId) => /** @type {import('../types.js').ProfileHit} */ ({unitId: 10, armyFactionId: factionId, factionId, groupId: 1, optionId: 2});
  let s = initialState();
  // Nothing chosen yet: All factions, never the other side's.
  assert.equal(scopeFor(null, s, 'A'), null);
  s = run(s, openPicker(null, s, 'A'), {type: 'pickerScope', scope: 101});
  assert.deepEqual(s.scopes, {A: 101});
  s = run(s, {type: 'back'}, openPicker(null, s, 'B'));
  assert.equal(s.ui.picker?.scope, null);                  // reactive doesn't inherit PanOceania
  s = run(s, {type: 'pickerScope', scope: 201}, pickTrooper(null, 'B', hit(201)));
  assert.deepEqual(s.scopes, {A: 101, B: 201});
  assert.equal(run(s, openPicker(null, s, 'A')).ui.picker.scope, 101);
  // All factions is a choice too.
  s = run(s, openPicker(null, s, 'A'), {type: 'pickerScope', scope: null});
  assert.equal(scopeFor(null, s, 'A'), null);
  // Desktop: switching sides brings that side's faction.
  s = run(s, pickerSide(null, s, 'B'));
  assert.equal(s.ui.picker?.scope, 201);
  s = run(s, {type: 'back'}, {type: 'swapSides'});
  assert.deepEqual(s.scopes, {A: 201, B: null});
  s = run(s, {type: 'clearSides'});
  assert.deepEqual(s.scopes, {});
  assert.equal(run(s, openPicker(null, s, 'A')).ui.picker.scope, null);
});

test('picking then the other side opens it on that side\'s faction', async () => {
  const {openPicker, pickTrooper} = await import('./actions.js');
  let s = {...initialState(), scopes: {B: 801}};
  s = run(s, openPicker(null, s, 'A'));
  s = run(s, pickTrooper(null, 'A', /** @type {import('../types.js').ProfileHit} */ ({unitId: 10, armyFactionId: 101, factionId: 101, groupId: 1, optionId: 2}), {next: true, state: s}));
  assert.equal(s.ui.picker?.side, 'B');
  assert.equal(s.ui.picker?.scope, 801);
  assert.equal(s.scopes.A, 101);
});

test('scopes persist, but a share link with troopers starts fresh', () => {
  const storage = memStorage();
  savePersisted(storage, {...initialState(), scopes: {A: 101, B: null}});
  assert.deepEqual(loadPersisted(storage).scopes, {A: 101, B: null});
  assert.deepEqual(bootState({storage}).scopes, {A: 101, B: null});
  assert.deepEqual(bootState({storage, search: '?mode=matchup&unitA=10'}).scopes, {});
});

test('a link with troopers and no mode opens Matchup, whatever mode was remembered', () => {
  assert.equal(stateFromUrl('?unitA=1&factionA=101&groupA=1&optionA=1').mode, MODES.matchup);
  assert.equal(stateFromUrl('?burstA=4').mode, MODES.basic);
  assert.equal(stateFromUrl('').mode, undefined);
});

test('classic: which inputs a side shows', async () => {
  const {classicSide} = await import('./classicView.js');
  const c = {...DEFAULT_PARAMS};
  assert.deepEqual(classicSide(c, 'A'), {rollsDice: true, causesSaves: true, plasma: false});
  assert.equal(classicSide({...c, templateA: true}, 'A').rollsDice, false);        // a template doesn't roll
  assert.equal(classicSide({...c, ammoB: 'DODGE'}, 'B').causesSaves, false);      // a Dodge causes no saves
  assert.deepEqual(classicSide({...c, burstB: 0}, 'B'), {rollsDice: false, causesSaves: false, plasma: false});
});

// The address bar is a share link (url.js): it names the army data
// version on screen when it isn't the Latest (state/armyVersion.js).
test('sync: the address follows the army data version on screen; a Settings pick moves it', () => {
  /** @type {[import('../types.js').ArmyVersion, ...import('../types.js').ArmyVersion[]]} */
  const versions = [...ONE_VERSION, {id: '20261202T090000Z', date: '2026-12-02', time: '09:00', version: '7.26336.300', files: {core: '/army/x/core.json', names: {}, search: {}}}];
  const link = '/?mode=matchup&unitA=10&factionA=101&groupA=1&optionA=2&weaponA=w1&range=40&headline=wpo&army=20261202T090000Z';
  const store = createStore(bootState({search: new URL(link, 'https://x.test').search, storage: null}));
  const dispatch = (a) => store.setState((s) => reduce(s, a));
  const win = fakeWindow(link);
  const stop = startSync(store, dispatch, versions, {win});
  assert.equal(win.entries[0].url, link);
  dispatch({type: 'chooseArmy', id: null});
  assert.doesNotMatch(win.entries[win.index].url, /army=/);
  dispatch({type: 'chooseArmy', id: '20261202T090000Z'});
  assert.match(win.entries[win.index].url, /&army=20261202T090000Z$/);
  stop();
});

test('sync: a save waiting on its 200 ms is written when the page is hidden or closed', () => {
  const store = createStore(initialState());
  const dispatch = (a) => store.setState((s) => reduce(s, a));
  const win = fakeWindow('/');
  const storage = memStorage({});
  const stop = startSync(store, dispatch, ONE_VERSION, {win, storage});
  dispatch({type: 'setPref', key: 'startFaction', value: {A: 101}});
  assert.equal(loadPersisted(storage).prefs.startFaction, undefined);   // still waiting
  win.fire('pagehide');
  assert.deepEqual(loadPersisted(storage).prefs.startFaction, {A: 101});
  stop();
});

test('saved rolls from older builds: missing fields default, key order does not matter', async () => {
  const {setupKey} = await import('./rolls.js');
  const {sapper, upgrade, ...olderA} = {...EMPTY_SIDE, ...fennec};   // saved before sapper / upgrade existed
  const reordered = /** @type {import('../types.js').Selection} */ (Object.fromEntries(Object.entries(olderA).reverse()));
  // Saved before the zones and with the summary of its day.
  const old = /** @type {import('../types.js').SavedRoll} */ ({id: 'r1', mode: 'matchup', savedAt: 1, summary: /** @type {import('../types.js').RollSummary} */ ({a: 'x'}), setup: {B: {...EMPTY_SIDE}, rangeCm: 40, A: reordered}});
  const now = /** @type {import('../types.js').Matchup} */ ({A: {...EMPTY_SIDE, ...fennec}, B: {...EMPTY_SIDE}, rangeCm: 40});
  assert.equal(setupKey('matchup', old.setup), setupKey('matchup', now));
  // Whose smoke weapon split the range is no part of the roll.
  assert.equal(setupKey('matchup', {...now, rangeCmB: 20, splitBy: 'B'}), setupKey('matchup', {...now, rangeCmB: 20, splitBy: null}));
  /** @type {AppState} */
  let s = {...initialState(), lists: {...initialState().lists, saved: [old]}};
  s = reduce(s, {type: 'loadRoll', id: 'r1'});
  assert.equal(s.matchup.A.sapper, false);
  assert.equal(s.matchup.A.unitId, fennec.unitId);
  // Junk in storage is dropped.
  const storage = memStorage({[STORAGE_KEY]: JSON.stringify({v: 1, lists: {saved: [{id: 'x'}, old]}})});
  assert.deepEqual(loadPersisted(storage).lists.saved.map((r) => r.id), ['r1']);
});

test('Smoke / White Noise: setZone, kept by a swap, in the URL and back', () => {
  let s = run(initialState(), {type: 'setSide', side: 'A', sel: {unitId: 1934, factionId: 603, groupId: 1, optionId: 4}},
    {type: 'setZone', zone: 'smoke', on: true});
  assert.equal(s.matchup.smoke, true);
  assert.equal(s.matchup.whiteNoise, false);
  s = run(s, {type: 'swapSides'});
  assert.equal(s.matchup.smoke, true);
  const url = urlFromState(s, ONE_VERSION);
  assert.match(url, /smoke=1/);
  assert.equal(stateFromUrl(url).matchup?.smoke, true);
  assert.equal(stateFromUrl(url).matchup?.whiteNoise, false);
});

test('picking a CC weapon moves the range to the closest band, a split range too', () => {
  const s = run(initialState(), {type: 'setRange', rangeCm: 80});
  assert.equal(run(s, {type: 'pickWeapon', side: 'A', key: '1:', kind: 'bs'}).matchup.rangeCm, 80);
  const cc = run(s, {type: 'pickWeapon', side: 'A', key: '11:', kind: 'cc'}).matchup;
  assert.deepEqual([cc.A.weaponKey, cc.rangeCm, cc.rangeCmB], ['11:', 20, null]);
  const split = run(s, {type: 'setRangeSplit', on: true}, {type: 'setRange', side: 'B', rangeCm: 120},
    {type: 'pickWeapon', side: 'A', key: '11:', kind: 'cc'}).matchup;
  assert.deepEqual([split.rangeCm, split.rangeCmB], [20, 20]);
});

test('picking a Zone of Control weapon (Jammer) closes the range too', () => {
  const s = run(initialState(), {type: 'setRange', rangeCm: 80}, {type: 'pickWeapon', side: 'B', key: '87:', kind: 'bs', zoc: true});
  assert.deepEqual([s.matchup.B.weaponKey, s.matchup.rangeCm], ['87:', 20]);
});

test('picking Smoke Grenades splits the range: the thrower goes to 0-8", the other trooper keeps its own', () => {
  const pick = (/** @type {'A' | 'B'} */ side) => ({type: 'pickWeapon', side, key: '45:', kind: 'smoke', band: 20});
  const s = run(initialState(), {type: 'setRange', rangeCm: 80});
  // Reactive throws (Yojimbo in ARO): the active keeps 24-32".
  const b = run(s, pick('B')).matchup;
  assert.deepEqual([b.B.weaponKey, b.rangeCm, b.rangeCmB], ['45:', 80, 20]);
  // Active throws: the reactive keeps the shared distance as its own.
  const a = run(s, pick('A')).matchup;
  assert.deepEqual([a.rangeCm, a.rangeCmB], [20, 80]);
  // Already split: the other side's own distance stays.
  const split = run(s, {type: 'setRangeSplit', on: true}, {type: 'setRange', side: 'B', rangeCm: 120}, pick('A')).matchup;
  assert.deepEqual([split.rangeCm, split.rangeCmB], [20, 120]);
});

test('picking a Smoke Grenade Launcher splits the range to its best band, 16-24"; a non-smoke weapon leaves it alone', () => {
  const s = run(initialState(), {type: 'setRange', rangeCm: 80});
  const launcher = (/** @type {'A' | 'B'} */ side) => ({type: 'pickWeapon', side, key: '195:', kind: 'smoke', band: 60});
  const b = run(s, launcher('B')).matchup;
  assert.deepEqual([b.B.weaponKey, b.rangeCm, b.rangeCmB, b.splitBy], ['195:', 80, 60, 'B']);
  // Active fires it: the reactive keeps the shared distance as its own.
  const a = run(s, launcher('A')).matchup;
  assert.deepEqual([a.A.weaponKey, a.rangeCm, a.rangeCmB, a.splitBy], ['195:', 60, 80, 'A']);
  // From the Grenades to the Launcher: the thrower's band goes 0-8" to 16-24", the split stays the smoke weapon's.
  const grenade = {type: 'pickWeapon', side: 'B', key: '45:', kind: 'smoke', band: 20};
  const swap = run(s, grenade, launcher('B')).matchup;
  assert.deepEqual([swap.rangeCm, swap.rangeCmB, swap.splitBy], [80, 60, 'B']);
  // From a shared 0-8": the thrower moves out to 16-24", the other trooper stays close.
  const near = run(initialState(), {type: 'setRange', rangeCm: 20}, launcher('B')).matchup;
  assert.deepEqual([near.rangeCm, near.rangeCmB, near.splitBy], [20, 60, 'B']);
  const rifle = run(s, {type: 'pickWeapon', side: 'B', key: '1:', kind: 'bs'}).matchup;
  assert.deepEqual([rifle.rangeCm, rifle.rangeCmB, rifle.splitBy], [80, null, null]);
});

test('leaving a smoke weapon (Grenades or Launcher) joins the range it split again, at the other trooper\'s distance', () => {
  const smoke = (/** @type {'A' | 'B'} */ side) => ({type: 'pickWeapon', side, key: '45:', kind: 'smoke', band: 20});
  const rifle = (/** @type {'A' | 'B'} */ side) => ({type: 'pickWeapon', side, key: '1:', kind: 'bs'});
  const s = run(initialState(), {type: 'setRange', rangeCm: 80});
  // Reactive throws, then shoots: one distance, the active's 24-32".
  const b = run(s, smoke('B'), {type: 'setRange', side: 'B', rangeCm: 40}, rifle('B')).matchup;
  assert.deepEqual([b.B.weaponKey, b.rangeCm, b.rangeCmB, b.splitBy], ['1:', 80, null, null]);
  // Active throws, then shoots: the reactive's distance, moved meanwhile, is the one kept.
  const a = run(s, smoke('A'), {type: 'setRange', side: 'B', rangeCm: 120}, rifle('A')).matchup;
  assert.deepEqual([a.rangeCm, a.rangeCmB, a.splitBy], [120, null, null]);
  // The other side's pick doesn't join it.
  const otherPick = run(s, smoke('B'), rifle('A')).matchup;
  assert.deepEqual([otherPick.rangeCm, otherPick.rangeCmB, otherPick.splitBy], [80, 20, 'B']);
  // Smoke weapon to smoke weapon (Smoke to Eclipse Grenades) keeps the split.
  const eclipse = run(s, smoke('B'), {type: 'pickWeapon', side: 'B', key: '46:', kind: 'smoke', band: 20}).matchup;
  assert.deepEqual([eclipse.rangeCm, eclipse.rangeCmB, eclipse.splitBy], [80, 20, 'B']);
  // To a CC weapon: joined, then closed as a CC pick does.
  const cc = run(s, smoke('B'), {type: 'pickWeapon', side: 'B', key: '8:', kind: 'cc'}).matchup;
  assert.deepEqual([cc.rangeCm, cc.rangeCmB], [20, null]);
  // A new trooper on the throwing side leaves the smoke weapon too; swapping keeps it with its trooper.
  const swapped = run(s, smoke('B'), {type: 'swapSides'});
  assert.deepEqual([swapped.matchup.rangeCm, swapped.matchup.rangeCmB, swapped.matchup.splitBy], [20, 80, 'A']);
  assert.deepEqual([run(swapped, rifle('A')).matchup.rangeCm, run(swapped, rifle('A')).matchup.rangeCmB], [80, null]);
  assert.equal(run(s, smoke('B'), {type: 'clearSides'}).matchup.rangeCmB, null);
});

test('a range the player had split stays split when the smoke weapon is left', () => {
  const s = run(initialState(), {type: 'setRange', rangeCm: 80}, {type: 'setRangeSplit', on: true}, {type: 'setRange', side: 'B', rangeCm: 120},
    {type: 'pickWeapon', side: 'B', key: '45:', kind: 'smoke', band: 20});
  assert.deepEqual([s.matchup.rangeCm, s.matchup.rangeCmB, s.matchup.splitBy], [80, 20, null]);
  const left = run(s, {type: 'pickWeapon', side: 'B', key: '1:', kind: 'bs'}).matchup;
  assert.deepEqual([left.rangeCm, left.rangeCmB], [80, 20]);
  // Splitting by hand after the smoke weapon split it: the player's now.
  const own = run(initialState(), {type: 'pickWeapon', side: 'B', key: '45:', kind: 'smoke', band: 20},
    {type: 'setRangeSplit', on: false}, {type: 'setRangeSplit', on: true}, {type: 'pickWeapon', side: 'B', key: '1:', kind: 'bs'}).matchup;
  assert.notEqual(own.rangeCmB, null);
});

test('Berserk stays with the active side: swapping drops it', () => {
  const s = run(initialState(), {type: 'patchSide', side: 'A', patch: {unitId: 1, berserk: true}}, {type: 'swapSides'});
  assert.equal(s.matchup.B.berserk, false);
});

test('picking a shooting weapon (or Dodge) drops Berserk; a CC weapon keeps it', () => {
  const s = run(initialState(), {type: 'patchSide', side: 'A', patch: {unitId: 1, weaponKey: '11:', berserk: true}});
  assert.equal(run(s, {type: 'pickWeapon', side: 'A', key: '5:', kind: 'cc'}).matchup.A.berserk, true);
  assert.equal(run(s, {type: 'pickWeapon', side: 'A', key: '1:', kind: 'bs'}).matchup.A.berserk, false);
  assert.equal(run(s, {type: 'pickWeapon', side: 'A', key: 'dodge', kind: 'dodge'}).matchup.A.berserk, false);
});

test('storage: a bad field falls back, a bad list item is dropped, the rest is kept', () => {
  const good = {unitId: 3, groupId: 1, optionId: 1, armyFactionId: 101, side: 'B'};
  const roll = {id: 'r2', mode: 'basic', savedAt: 5, setup: {burstA: 4}, summary: {a: 'Active', r: 'Reactive', ad: '', rd: '', setup: '', ap: '', rp: ''}};
  const storage = memStorage({[STORAGE_KEY]: JSON.stringify({
    v: 1, mode: 'nope',
    prefs: {headline: 'odds', language: 3, startFaction: 'x'},
    lists: {
      recents: [{groupId: 1, optionId: 1, armyFactionId: 101}, {...good, side: 'X'}, good, 'junk'],
      recentFactions: [101, 'x', 1.5, 202],
      saved: [{id: 'x'}, {...roll, mode: 'odd'}, {...roll, summary: 'none'}, roll],
    },
    scopes: {A: 'x', B: null},
  })});
  const back = loadPersisted(storage);
  assert.equal('mode' in back, false);
  assert.deepEqual(back.prefs, {headline: 'wpo', language: null, startFaction: {}});
  assert.deepEqual(back.lists.recents, [good]);
  assert.deepEqual(back.lists.recentFactions, [101, 202]);
  assert.deepEqual(back.lists.saved, [roll]);
  assert.deepEqual(back.scopes, {});
  // Per field: one side's bad faction is null, the other stays.
  assert.deepEqual(loadPersisted(memStorage({[STORAGE_KEY]: JSON.stringify({prefs: {startFaction: {A: 'x', B: 202}}})})).prefs.startFaction, {A: null, B: 202});
});

test('a saved roll loads through its mode\'s schema: a field that can\'t be read gets its default', async () => {
  const {normalizeSetup} = await import('./rolls.js');
  const m = /** @type {import('../types.js').Matchup} */ (normalizeSetup('matchup', {A: {...fennec, unitId: {}, weaponKey: 'w'.repeat(65)}, B: 'none', rangeCm: 'abc', rangeCmB: 33, smoke: 1, stale: true}));
  assert.equal(m.A.unitId, null);
  assert.equal(m.A.weaponKey, null);
  assert.equal(m.A.factionId, fennec.factionId);
  assert.deepEqual(m.B, EMPTY_SIDE);
  assert.deepEqual([m.rangeCm, m.rangeCmB, m.smoke, m.whiteNoise], [40, null, false, false]);
  assert.equal('stale' in m, false);
  assert.deepEqual(normalizeSetup('matchup', 'junk'), initialState().matchup);
  const c = /** @type {import('../types.js').Params} */ (normalizeSetup('basic', {burstA: 99, ammoB: 'DA', dtwVsDodge: true}));
  assert.deepEqual(c, {...DEFAULT_PARAMS, ammoB: 'DA'});
  assert.deepEqual(normalizeSetup('basic', null), DEFAULT_PARAMS);
  // Loading such a roll puts the read setup in the document.
  const old = /** @type {import('../types.js').SavedRoll} */ ({id: 'r9', mode: 'matchup', savedAt: 1, summary: /** @type {import('../types.js').RollSummary} */ ({a: 'x'}), setup: {A: {...fennec, unitId: {}}, rangeCm: 'abc'}});
  const s = reduce({...initialState(), lists: {...initialState().lists, saved: [old]}}, {type: 'loadRoll', id: 'r9'});
  assert.equal(s.matchup.A.unitId, null);
  assert.equal(s.matchup.rangeCm, 40);
});

test('a link or saved roll from when Bangbomb was its own pick reads as the Dodge with Bangbomb on', () => {
  const old = parseOr(MatchupSchema, {A: {unitId: 1, weaponKey: 'bangbomb'}}, null);
  assert.equal(old?.A.weaponKey, 'dodge');
  assert.equal(old?.A.bangbomb, true);
  assert.equal(parseOr(MatchupSchema, {A: {unitId: 1, weaponKey: 'dodge'}}, null)?.A.bangbomb, false);
});
