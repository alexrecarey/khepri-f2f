// What a crests run (sync.mjs) has to do: the crests the army data names,
// read from the same source a build reads (scripts/army/source.mjs: R2's
// live snapshot in CI, so a new unit's crest is uploaded once its data is
// live), and which of them to upload, given what R2 holds.
import {crestSlugs} from '../../src/army/crests.js';
import {openArmySource} from '../army/source.mjs';
import {WEBP_OVER_BYTES} from './config.mjs';

// What a crest of this optimized size is served as.
/** @param {number} bytes */
export const formatFor = (bytes) => (bytes > WEBP_OVER_BYTES ? 'webp' : 'svg');

/**
 * The crests the army data ARMY_DATA names (openArmySource) holds, sorted,
 * and which data that was, for the log.
 * @param {Record<string, string | undefined>} env
 * @param {import('../army/source.mjs').SourceIO} [io] for the tests
 */
export async function wantedCrests(env, io) {
  const source = await openArmySource(env, io);
  const army = JSON.parse((await source.files())['army.json']);
  return {label: source.label, slugs: [...crestSlugs(army)].sort()};
}

/**
 * Which crests to upload, and why: those forced (all, or the slugs named),
 * those R2 doesn't have, and those stored in the other format than their
 * size calls for (e.g. after changing WEBP_OVER_BYTES).
 * @param {string[]} wanted wantedCrests' slugs
 * @param {Record<string, {bytes: number, format?: string, notes?: string[]}>} have R2's manifest's crests
 * @param {{force?: boolean, named?: string[]}} [options]
 * @returns {Map<string, string>} slug -> why
 */
export function crestPlan(wanted, have, {force = false, named = []} = {}) {
  const unknown = named.filter((s) => !wanted.includes(s));
  if (unknown.length) throw new Error(`not crests the army data names: ${unknown.join(', ')}`);
  if (named.length && !force) throw new Error('slugs only mean something with --force (yarn crests --force a-1-1 b-2-1)');
  const todo = new Map();
  if (force) for (const s of named.length ? named : wanted) todo.set(s, 'forced');
  for (const s of wanted) if (!have[s] && !todo.has(s)) todo.set(s, 'missing');
  // Entries from before WebPs have no format: they are SVGs. A rejected WebP
  // stays an SVG on purpose, so it isn't redone every run.
  for (const s of wanted) {
    const e = have[s];
    if (e && !todo.has(s) && (e.format ?? 'svg') !== formatFor(e.bytes) && !e.notes?.some((n) => n.startsWith('webp rejected'))) {
      todo.set(s, `as ${formatFor(e.bytes)}`);
    }
  }
  return todo;
}
