// One army data version's data for React (the army data and the search
// index, which load once per version and language on first use:
// data/versionLoaders.js). Never another version's data; a failure is kept
// for its key, so it isn't retried in a loop, and retry() loads it again,
// as does wanting that key again after another. Each of these rules is a
// pure function of the state (data/lazyState.js). The loaders are
// module-level lazyOnce loaders (lib/lazyOnce.js), so a loaded key costs
// nothing.
import {useCallback, useEffect, useState} from 'react';
import {EMPTY, failed, loaded, needsLoad, retried, versionShown, wanting} from './lazyState.js';

/**
 * One version's data in `lang` (the army data, the search index): its
 * value, null while it loads (`loading`), its error, and retry().
 * @template T
 * @param {import('./versionLoaders.js').VersionLoaders<T>} loaders the version's
 * @param {string} lang
 * @param {boolean} [enabled]
 */
export function useVersion(loaders, lang, enabled = true) {
  const key = loaders.key(lang);
  const {load} = loaders;
  const [stored, setState] = useState(/** @type {import('./lazyState.js').LazyState<T>} */ (EMPTY));
  // A failure kept for another key goes as soon as this key is wanted
  // (state adjusted while rendering, as React does for a changed prop).
  const state = wanting(stored, key);
  if (state !== stored) setState(state);
  const {valueKey, errorKey} = state;
  useEffect(() => {
    if (!needsLoad({valueKey, errorKey}, key, enabled)) return undefined;
    let live = true;
    load(key).then(
      (value) => live && setState(loaded(key, value)),
      (e) => live && setState((s) => failed(s, key, e)),
    );
    return () => { live = false; };
  }, [load, key, enabled, valueKey, errorKey]);
  const retry = useCallback(() => setState(retried), []);
  return {...versionShown(state, key, loaders, enabled), retry};
}
