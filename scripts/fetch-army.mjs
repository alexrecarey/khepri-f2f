#!/usr/bin/env node
// Downloads Corvus Belli's Army files as a snapshot (src/pipeline/snapshot.js)
// and checks that it builds. Run it whenever a new Army release comes out.
//
//   yarn fetch-army                every vanilla army and sectorial, in every
//                                  language, into .cache/army/raw/<id>/
//   yarn fetch-army --offline      check the snapshot .cache/army/live.json
//                                  names again, or --offline <id> that one
//   ... --publish                  and upload it to R2 (khepri-army) and make
//                                  it live: production's next deploy builds
//                                  from it (scripts/army/publish.mjs; wrangler,
//                                  as you: `wrangler login`).
//                                  Only from origin's main, unchanged: its
//                                  code is what builds production
//   ... --publish --force-branch   from another commit (one that builds the
//                                  snapshot as main does)
//   ... --fixture                  and write its army.json and names files to
//                                  src/army/: the tests' fixture, updated
//                                  only on purpose
//
// The download is src/pipeline/armyApi.js downloadSnapshot, the one the
// updater Worker (updater/) runs too; here every file is downloaded, with
// no baseline. The snapshot's files are kept as they came (in .cache/army,
// not committed) and handed to buildArmy (src/pipeline/buildArmy.js), which
// does the rest: compact, normalize, check the army invariants, other
// languages' names.
// Any problem stops it with the list of what to look at: the download stays
// in .cache/army/raw/<id>, but live.json doesn't move and nothing else is
// written or published. When it passes, .cache/army/live.json names the snapshot, and
// `ARMY_DATA=.cache/army yarn build` builds the app from it, as production
// will once it is published. The updater Worker (updater/) makes a release
// that passes live by itself while its auto-live is on; --publish is how
// one goes live by hand (auto-live paused, a release it held, a rollback),
// which its next check logs as by hand. Deploying is then a push to main or
// a POST to main's deploy hook ("Rebuild now"), which rebuilds production
// in Workers Builds (docs/workers-builds.md).
// The crests are a separate step: `yarn crests` (scripts/crests/sync.mjs)
// uploads the new unit crests of the live snapshot to R2, and the crests
// workflow runs it daily, so after --publish they follow within a day. It
// isn't chained here: yarn hands a script's arguments to its last command,
// which would then get --publish.
// --mercs keeps the mercenary pool every faction file carries (buildArmy).

import {execFile} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {downloadSnapshot} from '../src/pipeline/armyApi.js';
import {builtReport} from '../src/pipeline/report.js';
import {LIVE, buildSnapshot, liveSnapshot, liveText, openSnapshot} from '../src/pipeline/snapshot.js';
import {checkOnMain, publish, wranglerBucket} from './army/publish.mjs';
import {CACHE, ROOT, dirStore} from './army/store.mjs';
import {WRANGLER} from './crests/config.mjs';

const OUT = path.join(ROOT, 'src', 'army');

const args = process.argv.slice(2);
const offline = args.indexOf('--offline');
const mercs = args.includes('--mercs');
const fixture = args.includes('--fixture');
const publishing = args.includes('--publish');
const forceBranch = args.includes('--force-branch');
const cache = dirStore(CACHE);

// Every file of a new snapshot, then its manifest. Without a baseline
// there always is one.
async function download() {
  const {snapshot} = await downloadSnapshot({fetch, get: cache.get, put: cache.put}, new Date().toISOString());
  const downloaded = /** @type {import('../src/pipeline/snapshot.js').Snapshot} */ (snapshot);
  console.log(`Downloaded snapshot ${downloaded.id} into ${cache.name}`);
  return downloaded;
}

// The snapshot --offline names: <id>, or the one live.json names.
async function cached() {
  const id = args[offline + 1];
  return !id || id.startsWith('--') ? liveSnapshot(cache.get) : openSnapshot(cache.get, id);
}

const run = promisify(execFile);
// `wrangler r2 object <args> --remote` and git, in this checkout.
const r2Object = (/** @type {string[]} */ a) => run('npx', ['--yes', WRANGLER, 'r2', 'object', ...a, '--remote'],
  {cwd: ROOT, maxBuffer: 16 << 20});
const git = (/** @type {string[]} */ a) => run('git', a, {cwd: ROOT});

async function main() {
  // The build never keeps the mercenary pool: a snapshot checked with it
  // is not what production would build.
  if (publishing && mercs) throw new Error('--publish checks the snapshot as the build makes it: drop --mercs');
  if (publishing) {
    const warning = await checkOnMain(git, forceBranch);
    if (warning) console.warn(warning);
  }
  const snapshot = offline >= 0 ? await cached() : await download();
  const built = await buildSnapshot(cache.get, snapshot, {mercs});
  for (const line of built.log) console.log(line);
  const {errors, warnings} = builtReport(built);
  for (const line of warnings) console.warn(line);
  if (errors.length > 0 || !built.files) {
    const kept = offline >= 0 ? '' : `The download stays in ${cache.name}/raw/${snapshot.id} to look at; `;
    console.error(`\n${errors.join('\n')}\n\n${kept}${cache.name}/${LIVE} still names the last snapshot that passed. Nothing published or written.`);
    process.exit(1);
  }
  await cache.put(LIVE, liveText(snapshot.id));
  console.log(`Snapshot ${snapshot.id} builds: ${built.army.units.length} units, ${Object.keys(built.army.weapons).length} weapons; ${cache.name}/${LIVE} names it`);
  if (publishing) console.log(await publish(snapshot, wranglerBucket(r2Object, CACHE)));
  if (!fixture) return;
  for (const [name, text] of Object.entries(built.files)) {
    const file = path.join(OUT, name);
    await writeFile(file, text);
    console.log(`Wrote ${path.relative(ROOT, file)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
