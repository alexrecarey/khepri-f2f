// The army data and the search index load by version and language: one
// loader for each pair, run once and shared, and the key useLazy keeps each
// by (data/useLazy.js), so a change of either loads again while the last
// value stays on screen. A failure is forgotten, so the next use retries
// (lib/lazyOnce.js). A language with no loader loads English. The versions
// the build ships: data/army.js (for now one, the Latest).
import {lazyOnce} from '../lib/lazyOnce.js';

/**
 * @template T
 * @param {import('../types.js').ArmyVersion} version
 * @param {Record<string, () => Promise<T>>} byLang its loader in each language, English included
 */
export function versionLoaders(version, byLang) {
  /** @param {string} lang */
  const keyOf = (lang) => `${version.id}/${lang}`;
  const loaders = new Map(Object.entries(byLang).map(([lang, load]) => [keyOf(lang), lazyOnce(load)]));
  return {
    /** @param {string} lang */
    key: (lang) => keyOf(Object.hasOwn(byLang, lang) ? lang : 'en'),
    /**
     * @param {string} key one `key` gave
     * @returns {Promise<T>}
     */
    load: (key) => /** @type {() => Promise<T>} */ (loaders.get(key))(),
  };
}
