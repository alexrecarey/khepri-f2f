// Workers Builds' deploy commands (docs/workers-builds.md), run after its
// build command has built dist/ and dist-worker/:
//
//   yarn deploy:production   wrangler deploy: main, pushed or started by its deploy hook
//   yarn deploy:preview      wrangler preview: any other branch, to its Preview
//
// The version's message says which code and which army data: "<sha7> army
// <snapshot>", the snapshot the build copied from R2 (R2_COPY,
// scripts/army/source.mjs). Workers Builds starts each build from a fresh
// clone, so a copy there is this build's. Production deploys only a build
// from R2: without the copy it stops before wrangler runs, and the site stays
// as it was. A Preview may come from the tests' fixture (no R2 key).
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as v from 'valibot';
import {LIVE, LiveSchema} from '../../src/pipeline/snapshot.js';
import {R2_COPY} from '../army/store.mjs';
import {WRANGLER} from '../crests/config.mjs';

/**
 * The deployed version's message.
 * @param {string} sha the commit built
 * @param {string | null} live the R2 copy's live.json, or null when the build didn't read R2
 * @param {{preview?: boolean}} [how]
 */
export function deployMessage(sha, live, {preview = false} = {}) {
  if (live === null) {
    if (!preview) throw new Error(`Production deploys only a build from R2's live snapshot, and there is no ${path.join(R2_COPY, LIVE)}: build it with yarn build:production`);
    return `${sha.slice(0, 7)} army fixture`;
  }
  return `${sha.slice(0, 7)} army ${v.parse(LiveSchema, JSON.parse(live)).snapshot}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const preview = process.argv.includes('--preview');
  const sha = process.env.WORKERS_CI_COMMIT_SHA || execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  const livePath = path.join(R2_COPY, LIVE);
  try {
    const message = deployMessage(sha, existsSync(livePath) ? readFileSync(livePath, 'utf8') : null, {preview});
    const {status} = spawnSync('npx', ['--yes', WRANGLER, preview ? 'preview' : 'deploy', '--message', message], {stdio: 'inherit'});
    process.exitCode = status ?? 1;
  } catch (e) {
    console.error(/** @type {Error} */ (e).message);
    process.exitCode = 1;
  }
}
