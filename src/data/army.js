// The army data is static reference data, not state: loaded once per
// version and language, on first use, and shared by everything that needs
// it (data/versionLoaders.js). The build lists the versions it ships
// (vite.config.js `virtual:army-versions`), newest first, then a preview's
// test copy: for now the app loads only the Latest, whose files are the
// build's own modules. A version ships as a
// language-neutral core plus one names file per language
// (src/army/localize.js), so a player only downloads their own language's
// names; the build supplies each language's file, the English one split
// out of army.json (vite.config.js armyModules).
import versions from 'virtual:army-versions';
import {lazyOnce} from '../lib/lazyOnce.js';
import {withNames} from '../army/localize.js';
import {useLazy} from './useLazy.js';
import {versionLoaders} from './versionLoaders.js';

// The version the app loads, for now the only one. About shows its date.
export const LATEST = versions[0];

const loadCore = lazyOnce(() => import('virtual:army-core').then((m) => m.default));
const NAMES = {
  en: () => import('virtual:army-names-en'),
  es: () => import('virtual:army-names-es'),
};
const armies = versionLoaders(LATEST, Object.fromEntries(Object.entries(NAMES).map(([lang, load]) =>
  [lang, () => Promise.all([loadCore(), load()]).then(([core, names]) => withNames(core, names.default, lang))])));

// The army in `lang` once loaded (null until the first one is); starts
// loading when `enabled`. While another language loads, the last one stays
// on screen. After a failure, retry() loads it again.
/**
 * @param {boolean} enabled
 * @param {string} lang
 */
export function useArmy(enabled, lang) {
  const {value: army, error, retry} = useLazy(armies.load, armies.key(lang), enabled);
  return {army, error, retry};
}
