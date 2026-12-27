// What useVersion shows and does (data/lazyState.js), step by step as the
// hook runs it: a key wanted, loaded or failed, retried. Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {EMPTY, failed, loaded, needsLoad, retried, versionShown, wanting} from './lazyState.js';
import {versionLoaders} from './versionLoaders.js';

const LATEST = {id: 'fixture', date: '2026-12-17', time: '15:56', version: '7.26351.308'};
const OLDER = {id: '20261101T000000Z', date: '2026-11-01', time: '09:00', version: '7.26305.300'};
// Each version's army in each language, as a string to tell them apart.
/** @param {{id: string}} v */
const byLang = (v) => ({en: async () => `${v.id} army in en`, es: async () => `${v.id} army in es`});
const latest = versionLoaders(LATEST, byLang(LATEST));
const older = versionLoaders(OLDER, byLang(OLDER));
const OFFLINE = new Error('offline');

/**
 * The hook's render for `key`: the state as it wants that key, and what it
 * shows.
 * @param {import('./lazyState.js').LazyState<string>} s
 * @param {string} key
 * @param {import('./versionLoaders.js').VersionLoaders<string>} loaders
 */
const render = (s, key, loaders, enabled = true) => {
  const state = wanting(s, key);
  return {state, ...versionShown(state, key, loaders, enabled), load: needsLoad(state, key, enabled)};
};

test('a key loads when wanted: not while disabled, not once loaded, and not again after a failure until retried, so it isn\'t retried in a loop', () => {
  const key = older.key('en');
  assert.equal(needsLoad(EMPTY, key, true), true);
  assert.equal(needsLoad(EMPTY, key, false), false);
  assert.equal(needsLoad(loaded(key, 'army'), key, true), false);
  const down = failed(EMPTY, key, OFFLINE);
  assert.equal(needsLoad(down, key, true), false);
  assert.equal(needsLoad(retried(down), key, true), true);
});

test('while a version loads, another version\'s army never shows: null, loading, so its units and stats can\'t stand for this one\'s', () => {
  const onLatest = loaded(latest.key('en'), 'fixture army in en');
  const switched = render(onLatest, older.key('en'), older);
  assert.deepEqual([switched.value, switched.loading, switched.error, switched.load], [null, true, null, true]);
  // Its own army, once in.
  const done = render(loaded(older.key('en'), 'older army in en'), older.key('en'), older);
  assert.deepEqual([done.value, done.loading], ['older army in en', false]);
});

test('while another language of the same version loads, that version\'s army stays on screen', () => {
  const view = render(loaded(older.key('en'), `${OLDER.id} army in en`), older.key('es'), older);
  assert.deepEqual([view.value, view.loading, view.load], [`${OLDER.id} army in en`, true, true]);
});

test('an error shows only for its own key: a version that failed doesn\'t show its error on another', () => {
  const down = failed(loaded(latest.key('en'), 'fixture army in en'), older.key('en'), OFFLINE);
  const onOlder = render(down, older.key('en'), older);
  assert.deepEqual([onOlder.error, onOlder.loading, onOlder.load], [OFFLINE, false, false]);
  // The Latest, wanted while the failure is still kept.
  assert.equal(versionShown(down, latest.key('en'), latest, true).error, null);
});

// Offline, the Matchup screen's trooper list fails; online, Settings loads
// it with the same loaders. The Matchup screen shows the list, without the
// failure's line above it.
test('a value loaded by another use of the loaders takes the place of its kept error', async () => {
  const loaders = versionLoaders(OLDER, byLang(OLDER));
  const key = loaders.key('en');
  const down = failed(EMPTY, key, OFFLINE);
  assert.equal(render(down, key, loaders).error, OFFLINE, 'shown while nothing has loaded it');
  await loaders.load(key);
  const view = render(down, key, loaders);
  assert.deepEqual([view.value, view.error, view.loading, view.load], [`${OLDER.id} army in en`, null, false, false]);
});

// Offline: the older version fails; Use latest; online again, the older
// version chosen again loads at once, not after Try again.
test('a version that failed loads again when chosen again after another, with no Try again', () => {
  const onLatest = loaded(latest.key('en'), 'fixture army in en');
  const down = failed(render(onLatest, older.key('en'), older).state, older.key('en'), OFFLINE);
  assert.equal(render(down, older.key('en'), older).error, OFFLINE, 'shown while it stays chosen');
  const back = render(down, latest.key('en'), latest);
  assert.equal(back.state.errorKey, null, 'dropped once another key is wanted');
  const again = render(back.state, older.key('en'), older);
  assert.deepEqual([again.error, again.load, again.loading], [null, true, true]);
});

test('a version already in memory shows at once, with no empty frame while the hook catches up', async () => {
  const loaders = versionLoaders(OLDER, byLang(OLDER));
  await loaders.load(loaders.key('en'));
  // The hook still holds the Latest's army: the older one's shows anyway.
  const view = render(loaded(latest.key('en'), 'fixture army in en'), loaders.key('en'), loaders);
  assert.deepEqual([view.value, view.loading], [`${OLDER.id} army in en`, false]);
  assert.equal(loaders.peek(loaders.key('es')), null, 'not a language it hasn\'t loaded');
});

test('nothing loads, or says it is loading, while disabled (Classic)', () => {
  const view = render(EMPTY, latest.key('en'), latest, false);
  assert.deepEqual([view.value, view.loading, view.load], [null, false, false]);
});
