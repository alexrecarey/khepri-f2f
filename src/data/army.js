// The army data is static reference data, not state: loaded once per
// version and language, on first use, and shared by everything that needs
// it (data/versionLoaders.js). The build lists the versions it ships
// (vite.config.js `virtual:army-versions`), newest first, then a preview's
// test copy, and the player picks one in Settings (state/armyVersion.js).
// The Latest's files are the build's own modules (its core precached); an
// older version's are JSON files the app fetches (data/fetchJson.js), which
// the service worker keeps once fetched (scripts/army/versions.mjs
// VERSIONS_CACHE). A version ships as a language-neutral core plus one
// names file per language (src/army/localize.js), so a player only
// downloads their own language's names; an older version without the
// player's language loads English. For the Latest the build supplies each
// language's file, the English one split out of army.json (vite.config.js
// armyModules).
import versions, {dropped} from 'virtual:army-versions';
import {lazyOnce} from '../lib/lazyOnce.js';
import {withNames} from '../army/localize.js';
import {armyVersion} from '../state/armyVersion.js';
import {useAppState} from '../state/store.js';
import {fetchEach, fetchJson} from './fetchJson.js';
import {useVersion} from './useLazy.js';
import {langOf, loadersByVersion} from './versionLoaders.js';

// The versions the build ships; the first is the Latest. DROPPED: how many
// older snapshots it left out, as this app can't build them (About).
export const VERSIONS = versions;
export const DROPPED = dropped;

/** @typedef {import('../types.js').ArmyVersion} ArmyVersion */

// The Latest's modules: its core, and its names in each language.
const latestCore = () => import('virtual:army-core').then((m) => m.default);
/** @type {Record<string, () => Promise<import('../types.js').NamesFile>>} */
const LATEST_NAMES = {
  en: () => import('virtual:army-names-en').then((m) => m.default),
  es: () => import('virtual:army-names-es').then((m) => m.default),
};

/**
 * A version's army in each language it has: its core, loaded once for all
 * of them, with that language's names.
 * @param {ArmyVersion} version
 */
function armyLoaders({files}) {
  const loadCore = lazyOnce(files ? () => fetchJson(files.core) : latestCore);
  const names = files ? fetchEach(files.names) : LATEST_NAMES;
  return Object.fromEntries(Object.entries(names).map(([lang, load]) =>
    [lang, () => Promise.all([loadCore(), load()]).then(([core, langNames]) => withNames(core, langNames, lang))]));
}
const armies = loadersByVersion(versions, armyLoaders);

// The Latest's names in `lang` (or English), loaded behind a link's older
// version so that the browser keeps the file for offline use
// (ui/useWarmLatest.js); the army isn't built. Offline, nothing happens.
/** @param {string} lang */
export const warmLatestNames = (lang) => LATEST_NAMES[langOf(LATEST_NAMES, lang)]().catch(() => null);

// The version the Matchup side runs on (state/armyVersion.js): a link's for
// this visit, else the one chosen in Settings; one of VERSIONS, the same
// object while the choice stands.
export const useArmyVersion = () => useAppState((s) => armyVersion(s, versions).version);

// `version`'s army in `lang` once loaded (null until it is, `loading`
// meanwhile); starts loading when `enabled`. While another language loads,
// the last one stays on screen; while another version loads, none does
// (data/lazyState.js versionShown). After a failure, retry() loads it again.
/**
 * @param {boolean} enabled
 * @param {ArmyVersion} version one of VERSIONS
 * @param {string} lang
 */
export function useArmy(enabled, version, lang) {
  const {value: army, error, loading, retry} = useVersion(/** @type {import('./versionLoaders.js').VersionLoaders<import('../types.js').Army>} */ (armies.get(version.id)), lang, enabled);
  return {army, error, loading, retry};
}
