// What useVersion (data/useLazy.js) shows and does, as pure
// functions of its state, so that each rule is tested without React
// (lazyState.test.mjs). The state: the last value loaded and its key, and
// the last failure and its key.
//
// - A key loads when it is wanted, not loaded, and not kept as failed: a
//   failure waits for retry() or for another key, so it isn't retried in a
//   loop.
// - A failure is dropped when the key changes away from it, so choosing
//   that key again loads it again (an army data version that failed
//   offline, then chosen again once online).
// - An error shows only for its own key, and only while its value isn't in:
//   one loaded meanwhile by another use of the loaders (Settings loading
//   the trooper list the Matchup screen failed on) takes its place.
// - A version's data shows only that version's: never another's, whose
//   units and stats aren't this one's. Its data in another language stays
//   on screen while this language loads; data already in memory shows at
//   once, with no empty frame between two loaded versions.

/**
 * @template T
 * @typedef {{value: T | null, valueKey: string | null, error: unknown, errorKey: string | null}} LazyState
 */

/** @type {LazyState<never>} */
export const EMPTY = {value: null, valueKey: null, error: null, errorKey: null};

/**
 * Whether `key` should load now.
 * @param {Pick<LazyState<unknown>, 'valueKey' | 'errorKey'>} s
 * @param {string} key
 * @param {boolean} enabled
 */
export const needsLoad = (s, key, enabled) => enabled && s.valueKey !== key && s.errorKey !== key;

/**
 * The state once `key` is wanted: a failure kept for another key is dropped.
 * @template T
 * @param {LazyState<T>} s
 * @param {string} key
 * @returns {LazyState<T>}
 */
export const wanting = (s, key) => (s.errorKey !== null && s.errorKey !== key ? {...s, error: null, errorKey: null} : s);

/**
 * @template T
 * @param {string} key
 * @param {T} value
 * @returns {LazyState<T>}
 */
export const loaded = (key, value) => ({value, valueKey: key, error: null, errorKey: null});

/**
 * @template T
 * @param {LazyState<T>} s
 * @param {string} key
 * @param {unknown} error
 * @returns {LazyState<T>}
 */
export const failed = (s, key, error) => ({...s, error, errorKey: key});

/**
 * retry(): the failure forgotten, so its key loads again.
 * @template T
 * @param {LazyState<T>} s
 * @returns {LazyState<T>}
 */
export const retried = (s) => ({...s, error: null, errorKey: null});

/**
 * The state as `key` sees it: the last value, whatever its key, and the
 * error only if it is `key`'s.
 * @template T
 * @param {LazyState<T>} s
 * @param {string} key
 */
const shown = (s, key) => ({value: s.value, valueKey: s.valueKey, error: s.errorKey === key ? s.error : null, failed: s.errorKey === key});

/**
 * What useVersion shows of one version in one language (`key`, one of
 * `loaders`'): its value if it is in memory, else this version's in
 * another language, else null; its error while its value isn't in; and
 * `loading` while its value isn't in and hasn't failed.
 * @template T
 * @param {LazyState<T>} s
 * @param {string} key
 * @param {Pick<import('./versionLoaders.js').VersionLoaders<T>, 'owns' | 'peek'>} loaders the version's
 * @param {boolean} enabled
 * @returns {{value: T | null, error: unknown, loading: boolean}}
 */
export function versionShown(s, key, loaders, enabled) {
  const {value, valueKey, error, failed: hasFailed} = shown(s, key);
  // `key`'s own value: in the state, or loaded by another use of the loaders.
  const ready = valueKey === key ? {value: /** @type {T} */ (value)} : loaders.peek(key);
  return {
    value: ready ? ready.value : loaders.owns(valueKey) ? value : null,
    error: ready ? null : error,
    loading: enabled && !ready && !hasFailed,
  };
}
