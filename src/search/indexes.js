// The search index of one language, from army.json and that language's names
// file: what the picker searches (useTrooperSearch). Pure, so whatever holds
// the army can call it: scripts/build-search-index.mjs, `yarn search-eval`
// and the tests today.
import {splitNames, withNames} from '../army/localize.js';
import {translator} from '../i18n/index.js';
import en from '../i18n/en.js';
import es from '../i18n/es.js';
import {buildIndex} from './buildIndex.js';

// Each language's copy, to name weapons as the app does in it (army/names.js
// weaponName). A new language is listed here too (src/state/language.js).
/** @type {Record<string, Record<string, string>>} */
const MESSAGES = {en, es};

/**
 * @param {import('../types.js').Army} army army.json: the English data
 * @param {string} lang
 * @param {import('../types.js').NamesFile} [names] `lang`'s names file (names.<lang>.json); none for English
 * @returns {import('../types.js').SearchIndex}
 */
export function searchIndex(army, lang, names) {
  const messages = MESSAGES[lang];
  if (!messages) throw new Error(`No copy for language ${lang} (src/search/indexes.js MESSAGES)`);
  if (lang !== 'en' && !names) throw new Error(`No names file for language ${lang}`);
  const data = names ? withNames(splitNames(army).core, names, lang) : army;
  return buildIndex(data, translator(messages, lang, data.terms));
}
