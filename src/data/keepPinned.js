// The version chosen in Settings keeps working offline after a deploy. The
// service worker keeps an older version's files once the app fetches them
// (scripts/army/versions.mjs VERSIONS_CACHE), under names that hold their
// content's hash, and a new build may name them anew (a code change builds
// other files from the same snapshot). The first visit after a deploy runs
// the last build, from the precache, with the files it kept; the new
// service worker installs behind it and takes over (vite.config.js
// registerType 'autoUpdate'), and the next visit runs the new build, whose
// files nothing fetched yet: offline, that version wouldn't load.
// So when a new service worker takes over an open page, the page reads the
// new build's list (army/versions.js VERSIONS_LIST) and fetches through it
// the files that build loads for the version chosen, in the player's
// language: the version state/armyVersion.js chosenVersion picks (the next
// visit's, so not a link's for this one), and the files data/army.js and
// the picker load for it in the app's language (state/language.js
// appLanguage, versionLoaders.js langOf).
// The page isn't reloaded: the player may be mid-matchup.
// - On the Latest nothing is fetched, not even the list: its files are the
//   new build's modules, cached as before. A chosen id the new build no
//   longer lists, or ships as its Latest, has no files to fetch.
// - When a fetch fails (offline halfway), the files fetched are kept and
//   the next visit offline can fail, as before; the app fetches the others
//   on their next use online. Nothing is retried meanwhile. So too when a
//   third build was deployed before the list was read: its list is read.
// - Two tabs take turns (a Web Lock): the second finds the files kept.
import {VERSIONS_LIST} from '../army/versions.js';
import {chosenId, chosenVersion} from '../state/armyVersion.js';
import {appLanguage} from '../state/language.js';
import {fetchFile, fetchJson} from './fetchJson.js';
import {langOf} from './versionLoaders.js';

/** @typedef {import('../state/armyVersion.js').ChoiceState} ChoiceState */
/** @typedef {import('../state/armyVersion.js').Versions} Versions */

// The lock the tabs take turns on.
export const KEEP_LOCK = 'keep-army-version';

/**
 * The files `versions` (a build's list) loads for the version chosen in
 * `state`, in `lang`: its core, names and search index. None for the
 * Latest, an id the list lacks, or one it ships as its Latest (its files
 * are that build's modules).
 * @param {ChoiceState} state
 * @param {Versions} versions
 * @param {string} lang
 * @returns {string[]}
 */
export function pinnedFiles(state, versions, lang) {
  const {files} = chosenVersion(state, versions).version;
  return files ? [files.core, files.names[langOf(files.names, lang)], files.search[langOf(files.search, lang)]] : [];
}

/**
 * Fetches the list of the build now served, never a copy kept, then
 * through the service worker the files it loads for the version chosen
 * (pinnedFiles), so that it keeps them. On the Latest, nothing. Resolves
 * with the files fetched; rejects once every fetch has ended if one failed.
 * @param {ChoiceState} state
 * @param {string} lang
 * @param {typeof fetch} [fetchFn]
 * @returns {Promise<string[]>}
 */
export async function keepPinned(state, lang, fetchFn = fetch) {
  if (chosenId(state) === null) return [];
  /** @type {Versions} */
  const versions = await fetchJson(VERSIONS_LIST, (path) => fetchFn(path, {cache: 'no-cache'}));
  const paths = pinnedFiles(state, versions, lang);
  // Each read to its end, so that this ends, and the lock goes, once the
  // files have downloaded (the next tab finds them kept), and a download
  // cut off halfway fails. The bytes, not the JSON: nothing is parsed.
  const fetched = await Promise.allSettled(paths.map(async (path) => (await fetchFile(path, fetchFn)).arrayBuffer()));
  const failed = fetched.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
  return paths;
}

/**
 * Runs keepPinned each time a new service worker takes over this page, on
 * the state then, one tab at a time; a failure is logged.
 * @param {() => ChoiceState} getState
 * @param {object} [env] the browser's, or a test's
 * @param {Pick<ServiceWorkerContainer, 'addEventListener'> | null} [env.serviceWorker] none where there is no service worker
 * @param {Pick<LockManager, 'request'> | null} [env.locks] none in an older browser: the tabs don't take turns
 * @param {typeof fetch} [env.fetchFn]
 * @param {(line: string) => void} [env.warn]
 */
export function keepPinnedOnUpdate(getState, {serviceWorker = globalThis.navigator?.serviceWorker ?? null, locks = globalThis.navigator?.locks ?? null, fetchFn, warn = console.warn} = {}) {
  /** @param {unknown} e */
  const logged = (e) => {
    warn(`Army data: the version chosen in Settings may not load offline before the next visit online: ${/** @type {Error} */ (e).message}`);
    return [];
  };
  serviceWorker?.addEventListener('controllerchange', () => {
    const state = getState();
    const keep = () => keepPinned(state, appLanguage(state), fetchFn).catch(logged);
    // The lock itself can be refused (an opaque origin): logged the same.
    return locks ? locks.request(KEEP_LOCK, keep).catch(logged) : keep();
  });
}
