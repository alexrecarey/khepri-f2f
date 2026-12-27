// What the updater's modules share of R2 khepri-army: a report's key and
// its verdict, a key the updater wrote read back with its schema, and a
// time as its records keep one, the bucket as snapshot.js reads it, and an
// error's message as the reports word it. A module of its
// own, so that release.js and deploy.js, which check.js runs, never import
// check.js back.
import * as v from 'valibot';
import {parseJsonOr} from '../src/lib/parse.js';

/** A time in a record the updater keeps, or in a message it queues: ISO, UTC. */
export const TimeSchema = v.pipe(v.string(), v.isoTimestamp());

/** @param {string} id a report's: the check that found it (snapshotId of when it ran) */
export const reportKey = (id) => `reports/${id}.json`;
// What the report of a snapshot's id says of it: the check that downloaded
// it, its checks passed or failed, with their errors (every report's since
// the first), or none when an error stopped it before them (check.js
// Report), and the updater's version that built it (none in a report from
// before it). No other report has a snapshot's id: a make's, or a
// re-check's (recheck.js), is when it began, under the check's lock. Only
// these are kept (an object schema drops the rest), so the report's
// changes aren't held while a re-check builds (check.js).
export const VerdictSchema = v.object({version: v.nullable(v.string()), check: v.nullable(v.object({passed: v.boolean(), errors: v.array(v.string())})),
  code: v.optional(v.string())});
/** @typedef {v.InferOutput<typeof VerdictSchema>} Verdict */

export const message = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));

/**
 * The bucket as a snapshot.js Get: rejects for a key it doesn't hold.
 * @param {import('./check.js').Bucket} bucket
 * @returns {import('../src/pipeline/snapshot.js').Get}
 */
export const reader = (bucket) => async (key) => {
  const text = await bucket.get(key);
  if (text === null) throw new Error(`${key} is not in R2 khepri-army`);
  return text;
};

/**
 * What a key the updater wrote holds, read with `schema`; null when it isn't
 * there or can't be read.
 * @template {import('valibot').GenericSchema} S
 * @param {S} schema
 * @param {string | null} text the key's
 * @returns {import('valibot').InferOutput<S> | null}
 */
export const stored = (schema, text) => (text === null ? null : parseJsonOr(schema, text, null));
