// Where the build takes the army data from (vite.config.js armyModules),
// set by ARMY_DATA:
//
//   r2        the snapshot live.json names in the R2 bucket khepri-army
//             (scripts/army/r2.mjs: needs its key in the environment),
//             copied to .cache/army and built by this build (buildSnapshot).
//             What production builds: deploy.yml sets it, so a production
//             build without R2 fails instead of shipping other data.
//   fixture   src/army/army.json and names.es.json as committed: the
//             tests' data, frozen, updated only on purpose
//             (yarn fetch-army --fixture)
//   <folder>  the snapshot that folder's live.json names, built by this
//             build: .cache/army after yarn fetch-army, or after a build
//             from R2, to build offline
//
// Unset: r2 when the environment has the R2 key, else the fixture (with a
// warning): PR previews and the tests' build work before the key exists,
// and in a fork, which gets no secrets.
// Opening a source reads only what says which data it is (the date the app
// shows); its files are built when the first module asks for them.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {r2Credentials, r2Store} from './r2.mjs';
import {builtReport} from './report.mjs';
import {CACHE, ROOT, copyKeys, dirStore} from './store.mjs';

const FIXTURE = path.join(ROOT, 'src', 'army');
// The pipeline is imported only when a snapshot is read, by a URL
// vite.config.js's bundler can't follow, so that it and the rules it checks
// with stay out of the config: editing them doesn't restart the dev server.
const pipeline = () => /** @type {Promise<typeof import('../../src/pipeline/snapshot.js')>} */ (
  import(new URL('../../src/pipeline/snapshot.js', import.meta.url).href));

/**
 * @typedef {object} OpenSource
 * @property {string} label which data this is, for the build's log
 * @property {string} date the data's date, YYYY-MM-DD (About)
 * @property {string} [warning] why this may not be production's data
 * @property {() => Promise<Record<string, string>>} files army.json and each
 *   other language's names file, by file name (buildArmy armyFiles)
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
    date: generatedAt.slice(0, 10),
    warning,
    files: async () => ({'army.json': army, 'names.es.json': await read('names.es.json')}),
  };
}

/**
 * @param {Pick<import('./store.mjs').Store, 'name' | 'get'>} store
 * @param {import('./store.mjs').Store} [copy] where to copy the snapshot
 *   before it is built, from a store that is far away
 * @returns {Promise<OpenSource>}
 */
async function openSnapshot(store, copy) {
  const {LIVE, buildSnapshot, checkFile, liveSnapshot, snapshotKey, snapshotPaths} = await pipeline();
  const snapshot = await liveSnapshot(store.get);
  return {
    label: `snapshot ${snapshot.id} (${store.name})`,
    date: snapshot.manifest.fetchedAt.slice(0, 10),
    files: async () => {
      let local = store;
      if (copy) {
        // Each file checked against the manifest, which goes last.
        const paths = new Map(snapshotPaths(snapshot.manifest).map((p) => [snapshotKey(snapshot.id, p), p]));
        await copyKeys(store, copy, [...paths.keys()], (key, text) => checkFile(snapshot, /** @type {string} */ (paths.get(key)), text));
        const manifest = snapshotKey(snapshot.id, 'manifest');
        await copy.put(manifest, await store.get(manifest));
        await copy.put(LIVE, `${JSON.stringify({snapshot: snapshot.id})}\n`);
        local = copy;
      }
      const built = await buildSnapshot(local.get, snapshot);
      const {errors} = builtReport(built);
      if (errors.length > 0 || !built.files) throw new Error(`Army snapshot ${snapshot.id} doesn't build:\n${errors.join('\n')}`);
      return built.files;
    },
  };
}

/**
 * Which data ARMY_DATA asks for ('r2', 'fixture' or a folder), and why the
 * fixture when it was not asked for.
 * @param {Record<string, string | undefined>} env
 * @returns {{data: string, warning?: string}}
 */
export function armyData(env) {
  const credentials = r2Credentials(env);
  if (env.ARMY_DATA === 'r2' && !credentials) {
    throw new Error('ARMY_DATA=r2 needs CLOUDFLARE_ACCOUNT_ID, ARMY_R2_ACCESS_KEY_ID and ARMY_R2_SECRET_ACCESS_KEY (scripts/army/r2.mjs)');
  }
  if (env.ARMY_DATA) return {data: env.ARMY_DATA};
  if (credentials) return {data: 'r2'};
  return {data: 'fixture', warning: 'No R2 key in the environment: the app is built from the tests\' fixture, not the live Army data (scripts/army/source.mjs)'};
}

/**
 * The source ARMY_DATA names, opened.
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<OpenSource>}
 */
export async function openArmySource(env) {
  const {data, warning} = armyData(env);
  if (data === 'fixture') return openFixture(warning);
  if (data === 'r2') return openSnapshot(r2Store(/** @type {NonNullable<ReturnType<typeof r2Credentials>>} */ (r2Credentials(env))), dirStore(CACHE));
  return openSnapshot(dirStore(path.resolve(ROOT, data)));
}
