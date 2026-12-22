// Where the build takes the army data from (vite.config.js armyModules),
// set by ARMY_DATA:
//
//   fixture (the default)  src/army/army.json and names.es.json as committed:
//                          the tests' data, frozen, updated only on purpose
//                          (yarn fetch-army --fixture)
//   <folder>               the snapshot that folder's live.json names, built
//                          by this build (buildSnapshot): .cache/army after
//                          yarn fetch-army
//
// Opening a source reads only what says which data it is (the date the app
// shows); its files are built when the first module asks for them.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {builtReport} from './report.mjs';
import {ROOT, dirStore} from './store.mjs';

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
 * @property {() => Promise<Record<string, string>>} files army.json and each
 *   other language's names file, by file name (buildArmy armyFiles)
 */

/** @returns {Promise<OpenSource>} */
async function openFixture() {
  const read = (name) => readFile(path.join(FIXTURE, name), 'utf8');
  const army = await read('army.json');
  const {generatedAt} = JSON.parse(army);
  return {
    label: `the test fixture (src/army/army.json) of ${generatedAt}`,
    date: generatedAt.slice(0, 10),
    files: async () => ({'army.json': army, 'names.es.json': await read('names.es.json')}),
  };
}

/**
 * @param {import('./store.mjs').Store} store
 * @returns {Promise<OpenSource>}
 */
async function openSnapshot(store) {
  const {buildSnapshot, liveSnapshot} = await pipeline();
  const snapshot = await liveSnapshot(store.get);
  return {
    label: `snapshot ${snapshot.id} (${store.name})`,
    date: snapshot.manifest.fetchedAt.slice(0, 10),
    files: async () => {
      const built = await buildSnapshot(store.get, snapshot);
      const {errors} = builtReport(built);
      if (errors.length > 0 || !built.files) throw new Error(`Army snapshot ${snapshot.id} doesn't build:\n${errors.join('\n')}`);
      return built.files;
    },
  };
}

/**
 * The source ARMY_DATA names, opened.
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<OpenSource>}
 */
export function openArmySource(env) {
  const data = env.ARMY_DATA || 'fixture';
  return data === 'fixture' ? openFixture() : openSnapshot(dirStore(path.resolve(ROOT, data)));
}
