// The version chosen in Settings, fetched anew when the next build's service
// worker takes over an open page, so that it works offline after a deploy
// (data/keepPinned.js). Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {VERSIONS_LIST} from '../army/versions.js';
import {KEEP_LOCK, keepPinned, keepPinnedOnUpdate, pinnedFiles} from './keepPinned.js';
import {versionLoaders} from './versionLoaders.js';

// A build's list, as it writes it (scripts/army/versions.mjs
// versionsListFile): the Latest, an older version in both languages, one in
// English only.
/** @param {string} id @param {string[]} langs */
const filesOf = (id, langs) => ({
  core: `/army/${id}/core.Co${id.slice(4, 8)}.json`,
  names: Object.fromEntries(langs.map((lang) => [lang, `/army/${id}/names.${lang}.Nm${id.slice(4, 8)}.json`])),
  search: Object.fromEntries(langs.map((lang) => [lang, `/army/${id}/search.${lang}.Sr${id.slice(4, 8)}.json`])),
});
const LATEST = {id: '20261221T111622Z', date: '2026-12-21', time: '11:16', version: '7.26355.310'};
const OLDER = {id: '20261217T155616Z', date: '2026-12-17', time: '15:56', version: '7.26351.308', files: filesOf('20261217T155616Z', ['en', 'es'])};
const ENGLISH = {id: '20261101T090000Z', date: '2026-11-01', time: '09:00', version: '7.26305.300', files: filesOf('20261101T090000Z', ['en'])};
/** @type {import('../state/armyVersion.js').Versions} */
const VERSIONS = [LATEST, OLDER, ENGLISH];

// Settings' choices: a version (null: the Latest), and a language.
/** @param {string | null} army @param {string} [language] */
const choosing = (army, language = 'en') => /** @type {import('../state/armyVersion.js').ChoiceState} */ ({prefs: {army, language}});

test('the files of the version chosen: its core, names and search index in the player\'s language', () => {
  assert.deepEqual(pinnedFiles(choosing(OLDER.id), VERSIONS, 'es'), [OLDER.files.core, OLDER.files.names.es, OLDER.files.search.es]);
  assert.deepEqual(pinnedFiles(choosing(OLDER.id), VERSIONS, 'en'), [OLDER.files.core, OLDER.files.names.en, OLDER.files.search.en]);
});

// A link's version is for the visit it opened (state/armyVersion.js): the
// next visit loads the one chosen in Settings, so that one is kept.
test('a link\'s version for this visit doesn\'t change the files kept: the ones chosen in Settings', () => {
  const onEnglish = {...choosing(OLDER.id), linkArmy: ENGLISH.id};
  assert.deepEqual(pinnedFiles(onEnglish, VERSIONS, 'es'), [OLDER.files.core, OLDER.files.names.es, OLDER.files.search.es]);
  const onOlder = {...choosing(null), linkArmy: OLDER.id};
  assert.deepEqual(pinnedFiles(onOlder, VERSIONS, 'es'), []);
});

test('a version without the player\'s language: its English files, the ones the app loads for it', () => {
  assert.deepEqual(pinnedFiles(choosing(ENGLISH.id), VERSIONS, 'es'), [ENGLISH.files.core, ENGLISH.files.names.en, ENGLISH.files.search.en]);
  const loaders = versionLoaders(ENGLISH, {en: async () => null});
  assert.equal(loaders.key('es'), loaders.key('en'));
});

test('no files on the Latest, for an id the list no longer has, or one it ships as its Latest (its files are modules)', () => {
  assert.deepEqual(pinnedFiles(choosing(null), VERSIONS, 'en'), []);
  assert.deepEqual(pinnedFiles(choosing('20260101T000000Z'), VERSIONS, 'en'), []);
  assert.deepEqual(pinnedFiles(choosing(LATEST.id), VERSIONS, 'en'), []);
});

// The site as the page reaches it: the list and each file as JSON, any other
// path index.html (worker/fallback.js, the worst a missing file can get).
// Records each request, with its options.
/**
 * @param {{list?: Response, answers?: Record<string, () => Promise<Response>>}} [how]
 */
function site({list, answers = {}} = {}) {
  /** @type {([string] | [string, RequestInit])[]} */
  const requests = [];
  const json = (/** @type {unknown} */ body) => new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}});
  const fetchFn = /** @type {typeof fetch} */ (async (input, init) => {
    const path = String(input);
    requests.push(init === undefined ? [path] : [path, init]);
    if (path === VERSIONS_LIST) return list ?? json(VERSIONS);
    if (answers[path]) return answers[path]();
    if (/^\/army\//.test(path)) return json({path});
    return new Response('<!doctype html>', {headers: {'content-type': 'text/html; charset=utf-8'}});
  });
  return {requests, fetchFn};
}

test('on the Latest nothing is fetched, not even the list', async () => {
  const {requests, fetchFn} = site();
  assert.deepEqual(await keepPinned(choosing(null), 'en', fetchFn), []);
  assert.deepEqual(requests, []);
});

test('an older version chosen: the list of the build served, never a copy kept, then that version\'s files', async () => {
  const {requests, fetchFn} = site();
  const files = [OLDER.files.core, OLDER.files.names.es, OLDER.files.search.es];
  assert.deepEqual(await keepPinned(choosing(OLDER.id), 'es', fetchFn), files);
  assert.deepEqual(requests, [[VERSIONS_LIST, {cache: 'no-cache'}], ...files.map((path) => [path])]);
});

test('an id the new build no longer lists: the list, and nothing else', async () => {
  const {requests, fetchFn} = site();
  assert.deepEqual(await keepPinned(choosing('20260101T000000Z'), 'en', fetchFn), []);
  assert.deepEqual(requests, [[VERSIONS_LIST, {cache: 'no-cache'}]]);
});

test('a list that isn\'t JSON (index.html, from a build without one) fetches nothing more', async () => {
  const {requests, fetchFn} = site({list: new Response('<!doctype html>', {headers: {'content-type': 'text/html'}})});
  await assert.rejects(keepPinned(choosing(OLDER.id), 'en', fetchFn), {message: `${VERSIONS_LIST}: 200 text/html, not an army data file`});
  assert.equal(requests.length, 1);
});

// A file's answer as the network gives it: its body comes only as it is
// read, and ends a moment later. `ended`: it was read to its end.
function downloading() {
  const file = {
    ended: false,
    response: new Response(new ReadableStream({
      async pull(c) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        c.enqueue(new Uint8Array([123, 125]));
        file.ended = true;
        c.close();
      },
    }, {highWaterMark: 0}), {headers: {'content-type': 'application/json'}}),
  };
  return file;
}

// Not when the answers start: the lock is held until the files are kept,
// so the next tab finds them there rather than downloading them again.
test('it ends once each file has downloaded to its end', async () => {
  const search = downloading();
  const {fetchFn} = site({answers: {[OLDER.files.search.en]: async () => search.response}});
  await keepPinned(choosing(OLDER.id), 'en', fetchFn);
  assert.ok(search.ended, 'the search index was downloaded before it ended');
});

// The lock is held until then too, so the next tab finds every file kept.
test('a file that fails (offline halfway) rejects once the others have downloaded to their end', async () => {
  const search = downloading();
  const {requests, fetchFn} = site({answers: {
    [OLDER.files.names.en]: async () => { throw new TypeError('Failed to fetch'); },
    [OLDER.files.search.en]: async () => search.response,
  }});
  await assert.rejects(keepPinned(choosing(OLDER.id), 'en', fetchFn), {message: 'Failed to fetch'});
  assert.equal(requests.length, 4);
  assert.ok(search.ended, 'the search index was downloaded before the rejection');
});

// A service worker container and a lock manager as a test drives them.
function browser() {
  /** @type {Record<string, () => Promise<unknown>>} */
  const listeners = {};
  /** @type {{name: string, release: () => void}[]} */
  const held = [];
  return {
    listeners,
    held,
    serviceWorker: {addEventListener: (/** @type {string} */ type, /** @type {() => Promise<unknown>} */ listener) => { listeners[type] = listener; }},
    // Runs the callback once the test releases the lock.
    locks: {request: (/** @type {string} */ name, /** @type {() => Promise<unknown>} */ callback) => new Promise((resolve) => { held.push({name, release: () => resolve(callback())}); })},
  };
}

test('when a new service worker takes over: the version chosen then is fetched, inside the lock, one tab at a time', async () => {
  const {listeners, held, serviceWorker, locks} = browser();
  const {requests, fetchFn} = site();
  let state = choosing(null);
  keepPinnedOnUpdate(() => state, {serviceWorker: /** @type {any} */ (serviceWorker), locks: /** @type {any} */ (locks), fetchFn});
  assert.deepEqual(requests, []);
  // Chosen after the page started, before the takeover.
  state = choosing(OLDER.id);
  const done = listeners.controllerchange();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(held.map((h) => h.name), [KEEP_LOCK]);
  assert.deepEqual(requests, [], 'nothing fetched before the lock is held');
  held[0].release();
  assert.deepEqual(await done, [OLDER.files.core, OLDER.files.names.en, OLDER.files.search.en]);
  assert.equal(requests.length, 4);
});

// The browser's languages (Node's: en-US) don't decide it.
test('when a new service worker takes over: the files in the language chosen in Settings, Spanish', async () => {
  const {listeners, serviceWorker} = browser();
  const {requests, fetchFn} = site();
  keepPinnedOnUpdate(() => choosing(OLDER.id, 'es'), {serviceWorker: /** @type {any} */ (serviceWorker), locks: null, fetchFn});
  const files = [OLDER.files.core, OLDER.files.names.es, OLDER.files.search.es];
  assert.deepEqual(await listeners.controllerchange(), files);
  assert.deepEqual(requests.slice(1), files.map((path) => [path]));
});

test('without Web Locks it runs at once; without a service worker nothing listens', async () => {
  const {listeners, serviceWorker} = browser();
  const {requests, fetchFn} = site();
  keepPinnedOnUpdate(() => choosing(OLDER.id), {serviceWorker: /** @type {any} */ (serviceWorker), locks: null, fetchFn});
  await listeners.controllerchange();
  assert.equal(requests.length, 4);
  assert.doesNotThrow(() => keepPinnedOnUpdate(() => choosing(OLDER.id), {serviceWorker: null, locks: null, fetchFn}));
});

test('a failure is logged, and the page goes on', async () => {
  const {listeners, serviceWorker} = browser();
  /** @type {string[]} */
  const warned = [];
  const fetchFn = /** @type {typeof fetch} */ (async () => { throw new TypeError('Failed to fetch'); });
  keepPinnedOnUpdate(() => choosing(OLDER.id), {serviceWorker: /** @type {any} */ (serviceWorker), locks: null, fetchFn, warn: (line) => warned.push(line)});
  assert.deepEqual(await listeners.controllerchange(), []);
  assert.deepEqual(warned, ['Army data: the version chosen in Settings may not load offline before the next visit online: Failed to fetch']);
});

test('a lock that is refused is logged the same, and nothing is fetched', async () => {
  const {listeners, serviceWorker} = browser();
  const {requests, fetchFn} = site();
  /** @type {string[]} */
  const warned = [];
  const locks = {request: async () => { throw new DOMException('The request was denied.', 'SecurityError'); }};
  keepPinnedOnUpdate(() => choosing(OLDER.id), {serviceWorker: /** @type {any} */ (serviceWorker), locks: /** @type {any} */ (locks), fetchFn, warn: (line) => warned.push(line)});
  assert.deepEqual(await listeners.controllerchange(), []);
  assert.deepEqual(warned, ['Army data: the version chosen in Settings may not load offline before the next visit online: The request was denied.']);
  assert.deepEqual(requests, []);
});
