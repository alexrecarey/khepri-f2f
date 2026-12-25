// Run with: yarn test:js
// The older army versions' files as the Worker serves them (armyFiles.js):
// a file is kept a year, and a path that isn't one is a 404 nobody keeps,
// where the assets alone would answer index.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {VERSIONS_DIR} from '../src/army/versions.js';
import {VERSIONS_PATH, armyFile} from './armyFiles.js';
import {IMMUTABLE} from './cacheControl.js';

const FILE = `${VERSIONS_PATH}20261214T090000Z/core.AbCd_123.json`;
const JSON_TEXT = '{"factions":[]}';
const INDEX = '<!doctype html><title>Infinity the Calculator</title>';

// The assets binding as wrangler.jsonc sets it up: the file at its path,
// index.html for any other (single-page-application), a 304 when the
// browser's ETag is the answer's. Each request it gets is kept.
const assets = () => {
  /** @type {Request[]} */
  const asked = [];
  return {
    asked,
    env: /** @type {Env} */ (/** @type {unknown} */ ({
      ASSETS: {
        fetch: async (/** @type {Request} */ request) => {
          asked.push(request);
          const file = new URL(request.url).pathname === FILE;
          const etag = file ? '"core"' : '"index"';
          const headers = {etag, 'content-type': file ? 'application/json' : 'text/html; charset=utf-8', 'cache-control': 'public, max-age=0, must-revalidate'};
          if (request.headers.get('if-none-match') === etag) return new Response(null, {status: 304, headers});
          return new Response(request.method === 'HEAD' ? null : file ? JSON_TEXT : INDEX, {headers});
        },
      },
    })),
  };
};
const get = (/** @type {string} */ path, /** @type {Record<string, string>} */ headers = {}) => new Request(`https://example.com${path}`, {headers});

test('a file is served as the assets have it, kept for a year', async () => {
  const {env} = assets();
  const res = await armyFile(get(FILE), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), JSON_TEXT);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(res.headers.get('cache-control'), IMMUTABLE);
  assert.equal(res.headers.get('etag'), '"core"');
  const head = await armyFile(new Request(`https://example.com${FILE}`, {method: 'HEAD'}), env);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('cache-control'), IMMUTABLE);
});

test('a path that isn\'t a file is a 404 nobody keeps, not the index.html the assets answer', async () => {
  const {env} = assets();
  for (const path of [`${VERSIONS_PATH}20261214T090000Z/core.gone1234.json`, VERSIONS_PATH, `${VERSIONS_PATH}x`]) {
    const res = await armyFile(get(path), env);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('cache-control'), 'no-store', path);
    assert.doesNotMatch(await res.text(), /<title>/, path);
  }
});

test('the browser\'s conditions don\'t reach the assets: a copy of index.html kept under a file\'s path gets a 404, not a 304', async () => {
  const {env, asked} = assets();
  const kept = await armyFile(get(`${VERSIONS_PATH}20261214T090000Z/core.gone1234.json`, {'if-none-match': '"index"'}), env);
  assert.equal(kept.status, 404);
  // A file's copy is sent again whole: rare, as it is kept for a year.
  const file = await armyFile(get(FILE, {'if-none-match': '"core"', 'if-modified-since': 'Tue, 22 Dec 2026 10:00:00 GMT', accept: 'application/json'}), env);
  assert.equal(file.status, 200);
  assert.equal(await file.text(), JSON_TEXT);
  assert.deepEqual(asked.map((r) => [r.headers.get('if-none-match'), r.headers.get('if-modified-since')]), [[null, null], [null, null]]);
  assert.equal(asked[1].headers.get('accept'), 'application/json', 'the other headers go through');
});

test('wrangler.jsonc sends /army/* to the Worker first, VERSIONS_DIR\'s path', async () => {
  const config = JSON.parse((await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(VERSIONS_PATH, `/${VERSIONS_DIR}/`);
  assert.ok(config.assets.run_worker_first.includes(`${VERSIONS_PATH}*`));
});
