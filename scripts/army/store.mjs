// Where Army snapshots are kept (src/pipeline/snapshot.js has the keys): a
// folder holding the same keys as the R2 bucket (scripts/army/r2.mjs), not
// committed: .cache/army, which scripts/fetch-army.mjs downloads into, and
// .cache/army-r2, which a build from R2 copies its snapshot to
// (scripts/army/source.mjs says why two).
import {access, mkdir, readFile, readdir, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CACHE = path.join(ROOT, '.cache', 'army');
export const R2_COPY = path.join(ROOT, '.cache', 'army-r2');

/**
 * A store as a build reads it: R2 (r2.mjs r2Store) or a folder (dirStore).
 * find and folders are the store as src/pipeline/snapshot.js wholeSnapshots
 * lists it (its Listing: {folders, get: find}).
 * @typedef {object} Reader
 * @property {string} name what to call it in a message
 * @property {import('../../src/pipeline/snapshot.js').Get} get
 * @property {(key: string) => Promise<string | null>} find a key's text, or null when it isn't there
 * @property {(prefix: string) => Promise<string[]>} folders the names of the folders under `prefix`, in any order
 */
/**
 * @typedef {Reader & {has: (key: string) => Promise<boolean>, put: (key: string, text: string) => Promise<void>}} Store
 */

/** @param {unknown} e */
const missing = (e) => /** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT';

/**
 * @param {string} dir
 * @returns {Store}
 */
export const dirStore = (dir) => {
  const name = path.relative(ROOT, dir) || dir;
  /** @param {string} key */
  const find = (key) => readFile(path.join(dir, key), 'utf8').catch((e) => {
    if (missing(e)) return null;
    throw e;
  });
  return {
    name,
    get: async (key) => {
      const text = await find(key);
      if (text === null) throw new Error(`${key} is not in ${name}`);
      return text;
    },
    find,
    // None when the folder isn't there (a store with no snapshot yet).
    folders: (prefix) => readdir(path.join(dir, prefix), {withFileTypes: true}).then(
      (entries) => entries.filter((e) => e.isDirectory()).map((e) => e.name),
      (e) => {
        if (missing(e)) return [];
        throw e;
      }),
    has: (key) => access(path.join(dir, key)).then(() => true, () => false),
    // Written whole or not at all: a file cut short by a stopped run would
    // otherwise be taken for the snapshot's.
    put: async (key, text) => {
      const file = path.join(dir, key);
      await mkdir(path.dirname(file), {recursive: true});
      await writeFile(`${file}.part`, text);
      await rename(`${file}.part`, file);
    },
  };
};

/**
 * Copies `keys` from one store to another, a few at a time, each checked
 * with `check` (which rejects a text that isn't the key's: a snapshot's
 * manifest hashes). One `to` already has is kept only when it passes: a
 * snapshot file never changes once written, so a good copy is as good as the
 * original, but a file cut short or edited by hand is fetched again.
 * @param {Pick<Store, 'get'>} from
 * @param {Store} to
 * @param {string[]} keys
 * @param {(key: string, text: string) => Promise<void>} check
 */
export async function copyKeys(from, to, keys, check) {
  await eachAtOnce(keys, 8, async (key) => {
    if (await to.has(key) && await check(key, await to.get(key)).then(() => true, () => false)) return;
    const text = await from.get(key);
    await check(key, text);
    await to.put(key, text);
  });
}

/**
 * `run` on each item, up to `n` at once; rejects with the first failure.
 * After a failure no item is started, and it rejects once the runs under way
 * have ended: nothing is still writing (or uploading) when the caller hears.
 * @template T
 * @param {T[]} items
 * @param {number} n
 * @param {(item: T) => Promise<void>} run
 */
export async function eachAtOnce(items, n, run) {
  const queue = [...items];
  /** @type {{error: unknown} | undefined} */
  let failed;
  const worker = async () => {
    while (queue.length > 0 && !failed) {
      try {
        await run(/** @type {T} */ (queue.shift()));
      } catch (error) {
        failed ??= {error};
      }
    }
  };
  await Promise.all(Array.from({length: n}, worker));
  if (failed) throw failed.error;
}
