// @ts-check
// node changelog.mjs <old army.json> <new army.json> <out.json>
// Diffs two army.json snapshots into changelog data (src/pipeline/changelog.js,
// which the updater Worker's report reads too) and prints how many lines of
// each kind it found.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {armyChangelog} from '../../../../src/pipeline/changelog.js';

const [oldPath, newPath, outPath] = process.argv.slice(2);
/** @type {import('../../../../src/types.js').Army} */
const before = JSON.parse(readFileSync(oldPath, 'utf8'));
/** @type {import('../../../../src/types.js').Army} */
const after = JSON.parse(readFileSync(newPath, 'utf8'));

const changelog = armyChangelog(before, after);
mkdirSync(path.dirname(outPath), {recursive: true});
writeFileSync(outPath, JSON.stringify(changelog));

console.log('unit entries', changelog.units.length, 'weapon entries', changelog.weapons.length);
/** @type {Record<string, number>} */
const perKind = {};
for (const entry of changelog.units) for (const change of entry.changes) perKind[change.kind] = (perKind[change.kind] ?? 0) + 1;
console.log(perKind);
