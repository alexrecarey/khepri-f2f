// The army data and the search index load by version and language
// (data/versionLoaders.js); an older version's files by fetch
// (data/fetchJson.js). Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchJson} from './fetchJson.js';
import {loadersOnCore, versionLoaders} from './versionLoaders.js';

const LATEST = {id: 'fixture', date: '2026-12-17', time: '15:56', version: '7.26351.308'};
const OLDER = {id: '20261101T000000Z', date: '2026-11-01', time: '09:00', version: '7.26305.300'};

// A loader per language that counts its calls, and fails when `fails` says so.
/** @param {(lang: string, call: number) => boolean} [fails] */
function counting(fails = () => false) {
  const calls = {en: 0, es: 0};
  const load = (lang) => async () => {
    calls[lang]++;
    if (fails(lang, calls[lang])) throw new Error(`offline (${lang})`);
    return `army in ${lang}`;
  };
  return {calls, byLang: {en: load('en'), es: load('es')}};
}

test('each language of a version loads once, on first use, and is shared', async () => {
  const {calls, byLang} = counting();
  const armies = versionLoaders(LATEST, byLang);
  assert.equal(await armies.load(armies.key('es')), 'army in es');
  assert.equal(await armies.load(armies.key('es')), 'army in es');
  assert.deepEqual(calls, {en: 0, es: 1});
});

test('a rejected load is retried on the next use, and the other language is not touched', async () => {
  const {calls, byLang} = counting((lang, n) => lang === 'es' && n === 1);
  const armies = versionLoaders(LATEST, byLang);
  await assert.rejects(armies.load(armies.key('es')), /offline \(es\)/);
  assert.equal(await armies.load(armies.key('es')), 'army in es');
  assert.equal(await armies.load(armies.key('es')), 'army in es');
  assert.deepEqual(calls, {en: 0, es: 2});
});

test('a language with no loader loads English, under English\'s key', async () => {
  const {calls, byLang} = counting();
  const armies = versionLoaders(LATEST, byLang);
  assert.equal(armies.key('fr'), armies.key('en'));
  assert.equal(await armies.load(armies.key('fr')), 'army in en');
  assert.deepEqual(calls, {en: 1, es: 0});
});

// The army: a core shared by every language, and each language's names
// (data/army.js). Offline, the core fails and English's names arrive;
// online, Try again fetches the core alone.
test('a version built on a shared core: after the core failed, a retry loads the core again and not the names it had', async () => {
  let cores = 0;
  const loadCore = async () => {
    cores++;
    if (cores === 1) throw new Error('offline (core)');
    return 'core';
  };
  const {calls, byLang} = counting();
  const armies = versionLoaders(OLDER, loadersOnCore(loadCore, byLang, (core, names, lang) => `${core} + ${names} (${lang})`));
  await assert.rejects(armies.load(armies.key('en')), /offline \(core\)/);
  assert.equal(await armies.load(armies.key('en')), 'core + army in en (en)');
  assert.deepEqual([cores, calls.en], [2, 1]);
  // Another language: the core it has, and that language's names.
  assert.equal(await armies.load(armies.key('es')), 'core + army in es (es)');
  assert.deepEqual([cores, calls.es], [2, 1]);
});

// useVersion loads again when its key changes: a version or a language.
test('each version and language has a key of its own', () => {
  const latest = versionLoaders(LATEST, counting().byLang);
  const older = versionLoaders(OLDER, counting().byLang);
  const keys = [latest.key('en'), latest.key('es'), older.key('en'), older.key('es')];
  assert.equal(new Set(keys).size, 4);
});

// useVersion (data/useLazy.js) shows a value only for a key its version owns.
test('a version owns its keys, in each of its languages, and no other version\'s', () => {
  const latest = versionLoaders(LATEST, counting().byLang);
  const older = versionLoaders(OLDER, {en: async () => 'army in en'});
  assert.ok(latest.owns(latest.key('en')) && latest.owns(latest.key('es')));
  assert.ok(!latest.owns(older.key('en')));
  assert.ok(!older.owns(latest.key('es')));
  // Nothing loaded yet.
  assert.ok(!latest.owns(null));
  // The older one has English names only: Spanish loads them, under its key.
  assert.ok(older.owns(older.key('es')));
});

// An older version's file, as the site's Worker or assets answer for it.
/** @param {string} body @param {{status?: number, type?: string}} [how] */
const answer = (body, {status = 200, type = 'application/json'} = {}) => new Response(body, {status, headers: {'content-type': type}});
const PATH = '/army/20261101T000000Z/core.AbCd1234.json';

test('an older version\'s file loads as JSON; any other answer fails: index.html (the site\'s answer for any other path it has no file for), a 404, JSON that doesn\'t parse', async () => {
  const fetching = (/** @type {Response} */ response) => /** @type {typeof fetch} */ (async () => response);
  assert.deepEqual(await fetchJson(PATH, fetching(answer('{"units":[]}', {type: 'application/json; charset=utf-8'}))), {units: []});
  await assert.rejects(fetchJson(PATH, fetching(answer('<!doctype html>', {type: 'text/html; charset=utf-8'}))),
    {message: `${PATH}: 200 text/html; charset=utf-8, not an army data file`});
  await assert.rejects(fetchJson(PATH, fetching(answer('Not found', {status: 404}))), {message: `${PATH}: 404 application/json, not an army data file`});
  await assert.rejects(fetchJson(PATH, fetching(answer('{"units":'))), SyntaxError);
});

test('a version whose file isn\'t JSON fails to load, and loads on the next use once it is', async () => {
  /** @type {Response[]} */
  const answers = [answer('<!doctype html>', {type: 'text/html'}), answer('"army in en"')];
  const fetchFn = /** @type {typeof fetch} */ (async () => /** @type {Response} */ (answers.shift()));
  const older = versionLoaders(OLDER, {en: () => fetchJson(PATH, fetchFn)});
  await assert.rejects(older.load(older.key('en')), /not an army data file/);
  assert.equal(await older.load(older.key('en')), 'army in en');
  assert.equal(answers.length, 0);
});
