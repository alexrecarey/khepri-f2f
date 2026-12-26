// Loads the search index (src/search/indexes.js, built from the army data at
// build time: vite.config.js `virtual:search-index-<lang>`) the first time it
// is needed: the Matchup screen asks for it on mount, so it is ready by the
// time the picker opens. Recent picks are in the state document
// (lists.recents).
import {VERSIONS} from '../../data/army.js';
import {fetchEach} from '../../data/fetchJson.js';
import {createSearch} from '../../search/search.js';
import {useVersion} from '../../data/useLazy.js';
import {langOf, loadersByVersion} from '../../data/versionLoaders.js';

// One index per version and language, as the army data loads
// (data/army.js): unit, weapon and skill names are searched in the app's
// language (src/state/language.js). The Latest's are the build's modules;
// an older version's, files it fetches.
/** @type {Record<string, () => Promise<import('../../types.js').SearchIndex>>} */
const LATEST_INDEXES = {
  en: () => import('virtual:search-index-en').then((m) => m.default),
  es: () => import('virtual:search-index-es').then((m) => m.default),
};
/** @param {import('../../types.js').ArmyVersion} version */
function searchLoaders({files}) {
  const indexes = files ? fetchEach(files.search) : LATEST_INDEXES;
  return Object.fromEntries(Object.entries(indexes).map(([lang, load]) => [lang, () => load().then(createSearch)]));
}
const searchers = loadersByVersion(VERSIONS, searchLoaders);

// The Latest's index in `lang` (or English), loaded behind a link's older
// version so that the browser keeps the file for offline use
// (ui/useWarmLatest.js); no searcher is built. Offline, nothing happens.
/** @param {string} lang */
export const warmLatestIndex = (lang) => LATEST_INDEXES[langOf(LATEST_INDEXES, lang)]().catch(() => null);

// {searcher, error, retry}: searcher is null until `version`'s is loaded
// (never another version's: data/lazyState.js versionShown); after a failure,
// error is set and retry() loads it again.
/**
 * @param {boolean} enabled
 * @param {import('../../types.js').ArmyVersion} version one of VERSIONS
 * @param {string} lang
 */
export function useSearcher(enabled, version, lang) {
  const {value: searcher, error, retry} = useVersion(/** @type {import('../../data/versionLoaders.js').VersionLoaders<import('../../types.js').Searcher>} */ (searchers.get(version.id)), lang, enabled);
  return {searcher, error, retry};
}
