// The versions of the army data a build ships (vite.config.js armyModules,
// `virtual:army-versions`): the live one, whose files are the build's own
// modules as before (its chunks, precached), then each older one the
// source lists (scripts/army/source.mjs OpenSource.older), built by this
// build, one at a time, and written as JSON files under dist/army/<id>/.
// The app fetches an older version's files when Settings chooses it
// (src/data/army.js), and a page still running the last build fetches the
// chosen one's anew when this build's service worker takes over, from the
// list a build also writes as a file (versionsListFile,
// src/data/keepPinned.js). A preview and the dev server list the test copy
// after them (testCopy.mjs), built the same way.
//
// A file's name holds its content's hash: the same snapshot builds other
// files after a code change, so a cached copy (the PWA's CacheFirst) is
// never stale, and a file that didn't change uploads nothing on deploy.
// The dev server lists the test copy without building it, and builds it on
// the first request for one of its files (devVersions): there a name holds
// the server's start instead, as a restart may build other files.
import {createHash} from 'node:crypto';
import {VERSIONS_DIR, VERSIONS_LIST} from '../../src/army/versions.js';
import {versionBounds} from '../../src/pipeline/changelog.js';
import {isR2Failure} from './r2.mjs';
import {VERSION_CAP, VERSION_TRIES} from './source.mjs';

// The hash's length in a file name, as Vite's [hash].
const HASH_CHARS = 8;

// The service worker's rule for these files (vite.config.js runtimeCaching),
// once the app fetches one: kept as they are named by their content. Four
// a version (core, names, search index, and the English names for a version
// without the player's language) for as many versions as a build ships,
// about 38 MB at the cap (3.2 MB a version, on the fixture's data); the
// least recently used goes first. A version used again after a deploy that
// renamed its files is kept under the new names too (by the app, or for the
// version chosen by src/data/keepPinned.js as the deploy takes over), and
// the old copies stay until they are the least recently used: a player who
// keeps one version through many deploys can fill the cap with its old
// copies, about 67 MB if each deploy renames its core and search index, 90
// MB if only its core (1.9 MB). The cap counts files, not bytes. It is
// copied into the service worker as written, where nothing outside it is in
// scope: the path is VERSIONS_DIR's (versions.test.mjs checks).
export const VERSIONS_CACHE = {
  urlPattern: ({url}) => url.pathname.startsWith('/army/'),
  handler: /** @type {const} */ ('CacheFirst'),
  options: {
    cacheName: 'army-versions',
    expiration: {maxEntries: 4 * VERSION_CAP.build},
    // Only a file: a 200 that is JSON. Not a 404, and not index.html, the
    // site's answer for any other path it has no file for
    // (worker/fallback.js), if one gets past worker/armyFiles.js.
    plugins: [{
      cacheWillUpdate: async ({response}) => (
        response.status === 200 && /^application\/json\b/.test(response.headers.get('content-type') ?? '') ? response : null),
    }],
  },
};

/** @typedef {{fileName: string, text: string}} Asset a file to write under dist/ */
/** @typedef {{testCopy?: true}} Flag what the list and the build's record say of the test copy */

/**
 * The army data of one version, as vite.config.js loadArmyData reads it.
 * @typedef {object} ArmyData
 * @property {import('../../src/types.js').Army} army army.json: the English data
 * @property {Record<string, import('../../src/types.js').NamesFile>} names each other language's names file
 * @property {{core: import('../../src/types.js').ArmyCore, names: import('../../src/types.js').NamesFile}} split army.json's core and English names (army/localize.js splitNames)
 * @property {typeof import('../../src/search/indexes.js').searchIndex} searchIndex
 */

/**
 * Corvus Belli's version of the data as a version's name writes it: the
 * one its armies agree on, or the lowest and highest with the start they
 * share written once ("7.26351.308–309"), short enough for a phone's
 * select. Ends with a different number of parts are written in full
 * ("7.26351–7.26351.1", not "7.26351–1"), as what follows the dash stands
 * for the same number of parts at the end (Alex, 2026-12-28).
 * @param {[string, string]} bounds pipeline/changelog.js versionBounds
 */
export function shortRange([low, high]) {
  if (low === high) return low;
  const lows = low.split('.');
  const highs = high.split('.');
  if (lows.length !== highs.length) return `${low}–${high}`;
  let shared = 0;
  while (shared < highs.length - 1 && lows[shared] === highs[shared]) shared += 1;
  return `${low}–${highs.slice(shared).join('.')}`;
}

/**
 * What names a version besides its date (the army-versions plan's V2 a,
 * Alex, 2026-12-25: "17 Dec 2026 · 7.26351.308"), from its built army:
 * Corvus Belli's version of the data (shortRange), and the time it was
 * fetched (HH:MM, UTC), which tells apart two that share a date and that
 * version. The app shows them as the list gives them (state/armyVersion.js).
 * @param {import('../../src/types.js').Army} army
 * @returns {Pick<import('../../src/types.js').ArmyVersion, 'time' | 'version'>}
 */
export const releaseOf = (army) => ({time: new Date(army.generatedAt).toISOString().slice(11, 16), version: shortRange(versionBounds(army))});

/** @param {string} text */
const contentHash = (text) => createHash('sha256').update(text).digest('base64url').slice(0, HASH_CHARS);

/**
 * Where a version's files are, each path given by `at` from the file's
 * name (core, or names or search and a language): those of `langs`.
 * @param {string[]} langs English first
 * @param {(name: string) => string} at
 * @returns {import('../../src/types.js').ArmyVersionFiles}
 */
function filesIn(langs, at) {
  const each = (/** @type {string} */ kind) => Object.fromEntries(langs.map((lang) => [lang, at(`${kind}.${lang}`)]));
  return {core: at('core'), names: each('names'), search: each('search')};
}
// A file's name under dist/, army/<id>/<name>.<tag>.json: served at / and that.
const fileName = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ tag) => `${VERSIONS_DIR}/${id}/${name}.${tag}.json`;

/**
 * An older version's files: what the live one's modules hold, as minified
 * JSON. The core without names, each language's names (the English ones
 * split out of army.json, as for live) and each language's search index,
 * each named by its content, or by `tag` (the dev server's).
 * @param {string} id the version's
 * @param {ArmyData} data
 * @param {(text: string) => string} [tag] what names a file, from its text
 * @returns {{files: import('../../src/types.js').ArmyVersionFiles, assets: Asset[], release: ReturnType<typeof releaseOf>}}
 */
export function versionFiles(id, {army, names, split, searchIndex}, tag = contentHash) {
  /** @type {Asset[]} */
  const assets = [];
  /** @type {Record<string, (lang: string) => unknown>} */
  const content = {
    core: () => split.core,
    names: (lang) => (lang === 'en' ? split.names : names[lang]),
    search: (lang) => searchIndex(army, lang, names[lang]),
  };
  const files = filesIn(['en', ...Object.keys(names)], (name) => {
    const [kind, lang] = name.split('.');
    const text = JSON.stringify(content[kind](lang));
    const file = fileName(id, name, tag(text));
    assets.push({fileName: file, text});
    return `/${file}`;
  });
  return {files, assets, release: releaseOf(army)};
}

// The tag of the files the dev server lists (devVersions): new at each
// start, from the clock, in the form of a hash.
export const serveTag = (now = Date.now) => contentHash(String(now()));

/**
 * The dev server's source, which always has the test copy (source.mjs
 * openArmySource).
 * @typedef {import('./source.mjs').OpenSource & {testCopy: import('./source.mjs').OpenVersion}} DevSource
 */

/**
 * The versions the dev server lists: the live one and the test copy (its
 * cap of 1 lists no older one). The copy isn't built for the list, so that
 * the dev server starts as fast as before: its files are named by the
 * server's `tag`, in the live one's languages, and the server builds them
 * (versionFiles with that tag) on the first request for one
 * (vite.config.js). Both are named from the live army (releaseOf), which
 * the app's modules build anyway: the copy is the live data with two
 * changes, and the app names it by its flag.
 * @param {DevSource} source
 * @param {string} tag serveTag's
 * @param {import('../../src/types.js').Army} army the live one's, built
 * @returns {import('../../src/types.js').ArmyVersion[]}
 */
export function devVersions({id, date, languages, testCopy}, tag, army) {
  const release = releaseOf(army);
  return [{id, date, ...release}, {id: testCopy.id, date: testCopy.date, ...release, testCopy: true, files: filesIn(languages, (name) => `/${fileName(testCopy.id, name, tag)}`)}];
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
 * the list is the live one alone. Each is named from its built army
 * (releaseOf), the live one too. Then the source's test copy, if
 * it has one (a preview's), past the cap, so that a preview's real
 * versions are those it would ship without it: built as an older one is,
 * and left out the same way, flagged as the copy in `dropped` too.
 * @param {import('./source.mjs').OpenSource} source
 * @param {object} how
 * @param {() => Promise<{army: import('../../src/types.js').Army}>} how.live builds the live
 *   version, once however often it is called (vite.config.js armyData)
 * @param {(version: import('./source.mjs').OpenVersion) => Promise<ReturnType<typeof versionFiles>>} how.build
 *   builds an older one: its files and what names it; rejects when it doesn't build
 * @param {(line: string) => void} [how.log] what the build's log says of each
 * @param {(line: string) => void} [how.warn]
 * @param {() => number} [how.now] the clock, in ms, for the time each took
 * @returns {Promise<{versions: import('../../src/types.js').ArmyVersion[], assets: Asset[], builtFrom: import('./source.mjs').BuiltFrom}>}
 */
export async function buildVersions(source, {live, build, log = () => {}, warn = () => {}, now = Date.now}) {
  /** @type {import('../../src/types.js').ArmyVersion[]} */
  const versions = [{id: source.id, date: source.date, ...releaseOf((await live()).army)}];
  /** @type {Asset[]} */
  const assets = [];
  /** @type {import('./source.mjs').BuiltFrom['dropped']} */
  const dropped = [];
  /** @param {string} id @param {unknown} e @param {string} [what] what the log calls it @param {Flag} [flag] */
  const drop = (id, e, what = `older version ${id}`, flag = {}) => {
    const error = /** @type {Error} */ (e).message;
    dropped.push({id, error, ...flag});
    warn(`Army data: ${what} left out: ${error}`);
  };
  /**
   * Builds a version after the live one, and lists it if it builds.
   * @param {import('./source.mjs').OpenVersion} version
   * @param {string} what what the log calls it
   * @param {Flag} [flag]
   */
  const take = async (version, what, flag = {}) => {
    const started = now();
    const built = await build(version).catch((e) => {
      if (isR2Failure(e)) throw e;
      drop(version.id, e, what, flag);
      return null;
    });
    if (built) {
      versions.push({id: version.id, date: version.date, ...built.release, ...flag, files: built.files});
      assets.push(...built.assets);
      log(`Army data: ${what} (${version.date}) built in ${((now() - started) / 1000).toFixed(1)} s`);
    }
  };
  // The snapshots built, the live one included: a manifest that can't be
  // read costs no build, so it isn't counted.
  let tried = 1;
  const enough = () => versions.length >= source.cap || tried >= VERSION_TRIES * source.cap;
  if (!enough()) {
    for await (const version of source.older(drop)) {
      tried++;
      await take(version, `older version ${version.id}`);
      // Before the next manifest is read.
      if (enough()) break;
    }
  }
  const older = versions.slice(1).map((v) => v.id);
  if (source.testCopy) await take(source.testCopy, 'the test copy', {testCopy: true});
  return {versions, assets, builtFrom: {...source.builtFrom, older, dropped, testCopy: versions.some((v) => v.testCopy)}};
}

/**
 * `virtual:army-versions` as the app imports it (src/env.d.ts): the
 * versions, and how many older snapshots the build left out, which About
 * says (the test copy isn't one).
 * @param {import('../../src/types.js').ArmyVersion[]} versions
 * @param {import('./source.mjs').BuiltFrom['dropped']} [dropped]
 */
export const versionsModule = (versions, dropped = []) => (
  `export default ${JSON.stringify(versions)};\nexport const dropped = ${dropped.filter((d) => !d.testCopy).length};\n`);

/**
 * The same list as a file (src/army/versions.js VERSIONS_LIST), which a
 * page still running the last build reads when this build's service worker
 * takes over (src/data/keepPinned.js), and the site's Worker reads for a
 * link's card on an older version (worker/linkCards.js).
 * @param {import('../../src/types.js').ArmyVersion[]} versions
 * @returns {Asset}
 */
export const versionsListFile = (versions) => ({fileName: VERSIONS_LIST.slice(1), text: JSON.stringify(versions)});

/**
 * The paths of the files `versions` name, as the app fetches them: each
 * version's but the live one's, whose files are modules.
 * @param {import('../../src/types.js').ArmyVersion[]} versions
 */
export const listedFiles = (versions) => versions.flatMap(({files}) => (
  files ? [files.core, ...Object.values(files.names), ...Object.values(files.search)] : []));

/**
 * The files `versions` name that aren't among `fileNames`, the build's
 * output (vite.config.js checks its bundle): each would be a 404 for the
 * app.
 * @param {import('../../src/types.js').ArmyVersion[]} versions
 * @param {string[]} fileNames
 */
export function missingFiles(versions, fileNames) {
  const written = new Set(fileNames.map((name) => `/${name}`));
  return listedFiles(versions).filter((file) => !written.has(file));
}
