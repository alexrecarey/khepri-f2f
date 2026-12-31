// The files of the older army versions (scripts/army/versions.mjs), static
// assets under /army/. This Worker answers for them (wrangler.jsonc
// run_worker_first) so that a path that isn't one gets a 404 that nobody
// keeps. Otherwise a missing path would get the app's index.html and a 200
// (fallback.js), and the browser and the service worker would keep that as
// the file.
import {VERSIONS_DIR, isVersionFile} from '../src/army/versions.js';
import {IMMUTABLE, notFound} from './cacheControl.js';

export const VERSIONS_PATH = `/${VERSIONS_DIR}/`;
// The browser's conditions, which the assets would answer with a 304, and a
// 304 doesn't say whether the file is JSON. With no single-page fallback
// (wrangler.jsonc) the assets answer a missing path with a 404 whatever its
// conditions, so this now only costs a file's 304.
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
  if (!isVersionFile(asset)) return notFound();
  const sent = new Headers(asset.headers);
  // Named by their content, so a file never changes under its name. Set
  // here, on what the check above finds is a file, rather than by path in
  // public/_headers.
  sent.set('cache-control', IMMUTABLE);
  return new Response(asset.body, {status: asset.status, headers: sent});
}
