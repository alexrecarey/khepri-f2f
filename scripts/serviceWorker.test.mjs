// Run with: yarn test:js
// The service worker's rule for the language files (serviceWorker.mjs): it
// keeps and uses only the file, not a 404 or the index.html a cache can
// still hold under a file's name, and reads past the browser's cache only
// for that index.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LANGUAGE_CACHE} from './serviceWorker.mjs';

// Each function as the service worker has it: its text, made again where
// nothing of this module is in scope.
const inServiceWorker = (/** @type {Function} */ f) => new Function(`return ${f}`)();
const script = () => new Response('export default {};', {headers: {'content-type': 'text/javascript'}});
const index = () => new Response('<!doctype html>', {headers: {'content-type': 'text/html'}});
const notFound = () => new Response('Not found', {status: 404, headers: {'content-type': 'text/plain;charset=UTF-8', 'cache-control': 'no-store'}});
const FILE = 'https://example.com/assets/lang-names.en-BNagOZiL.js';

test('the rule is for the language files only', () => {
  const urlPattern = inServiceWorker(LANGUAGE_CACHE.urlPattern);
  const at = (/** @type {string} */ path) => ({url: new URL(`https://example.com${path}`)});
  // vite.config.js LANG_CHUNKS: lang-<what>.<lang>-<hash>.js
  for (const path of ['/assets/lang-names.es-n2hLpOPf.js', '/assets/lang-search.en-BpSUzjRZ.js']) assert.ok(urlPattern(at(path)), path);
  for (const path of ['/assets/index-YwnqMkCq.js', '/assets/army-core-CNRBIiVP.js', '/lang-names.es.js']) assert.ok(!urlPattern(at(path)), path);
});

test('the service worker keeps a language file, and only that: not a 404, nor index.html under its name', async () => {
  const cacheWillUpdate = inServiceWorker(LANGUAGE_CACHE.options.plugins[0].cacheWillUpdate);
  const file = script();
  assert.equal(await cacheWillUpdate({response: file}), file);
  const charset = new Response('', {headers: {'content-type': 'application/javascript; charset=utf-8'}});
  assert.equal(await cacheWillUpdate({response: charset}), charset);
  assert.equal(await cacheWillUpdate({response: index()}), null);
  assert.equal(await cacheWillUpdate({response: notFound()}), null);
});

test('a copy of index.html kept under a language file\'s name isn\'t used: the file is fetched again', async () => {
  const cachedResponseWillBeUsed = inServiceWorker(LANGUAGE_CACHE.options.plugins[0].cachedResponseWillBeUsed);
  const file = script();
  assert.equal(await cachedResponseWillBeUsed({cachedResponse: file}), file);
  assert.equal(await cachedResponseWillBeUsed({cachedResponse: index()}), null);
  // Nothing kept: the network, as before.
  assert.equal(await cachedResponseWillBeUsed({cachedResponse: undefined}), null);
});

test('a file is fetched through the browser\'s cache, which a first visit fills for the next one offline; only index.html is asked of the site again, past it', async (t) => {
  const fetchDidSucceed = inServiceWorker(LANGUAGE_CACHE.options.plugins[0].fetchDidSucceed);
  // The default cache mode: no fetch options of the rule's own.
  assert.ok(!('fetchOptions' in LANGUAGE_CACHE.options));
  /** @type {[string, RequestInit | undefined][]} */
  const asked = [];
  /** @type {() => Promise<Response>} */
  let site = async () => script();
  t.mock.method(globalThis, 'fetch', async (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
    asked.push([url, init]);
    return site();
  });
  const request = new Request(FILE);
  // The file, and the site's 404 for a name it doesn't have: as they came.
  for (const response of [script(), notFound()]) assert.equal(await fetchDidSucceed({request, response}), response);
  assert.deepEqual(asked, []);
  // index.html, from the browser's cache: the site is asked, past it, and
  // its answer is the page's (the file, or a 404 that isn't kept).
  const healed = await fetchDidSucceed({request, response: index()});
  assert.equal(healed.headers.get('content-type'), 'text/javascript');
  assert.deepEqual(asked, [[FILE, {cache: 'no-cache'}]]);
  site = async () => notFound();
  assert.equal((await fetchDidSucceed({request, response: index()})).status, 404);
  // Offline, that fetch fails, and so does the page's: it never gets the
  // index.html for the file, and nothing is kept.
  const offline = new TypeError('Failed to fetch');
  site = async () => { throw offline; };
  await assert.rejects(fetchDidSucceed({request, response: index()}), offline);
});
