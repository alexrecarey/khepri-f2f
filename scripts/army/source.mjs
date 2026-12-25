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
// The live snapshot is the version the app loads. A build also ships older
// versions (vite.config.js `virtual:army-versions`): the whole snapshots
// before it in the same store (R2 or the folder), newest first, up to
// VERSION_CAP of them that build, each copied (from R2, to .cache/army-r2
// too) and built as the live one is, by this build. The fixture is one
// version. A preview and the dev server add the test copy
// (scripts/army/testCopy.mjs), made from the live one's files: no other
// build lists it.
//
// A build records which data it built (BUILT_FROM, vite.config.js) beside
// its output, and the deploy reads it (scripts/cloudflare/deploy.mjs):
// production deploys only a build from R2, whatever is in .cache.
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {R2_UNREACHABLE, r2Credentials, r2Store} from './r2.mjs';
import {builtReport} from '../../src/pipeline/report.js';
import {lazyOnce} from '../../src/lib/lazyOnce.js';
import {R2_COPY, ROOT, copyKeys, dirStore} from './store.mjs';
import {testCopy} from './testCopy.mjs';

const FIXTURE = path.join(ROOT, 'src', 'army');
// Outside dist/, whose every file is served; rewritten by each build.
export const BUILT_FROM = path.join(ROOT, 'dist-worker', 'army-source.json');
// The pipeline is imported only when a snapshot is read, by a URL
// vite.config.js's bundler can't follow, so that it and the rules it checks
// with stay out of the config: editing them doesn't restart the dev server.
const pipeline = () => /** @type {Promise<typeof import('../../src/pipeline/snapshot.js')>} */ (
  import(new URL('../../src/pipeline/snapshot.js', import.meta.url).href));

// How many versions of the army data a build ships, the live one included:
// the newest of the whole snapshots at or before live that build, one for
// each set of files (the last 12 that pass: the army-versions plan's V1 a,
// Alex, 2026-12-25). 12 for a production build (any build but the two
// below); 2 for a preview (PREVIEW=1), live and the one before it; 1 for
// the dev server, live alone (it lists no older one). One that doesn't
// build is left out and an older one taken in its place
// (scripts/army/versions.mjs), but a build builds VERSION_TRIES times the
// cap at most, the live one and those that fail included: 24 snapshots for
// production, 4 for a preview. A run of broken snapshots then can't make a
// build much slower than one that ships the cap (the review of PR #151). A
// manifest that can't be read costs no build, so it isn't counted: all of
// them are read before the next snapshot anyway (wholeSnapshots).
export const VERSION_CAP = {build: 12, preview: 2, serve: 1};
export const VERSION_TRIES = 2;

/**
 * @typedef {object} OpenVersion a snapshot to build as one version of the army data
 * @property {string} id its id (its folder under raw/), or 'fixture'
 * @property {string} date its date, YYYY-MM-DD (About)
 * @property {() => Promise<Record<string, string>>} files army.json and each
 *   other language's names file, by file name (buildArmy armyFiles), once
 *   it builds; rejects with why when it doesn't
 */

/**
 * @typedef {OpenVersion & {
 *   label: string,
 *   warning?: string,
 *   builtFrom: Pick<BuiltFrom, 'data' | 'snapshot'>,
 *   cap: number,
 *   languages: string[],
 *   older: (onBroken: (id: string, error: Error) => void) => AsyncGenerator<OpenVersion, void, undefined>,
 *   testCopy: OpenVersion | null,
 * }} OpenSource the live data, the version the app loads by default
 *   (vite.config.js `virtual:army-versions`): `label` says which it is, for
 *   the build's log; `warning` why it may not be production's data;
 *   `builtFrom` what the build records of it (BUILT_FROM); `cap` how many
 *   versions to ship (VERSION_CAP); `languages` those it has names in,
 *   English first; `older` the older versions to build too, newest first,
 *   each read only once the one before it is taken (scripts/army/versions.mjs
 *   stops at the cap), with a snapshot whose manifest can't be read
 *   reported to `onBroken` and skipped; one with the files of a version
 *   built before is left out, so each is to be built before the next is
 *   asked for (versions.mjs builds one at a time); `testCopy` the test copy
 *   (testCopy.mjs) for a preview and the dev server, null for any other
 *   build. Its files are built once, for both the app and the test copy.
 */

/**
 * Which army data a build built, as it records it (BUILT_FROM) and the
 * deploy reads it: scripts/cloudflare/deploy.mjs BuiltFromSchema, which
 * says what each field holds.
 * @typedef {import('valibot').InferOutput<typeof import('../cloudflare/deploy.mjs').BuiltFromSchema>} BuiltFrom
 */

// The fixture's languages but English (army.json): each has its names file.
const FIXTURE_NAMES = ['es'];

/**
 * @param {string} [warning]
 * @returns {Promise<Omit<OpenSource, 'testCopy'>>}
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
    files: async () => ({'army.json': army, ...Object.fromEntries(await Promise.all(FIXTURE_NAMES.map(async (lang) => [`names.${lang}.json`, await read(`names.${lang}.json`)])))}),
    // The fixture is one version.
    cap: 1,
    languages: ['en', ...FIXTURE_NAMES],
    older: async function* () {},
  };
}

/**
 * @param {string} data ARMY_DATA's answer, for builtFrom
 * @param {import('./store.mjs').Reader} store
 * @param {number} cap how many versions to ship, the live one included (VERSION_CAP)
 * @param {import('./store.mjs').Store} [copy] where to copy each snapshot
 *   before it is built, from a store that is far away: its files, checked
 *   against the manifest, then the manifest, and for the live one its own
 *   live.json
 * @param {Build} [build] buildSnapshot, for the tests
 * @returns {Promise<Omit<OpenSource, 'testCopy'>>}
 */
async function openSnapshot(data, store, cap, copy, build) {
  const {LIVE, SNAPSHOT_ID, buildSnapshot, checkFile, liveSnapshot, liveText, sameFiles, snapshotKey, snapshotPaths, wholeSnapshots} = await pipeline();
  // What was read to open each snapshot (live.json, its manifest), kept: a
  // snapshot is copied with the text it was opened with, and live's manifest
  // isn't read again when the older ones are listed.
  /** @type {Map<string, string>} */
  const read = new Map();
  /** @param {string} key @param {string | null} text */
  const keep = (key, text) => {
    if (text !== null) read.set(key, text);
    return text;
  };
  const live = await liveSnapshot(async (key) => /** @type {string} */ (keep(key, await store.get(key))));
  /**
   * @param {import('../../src/pipeline/snapshot.js').Snapshot} snapshot
   * @param {() => void} [onBuilt] called once its files have built
   * @returns {OpenVersion}
   */
  const version = (snapshot, onBuilt = () => {}) => ({
    id: snapshot.id,
    date: snapshot.manifest.fetchedAt.slice(0, 10),
    files: async () => {
      let local = store;
      if (copy) {
        // Each file checked against the manifest, which goes last, then
        // live.json for the live one: a folder never names a snapshot it
        // doesn't hold whole.
        const paths = new Map(snapshotPaths(snapshot.manifest).map((p) => [snapshotKey(snapshot.id, p), p]));
        await copyKeys(store, copy, [...paths.keys()], (key, text) => checkFile(snapshot, /** @type {string} */ (paths.get(key)), text));
        const manifest = snapshotKey(snapshot.id, 'manifest');
        await copy.put(manifest, /** @type {string} */ (read.get(manifest)));
        if (snapshot === live) await copy.put(LIVE, liveText(snapshot.id));
        local = copy;
      }
      const built = await (build ?? buildSnapshot)(local.get, snapshot);
      const {errors} = builtReport(built);
      if (errors.length > 0 || !built.files) throw new Error(`Army snapshot ${snapshot.id} doesn't build:\n${errors.join('\n')}`);
      onBuilt();
      return built.files;
    },
  });
  return {
    ...version(live),
    label: `snapshot ${live.id} (${store.name})`,
    builtFrom: {data, snapshot: live.id},
    cap,
    languages: live.manifest.languages,
    // At or before live: a newer snapshot is one not yet made live, or one
    // rolled back. One with the same files as a version already built is
    // that version again (a download of a release that came back); one
    // with the same files as a snapshot that didn't build (a file missing
    // from R2, say) is built in its turn. The build builds each before it
    // asks for the next (scripts/army/versions.mjs), so `built` is up to date.
    older: async function* (onBroken) {
      const built = [live.manifest];
      const listing = {
        folders: async (/** @type {string} */ prefix) => {
          // A snapshot's folders only: another name (a copy made by hand,
          // say) is no snapshot, and R2's key may not sign it (r2.mjs
          // signV4), which would stop the build.
          const ids = (await store.folders(prefix)).filter((id) => SNAPSHOT_ID.test(id));
          // A list without live's own folder lists less than the store
          // holds: read as it is, it would leave out older versions unsaid.
          if (!ids.includes(live.id)) throw new Error(`${store.name} lists no ${prefix}${live.id}/, the live snapshot's folder: its list of snapshots can't be right`);
          return ids;
        },
        get: async (/** @type {string} */ key) => read.get(key) ?? keep(key, await store.find(key)),
      };
      for await (const snapshot of wholeSnapshots(listing, {from: live.id, onBroken})) {
        if (built.some((manifest) => sameFiles(manifest, snapshot.manifest))) continue;
        yield version(snapshot, () => built.push(snapshot.manifest));
      }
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
 * @property {(credentials: NonNullable<ReturnType<typeof r2Credentials>>) => import('./store.mjs').Reader} [r2]
 *   the bucket (r2Store)
 * @property {string} [r2Copy] where a build from R2 copies its snapshot (R2_COPY)
 * @property {Build} [build] what builds a snapshot (buildSnapshot)
 */
/** @typedef {typeof import('../../src/pipeline/snapshot.js').buildSnapshot} Build */

/**
 * The source ARMY_DATA names, opened, with the test copy for a preview
 * (PREVIEW=1) and the dev server only: never for another build, whatever
 * data it reads. yarn build:production empties PREVIEW, so that its
 * environment can't make it a preview's (source.test.mjs).
 * @param {Record<string, string | undefined>} env
 * @param {{serve?: boolean} & SourceIO} [how] serve: the dev server (armyData)
 * @returns {Promise<OpenSource>}
 */
export async function openArmySource(env, how = {}) {
  const kind = how.serve ? 'serve' : env.PREVIEW === '1' ? 'preview' : 'build';
  const source = await openData(env, VERSION_CAP[kind], how);
  const files = lazyOnce(source.files);
  return {...source, files, testCopy: kind === 'build' ? null : testCopy(source, files)};
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {number} cap the build's (VERSION_CAP)
 * @param {{serve?: boolean} & SourceIO} how
 */
async function openData(env, cap, {serve, r2 = r2Store, r2Copy = R2_COPY, build}) {
  const {data, warning} = armyData(env, {serve});
  if (data === 'fixture') return openFixture(warning);
  if (data !== 'r2') return openSnapshot(data, dirStore(path.resolve(ROOT, data)), cap, undefined, build);
  const bucket = r2(/** @type {NonNullable<ReturnType<typeof r2Credentials>>} */ (r2Credentials(env)));
  const offline = (/** @type {Error} */ e) => {
    throw e.name === R2_UNREACHABLE ? Object.assign(new Error(`${e.message}\n${OFFLINE}`), {name: e.name}) : e;
  };
  return openSnapshot(data, {
    name: bucket.name,
    get: (key) => bucket.get(key).catch(offline),
    find: (key) => bucket.find(key).catch(offline),
    folders: (prefix) => bucket.folders(prefix).catch(offline),
  }, cap, dirStore(r2Copy), build);
}
