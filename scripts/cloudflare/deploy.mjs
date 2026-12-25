// Workers Builds' deploy commands (docs/workers-builds.md), run after its
// build command has built dist/ and dist-worker/:
//
//   yarn deploy:production   wrangler deploy: main, pushed or started by its deploy hook
//   yarn deploy:preview      wrangler preview: any other branch, to its Preview
//
// The version's message says which code and which army data: "<sha7> army
// <snapshot>", then how many older versions the build made too, whether it
// made the test copy, how many older ones it left out and whether it left
// the copy out, when there are any: "<sha7> army <snapshot> +<n> older
// +test copy, <m> dropped", or "<sha7> army <snapshot> +<n> older, test
// copy dropped". The commit is scripts/commit.mjs's (a build the deploy
// hook starts names the branch where the sha should be), which never stops
// a deploy: at worst the message says "main". The data is the record
// the build wrote of the data it built (BUILT_FROM, scripts/army/source.mjs),
// not what .cache holds: a laptop's copy of R2 can be older than its last
// build. Production deploys only a build from R2's live snapshot: any other
// build stops here, before wrangler runs, and the site stays as it was, and
// so does a build with the test copy (scripts/army/testCopy.mjs), a
// preview's, whatever the environment it was built in held. A Preview may
// come from the tests' fixture (no R2 key): "army fixture".
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as v from 'valibot';
import {LiveSchema} from '../../src/pipeline/snapshot.js';
import {BUILT_FROM} from '../army/source.mjs';
import {ROOT} from '../army/store.mjs';
import {commitSha} from '../commit.mjs';
import {WRANGLER} from '../crests/config.mjs';

// The record's shape (source.mjs BuiltFrom is its type), with live.json's
// snapshot id, and an older version's.
const SnapshotIdSchema = LiveSchema.entries.snapshot;
export const BuiltFromSchema = v.object({
  // ARMY_DATA's answer: 'r2', 'fixture' or a folder (source.mjs armyData).
  data: v.string(),
  // The live snapshot's id, for all but the fixture.
  snapshot: v.optional(SnapshotIdSchema),
  // The older versions it built too, newest first (scripts/army/versions.mjs).
  older: v.array(SnapshotIdSchema),
  // The older snapshots it left out, and why, and the test copy if it
  // couldn't be made (flagged: its id is no snapshot's).
  dropped: v.array(v.object({id: v.string(), error: v.string(), testCopy: v.optional(v.literal(true))})),
  // Whether it made the test copy too (a preview's build).
  testCopy: v.boolean(),
});
const RECORD = path.relative(ROOT, BUILT_FROM);

/**
 * The deployed version's message.
 * @param {string} sha the commit built
 * @param {string | null} record the build's BUILT_FROM, or null when there is none
 * @param {{preview?: boolean}} [how]
 */
export function deployMessage(sha, record, {preview = false} = {}) {
  const build = `yarn build:${preview ? 'preview' : 'production'}`;
  if (record === null) throw new Error(`No ${RECORD}, which says which army data dist/ was built from: build it with ${build}`);
  const {data, snapshot, older, dropped, testCopy} = v.parse(BuiltFromSchema, JSON.parse(record));
  if (!preview && (data !== 'r2' || !snapshot)) {
    throw new Error(`Production deploys only a build from R2's live snapshot, and dist/ was built from ${data === 'fixture' ? 'the tests\' fixture' : data} (${RECORD}): build it with ${build}`);
  }
  if (!preview && testCopy) throw new Error(`Production deploys no test copy of the army data, and dist/ has one, as a preview's build does (PREVIEW=1, ${RECORD}): build it with ${build}`);
  const snapshots = dropped.filter((version) => !version.testCopy).length;
  const counts = [older.length > 0 ? ` +${older.length} older` : '', testCopy ? ' +test copy' : '',
    snapshots > 0 ? `, ${snapshots} dropped` : '', dropped.length > snapshots ? ', test copy dropped' : ''];
  return `${sha.slice(0, 7)} army ${snapshot ?? data}${counts.join('')}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const preview = process.argv.includes('--preview');
  const sha = commitSha();
  try {
    const message = deployMessage(sha, existsSync(BUILT_FROM) ? readFileSync(BUILT_FROM, 'utf8') : null, {preview});
    console.log(`Deploying ${preview ? 'a Preview' : 'production'}: ${message}`);
    const {status, error} = spawnSync('npx', ['--yes', WRANGLER, preview ? 'preview' : 'deploy', '--message', message], {stdio: 'inherit'});
    // status is null when npx didn't start (not found) or was killed.
    if (status === null) console.error(`${WRANGLER} didn't run: ${error?.message ?? 'killed'}`);
    process.exitCode = status ?? 1;
  } catch (e) {
    console.error(/** @type {Error} */ (e).message);
    process.exitCode = 1;
  }
}
