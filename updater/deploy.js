// A production build, asked for with main's Workers Builds deploy hook
// (docs/workers-builds.md): by "Rebuild now" (status.js POST /rebuild), and
// by a check once it has made a release live (release.js). The build is
// main's, with the snapshot live.json names, so it ships a snapshot made
// live in R2 without a push. "Rebuild now" asks once: a failure is
// recorded, and pressing again is the retry; without a live.json it can
// read it isn't asked at all: that build would stop before it deploys. A
// check asks up to HOOK_TRIES times, and the next check asks again.
//
// Its record, DEPLOY, has several writers (a check, "Rebuild now", and
// Workers Builds' events, which say how the build ended: events.js), so each
// writes it only over the record it read (putIf on its ETag); re-read when
// another wrote first, whose record is kept if it was asked for later. The
// later ask wins whatever it got: a "Rebuild now" that failed replaces a
// started build of the same snapshot, so the status page says the press
// failed; then a check that owes the last flip its build (release.js) asks
// again, for a second build of the same snapshot, which is what the press
// asked for. An outcome is written onto the record of its own build only
// (recordOutcome), never over a later ask's.
//
// The hook's URL is its only credential (a POST to it builds production),
// so it is the secret DEPLOY_HOOK, never written to R2, mailed, shown or
// logged: of its answer only the status code and the build's id are kept,
// and of a fetch that throws nothing at all (its message can name the
// URL). The Worker's traces, which record each fetch's URL, are off
// (wrangler.jsonc).
import * as v from 'valibot';
import {parseJsonOr} from '../src/lib/parse.js';
import {SNAPSHOT_ID, liveSnapshot} from '../src/pipeline/snapshot.js';
import {message, reader, stored} from './r2.js';

// The last production build the updater asked for. A key of its own: the
// check's state (check.js STATE) is its lock, which only a check writes.
export const DEPLOY = 'updater/deploy.json';
// How long the hook has to answer: well within the 30 s the runtime keeps
// a closed tab's request running (status.js startBuild), so the record is
// still written after it.
const HOOK_TIMEOUT_MS = 20_000;
// How many times a check asks for the build of a release it made live, one
// after the other, while the hook answers an error or doesn't answer: a
// dropped connection or one bad answer. A longer outage is the next
// check's, which asks again (release.js), or "Rebuild now"'s.
export const HOOK_TRIES = 3;
// How many times a record is read and written again while another writer's
// lands between the two.
const WRITE_TRIES = 3;
// How a build ended, as Workers Builds' events say (events.js).
export const BUILD_OUTCOMES = /** @type {const} */ (['succeeded', 'failed', 'canceled']);
const Time = v.pipe(v.string(), v.isoTimestamp());
const DeploySchema = v.object({
  // What live.json named when it was asked for: the snapshot the build reads.
  snapshot: v.pipe(v.string(), v.regex(SNAPSHOT_ID)),
  // The build's id (Workers Builds' build_uuid), when the hook gave one.
  build: v.nullable(v.string()),
  at: Time,
  // started: the hook took it; queued: it handed back a build of main
  // still queued (its already_exists), and started no other; not-started:
  // it answered an error, or didn't answer (code null), when it may have
  // started one all the same.
  status: v.picklist(['started', 'queued', 'not-started']),
  // The hook's HTTP status; null when it didn't answer.
  code: v.nullable(v.number()),
  // How it ended, once Workers Builds said so (events.js): when the updater
  // heard it and, for one that failed or was canceled, why its email wasn't
  // sent, or null once it was. None in a record from before (2026-12-25).
  outcome: v.optional(v.object({status: v.picklist(BUILD_OUTCOMES), at: Time, mailError: v.optional(v.nullable(v.string()))})),
});
/** @typedef {v.InferOutput<typeof DeploySchema>} Deploy */
// What the hook answers a POST: the build it started, or the one still
// queued (developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/).
const HookAnswerSchema = v.object({result: v.object({build_uuid: v.string(), already_exists: v.optional(v.boolean())})});

/**
 * What the Worker hands a rebuild.
 * @typedef {object} DeployIO
 * @property {import('./check.js').Bucket} bucket
 * @property {typeof fetch} fetch
 * @property {() => Date} now
 * @property {string | undefined} hook the secret DEPLOY_HOOK, unset until it is put
 */

/**
 * The hook's answer to one POST, as a Deploy keeps it.
 * @param {typeof fetch} fetchFn
 * @param {string} hook
 * @returns {Promise<Pick<Deploy, 'status' | 'code' | 'build'>>}
 */
async function askHook(fetchFn, hook) {
  try {
    const res = await fetchFn(hook, {method: 'POST', signal: AbortSignal.timeout(HOOK_TIMEOUT_MS)});
    if (!res.ok) return {status: 'not-started', code: res.status, build: null};
    const answer = parseJsonOr(HookAnswerSchema, await res.text().catch(() => ''), null);
    return {status: answer?.result.already_exists ? 'queued' : 'started', code: res.status, build: answer?.result.build_uuid ?? null};
  } catch {
    // Not even its message: it can name the URL.
    return {status: 'not-started', code: null, build: null};
  }
}

/**
 * `deploy` written to DEPLOY (never the check's state), only over the
 * record it read; unless that one was asked for later: it is the last.
 * Rejects when R2 does, or when other writers keep landing first.
 * @param {import('./check.js').Bucket} bucket
 * @param {Deploy} deploy
 */
export async function recordBuild(bucket, deploy) {
  for (let i = 0; i < WRITE_TRIES; i++) {
    const object = await bucket.tagged(DEPLOY);
    const kept = object && stored(DeploySchema, object.text);
    if (kept && kept.at > deploy.at) return;
    if (await bucket.putIf(DEPLOY, JSON.stringify(deploy), object?.etag ?? null)) return;
  }
  throw new Error(`${DEPLOY} was written by another ${WRITE_TRIES} times while this record was: not written`);
}

/**
 * Whether two build ids name the same build: Workers Builds' events write
 * one as `build-<uuid>`, the hook answers the bare uuid
 * (developers.cloudflare.com/queues/event-subscriptions/events-schemas/).
 * @param {string | null} a
 * @param {string} b
 */
export const sameBuild = (a, b) => a !== null && a.replace(/^build-/, '') === b.replace(/^build-/, '');

/**
 * `outcome` written onto the record of the build `build`, only over the
 * record it read; false, with nothing written, when the record is of
 * another build (asked for since: its own outcome is to come) or there is
 * none. Rejects when R2 does, or when other writers keep landing first.
 * @param {import('./check.js').Bucket} bucket
 * @param {string} build
 * @param {NonNullable<Deploy['outcome']>} outcome
 */
export async function recordOutcome(bucket, build, outcome) {
  for (let i = 0; i < WRITE_TRIES; i++) {
    const object = await bucket.tagged(DEPLOY);
    const kept = object && stored(DeploySchema, object.text);
    if (!object || !kept || !sameBuild(kept.build, build)) return false;
    if (await bucket.putIf(DEPLOY, JSON.stringify({...kept, outcome}), object.etag)) return true;
  }
  throw new Error(`${DEPLOY} was written by another ${WRITE_TRIES} times while the outcome of build ${build} was: not written`);
}

/**
 * A production build of `snapshot`, what live.json names, asked for up to
 * `tries` times while the hook doesn't take it: how it answered, for
 * recordBuild.
 * @param {Pick<DeployIO, 'fetch' | 'now'> & {hook: string}} io
 * @param {string} snapshot
 * @param {number} tries
 * @returns {Promise<Deploy>}
 */
export async function askBuild({fetch, now, hook}, snapshot, tries) {
  const at = now().toISOString();
  let answer = await askHook(fetch, hook);
  for (let i = 1; i < tries && answer.status === 'not-started'; i++) answer = await askHook(fetch, hook);
  return {snapshot, at, ...answer};
}

/**
 * "Rebuild now": a production build asked for, once, and its record
 * written; or why it wasn't, with nothing asked nor written: there is no
 * hook, or no live.json it can read.
 * @param {DeployIO} io
 * @returns {Promise<{deploy: Deploy} | {refused: string}>}
 */
export async function rebuild(io) {
  const {bucket, hook} = io;
  if (!hook) return {refused: 'the Worker has no deploy hook (the secret DEPLOY_HOOK, README "The army updater").'};
  let snapshot;
  try {
    ({id: snapshot} = await liveSnapshot(reader(bucket)));
  } catch (e) {
    // The build reads it (ARMY_DATA=r2) and stops without it, deploying nothing.
    return {refused: `the build reads the snapshot live.json names, and live.json can't be read: ${message(e)}`};
  }
  const deploy = await askBuild({...io, hook}, snapshot, 1);
  await recordBuild(bucket, deploy);
  return {deploy};
}

/**
 * The last production build asked for, or null when there is none it can read.
 * @param {import('./check.js').Bucket} bucket
 */
export const lastDeploy = async (bucket) => stored(DeploySchema, await bucket.get(DEPLOY));
