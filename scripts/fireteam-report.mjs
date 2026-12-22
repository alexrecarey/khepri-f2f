#!/usr/bin/env node
// Prints the largest fireteam each unit can join (src/army/fireteams.js), from
// the Army snapshot fetch-army keeps (its live.json).
//
//   node scripts/fireteam-report.mjs [snapshots dir]     (default .cache/army)
import path from 'node:path';
import {fireteamLimits} from '../src/army/fireteams.js';
import {fixName} from '../src/army/normalize.js';
import {liveSnapshot, snapshotLanguage} from '../src/pipeline/snapshot.js';
import {CACHE, dirStore} from './army/store.mjs';

const {get} = dirStore(process.argv[2] ? path.resolve(process.argv[2]) : CACHE);
const armies = Object.values((await snapshotLanguage(get, await liveSnapshot(get), 'en')).factions);

const names = {};
for (const army of armies) for (const u of army.units ?? []) names[u.slug] ??= fixName((u.isc ?? '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim());

const limits = fireteamLimits(armies.map((a) => a.fireteamChart));
const lines = [];
for (const [slug, {all, fto}] of Object.entries(limits)) {
  const name = names[slug];
  if (!name) continue; // charts also list Team-Ops placeholders and units missing from the download
  if (all) lines.push([name, all]);
  if (fto > all) lines.push([`${name} FTO`, fto]);
  if (!all && !fto) lines.push([name, 'no']);
}
lines.sort((a, b) => a[0].localeCompare(b[0]));
for (const [name, size] of lines) console.log(`${name} (${size})`);
const count = (s) => lines.filter(([, x]) => x === s).length;
console.error(`\n${lines.length} profiles: ${count(5)} × 5, ${count(4)} × 4, ${count(3)} × 3, ${count(2)} × 2, ${count('no')} no`);
