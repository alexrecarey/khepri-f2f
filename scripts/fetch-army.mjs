#!/usr/bin/env node
// Downloads Corvus Belli's Army files as a snapshot (src/pipeline/snapshot.js)
// and checks that it builds. Run it whenever a new Army release comes out.
//
//   yarn fetch-army                every vanilla army and sectorial, in every
//                                  language, into .cache/army/raw/<id>/
//   yarn fetch-army --offline      check the snapshot .cache/army/live.json
//                                  names again, or --offline <id> that one
//   ... --fixture                  and write its army.json and names files to
//                                  src/army/: the tests' fixture, updated
//                                  only on purpose
//
// The snapshot's files are kept as they came (in .cache/army, not committed)
// and handed to buildArmy (src/pipeline/buildArmy.js), which does the rest:
// compact, normalize, check the army invariants, other languages' names.
// Any problem stops it with the list of what to look at, and nothing is
// written. When it passes, .cache/army/live.json names the snapshot, and
// `ARMY_DATA=.cache/army yarn build` builds the app from it.
// yarn fetch-army then runs scripts/crests/sync.mjs, which uploads any new
// unit crests to R2 (of src/army/army.json: the fixture's, unless --fixture).
// --mercs keeps the mercenary pool every faction file carries (buildArmy).
//
// The API rejects requests without an `Origin: https://infinityuniverse.com`
// header, which browsers cannot set, so this runs as a script.

import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {LANGUAGES} from '../src/pipeline/buildArmy.js';
import {LIVE, buildSnapshot, liveSnapshot, openSnapshot, snapshotId, snapshotKey, snapshotPaths} from '../src/pipeline/snapshot.js';
import {builtReport} from './army/report.mjs';
import {CACHE, ROOT, dirStore} from './army/store.mjs';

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
const cache = dirStore(CACHE);

// Every file of a new snapshot, one at a time, as the API sends it; the
// manifest last, so a snapshot with a manifest is whole.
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
  await cache.put(snapshotKey(id, 'manifest'), `${JSON.stringify(manifest, null, 1)}\n`);
  console.log(`Downloaded snapshot ${id} into ${cache.name}`);
  return {id, manifest};
}

// The snapshot --offline names: <id>, or the one live.json names.
async function cached() {
  const id = args[offline + 1];
  return !id || id.startsWith('--') ? liveSnapshot(cache.get) : openSnapshot(cache.get, id);
}

async function main() {
  const snapshot = offline >= 0 ? await cached() : await download();
  const built = await buildSnapshot(cache.get, snapshot, {mercs});
  for (const line of built.log) console.log(line);
  const {errors, warnings} = builtReport(built);
  for (const line of warnings) console.warn(line);
  if (errors.length > 0 || !built.files) {
    console.error(`\n${errors.join('\n')}\n\nNothing written.`);
    process.exit(1);
  }
  await cache.put(LIVE, `${JSON.stringify({snapshot: snapshot.id})}\n`);
  console.log(`Snapshot ${snapshot.id} builds: ${built.army.units.length} units, ${Object.keys(built.army.weapons).length} weapons; ${cache.name}/${LIVE} names it`);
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
