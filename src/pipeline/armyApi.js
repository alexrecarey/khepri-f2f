// Corvus Belli's Army API (api.corvusbelli.com/army), where every snapshot
// (snapshot.js) comes from, and the one way to download one:
// scripts/fetch-army.mjs and the updater Worker (updater/) both call
// downloadSnapshot, each with its own fetch and store. Nothing else asks the
// API.
//
// The API rejects requests without an `Origin: https://infinityuniverse.com`
// header, which browsers cannot set, so this runs in a script or a Worker.
// Its ETag is the one Express makes: the body's length in hex and its SHA-1
// (base64, cut to 27 characters); and it answers If-None-Match with 304 Not
// Modified (both seen 2026-12-22). So a file the last snapshot holds is asked
// for with the ETag of that file's text, and comes back only when it
// changed: a check that finds nothing new costs one empty answer per file.
// Should the API stop answering 304, each file comes back whole and is
// compared with the last snapshot's by its hash: more bytes, the same result.
import {LANGUAGES} from './buildArmy.js';
import {checkEnvelope, checkFile, fileDigest, makeManifest, sameFile, snapshotId, snapshotKey, snapshotPaths} from './snapshot.js';

export const ARMY_API = 'https://api.corvusbelli.com/army';
const HEADERS = {Origin: 'https://infinityuniverse.com', Accept: 'application/json'};
// A request that takes longer has failed: a run never hangs on one.
const TIMEOUT_MS = 30_000;
// Every vanilla army and sectorial, in id order (as buildArmy reads them).
// Reinforcements groups (ids ending in 99) and the Contracted Back-Up
// pseudo-factions (998/999) are left out.
export const FACTIONS = [
  101, 102, 103, 104, 105, 106, 107,       // PanOceania
  201, 202, 204, 205,                      // Yu Jing
  301, 302, 303, 304, 305, 306,            // Ariadna
  401, 402, 403, 404,                      // Haqqislam
  501, 502, 503, 504,                      // Nomads
  601, 602, 603, 604, 605,                 // Combined Army
  701, 702, 703,                           // ALEPH
  801,                                     // Tohaa
  901, 902, 904, 905, 908, 909,            // Non-Aligned Armies
  1001, 1002, 1003,                        // O-12
  1101, 1102, 1103,                        // JSA
];

/** @typedef {import('./snapshot.js').Snapshot} Snapshot */
/** @typedef {import('./snapshot.js').Get} Get */

/**
 * The ETag the API sends with `text` (Express's).
 * @param {string} text
 */
export async function apiEtag(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
  return `"${bytes.length.toString(16)}-${btoa(String.fromCharCode(...hash)).slice(0, 27)}"`;
}

/**
 * One of the API's files, or null when it is still the one `etag` names.
 * @param {typeof fetch} fetchFn
 * @param {string} path an API path (snapshot.js snapshotPaths)
 * @param {string | null} etag
 * @returns {Promise<string | null>}
 */
async function apiFile(fetchFn, path, etag) {
  const url = `${ARMY_API}/${path}`;
  const res = await fetchFn(url, {headers: etag ? {...HEADERS, 'If-None-Match': etag} : HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS)});
  if (etag && res.status === 304) return null;
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.text();
}

/**
 * @typedef {object} Baseline the snapshot a download is compared with
 * @property {Snapshot} snapshot
 * @property {Get} get the store that holds it
 */

/**
 * A file of the baseline, checked against its manifest: a file cut short or
 * edited is never sent as an ETag, nor copied into a new snapshot.
 * @param {Baseline} baseline
 * @param {string} path
 */
async function baselineFile({snapshot, get}, path) {
  const text = await get(snapshotKey(snapshot.id, path));
  await checkFile(snapshot, path, text);
  return text;
}

/**
 * Downloads the API's files as a new snapshot into a store: one file at a
 * time, each checked (JSON, with its envelope: an error page or a cut answer
 * stops the download), then the manifest, last, so a snapshot with a
 * manifest is whole.
 *
 * With a baseline (the newest snapshot there is), each file it holds is asked
 * for with its ETag, and nothing is written unless something changed: then the
 * files the API sent go in as they came and the others are copied from the
 * baseline, which holds the same bytes. Without one, every file is downloaded.
 * A snapshot never changes once written: an id the store holds stops it.
 * @param {{fetch: typeof fetch, get: Get, put: (key: string, text: string) => Promise<void>}} io
 *   the API's fetch, and the store the snapshot goes to (`get` rejects for a
 *   key it doesn't hold)
 * @param {string} fetchedAt now, as an ISO timestamp: the snapshot's id and date
 * @param {Baseline | null} [baseline]
 * @returns {Promise<{snapshot: Snapshot | null, changed: string[]}>} the new
 *   snapshot, or null when nothing changed since the baseline; the API paths
 *   whose file isn't the baseline's (every one without a baseline)
 */
export async function downloadSnapshot({fetch: fetchFn, get, put}, fetchedAt, baseline = null) {
  const id = snapshotId(fetchedAt);
  const manifestKey = snapshotKey(id, 'manifest');
  if (await get(manifestKey).then(() => true, () => false)) throw new Error(`${manifestKey} is already there: snapshots never change`);
  const base = {fetchedAt, languages: ['en', ...LANGUAGES], factions: FACTIONS};
  const paths = snapshotPaths(base);
  const held = baseline?.snapshot.manifest.files ?? {};
  /** @type {string[]} */
  const changed = [];
  for (const path of paths) {
    const text = await apiFile(fetchFn, path, baseline && held[path] ? await apiEtag(await baselineFile(baseline, path)) : null);
    if (text === null) continue;
    const got = await fileDigest(text);
    if (sameFile(got, held[path])) continue;
    checkEnvelope(snapshotKey(id, path), path, text);
    await put(snapshotKey(id, path), text);
    changed.push(path);
  }
  // Every path is in the baseline (one that isn't came back changed), so it
  // is the same snapshot when it holds no other.
  if (baseline && changed.length === 0 && Object.keys(held).length === paths.length) return {snapshot: null, changed};
  for (const path of paths) {
    if (!changed.includes(path)) await put(snapshotKey(id, path), await baselineFile(/** @type {Baseline} */ (baseline), path));
  }
  const manifest = await makeManifest(get, base);
  await put(manifestKey, `${JSON.stringify(manifest, null, 1)}\n`);
  return {snapshot: {id, manifest}, changed};
}
