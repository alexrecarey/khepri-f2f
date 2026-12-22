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
// download is a new id, and live.json is the one key that moves.
// What comes back is checked here (valibot) before it is used: its envelope
// only, as the pipeline's own checks (data/invariants.js) read the rest.
import * as v from 'valibot';
import {buildArmy} from './buildArmy.js';

export const LIVE = 'live.json';

/** @param {string} lang */
export const metadataPath = (lang) => `infinity/${lang}/metadata`;
/**
 * @param {string} lang
 * @param {number | string} faction
 */
export const factionPath = (lang, faction) => `units/${lang}/${faction}`;
/**
 * @param {string} id
 * @param {string} path an API path (metadataPath, factionPath) or 'manifest'
 */
export const snapshotKey = (id, path) => `raw/${id}/${path}.json`;

// A snapshot's id is the time it was fetched, to the second, in UTC:
// 2026-12-17T15:56:16.834Z -> 20261217T155616Z. Sorts by time, and is a
// plain file name.
const ID = /^\d{8}T\d{6}Z$/;
/** @param {string} fetchedAt an ISO timestamp */
export const snapshotId = (fetchedAt) => new Date(fetchedAt).toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');

export const LiveSchema = v.object({snapshot: v.pipe(v.string(), v.regex(ID))});
export const ManifestSchema = v.object({
  // army.json's generatedAt, and the data date the app shows (About).
  fetchedAt: v.pipe(v.string(), v.isoTimestamp()),
  // English first: buildArmy reads it, then asks for the others.
  languages: v.pipe(v.array(v.pipe(v.string(), v.regex(/^[a-z]{2}$/))), v.check((l) => l[0] === 'en', 'English comes first')),
  factions: v.pipe(v.array(v.pipe(v.number(), v.integer())), v.minLength(1)),
});
const MetadataSchema = v.looseObject({factions: v.array(v.unknown()), weapons: v.array(v.unknown())});
const FactionSchema = v.looseObject({version: v.string(), units: v.array(v.unknown())});

/** @typedef {v.InferOutput<typeof ManifestSchema>} Manifest */
/** @typedef {(key: string) => Promise<string>} Get A key's text; rejects when it isn't there */

/**
 * What `key` holds, read with `schema`; a value it can't read stops the build
 * with the key and what is wrong (unlike lib/parse.js parseOr, whose
 * fallback suits a user's saved data, not the data a build ships).
 * @template {v.GenericSchema} S
 * @param {Get} get
 * @param {string} key
 * @param {S} schema
 * @returns {Promise<v.InferOutput<S>>}
 */
async function read(get, key, schema) {
  const text = await get(key);
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error(`${key}: not JSON (${/** @type {Error} */ (e).message})`); }
  const result = v.safeParse(schema, json);
  if (!result.success) {
    throw new Error(`${key}: ${result.issues.map((i) => [v.getDotPath(i), i.message].filter(Boolean).join(': ')).join('; ')}`);
  }
  return result.output;
}

/**
 * A snapshot by id, with its manifest.
 * @param {Get} get
 * @param {string} id
 * @returns {Promise<{id: string, manifest: Manifest}>}
 */
export async function openSnapshot(get, id) {
  return {id, manifest: await read(get, snapshotKey(id, 'manifest'), ManifestSchema)};
}

/**
 * The snapshot live.json names.
 * @param {Get} get
 */
export async function liveSnapshot(get) {
  return openSnapshot(get, (await read(get, LIVE, LiveSchema)).snapshot);
}

/**
 * One language's files of a snapshot, in the shape buildArmy reads.
 * @param {Get} get
 * @param {{id: string, manifest: Manifest}} snapshot
 * @param {string} lang
 * @returns {Promise<import('./raw.js').RawLanguage>}
 */
export async function snapshotLanguage(get, {id, manifest}, lang) {
  if (!manifest.languages.includes(lang)) throw new Error(`Snapshot ${id} has no ${lang} files`);
  const metadata = /** @type {import('./raw.js').RawMetadata} */ (await read(get, snapshotKey(id, metadataPath(lang)), MetadataSchema));
  /** @type {Record<string, import('./raw.js').RawFaction>} */
  const factions = {};
  for (const faction of manifest.factions) {
    factions[faction] = /** @type {import('./raw.js').RawFaction} */ (await read(get, snapshotKey(id, factionPath(lang, faction)), FactionSchema));
  }
  return {metadata, factions};
}

/**
 * The API paths of a snapshot's files, the manifest aside.
 * @param {Manifest} manifest
 */
export const snapshotPaths = (manifest) => manifest.languages.flatMap((lang) =>
  [metadataPath(lang), ...manifest.factions.map((f) => factionPath(lang, f))]);

/**
 * buildArmy on a snapshot: army.json says it was made when the snapshot was
 * fetched, so the same snapshot builds the same files, whenever it is built.
 * @param {Get} get
 * @param {{id: string, manifest: Manifest}} snapshot
 * @param {{mercs?: boolean}} [options] buildArmy's
 */
export async function buildSnapshot(get, snapshot, {mercs = false} = {}) {
  return buildArmy(await snapshotLanguage(get, snapshot, 'en'), (lang) => snapshotLanguage(get, snapshot, lang),
    {generatedAt: snapshot.manifest.fetchedAt, mercs});
}
