// Corvus Belli's Army API (api.corvusbelli.com/army), where every snapshot
// (snapshot.js) comes from, and the one way to download one:
// scripts/fetch-army.mjs and the updater Worker (updater/) both call
// downloadSnapshot, each with its own fetch and store. Nothing else asks the
// API.
//
// The API rejects requests without an `Origin: https://infinityuniverse.com`
// header, which browsers cannot set, so this runs in a script or a Worker.
// Its files don't all answer alike (seen 2026-12-22 and 23):
// - a language's metadata has the ETag Express makes (the body's length in
//   hex and its SHA-1, base64, cut to 27 characters) and answers
//   If-None-Match with 304 Not Modified: it is asked for with the ETag of
//   the last snapshot's copy and comes back only when it changed;
// - an army's file has its MD5 as ETag and comes back whole whatever is
//   sent (If-None-Match with that ETag, Range): each is downloaded and
//   compared with the last snapshot's by its hash.
// So a check that finds nothing new still downloads every army: 22 MB, 3 MB
// on the wire (gzip). Nothing cheaper says an army changed: its
// version is in its first bytes, but a Range request gets the whole file
// too, and the armies don't share one version (7.26351.308 and .309 on
// 2026-12-17); and the metadata, which answers 304, holds no army's units.
import {LANGUAGES} from './buildArmy.js';
import {checkEnvelope, checkFile, fileDigest, isMetadataPath, makeManifest, sameFile, snapshotId, snapshotKey, snapshotPaths} from './snapshot.js';

export const ARMY_API = 'https://api.corvusbelli.com/army';
// gzip: an army comes compressed to about a seventh (seen 2026-12-23), and
// fetch, in Node and in a Worker, decodes it.
const HEADERS = {Origin: 'https://infinityuniverse.com', Accept: 'application/json', 'Accept-Encoding': 'gzip'};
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
 * The ETag the API sends with a metadata file whose text is `text`
 * (Express's).
 * @param {string} text
 */
export async function apiEtag(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
  return `"${bytes.length.toString(16)}-${btoa(String.fromCharCode(...hash)).slice(0, 27)}"`;
}

/**
 * One of the API's files, or null when it is still the one `etag` names
 * (only a metadata file answers so).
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
 * @property {(key: string) => Promise<string | null>} get the store that
 *   holds it: a key's text, or null when it isn't there; rejects on any
 *   other failure
 */

/**
 * The baseline's copy of a file, or null when it isn't the file its
 * manifest names (gone, cut short, edited): such a copy is never sent as an
 * ETag nor copied into a new snapshot, and the file counts as changed. A
 * store that fails to answer still stops the download.
 * @param {Baseline} baseline
 * @param {string} path
 */
async function baselineFile({snapshot, get}, path) {
  const text = await get(snapshotKey(snapshot.id, path));
  return text !== null && sameFile(await fileDigest(text), snapshot.manifest.files[path]) ? text : null;
}

/**
 * Downloads the API's files as a new snapshot into a store: one file at a
 * time, each checked (JSON, with its envelope: an error page or a cut answer
 * stops the download), then the manifest, last, so a snapshot with a
 * manifest is whole.
 *
 * With a baseline (the newest snapshot there is), each file is compared with
 * its copy there (a metadata file asked for with that copy's ETag), and
 * nothing is written unless something changed: then the files that changed
 * go in as the API sent them and the others are copied from the baseline,
 * which holds the same bytes. A baseline copy that isn't the file its
 * manifest names counts as a change, so the new snapshot holds the file
 * whole. Without a baseline, every file is new. A snapshot never changes
 * once written: an id the store holds stops it.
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
    const kept = baseline && held[path] ? await baselineFile(baseline, path) : null;
    const text = await apiFile(fetchFn, path, kept !== null && isMetadataPath(path) ? await apiEtag(kept) : null);
    if (text === null) continue;
    if (kept !== null && sameFile(await fileDigest(text), held[path])) continue;
    checkEnvelope(snapshotKey(id, path), path, text);
    await put(snapshotKey(id, path), text);
    changed.push(path);
  }
  // Every path is in the baseline (one that isn't came back changed), so it
  // is the same snapshot when it holds no other.
  if (baseline && changed.length === 0 && Object.keys(held).length === paths.length) return {snapshot: null, changed};
  for (const path of paths) {
    if (changed.includes(path)) continue;
    const {snapshot, get: getBaseline} = /** @type {Baseline} */ (baseline);
    const key = snapshotKey(snapshot.id, path);
    const text = await getBaseline(key);
    if (text === null) throw new Error(`${key} is gone from the baseline since it was compared`);
    await checkFile(snapshot, path, text);
    await put(snapshotKey(id, path), text);
  }
  const manifest = await makeManifest(get, base);
  await put(manifestKey, `${JSON.stringify(manifest, null, 1)}\n`);
  return {snapshot: {id, manifest}, changed};
}
