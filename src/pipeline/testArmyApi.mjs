// A fake of Corvus Belli's Army API for the tests of the download
// (armyApi.test.mjs) and of the updater Worker (updater/): every file a
// snapshot holds, the fixture's three armies as they came (fixtures/raw.json)
// and a small army of the same version for each of the others.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {ARMY_API, FACTIONS, apiEtag} from './armyApi.js';
import {factionPath, isMetadataPath, metadataPath, snapshotPaths} from './snapshot.js';

/** @type {Record<string, import('./raw.js').RawLanguage>} */
export const RAW = JSON.parse(readFileSync(new URL('fixtures/raw.json', import.meta.url), 'utf8'));
export const LANGS = ['en', 'es'];
/** Every file the API serves, by API path. */
export const SERVED = new Map(LANGS.flatMap((lang) => [
  /** @type {[string, string]} */ ([metadataPath(lang), JSON.stringify(RAW[lang].metadata)]),
  ...FACTIONS.map((f) => /** @type {[string, string]} */ ([factionPath(lang, f),
    JSON.stringify(RAW[lang].factions[f] ?? {version: RAW[lang].factions[101].version, units: [{id: f}]})])),
]));
export const PATHS = snapshotPaths({languages: LANGS, factions: FACTIONS});

/**
 * The API: `served` by path, with `status` for any path it names. As Corvus
 * Belli's answers (armyApi.js): a metadata file has Express's ETag and
 * answers If-None-Match with 304 (unless `ignoresEtags`); an army's file has
 * its MD5 as ETag and always comes back whole. Records each request.
 * @param {Map<string, string>} served
 * @param {{status?: Record<string, number>, ignoresEtags?: boolean}} [how]
 */
export function fakeApi(served, {status = {}, ignoresEtags = false} = {}) {
  /** @type {{path: string, etag: string | null}[]} */
  const asked = [];
  /** @type {typeof fetch} */
  const fetchFn = async (url, init) => {
    const path = String(url).slice(ARMY_API.length + 1);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Origin'), 'https://infinityuniverse.com');
    asked.push({path, etag: headers.get('If-None-Match')});
    if (status[path]) return new Response('nope', {status: status[path], statusText: 'Internal Server Error'});
    const text = served.get(path);
    if (text === undefined) return new Response('', {status: 404, statusText: 'Not Found'});
    if (!isMetadataPath(path)) return new Response(text, {headers: {etag: `"${createHash('md5').update(text).digest('hex')}"`}});
    const etag = await apiEtag(text);
    if (!ignoresEtags && headers.get('If-None-Match') === etag) return new Response(null, {status: 304, headers: {etag}});
    return new Response(text, {headers: {etag}});
  };
  return {fetch: fetchFn, asked};
}
