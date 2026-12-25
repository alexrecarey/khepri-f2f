// The files of the older army versions (scripts/army/versions.mjs), static
// assets under /army/. This Worker answers for them (wrangler.jsonc
// run_worker_first) so that a path that isn't one gets a 404 that nobody
// keeps. On their own, the assets answer a missing path with index.html and
// a 200 (the single-page app), and the browser and the service worker would
// keep that as the file.
import {VERSIONS_DIR} from '../src/army/versions.js';
import {IMMUTABLE} from './cacheControl.js';

export const VERSIONS_PATH = `/${VERSIONS_DIR}/`;
// The browser's conditions, which the assets would answer with a 304, and a
// 304 doesn't say whether the file is JSON: a copy of index.html kept under
// a file's path would be kept again.
const CONDITIONS = ['if-none-match', 'if-modified-since'];

/**
 * The answer to a GET or HEAD under VERSIONS_PATH: the file, if it is one
 * (JSON), else a 404.
 * @param {Request} request
 * @param {Env} env
 * @returns {Promise<Response>}
 */
export async function armyFile(request, env) {
  const headers = new Headers(request.headers);
  for (const name of CONDITIONS) headers.delete(name);
  const asset = await env.ASSETS.fetch(new Request(request, {headers}));
  if (!asset.ok || !/^application\/json\b/.test(asset.headers.get('content-type') ?? '')) {
    return new Response('Not found', {status: 404, headers: {'cache-control': 'no-store'}});
  }
  const sent = new Headers(asset.headers);
  // Named by their content, so a file never changes under its name. Set
  // here, on what the check above finds is a file, rather than by path in
  // public/_headers.
  sent.set('cache-control', IMMUTABLE);
  return new Response(asset.body, {status: asset.status, headers: sent});
}
