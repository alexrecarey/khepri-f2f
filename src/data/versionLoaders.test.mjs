// The army data and the search index load by version and language
// (data/versionLoaders.js). Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {versionLoaders} from './versionLoaders.js';

const LATEST = {id: 'fixture', date: '2026-12-17'};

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

// useLazy loads again when its key changes: a version or a language.
test('each version and language has a key of its own', () => {
  const latest = versionLoaders(LATEST, counting().byLang);
  const older = versionLoaders({id: '20261101T000000Z', date: '2026-11-01'}, counting().byLang);
  const keys = [latest.key('en'), latest.key('es'), older.key('en'), older.key('es')];
  assert.equal(new Set(keys).size, 4);
});
