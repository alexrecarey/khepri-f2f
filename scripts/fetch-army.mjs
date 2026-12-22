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
//                                  from it (wrangler, as you: `wrangler login`).
//                                  Only from origin's main, unchanged: its
//                                  code is what builds production
//   ... --publish --force-branch   from another commit (one that builds the
//                                  snapshot as main does)
//   ... --fixture                  and write its army.json and names files to
//                                  src/army/: the tests' fixture, updated
//                                  only on purpose
//
// The snapshot's files are kept as they came (in .cache/army, not committed)
// and handed to buildArmy (src/pipeline/buildArmy.js), which does the rest:
// compact, normalize, check the army invariants, other languages' names.
// Any problem stops it with the list of what to look at: the download stays
// in .cache/army/raw/<id>, but live.json doesn't move and nothing else is
// written or published. When it passes, .cache/army/live.json names the snapshot, and
// `ARMY_DATA=.cache/army yarn build` builds the app from it, as production
// will once it is published. Until the updater Worker does it, --publish is
// how a new Army release goes live; deploying is then a push to main or a
// run of the deploy workflow on main (`gh workflow run deploy.yml --ref
// main`, .github/workflows/deploy.yml).
// The crests are a separate step: `yarn crests` (scripts/crests/sync.mjs)
// uploads any new unit crests to R2, those of src/army/army.json (the
// fixture's, so after --fixture). It isn't chained here: yarn hands a
// script's arguments to its last command, which would then get --publish.
// --mercs keeps the mercenary pool every faction file carries (buildArmy).
//
// The API rejects requests without an `Origin: https://infinityuniverse.com`
// header, which browsers cannot set, so this runs as a script.

import {execFile} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {LANGUAGES} from '../src/pipeline/buildArmy.js';
import {LIVE, buildSnapshot, liveSnapshot, makeManifest, openSnapshot, snapshotId, snapshotKey, snapshotPaths} from '../src/pipeline/snapshot.js';
import {ARMY_BUCKET} from './army/r2.mjs';
import {builtReport} from './army/report.mjs';
import {CACHE, ROOT, dirStore, eachAtOnce} from './army/store.mjs';
import {WRANGLER} from './crests/config.mjs';

const API = 'https://api.corvusbelli.com/army';
const HEADERS = {Origin: 'https://infinityuniverse.com', Accept: 'application/json'};
// Every vanilla army and sectorial, in id order (as buildArmy reads them).
// Reinforcements groups (ids ending in 99) and the Contracted Back-Up
// pseudo-factions (998/999) are left out.
const FACTIONS = [
  101, 102, 103, 104, 105, 106, 107,       // PanOceania
  201, 202, 204, 205,                      // Yu Jing
  301, 302, 303, 304, 305, 306,            // Ariadna
  401, 402, 403, 404,                      // Haqqislam
  501, 502, 503, 504,                      // Nomads
  601, 602, 603, 604, 605,                 // Combined Army
  701, 702, 703,                           // ALEPH
  801,                                     // Tohaa
  901, 902, 904, 905, 908, 909,            // Non-Aligned Armies
  1001, 1002, 1003,                        // O-12
  1101, 1102, 1103,                        // JSA
];
const OUT = path.join(ROOT, 'src', 'army');

const args = process.argv.slice(2);
const offline = args.indexOf('--offline');
const mercs = args.includes('--mercs');
const fixture = args.includes('--fixture');
const publishing = args.includes('--publish');
const forceBranch = args.includes('--force-branch');
const cache = dirStore(CACHE);

// Every file of a new snapshot, one at a time, as the API sends it; the
// manifest last, with each file's hash, so a snapshot with a manifest is
// whole.
async function download() {
  const fetchedAt = new Date().toISOString();
  const id = snapshotId(fetchedAt);
  const manifest = {fetchedAt, languages: ['en', ...LANGUAGES], factions: FACTIONS};
  for (const apiPath of snapshotPaths(manifest)) {
    const url = `${API}/${apiPath}`;
    const res = await fetch(url, {headers: HEADERS});
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
    await cache.put(snapshotKey(id, apiPath), await res.text());
  }
  const full = await makeManifest(cache.get, manifest);
  await cache.put(snapshotKey(id, 'manifest'), `${JSON.stringify(full, null, 1)}\n`);
  console.log(`Downloaded snapshot ${id} into ${cache.name}`);
  return {id, manifest: full};
}

// The snapshot --offline names: <id>, or the one live.json names.
async function cached() {
  const id = args[offline + 1];
  return !id || id.startsWith('--') ? liveSnapshot(cache.get) : openSnapshot(cache.get, id);
}

const run = promisify(execFile);
const r2Object = (/** @type {string[]} */ args) => run('npx', ['--yes', WRANGLER, 'r2', 'object', ...args, '--remote'],
  {cwd: ROOT, maxBuffer: 16 << 20});

// The manifest R2 holds for snapshot `id`, or null when it has none
// (wrangler says "The specified key does not exist", code 10007).
async function publishedManifest(/** @type {string} */ id) {
  try {
    return JSON.parse((await r2Object(['get', `${ARMY_BUCKET}/${snapshotKey(id, 'manifest')}`, '--pipe'])).stdout);
  } catch (e) {
    const {stdout = '', stderr = '', message} = /** @type {Error & {stdout?: string, stderr?: string}} */ (e);
    if (/does not exist|10007|NoSuchKey/i.test(`${stdout}${stderr}${message}`)) return null;
    throw e;
  }
}

// The same files: the same languages, armies and hashes.
const sameFiles = (/** @type {import('../src/pipeline/snapshot.js').Manifest} */ a, /** @type {typeof a} */ b) =>
  JSON.stringify(Object.entries(a.files).sort()) === JSON.stringify(Object.entries(b.files ?? {}).sort());

// The snapshot's files to R2, a few at a time, then its manifest, then
// live.json: a build never finds live.json naming a snapshot that isn't whole.
// A snapshot never changes once written: one R2 already holds is only made
// live again (a rollback), and one it holds with other files is refused.
async function publish({id, manifest}) {
  const put = (/** @type {string} */ key) => r2Object(['put', `${ARMY_BUCKET}/${key}`,
    '--file', path.join(CACHE, key), '--content-type', 'application/json']);
  const published = await publishedManifest(id);
  if (published && !sameFiles(manifest, published)) {
    throw new Error(`R2 ${ARMY_BUCKET} already holds a snapshot ${id} with other files: snapshots never change. Download a new one (yarn fetch-army).`);
  }
  if (!published) {
    await eachAtOnce(snapshotPaths(manifest).map((p) => snapshotKey(id, p)), 6, async (key) => { await put(key); });
    await put(snapshotKey(id, 'manifest'));
  }
  await put(LIVE);
  console.log(`${published ? 'Made' : 'Published'} snapshot ${id} live in R2 ${ARMY_BUCKET}: production builds from it on its next deploy`);
}

// --publish checks the snapshot with this checkout's code, but production
// builds it with main's: unless they are the same, the check proves
// nothing about production. Asked before anything is downloaded.
async function checkOnMain() {
  const git = async (/** @type {string[]} */ a) => (await run('git', a, {cwd: ROOT})).stdout.trim();
  const head = await git(['rev-parse', 'HEAD']);
  const main = (await git(['ls-remote', 'origin', 'refs/heads/main'])).split(/\s/)[0];
  const changed = await git(['status', '--porcelain', '--untracked-files=no']);
  if (head === main && !changed) return;
  if (forceBranch) {
    console.warn(`--force-branch: publishing with the code of ${head.slice(0, 7)}${changed ? ' and local changes' : ''}, not origin's main (${main.slice(0, 7)})`);
    return;
  }
  throw new Error(`--publish checks the snapshot with this checkout's code, and production builds it with main's: HEAD is ${head.slice(0, 7)}` +
    `${changed ? ', with local changes,' : ''} and origin's main ${main.slice(0, 7)}. Run it from main (git fetch && git switch --detach origin/main), ` +
    'or add --force-branch if this commit builds the snapshot as main does.');
}

async function main() {
  // The build never keeps the mercenary pool: a snapshot checked with it
  // is not what production would build.
  if (publishing && mercs) throw new Error('--publish checks the snapshot as the build makes it: drop --mercs');
  if (publishing) await checkOnMain();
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
  await cache.put(LIVE, `${JSON.stringify({snapshot: snapshot.id})}\n`);
  console.log(`Snapshot ${snapshot.id} builds: ${built.army.units.length} units, ${Object.keys(built.army.weapons).length} weapons; ${cache.name}/${LIVE} names it`);
  if (publishing) await publish(snapshot);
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
