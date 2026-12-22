#!/usr/bin/env node
// Builds src/army/army.json from Corvus Belli's Army API. Run it whenever a new
// Army release comes out; never edit army.json by hand.
//
//   yarn fetch-army                 every vanilla army and sectorial
//   yarn fetch-army 1102 107        just these faction ids
//   yarn fetch-army --offline       rebuild from the last download (.cache/army)
//
// Downloads the raw API responses (kept in .cache/army, not committed) and
// hands them to buildArmy (src/pipeline/buildArmy.js), which does the rest:
// compact, normalize, check the army invariants, other languages' names
// (it asks for their download only once English has passed).
// Any problem stops it with the list of what to look at, and nothing is
// written. yarn fetch-army then runs scripts/crests/sync.mjs, which uploads
// any new unit crests to R2. The search indexes are not written here: the
// build makes them from army.json (src/search/indexes.js, vite.config.js).
//
// The API rejects requests without an `Origin: https://infinityuniverse.com`
// header, which browsers cannot set, so this runs as a build-time script and
// the output is committed.

import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildArmy} from '../src/pipeline/buildArmy.js';

const API = 'https://api.corvusbelli.com/army';
const HEADERS = {Origin: 'https://infinityuniverse.com', Accept: 'application/json'};
// Every vanilla army and sectorial. Reinforcements groups (ids ending in 99)
// and the Contracted Back-Up pseudo-factions (998/999) are left out.
const DEFAULT_FACTIONS = [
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
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src', 'army');
const CACHE = path.join(ROOT, '.cache', 'army');

const args = process.argv.slice(2);
const offline = args.includes('--offline');
// Keep the mercenary pool every faction file carries (buildArmy `mercs`).
const includeMercs = args.includes('--mercs');
const factionIds = args.map(Number).filter(Number.isInteger);
// In id order, as buildArmy reads them.
const wanted = (factionIds.length > 0 ? factionIds : DEFAULT_FACTIONS).toSorted((a, b) => a - b);

// GET a path under the API, or read the copy saved by the last online run.
async function get(apiPath) {
  const file = path.join(CACHE, `${apiPath.replaceAll('/', '_')}.json`);
  if (offline) return JSON.parse(await readFile(file, 'utf8'));
  const url = `${API}/${apiPath}`;
  const res = await fetch(url, {headers: HEADERS});
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  const json = await res.json();
  await mkdir(CACHE, {recursive: true});
  await writeFile(file, JSON.stringify(json));
  return json;
}

// One language's download, in the shape buildArmy reads (src/pipeline/raw.js).
/** @returns {Promise<import('../src/pipeline/raw.js').RawLanguage>} */
async function download(lang) {
  const metadata = await get(`infinity/${lang}/metadata`);
  /** @type {Record<string, import('../src/pipeline/raw.js').RawFaction>} */
  const factions = {};
  for (const id of wanted) factions[id] = await get(`units/${lang}/${id}`);
  return {metadata, factions};
}

async function main() {
  // Spanish is downloaded only once English has passed the checks
  // (buildArmy asks for it then), as it always was.
  const built = await buildArmy(await download('en'), download, {generatedAt: new Date().toISOString(), mercs: includeMercs});

  for (const line of built.log) console.log(line);
  if (built.unresolved.length > 0) console.warn(`Unresolved names: ${built.unresolved.join(', ')}`);
  const {problems, failed} = built;
  if (problems.length > 0) {
    console.error(`\n${problems.length} problem(s) the calculator can't take yet:`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error('For each one, teach the rules about it, or list a new value as known in src/rules/validateArmy.js.');
  }
  // A check that threw on this release: the data may be fine, the check can't tell.
  if (failed.length > 0) {
    console.error(`\n${failed.length} check(s) could not run on this release:`);
    for (const p of failed) console.error(`  - ${p}`);
    console.error('Fix each check for the release\'s new shape.');
  }
  if (problems.length > 0 || failed.length > 0) {
    console.error('\narmy.json not written.');
    process.exit(1);
  }
  for (const [lang, {problems: langProblems, warnings}] of Object.entries(built.languages)) {
    if (warnings.length > 0) console.warn(`${lang} names, kept in English for now:\n  - ${warnings.join('\n  - ')}`);
    if (langProblems.length > 0) {
      console.error(`\n${langProblems.length} problem(s) with the ${lang} names; nothing written:`);
      for (const p of langProblems) console.error(`  - ${p}`);
    }
  }
  if (!built.files) process.exit(1);

  await mkdir(OUT, {recursive: true});
  for (const [name, text] of Object.entries(built.files)) {
    const file = path.join(OUT, name);
    await writeFile(file, text);
    console.log(`Wrote ${path.relative(ROOT, file)}` +
      (name === 'army.json' ? `: ${built.army.units.length} units, ${Object.keys(built.army.weapons).length} weapons` : ''));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
