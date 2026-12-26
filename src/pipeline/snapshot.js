// A snapshot: one download of Corvus Belli's Army files, stored as they came,
// so every build runs its own pipeline (buildArmy) on them: what is stored
// never depends on a version of the code. Each file is kept under its API
// path (api.corvusbelli.com/army/<path>):
//
//   raw/<id>/manifest.json                  when it was fetched, what it holds
//   raw/<id>/infinity/<lang>/metadata.json  each language's tables
//   raw/<id>/units/<lang>/<faction>.json    each army, in each language
//   live.json                               {"snapshot": <id>}: what to build
//
// The same keys in the R2 bucket khepri-army and in a folder
// (scripts/army/store.mjs). A snapshot is never changed once written: a new
// download is a new id, and live.json is the one key that moves. A folder
// under raw/ without its manifest is a download that stopped:
// wholeSnapshots, which lists the snapshots, skips it. The
// manifest holds each file's SHA-256 and size, so a file that isn't the one
// downloaded (cut short, edited, a stale copy) stops the build, wherever it
// was read from.
// What comes back is checked here (valibot) before it is used: its envelope
// only, as the pipeline's own checks (data/invariants.js) read the rest.
import * as v from 'valibot';
import {buildArmy} from './buildArmy.js';

export const LIVE = 'live.json';
// The folder that holds every snapshot, one folder each.
const RAW = 'raw/';

/** @param {string} lang */
export const metadataPath = (lang) => `infinity/${lang}/metadata`;
/**
 * Whether an API path is a language's metadata (metadataPath), not an army.
 * @param {string} path
 */
export const isMetadataPath = (path) => path.startsWith('infinity/');
/**
 * @param {string} lang
 * @param {number | string} faction
 */
export const factionPath = (lang, faction) => `units/${lang}/${faction}`;
/**
 * @param {string} id
 * @param {string} path an API path (metadataPath, factionPath) or 'manifest'
 */
export const snapshotKey = (id, path) => `${RAW}${id}/${path}.json`;

// A snapshot's id is the time it was fetched, to the second, in UTC:
// 2026-12-17T15:56:16.834Z -> 20261217T155616Z. Sorts by time, and is a
// plain file name. It is public too: a share link names its army data
// version by it (state/url.js ARMY_PARAM), so a folder is never renamed.
export const SNAPSHOT_ID = /^\d{8}T\d{6}Z$/;
// A snapshot id where a schema reads one (live.json, the updater's records).
export const SnapshotIdSchema = v.pipe(v.string(), v.regex(SNAPSHOT_ID));
/** @param {string} fetchedAt an ISO timestamp */
export const snapshotId = (fetchedAt) => new Date(fetchedAt).toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
/** The time an id names, to the second, as an ISO timestamp: snapshotId's inverse. @param {string} id */
export const snapshotTime = (id) => id.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6.000Z');

// A faction id is a small positive integer (101, 1103): it becomes a key.
const MAX_FACTION = 99999;
export const LiveSchema = v.object({snapshot: SnapshotIdSchema});
/** live.json's text when it names the snapshot `id`. @param {string} id */
export const liveText = (id) => `${JSON.stringify({snapshot: id})}\n`;
const FileSchema = v.object({
  sha256: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  bytes: v.pipe(v.number(), v.integer(), v.minValue(0)),
});
export const ManifestSchema = v.object({
  // army.json's generatedAt, and the data date the app shows (About).
  fetchedAt: v.pipe(v.string(), v.isoTimestamp()),
  // English first: buildArmy reads it, then asks for the others.
  languages: v.pipe(v.array(v.pipe(v.string(), v.regex(/^[a-z]{2}$/))), v.check((l) => l[0] === 'en', 'English comes first')),
  factions: v.pipe(v.array(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_FACTION))), v.minLength(1)),
  // Each file by API path (snapshotPaths): what it was when downloaded.
  files: v.record(v.string(), FileSchema),
  // Anything worth knowing about how the snapshot was made.
  note: v.optional(v.string()),
});
const MetadataSchema = v.looseObject({factions: v.array(v.unknown()), weapons: v.array(v.unknown())});
const FactionSchema = v.looseObject({version: v.string(), units: v.array(v.unknown())});
// A file's envelope, by its API path: a language's metadata holds the
// tables, an army's file its units.
const envelope = (/** @type {string} */ path) => (isMetadataPath(path) ? MetadataSchema : FactionSchema);

/** @typedef {v.InferOutput<typeof ManifestSchema>} Manifest */
/** @typedef {v.InferOutput<typeof FileSchema>} SnapshotFile */
/** @typedef {{id: string, manifest: Manifest}} Snapshot */
/** @typedef {(key: string) => Promise<string>} Get A key's text; rejects when it isn't there */
/**
 * A store that lists its folders, as wholeSnapshots reads it: the R2
 * binding (updater/check.js armyBucket).
 * @typedef {object} Listing
 * @property {(prefix: string) => Promise<string[]>} folders the names of the folders under `prefix`, in any order
 * @property {(key: string) => Promise<string | null>} get a key's text, or null when it isn't there
 *   (never a rejection: a store whose get rejects, as a Get does, would stop
 *   the list at a folder without a manifest instead of skipping it)
 */

/**
 * A file's SHA-256 and size in bytes (UTF-8), as the manifest records them.
 * Web Crypto: the same in Node, a build and a Worker.
 * @param {string} text
 * @returns {Promise<SnapshotFile>}
 */
export async function fileDigest(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return {sha256: Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join(''), bytes: bytes.length};
}

/**
 * Whether two manifest records are the same file: its hash and its size.
 * @param {SnapshotFile} a
 * @param {SnapshotFile | undefined} b
 */
export const sameFile = (a, b) => a.sha256 === b?.sha256 && a.bytes === b.bytes;

/**
 * Whether two manifests hold the same files: each path with the same hash
 * and size, and no other.
 * @param {Manifest} a
 * @param {Manifest} b
 */
export const sameFiles = (a, b) => Object.keys(a.files).length === Object.keys(b.files).length &&
  Object.entries(a.files).every(([p, f]) => sameFile(f, b.files[p]));

/**
 * Rejects unless `text` is the file the snapshot's manifest records at `path`.
 * @param {Snapshot} snapshot
 * @param {string} path an API path (snapshotPaths)
 * @param {string} text
 */
export async function checkFile({id, manifest}, path, text) {
  const want = manifest.files[path];
  if (!want) throw new Error(`${snapshotKey(id, path)}: not in the snapshot's manifest`);
  const got = await fileDigest(text);
  if (!sameFile(got, want)) {
    throw new Error(`${snapshotKey(id, path)}: not the file the manifest names (${got.bytes} bytes, sha256 ${got.sha256}; the manifest has ${want.bytes} bytes, sha256 ${want.sha256})`);
  }
}

/**
 * What `text`, read from `key`, holds, read with `schema`; a value it can't
 * read stops the build with the key and what is wrong. A build input, so it
 * throws (AGENTS.md "One source of truth"): lib/parse.js parseOr's fallback
 * suits a user's saved data, not the data a build ships.
 * @template {v.GenericSchema} S
 * @param {string} key
 * @param {string} text
 * @param {S} schema
 * @returns {v.InferOutput<S>}
 */
function parse(key, text, schema) {
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error(`${key}: not JSON (${/** @type {Error} */ (e).message})`); }
  const result = v.safeParse(schema, json);
  if (!result.success) {
    throw new Error(`${key}: ${result.issues.map((i) => [v.getDotPath(i), i.message].filter(Boolean).join(': ')).join('; ')}`);
  }
  return result.output;
}

/**
 * Throws unless `text`, the API's file at `path` (to be stored under `key`),
 * is JSON with its envelope: a download checks each file before keeping it
 * (armyApi.js), and a build each file it reads.
 * @param {string} key
 * @param {string} path
 * @param {string} text
 */
export function checkEnvelope(key, path, text) {
  parse(key, text, envelope(path));
}

/**
 * A snapshot by id, with its manifest: one whose id is its fetch time, and
 * which records every file it holds, and only those.
 * @param {Get} get
 * @param {string} id
 * @returns {Promise<Snapshot>}
 */
export async function openSnapshot(get, id) {
  const key = snapshotKey(id, 'manifest');
  const manifest = parse(key, await get(key), ManifestSchema);
  if (snapshotId(manifest.fetchedAt) !== id) {
    throw new Error(`${key}: fetched at ${manifest.fetchedAt}, which is snapshot ${snapshotId(manifest.fetchedAt)}, not ${id}`);
  }
  const paths = snapshotPaths(manifest);
  const missing = paths.filter((p) => !manifest.files[p]).map((p) => `${p} missing`);
  const extra = Object.keys(manifest.files).filter((p) => !paths.includes(p)).map((p) => `${p} not in its languages and factions`);
  if (missing.length + extra.length > 0) throw new Error(`${key}: files: ${[...missing, ...extra].join(', ')}`);
  return {id, manifest};
}

/**
 * The whole snapshots `store` holds, newest first (ids sort by time), from
 * `from` down: the snapshot of that id, if whole, then each older one; with
 * null, from the newest. Lazy: a manifest is read only once the snapshot
 * before it has been taken, so a caller that stops (the newest, a page of
 * them) reads no more manifests; the folder list is read whole, at the
 * first take. A folder without a manifest is skipped; a manifest
 * it can't read stops it (openSnapshot), so that a caller that needs the
 * newest (the updater's baseline) never takes an older one for it. With
 * `onBroken`, a caller that lists them all (the updater's status page) is
 * told of such a snapshot, with why, and it is skipped: one broken
 * manifest doesn't hide every older snapshot.
 * @param {Listing} store
 * @param {{from?: string | null, onBroken?: (id: string, error: Error) => void}} [options]
 * @returns {AsyncGenerator<Snapshot, void, undefined>}
 */
export async function* wholeSnapshots(store, {from = null, onBroken} = {}) {
  const ids = (await store.folders(RAW)).filter((id) => from === null || id <= from).sort().reverse();
  for (const id of ids) {
    const text = await store.get(snapshotKey(id, 'manifest'));
    if (text === null) continue;
    /** @type {Snapshot} */
    let snapshot;
    try {
      snapshot = await openSnapshot(async () => text, id);
    } catch (e) {
      if (!onBroken) throw e;
      // openSnapshot throws only its own Errors: the text is in hand.
      onBroken(id, /** @type {Error} */ (e));
      continue;
    }
    yield snapshot;
  }
}

/**
 * The snapshot live.json names.
 * @param {Get} get
 */
export async function liveSnapshot(get) {
  return openSnapshot(get, parse(LIVE, await get(LIVE), LiveSchema).snapshot);
}

/**
 * A new snapshot's manifest: its `files` from what `get` holds for it,
 * which must all be there.
 * @param {Get} get
 * @param {Omit<Manifest, 'files'>} manifest
 * @returns {Promise<Manifest>}
 */
export async function makeManifest(get, manifest) {
  const id = snapshotId(manifest.fetchedAt);
  /** @type {Record<string, SnapshotFile>} */
  const files = {};
  for (const path of snapshotPaths(manifest)) files[path] = await fileDigest(await get(snapshotKey(id, path)));
  return {...manifest, files};
}

/**
 * A file of the snapshot, checked against its manifest, read with its
 * envelope.
 * @param {Get} get
 * @param {Snapshot} snapshot
 * @param {string} path
 */
async function readFile(get, snapshot, path) {
  const key = snapshotKey(snapshot.id, path);
  const text = await get(key);
  await checkFile(snapshot, path, text);
  return parse(key, text, envelope(path));
}

/**
 * One language's files of a snapshot, in the shape buildArmy reads.
 * @param {Get} get
 * @param {Snapshot} snapshot
 * @param {string} lang
 * @returns {Promise<import('./raw.js').RawLanguage>}
 */
export async function snapshotLanguage(get, snapshot, lang) {
  const {id, manifest} = snapshot;
  if (!manifest.languages.includes(lang)) throw new Error(`Snapshot ${id} has no ${lang} files`);
  const metadata = /** @type {import('./raw.js').RawMetadata} */ (await readFile(get, snapshot, metadataPath(lang)));
  /** @type {Record<string, import('./raw.js').RawFaction>} */
  const factions = {};
  for (const faction of manifest.factions) {
    factions[faction] = /** @type {import('./raw.js').RawFaction} */ (await readFile(get, snapshot, factionPath(lang, faction)));
  }
  return {metadata, factions};
}

/**
 * The API paths of a snapshot's files, the manifest aside.
 * @param {Pick<Manifest, 'languages' | 'factions'>} manifest
 */
export const snapshotPaths = (manifest) => manifest.languages.flatMap((lang) =>
  [metadataPath(lang), ...manifest.factions.map((f) => factionPath(lang, f))]);

/**
 * buildArmy on a snapshot: army.json says it was made when the snapshot was
 * fetched, so the same snapshot builds the same files, whenever it is built.
 * @param {Get} get
 * @param {Snapshot} snapshot
 * @param {{mercs?: boolean}} [options] buildArmy's
 */
export async function buildSnapshot(get, snapshot, {mercs = false} = {}) {
  return buildArmy(await snapshotLanguage(get, snapshot, 'en'), (lang) => snapshotLanguage(get, snapshot, lang),
    {generatedAt: snapshot.manifest.fetchedAt, mercs});
}
