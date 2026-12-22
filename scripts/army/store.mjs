// Where Army snapshots are kept (src/pipeline/snapshot.js has the keys): a
// folder holding the same keys as the R2 bucket, by default .cache/army
// (not committed), which scripts/fetch-army.mjs downloads into.
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CACHE = path.join(ROOT, '.cache', 'army');

/**
 * @typedef {object} Store
 * @property {string} name what to call it in a message
 * @property {import('../../src/pipeline/snapshot.js').Get} get
 * @property {(key: string, text: string) => Promise<void>} put
 */

/**
 * @param {string} dir
 * @returns {Store}
 */
export const dirStore = (dir) => ({
  name: path.relative(ROOT, dir) || dir,
  get: async (key) => {
    try {
      return await readFile(path.join(dir, key), 'utf8');
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') throw new Error(`${key} is not in ${path.relative(ROOT, dir) || dir}`);
      throw e;
    }
  },
  put: async (key, text) => {
    const file = path.join(dir, key);
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, text);
  },
});
