// Where a build writes the files of each older version of the army data
// (scripts/army/versions.mjs) and the site's Worker serves them
// (worker/armyFiles.js): /army/<id>/<file>.<hash>.json, under dist/.
// wrangler.jsonc (run_worker_first) and the service worker's rule for them
// (scripts/army/versions.mjs VERSIONS_CACHE) can't import it and write the
// same path; their tests check that it is this one.
export const VERSIONS_DIR = 'army';
