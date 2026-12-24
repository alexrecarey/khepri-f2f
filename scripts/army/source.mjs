// Where the build takes the army data from (vite.config.js armyModules),
// set by ARMY_DATA:
//
//   r2        the snapshot live.json names in the R2 bucket khepri-army
//             (scripts/army/r2.mjs: needs its key in the environment),
//             copied to .cache/army-r2 and built by this build
//             (buildSnapshot). What production builds: yarn
//             build:production sets it, so a production build without R2
//             fails instead of shipping other data.
//   fixture   src/army/army.json and names.es.json as committed: the
//             tests' data, frozen, updated only on purpose
//             (yarn fetch-army --fixture). test.yml sets it.
//   <folder>  the snapshot that folder's live.json names, built by this
//             build: .cache/army after yarn fetch-army, or .cache/army-r2
//             (R2's, as the last build from R2 copied it), to build offline
//
// Unset: r2 when the environment has the R2 key. Without it, the fixture
// (with a warning) only for the dev server and previews (PREVIEW=1, yarn
// build:preview), which work before the key exists and without it.
// Any other build stops: a production build (Workers Builds, a forgotten
// variable) never ships the fixture by default.
//
// A build from R2 copies into .cache/army-r2, not .cache/army: there
// live.json is what fetch-army last checked, which --offline and --publish
// act on, and a build must not move it to whatever R2 holds.
// Opening a source reads only what says which data it is (its id and the
// date the app shows); its files are built when the first module asks for them.
//
// A build records which data it built (BUILT_FROM, vite.config.js) beside
// its output, and the deploy reads it (scripts/cloudflare/deploy.mjs):
// production deploys only a build from R2, whatever is in .cache.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {r2Credentials, r2Store} from './r2.mjs';
import {builtReport} from '../../src/pipeline/report.js';
import {R2_COPY, ROOT, copyKeys, dirStore} from './store.mjs';

const FIXTURE = path.join(ROOT, 'src', 'army');
// Outside dist/, whose every file is served; rewritten by each build.
export const BUILT_FROM = path.join(ROOT, 'dist-worker', 'army-source.json');
// The pipeline is imported only when a snapshot is read, by a URL
// vite.config.js's bundler can't follow, so that it and the rules it checks
// with stay out of the config: editing them doesn't restart the dev server.
const pipeline = () => /** @type {Promise<typeof import('../../src/pipeline/snapshot.js')>} */ (
  import(new URL('../../src/pipeline/snapshot.js', import.meta.url).href));

/**
 * @typedef {object} OpenSource
 * @property {string} label which data this is, for the build's log
 * @property {string} id which snapshot: its id (its folder under raw/), or
 *   'fixture' (the version the app loads, vite.config.js `virtual:army-versions`)
 * @property {string} date the data's date, YYYY-MM-DD (About)
 * @property {string} [warning] why this may not be production's data
 * @property {BuiltFrom} builtFrom what the build records (BUILT_FROM)
 * @property {() => Promise<Record<string, string>>} files army.json and each
 *   other language's names file, by file name (buildArmy armyFiles)
 */

/**
 * @typedef {object} BuiltFrom which army data a build built
 * @property {string} data ARMY_DATA's answer: 'r2', 'fixture' or a folder (armyData)
 * @property {string} [snapshot] the snapshot's id, for all but the fixture
 */

/**
 * @param {string} [warning]
 * @returns {Promise<OpenSource>}
 */
async function openFixture(warning) {
  const read = (name) => readFile(path.join(FIXTURE, name), 'utf8');
  const army = await read('army.json');
  const {generatedAt} = JSON.parse(army);
  return {
    label: `the test fixture (src/army/army.json) of ${generatedAt}`,
    id: 'fixture',
    date: generatedAt.slice(0, 10),
    warning,
    builtFrom: {data: 'fixture'},
    files: async () => ({'army.json': army, 'names.es.json': await read('names.es.json')}),
  };
}

/**
 * @param {string} data ARMY_DATA's answer, for builtFrom
 * @param {Pick<import('./store.mjs').Store, 'name' | 'get'>} store
 * @param {import('./store.mjs').Store} [copy] where to copy the snapshot
 *   before it is built, from a store that is far away: its files, checked
 *   against the manifest, then the manifest and its own live.json
 * @param {Build} [build] buildSnapshot, for the tests
 * @returns {Promise<OpenSource>}
 */
async function openSnapshot(data, store, copy, build) {
  const {LIVE, buildSnapshot, checkFile, liveSnapshot, snapshotKey, snapshotPaths} = await pipeline();
  // What was read to open it (live.json, the manifest), kept to copy.
  /** @type {Map<string, string>} */
  const read = new Map();
  const snapshot = await liveSnapshot(async (key) => {
    const text = await store.get(key);
    read.set(key, text);
    return text;
  });
  return {
    label: `snapshot ${snapshot.id} (${store.name})`,
    id: snapshot.id,
    date: snapshot.manifest.fetchedAt.slice(0, 10),
    builtFrom: {data, snapshot: snapshot.id},
    files: async () => {
      let local = store;
      if (copy) {
        // Each file checked against the manifest, which goes last: the text
        // the snapshot was opened with, not a second read.
        const paths = new Map(snapshotPaths(snapshot.manifest).map((p) => [snapshotKey(snapshot.id, p), p]));
        await copyKeys(store, copy, [...paths.keys()], (key, text) => checkFile(snapshot, /** @type {string} */ (paths.get(key)), text));
        const manifest = snapshotKey(snapshot.id, 'manifest');
        await copy.put(manifest, /** @type {string} */ (read.get(manifest)));
        await copy.put(LIVE, `${JSON.stringify({snapshot: snapshot.id})}\n`);
        local = copy;
      }
      const built = await (build ?? buildSnapshot)(local.get, snapshot);
      const {errors} = builtReport(built);
      if (errors.length > 0 || !built.files) throw new Error(`Army snapshot ${snapshot.id} doesn't build:\n${errors.join('\n')}`);
      return built.files;
    },
  };
}

const KEY_NAMES = 'CLOUDFLARE_ACCOUNT_ID, ARMY_R2_ACCESS_KEY_ID and ARMY_R2_SECRET_ACCESS_KEY (scripts/army/r2.mjs)';

/**
 * Which data ARMY_DATA asks for ('r2', 'fixture' or a folder), and why the
 * fixture when it was not asked for.
 * @param {Record<string, string | undefined>} env
 * @param {{serve?: boolean}} [how] serve: the dev server (vite, vite preview)
 * @returns {{data: string, warning?: string}}
 */
export function armyData(env, {serve = false} = {}) {
  const credentials = r2Credentials(env);
  if (env.ARMY_DATA === 'r2' && !credentials) throw new Error(`ARMY_DATA=r2 needs ${KEY_NAMES}`);
  if (env.ARMY_DATA) return {data: env.ARMY_DATA};
  if (credentials) return {data: 'r2'};
  if (serve || env.PREVIEW === '1') {
    return {data: 'fixture', warning: 'No R2 key in the environment: the app is built from the tests\' fixture, not the live Army data (scripts/army/source.mjs)'};
  }
  throw new Error(`No army data for this build: ARMY_DATA is unset and the environment has no R2 key. Production needs ${KEY_NAMES}; ` +
    'ARMY_DATA=fixture builds from the tests\' fixture, ARMY_DATA=.cache/army from fetch-army\'s snapshot (scripts/army/source.mjs)');
}

// What to try when R2 can't be reached (offline, say).
const OFFLINE = 'To build without R2: ARMY_DATA=.cache/army-r2 (R2\'s snapshot, as the last build from R2 copied it), ' +
  'ARMY_DATA=.cache/army (fetch-army\'s) or ARMY_DATA=fixture.';

/**
 * @typedef {object} SourceIO for the tests
 * @property {(credentials: NonNullable<ReturnType<typeof r2Credentials>>) => Pick<import('./store.mjs').Store, 'name' | 'get'>} [r2]
 *   the bucket (r2Store)
 * @property {string} [r2Copy] where a build from R2 copies its snapshot (R2_COPY)
 * @property {Build} [build] what builds a snapshot (buildSnapshot)
 */
/** @typedef {typeof import('../../src/pipeline/snapshot.js').buildSnapshot} Build */

/**
 * The source ARMY_DATA names, opened.
 * @param {Record<string, string | undefined>} env
 * @param {{serve?: boolean} & SourceIO} [how] serve: the dev server (armyData)
 * @returns {Promise<OpenSource>}
 */
export async function openArmySource(env, {serve, r2 = r2Store, r2Copy = R2_COPY, build} = {}) {
  const {data, warning} = armyData(env, {serve});
  if (data === 'fixture') return openFixture(warning);
  if (data !== 'r2') return openSnapshot(data, dirStore(path.resolve(ROOT, data)), undefined, build);
  const bucket = r2(/** @type {NonNullable<ReturnType<typeof r2Credentials>>} */ (r2Credentials(env)));
  const offline = (/** @type {Error} */ e) => {
    throw e.name === 'R2Unreachable' ? Object.assign(new Error(`${e.message}\n${OFFLINE}`), {name: e.name}) : e;
  };
  return openSnapshot(data, {...bucket, get: (key) => bucket.get(key).catch(offline)}, dirStore(r2Copy), build);
}
