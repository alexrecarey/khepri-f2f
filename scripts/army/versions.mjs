// The versions of the army data a build ships (vite.config.js armyModules,
// `virtual:army-versions`): the live one, whose files are the build's own
// modules as before (its chunks, precached), then each older one the
// source lists (scripts/army/source.mjs OpenSource.older), built by this
// build, one at a time, and written as JSON files under dist/army/<id>/.
// None is offered to players yet: the app fetches an older version's files
// once Settings can choose one.
//
// A file's name holds its content's hash: the same snapshot builds other
// files after a code change, so a cached copy (the PWA's CacheFirst) is
// never stale, and a file that didn't change uploads nothing on deploy.
import {createHash} from 'node:crypto';
import {VERSIONS_DIR} from '../../src/army/versions.js';
import {isR2Failure} from './r2.mjs';
import {VERSION_CAP, VERSION_TRIES} from './source.mjs';

// The hash's length in a file name, as Vite's [hash].
const HASH_CHARS = 8;

// The service worker's rule for these files (vite.config.js runtimeCaching),
// once the app fetches one: kept as they are named by their content. Four
// a version (core, names, search index, and the English names for a version
// without the player's language) for as many versions as a build ships;
// the least recently used goes first. It is copied into the service worker
// as written, where nothing outside it is in scope: the path is
// VERSIONS_DIR's (versions.test.mjs checks).
export const VERSIONS_CACHE = {
  urlPattern: ({url}) => url.pathname.startsWith('/army/'),
  handler: /** @type {const} */ ('CacheFirst'),
  options: {
    cacheName: 'army-versions',
    expiration: {maxEntries: 4 * VERSION_CAP.build},
    // Only a file: a 200 that is JSON. Not a 404, and not the index.html
    // the site's assets answer a missing path with, if one gets past the
    // Worker (worker/armyFiles.js).
    plugins: [{
      cacheWillUpdate: async ({response}) => (
        response.status === 200 && /^application\/json\b/.test(response.headers.get('content-type') ?? '') ? response : null),
    }],
  },
};

/** @typedef {{fileName: string, text: string}} Asset a file to write under dist/ */

/**
 * The army data of one version, as vite.config.js loadArmyData reads it.
 * @typedef {object} ArmyData
 * @property {import('../../src/types.js').Army} army army.json: the English data
 * @property {Record<string, import('../../src/types.js').NamesFile>} names each other language's names file
 * @property {{core: import('../../src/types.js').ArmyCore, names: import('../../src/types.js').NamesFile}} split army.json's core and English names (army/localize.js splitNames)
 * @property {typeof import('../../src/search/indexes.js').searchIndex} searchIndex
 */

/**
 * An older version's files: what the live one's modules hold, as minified
 * JSON. The core without names, each language's names (the English ones
 * split out of army.json, as for live) and each language's search index,
 * each named by its content.
 * @param {string} id the version's
 * @param {ArmyData} data
 * @returns {{files: import('../../src/types.js').ArmyVersionFiles, assets: Asset[]}}
 */
export function versionFiles(id, {army, names, split, searchIndex}) {
  /** @type {Asset[]} */
  const assets = [];
  /** @param {string} name @param {unknown} value @returns {string} its path */
  const asset = (name, value) => {
    const text = JSON.stringify(value);
    const hash = createHash('sha256').update(text).digest('base64url').slice(0, HASH_CHARS);
    const fileName = `${VERSIONS_DIR}/${id}/${name}.${hash}.json`;
    assets.push({fileName, text});
    return `/${fileName}`;
  };
  const langs = ['en', ...Object.keys(names)];
  const files = {
    core: asset('core', split.core),
    names: Object.fromEntries(langs.map((lang) => [lang, asset(`names.${lang}`, lang === 'en' ? split.names : names[lang])])),
    search: Object.fromEntries(langs.map((lang) => [lang, asset(`search.${lang}`, searchIndex(army, lang, names[lang]))])),
  };
  return {files, assets};
}

/**
 * The versions a build ships, newest first, the live one first. The live
 * one is built before any older one: when it doesn't build, this rejects
 * and builds nothing more (the build stops, as before). Then each older one
 * the source lists, one at a time, so the build holds the live data and one
 * older version at once, until it ships the source's cap of versions or
 * has built VERSION_TRIES times that many snapshots, the live one and those
 * that failed included (source.mjs VERSION_CAP). An older one that doesn't
 * build (a file missing or not the one its manifest names, a failed check),
 * or whose manifest can't be read, is left out (`dropped`, with why) and
 * the build goes on. R2 failing (r2.mjs isR2Failure), while listing or
 * copying any of them, stops it: that is no fault of the snapshot. With a
 * cap of 1 (the fixture, the dev server), nothing older is listed or built:
 * the list is the live one's id and date.
 * @param {import('./source.mjs').OpenSource} source
 * @param {object} how
 * @param {() => Promise<unknown>} how.live builds the live version, once however often it is
 *   called (vite.config.js armyData)
 * @param {(version: import('./source.mjs').OpenVersion) => Promise<ReturnType<typeof versionFiles>>} how.build
 *   builds an older one: its files; rejects when it doesn't build
 * @param {(line: string) => void} [how.log] what the build's log says of each
 * @param {(line: string) => void} [how.warn]
 * @param {() => number} [how.now] the clock, in ms, for the time each took
 * @returns {Promise<{versions: import('../../src/types.js').ArmyVersion[], assets: Asset[], builtFrom: import('./source.mjs').BuiltFrom}>}
 */
export async function buildVersions(source, {live, build, log = () => {}, warn = () => {}, now = Date.now}) {
  /** @type {import('../../src/types.js').ArmyVersion[]} */
  const versions = [{id: source.id, date: source.date}];
  /** @type {Asset[]} */
  const assets = [];
  /** @type {{id: string, error: string}[]} */
  const dropped = [];
  /** @param {string} id @param {unknown} e */
  const drop = (id, e) => {
    const error = /** @type {Error} */ (e).message;
    dropped.push({id, error});
    warn(`Army data: older version ${id} left out: ${error}`);
  };
  // The snapshots built, the live one included: a manifest that can't be
  // read costs no build, so it isn't counted.
  let tried = 1;
  const enough = () => versions.length >= source.cap || tried >= VERSION_TRIES * source.cap;
  if (!enough()) {
    for await (const version of source.older(drop)) {
      await live();
      tried++;
      const started = now();
      const built = await build(version).catch((e) => {
        if (isR2Failure(e)) throw e;
        drop(version.id, e);
        return null;
      });
      if (built) {
        versions.push({id: version.id, date: version.date, files: built.files});
        assets.push(...built.assets);
        log(`Army data: older version ${version.id} (${version.date}) built in ${((now() - started) / 1000).toFixed(1)} s`);
      }
      // Before the next manifest is read.
      if (enough()) break;
    }
  }
  return {versions, assets, builtFrom: {...source.builtFrom, older: versions.slice(1).map((v) => v.id), dropped}};
}

/**
 * The files `versions` name that aren't among `fileNames`, the build's
 * output (vite.config.js checks its bundle): each would be a 404 for the
 * app.
 * @param {import('../../src/types.js').ArmyVersion[]} versions
 * @param {string[]} fileNames
 */
export function missingFiles(versions, fileNames) {
  const written = new Set(fileNames.map((name) => `/${name}`));
  return versions.flatMap(({files}) => (files ? [files.core, ...Object.values(files.names), ...Object.values(files.search)] : []))
    .filter((file) => !written.has(file));
}
