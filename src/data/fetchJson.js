// An older army version's file (/army/<id>/<file>.<hash>.json:
// scripts/army/versions.mjs), as the app fetches it, and the site's Worker
// reads it for a link's card (worker/linkCards.js): its JSON, or a
// rejection when the answer isn't the file (army/versions.js
// isVersionFile); the build's list of versions too (army/versions.js
// VERSIONS_LIST). Offline and not kept by the service worker, or after a
// deploy removed the build's files under a tab left open, the load fails,
// its loader forgets it (lib/lazyOnce.js), and the screen offers to try
// again or to use the Latest (ui/ArmyNotice.jsx).
import {isVersionFile} from '../army/versions.js';

// What gets a file by its path: fetch in the app, the site's assets in the
// Worker.
/** @typedef {(path: string) => Promise<Response>} FetchPath */

/**
 * The answer for `path`, once it is the file; data/keepPinned.js reads only
 * its bytes, so that the service worker keeps it.
 * @param {string} path
 * @param {FetchPath} [fetchFn]
 */
export async function fetchFile(path, fetchFn = fetch) {
  const response = await fetchFn(path);
  if (!isVersionFile(response)) {
    throw new Error(`${path}: ${response.status} ${response.headers.get('content-type') ?? 'with no content type'}, not an army data file`);
  }
  return response;
}

/**
 * @param {string} path
 * @param {FetchPath} [fetchFn]
 * @returns {Promise<any>}
 */
export const fetchJson = async (path, fetchFn = fetch) => (await fetchFile(path, fetchFn)).json();

/**
 * A loader for each of `paths` (a version's files by language), each
 * fetching its file.
 * @param {Record<string, string>} paths
 * @returns {Record<string, () => Promise<any>>}
 */
export const fetchEach = (paths) => Object.fromEntries(Object.entries(paths).map(([lang, path]) => [lang, () => fetchJson(path)]));
