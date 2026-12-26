// The army data and the search index load by version and language: one
// loader for each pair, run once and shared, and the key useVersion keeps
// each by (data/useLazy.js), so a change of either loads again. A failure is
// forgotten, so the next use retries (lib/lazyOnce.js). A language with no
// loader loads English: an older version may lack the player's language.
// The versions the build ships, and how each loads: data/army.js.
import {lazyOnce} from '../lib/lazyOnce.js';

/**
 * The language of a version's data that loads in `lang`: `lang`, or English
 * when the version has none in it (data/keepPinned.js fetches the same).
 * @param {Record<string, unknown>} byLang the version's loaders, or files, by language
 * @param {string} lang
 */
export const langOf = (byLang, lang) => (Object.hasOwn(byLang, lang) ? lang : 'en');

/**
 * One version's loaders: `key(lang)` the key of its data in `lang`,
 * `load(key)` that data, `owns(key)` whether a key is one of this
 * version's (useVersion shows no other version's data), and `peek(key)`
 * its data once loaded, as `{value}`, else null (so a version already in
 * memory shows at once: data/lazyState.js versionShown).
 * @template T
 * @typedef {{key: (lang: string) => string, load: (key: string) => Promise<T>, owns: (key: string | null) => boolean, peek: (key: string) => {value: T} | null}} VersionLoaders
 */

/**
 * @template T
 * @param {import('../types.js').ArmyVersion} version
 * @param {Record<string, () => Promise<T>>} byLang its loader in each language, English included
 * @returns {VersionLoaders<T>}
 */
export function versionLoaders(version, byLang) {
  /** @param {string} lang */
  const keyOf = (lang) => `${version.id}/${lang}`;
  /** @type {Map<string, {value: T}>} */
  const done = new Map();
  const loaders = new Map(Object.entries(byLang).map(([lang, load]) => [keyOf(lang), lazyOnce(() => load().then((value) => {
    done.set(keyOf(lang), {value});
    return value;
  }))]));
  return {
    key: (lang) => keyOf(langOf(byLang, lang)),
    load: (key) => /** @type {() => Promise<T>} */ (loaders.get(key))(),
    owns: (key) => key !== null && loaders.has(key),
    peek: (key) => done.get(key) ?? null,
  };
}

/**
 * Each version's loaders, by its id.
 * @template T
 * @param {readonly import('../types.js').ArmyVersion[]} versions
 * @param {(version: import('../types.js').ArmyVersion) => Record<string, () => Promise<T>>} byLang each one's loader in each language
 * @returns {Map<string, VersionLoaders<T>>}
 */
export const loadersByVersion = (versions, byLang) => new Map(versions.map((v) => [v.id, versionLoaders(v, byLang(v))]));
