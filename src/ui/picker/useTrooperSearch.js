// Loads the search index (src/search/indexes.js, built from the army data at
// build time: vite.config.js `virtual:search-index-<lang>`) the first time it
// is needed: the Matchup screen asks for it on mount, so it is ready by the
// time the picker opens. Recent picks are in the state document
// (lists.recents).
import {LATEST} from '../../data/army.js';
import {createSearch} from '../../search/search.js';
import {useLazy} from '../../data/useLazy.js';
import {versionLoaders} from '../../data/versionLoaders.js';

// One index per version and language, as the army data loads
// (data/army.js): unit, weapon and skill names are searched in the app's
// language (src/state/language.js).
/** @type {Record<string, () => Promise<{default: import('../../types.js').SearchIndex}>>} */
const INDEXES = {
  en: () => import('virtual:search-index-en'),
  es: () => import('virtual:search-index-es'),
};
const searchers = versionLoaders(LATEST, Object.fromEntries(Object.entries(INDEXES).map(([lang, load]) =>
  [lang, () => load().then((m) => createSearch(m.default))])));

// {searcher, error, retry}: searcher is null until loaded; after a failure,
// error is set and retry() loads it again.
/**
 * @param {boolean} enabled
 * @param {string} lang
 */
export function useSearcher(enabled, lang) {
  const {value: searcher, error, retry} = useLazy(searchers.load, searchers.key(lang), enabled);
  return {searcher, error, retry};
}
