// Run with: yarn test:js
// The answer for a path the assets don't have (fallback.js): under /assets/
// a 404 nobody keeps, any other path the app's index.html; and index.js,
// which gives it each path it has no answer of its own for.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BUILD_FILES_PATH, fallback} from './fallback.js';
import './testModules.mjs';

const INDEX = '<!doctype html><title>Infinity the Calculator</title>';
const INDEX_HEADERS = {etag: '"index"', 'content-type': 'text/html', 'cache-control': 'public, max-age=0, must-revalidate'};

// The assets binding with no not_found_handling (wrangler.jsonc): index.html
// at /, a 304 when the browser's ETag is its own, a 405 to another method,
// a 404 for a path it doesn't have. Each request it gets is kept.
/** @type {Request[]} */
const asked = [];
const env = /** @type {Env} */ (/** @type {unknown} */ ({
  ASSETS: {
    fetch: async (/** @type {Request} */ request) => {
      asked.push(request);
      if (new URL(request.url).pathname !== '/') return new Response(null, {status: 404});
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, {status: 405});
      if (request.headers.get('if-none-match') === INDEX_HEADERS.etag) return new Response(null, {status: 304, headers: INDEX_HEADERS});
      return new Response(request.method === 'HEAD' ? null : INDEX, {headers: INDEX_HEADERS});
    },
  },
}));
const at = (/** @type {string} */ path, /** @type {RequestInit} */ init = {}) => new Request(`https://example.com${path}`, init);

test('a build file the build doesn\'t have is a 404 nobody keeps, whatever the request', async () => {
  asked.length = 0;
  // An older build's script and style, the engine, a font; the folder itself.
  for (const name of ['index-deadbeef.js', 'index-deadbeef.css', 'khepri_engine_bg-deadbeef.wasm', 'font-deadbeef.woff2', '']) {
    // HEAD; a browser that kept index.html under the name asks with its ETag.
    for (const init of [{}, {method: 'HEAD'}, {method: 'POST'}, {headers: {'if-none-match': INDEX_HEADERS.etag}}]) {
      const res = await fallback(at(`${BUILD_FILES_PATH}${name}`, init), env);
      assert.deepEqual([res.status, res.headers.get('cache-control')], [404, 'no-store'], name);
      assert.doesNotMatch(await res.text(), /<title>/, name);
    }
  }
  assert.equal(asked.length, 0);
});

test('any other path the assets don\'t have is the app\'s index.html, as their single-page fallback answered it', async () => {
  asked.length = 0;
  // An app path, one with a trailing slash, /assets with no slash, a crest
  // that isn't one (index.js).
  for (const path of ['/nope', '/some/app/path/', '/assets', '/crests/Not.A.Slug']) {
    const res = await fallback(at(`${path}?mode=matchup`, {headers: {accept: 'text/html'}}), env);
    assert.equal(await res.text(), INDEX, path);
    assert.deepEqual([res.status, Object.fromEntries(res.headers)], [200, INDEX_HEADERS], path);
  }
  // Asked for /, with the browser's method and headers.
  assert.deepEqual(asked.map((r) => [new URL(r.url).pathname, r.method, r.headers.get('accept')]), Array(4).fill(['/', 'GET', 'text/html']));
  assert.equal((await fallback(at('/nope', {method: 'HEAD'}), env)).status, 200);
  assert.equal((await fallback(at('/nope', {headers: {'if-none-match': INDEX_HEADERS.etag}}), env)).status, 304);
  for (const method of ['POST', 'OPTIONS']) assert.equal((await fallback(at('/nope', {method}), env)).status, 405, method);
});

test('the Worker answers with it each path it has no answer of its own for: a build file, an app path, a crest that isn\'t one', async () => {
  const {default: worker} = await import('./index.js');
  const ctx = /** @type {ExecutionContext} */ (/** @type {unknown} */ ({waitUntil: () => {}}));
  const missing = await worker.fetch(at(`${BUILD_FILES_PATH}index-deadbeef.js`), env, ctx);
  assert.deepEqual([missing.status, missing.headers.get('cache-control')], [404, 'no-store']);
  for (const path of ['/nope', '/crests/Not.A.Slug']) {
    const res = await worker.fetch(at(path), env, ctx);
    assert.deepEqual([res.status, await res.text()], [200, INDEX], path);
  }
});

test('wrangler.jsonc has no single-page fallback and leaves the build\'s files to the assets, which public/_headers keeps a year', async () => {
  const config = JSON.parse((await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(config.assets.not_found_handling, undefined);
  assert.ok(!config.assets.run_worker_first.some((/** @type {string} */ p) => p.startsWith(BUILD_FILES_PATH)));
  const headers = await readFile(new URL('../public/_headers', import.meta.url), 'utf8');
  assert.match(headers, new RegExp(`^${BUILD_FILES_PATH}\\*\\n\\s+Cache-Control: public, max-age=31536000, immutable$`, 'm'));
});
