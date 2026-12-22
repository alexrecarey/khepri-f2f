// fetch-army --publish: a checked snapshot to the R2 bucket khepri-army, and
// made live. The bucket and git are handed in (wranglerBucket, gitRunner
// below), so the tests run it without either.
import path from 'node:path';
import {LIVE, openSnapshot, snapshotKey, snapshotPaths} from '../../src/pipeline/snapshot.js';
import {ARMY_BUCKET} from './r2.mjs';
import {eachAtOnce} from './store.mjs';

/**
 * @typedef {object} Bucket
 * @property {(key: string) => Promise<string | null>} get a key's text, or
 *   null when the bucket doesn't have it; rejects on any other failure
 * @property {(key: string) => Promise<void>} put uploads the local copy of `key`
 */

/**
 * @typedef {(args: string[]) => Promise<{stdout: string, stderr: string}>} Run
 *   runs a command with `args`; rejects with its stdout and stderr when it fails
 */

// What wrangler (4.149.0) prints on stderr for a key R2 doesn't have: every
// 404 becomes this one message. Only stderr, and only this sentence: the
// error's message holds the command line (a snapshot id like ...T110007Z
// holds 10007), and any other failure must stop the publish, not read as
// "not there yet" and upload over what is.
const ABSENT = /The specified key does not exist/;

/**
 * The bucket through `wrangler r2 object` (as whoever is logged in).
 * @param {Run} r2Object runs `wrangler r2 object <args> --remote`
 * @param {string} dir the folder holding the snapshot's keys (.cache/army)
 * @returns {Bucket}
 */
export const wranglerBucket = (r2Object, dir) => ({
  get: async (key) => {
    try {
      return (await r2Object(['get', `${ARMY_BUCKET}/${key}`, '--pipe'])).stdout;
    } catch (e) {
      if (ABSENT.test(/** @type {{stderr?: string}} */ (e).stderr ?? '')) return null;
      throw e;
    }
  },
  put: async (key) => {
    await r2Object(['put', `${ARMY_BUCKET}/${key}`, '--file', path.join(dir, key), '--content-type', 'application/json']);
  },
});

/** The same files: each path with the same hash and size, and no other. */
const sameFiles = (/** @type {import('../../src/pipeline/snapshot.js').Manifest} */ a, /** @type {typeof a} */ b) =>
  Object.keys(a.files).length === Object.keys(b.files).length &&
  Object.entries(a.files).every(([p, f]) => b.files[p]?.sha256 === f.sha256 && b.files[p]?.bytes === f.bytes);

/**
 * The snapshot's files to R2, a few at a time, then its manifest, then
 * live.json: a build never finds live.json naming a snapshot that isn't
 * whole. A snapshot never changes once written: one R2 already holds is only
 * made live again (a rollback), and one it holds with other files is refused.
 * The manifest R2 holds is read in full (openSnapshot): one that doesn't
 * parse stops the publish, as any failure to read it does.
 * @param {import('../../src/pipeline/snapshot.js').Snapshot} snapshot
 * @param {Bucket} bucket
 * @returns {Promise<string>} what was done, to log
 */
export async function publish({id, manifest}, bucket) {
  const key = snapshotKey(id, 'manifest');
  const text = await bucket.get(key);
  const published = text === null ? null : (await openSnapshot(async () => text, id)).manifest;
  if (published && !sameFiles(manifest, published)) {
    throw new Error(`R2 ${ARMY_BUCKET} already holds a snapshot ${id} with other files: snapshots never change. Download a new one (yarn fetch-army).`);
  }
  if (!published) {
    await eachAtOnce(snapshotPaths(manifest).map((p) => snapshotKey(id, p)), 6, bucket.put);
    await bucket.put(key);
  }
  await bucket.put(LIVE);
  return `${published ? 'Made' : 'Published'} snapshot ${id} live in R2 ${ARMY_BUCKET}: production builds from it on its next deploy`;
}

/**
 * --publish checks the snapshot with this checkout's code, but production
 * builds it with main's: unless they are the same, the check proves nothing
 * about production. Asked before anything is downloaded.
 * @param {Run} git runs git in the checkout
 * @param {boolean} forceBranch publish from another commit all the same
 * @returns {Promise<string | undefined>} the warning --force-branch gives
 */
export async function checkOnMain(git, forceBranch) {
  const out = async (/** @type {string[]} */ a) => (await git(a)).stdout.trim();
  const head = await out(['rev-parse', 'HEAD']);
  const main = (await out(['ls-remote', 'origin', 'refs/heads/main'])).split(/\s/)[0];
  const changed = await out(['status', '--porcelain', '--untracked-files=no']);
  if (head === main && !changed) return undefined;
  if (forceBranch) {
    return `--force-branch: publishing with the code of ${head.slice(0, 7)}${changed ? ' and local changes' : ''}, not origin's main (${main.slice(0, 7)})`;
  }
  throw new Error(`--publish checks the snapshot with this checkout's code, and production builds it with main's: HEAD is ${head.slice(0, 7)}` +
    `${changed ? ', with local changes,' : ''} and origin's main ${main.slice(0, 7)}. Run it from main (git fetch && git switch --detach origin/main), ` +
    'or add --force-branch if this commit builds the snapshot as main does.');
}
