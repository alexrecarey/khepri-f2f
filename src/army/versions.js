// Where a build writes the files of each older version of the army data
// (scripts/army/versions.mjs) and the site's Worker serves them
// (worker/armyFiles.js): /army/<id>/<file>.<hash>.json, under dist/.
// wrangler.jsonc (run_worker_first) and the service worker's rule for them
// (scripts/army/versions.mjs VERSIONS_CACHE) can't import it and write the
// same path; their tests check that it is this one.
export const VERSIONS_DIR = 'army';

// Whether an answer for one of those paths is the file: a 2xx that is JSON.
// Not the index.html the site's assets answer a missing path with, nor a
// 404. The Worker serves only such a file (worker/armyFiles.js), and the app
// takes nothing else for one (data/fetchJson.js); the service worker's rule
// writes the same check, as it can't import it.
/** @param {Response} response */
export const isVersionFile = (response) => response.ok && /^application\/json\b/.test(response.headers.get('content-type') ?? '');
