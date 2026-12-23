// "Rebuild now" (status.js POST /rebuild): a production build, asked for
// with main's Workers Builds deploy hook (docs/workers-builds.md). The
// build is main's, with the snapshot live.json names, so it ships a
// snapshot made live by hand (yarn fetch-army --publish) without a push.
// The hook is asked once: a failure is recorded, and pressing again is the
// retry. Without a live.json it can read it isn't asked at all: that build
// would stop before it deploys.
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
import {message, reader, stored} from './check.js';

// The last production build the updater asked for. A key of its own: the
// check's state (check.js STATE) is its lock, which only a check writes.
export const DEPLOY = 'updater/deploy.json';
// How long the hook has to answer: well within the 30 s the runtime keeps
// a closed tab's request running (status.js startBuild), so the record is
// still written after it.
const HOOK_TIMEOUT_MS = 20_000;
const DeploySchema = v.object({
  // What live.json named when it was asked for: the snapshot the build reads.
  snapshot: v.pipe(v.string(), v.regex(SNAPSHOT_ID)),
  // The build's id (Workers Builds' build_uuid), when the hook gave one.
  build: v.nullable(v.string()),
  at: v.pipe(v.string(), v.isoTimestamp()),
  // started: the hook took it; queued: it handed back a build of main
  // still queued (its already_exists), and started no other; not-started:
  // it answered an error, or didn't answer (code null), when it may have
  // started one all the same.
  status: v.picklist(['started', 'queued', 'not-started']),
  // The hook's HTTP status; null when it didn't answer.
  code: v.nullable(v.number()),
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
 * A production build asked for, once, and its record written to DEPLOY
 * (never the check's state); or why it wasn't, with nothing asked nor
 * written: there is no hook, or no live.json it can read.
 * @param {DeployIO} io
 * @returns {Promise<{deploy: Deploy} | {refused: string}>}
 */
export async function rebuild({bucket, fetch, now, hook}) {
  if (!hook) return {refused: 'the Worker has no deploy hook (the secret DEPLOY_HOOK, README "The army updater").'};
  let snapshot;
  try {
    ({id: snapshot} = await liveSnapshot(reader(bucket)));
  } catch (e) {
    // The build reads it (ARMY_DATA=r2) and stops without it, deploying nothing.
    return {refused: `the build reads the snapshot live.json names, and live.json can't be read: ${message(e)}`};
  }
  const at = now().toISOString();
  const {status, code, build} = await askHook(fetch, hook);
  /** @type {Deploy} */
  const deploy = {snapshot, build, at, status, code};
  await bucket.put(DEPLOY, JSON.stringify(deploy));
  return {deploy};
}

/**
 * The last production build asked for, or null when there is none it can read.
 * @param {import('./check.js').Bucket} bucket
 */
export const lastDeploy = async (bucket) => stored(DeploySchema, await bucket.get(DEPLOY));
