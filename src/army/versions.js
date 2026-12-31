// Where a build writes the files of each older version of the army data
// (scripts/army/versions.mjs) and the site's Worker serves them
// (worker/armyFiles.js): /army/<id>/<file>.<hash>.json, under dist/.
// wrangler.jsonc (run_worker_first) and the service worker's rule for them
// (scripts/army/versions.mjs VERSIONS_CACHE) can't import it and write the
// same path; their tests check that it is this one.
export const VERSIONS_DIR = 'army';

// Whether an answer for one of those paths is the file: a 2xx that is JSON.
// Not index.html, the site's answer for any other path it has no file for
// (worker/fallback.js), nor a 404. The Worker serves only such a file
// (worker/armyFiles.js), and the app takes nothing else for one
// (data/fetchJson.js); the service worker's rule writes the same check, as
// it can't import it.
/** @param {Response} response */
export const isVersionFile = (response) => response.ok && /^application\/json\b/.test(response.headers.get('content-type') ?? '');

// The build's list of the versions it ships, as `virtual:army-versions`
// has it, also written as a file (vite.config.js): what a page still running
// the last build reads when this one's service worker takes over
// (data/keepPinned.js), and the site's Worker reads for a link's card on an
// older version (worker/linkCards.js). It changes with each build under the
// same name, so it isn't under VERSIONS_DIR: out of reach of the Worker's
// immutable header (worker/armyFiles.js), and of the service worker's rule
// for the files (scripts/army/versions.mjs VERSIONS_CACHE), which would
// keep the first copy for good. No other rule matches it, and it isn't
// precached (no .json is): the page gets the build now served.
export const VERSIONS_LIST = '/army-versions.json';
