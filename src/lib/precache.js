// The largest file the PWA precaches for offline use (vite.config.js
// maximumFileSizeToCacheInBytes). Workbox leaves a bigger file out with only
// a warning, which silently breaks offline use: the build check
// (scripts/check-build.mjs) holds every built file to it, and the army check
// (army/invariants.js armyChunkProblems) holds a release's army data to it
// before the release can go live. A module of its own, which imports
// nothing: vite.config.js reads it without loading the army code.
export const PRECACHE_MAX_BYTES = 4 * 1024 * 1024;

/** @param {number} bytes */
export const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
