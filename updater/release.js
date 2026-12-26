// Auto-live: a release that passes every check is made live by the check
// that reports it (check.js): live.json names its snapshot, and main's
// deploy hook builds production from it (deploy.js). Behind a switch in R2,
// SWITCH, which the status page's Pause and Resume write; with no such key
// it is off, so no deploy turns auto-live on (Alex, 2026-12-23: D3 b, D4 a).
//
// liveDecision is pure: a reported snapshot goes live only when
//   - its checks pass with this updater's code; nothing else in the data
//     holds it, warnings included (no hold gates: D2 c, Alex, 2026-12-23);
//   - what changed since the live snapshot was worked out: with no
//     live.json, or a diff that failed (check.js tries it DIFF_TRIES
//     times, so a read R2 drops once doesn't hold it), there was nothing
//     to compare it with, so it is held; its checks still pass (a hold,
//     not a check failure: Alex, 2026-12-25);
//   - live.json still names the snapshot the diff read;
//   - its id is newer than live.json's and than every snapshot the log
//     says was made live (logged as soon as live.json names it: step 3
//     below), so a snapshot rolled back by hand, or an older one, is never
//     made live again;
//   - the switch is on, and the Worker has its deploy hook.
// Otherwise live.json is untouched, and the report says which rule held it.
//
// The flip (makeLive, then settle), in the check, once the report is built:
//   1. LIVE_LOG says the flip is pending ({from, to});
//   2. live.json names `to`, written only over the ETag it was read with:
//      a hand publish meanwhile wins, and the release is held;
//   3. the log gets the flip at once, still pending (landed tells it
//      apart): from here on, a hand publish is a rollback, which stays;
//   4. the hook is asked for a production build (deploy.js HOOK_TRIES),
//      recorded in deploy.json; a record R2 refuses is logged, and the
//      check goes on: the build was asked for, and is reported (the next
//      check, with no record of it, asks again);
//   5. the report and its email say so: live in R2, production build <id>
//      started (or not, and why), never "is live": the build may fail;
//   6. pending is cleared: after the report, so a report rebuilt by the
//      next check is still worked out since `from`, not since live.json.
// A check stopped anywhere in it, or one R2 refuses a write, leaves the
// flip pending, and the check's state names the snapshot: the next check
// rebuilds its report (check.js leftBehind), diffed against `from`, and
// goes by what live.json names then:
//   - `to`: the flip got that far, and is finished, steps 3 to 6 (3 only if
//     it was stopped before), with no second build if one was asked for;
//   - anything else, once the flip landed: published by hand since, a
//     rollback, which stays. The release is held (older: it was made live)
//     and the publish logged, so a rolled-back release is never made live
//     again (README "The army updater");
//   - anything else, before it landed (still `from`, or a hand publish
//     since): liveDecision decides again, as for a new release, so a Pause
//     pressed since, checks that fail with this code or a hand publish hold
//     it, and a passing release is never left not live by a failure.
// A flip whose report was written is done at once (openRelease): made if
// it landed (the log has it); one that hadn't was held, and live.json
// naming it is a hand publish since. So is one no check's state owes a
// report (the state lost), logged as made if it landed or if live.json
// names it (stopped before step 3), and the flip of a snapshot checked
// again once the code changed (recheck.js), which is never built again to
// finish it: its report has the re-check's id, and the next check writes
// it, made live or not as openRelease left it. One the state lost gets no
// report and no email, made or not: the console says so.
//
// Every check first logs a hand publish (yarn fetch-army --publish, which
// is kept: D6 a, Alex, 2026-12-23): live.json naming what the log's last
// entry doesn't. And it asks for a build again while the last flip's
// wasn't started (the hook failed), until the hook takes one.
//
// "Make live" (make.js) flips with the same steps, `by: owner`, under the
// check's lock: liveDecision skips auto-live's own two rules (newer than
// every snapshot made live, the switch on), so the owner can go back, and
// "unknown": with nothing to compare with, one that passes its checks goes
// live all the same (Alex, 2026-12-26). It
// holds one as "moved" when live.json names what it didn't as the make
// began, diffed or not: a publish by hand while it built is never undone.
// One older than live.json's also turns the switch off first (D5 a, Alex,
// 2026-12-23), and so does one over a live.json whose snapshot can't be
// known, taken as a rollback (rollsBack): Corvus Belli's next release then
// waits for Resume, and auto-live never makes a snapshot made live before
// live again by itself. Its report is the make's own, never the
// snapshot's, so a flip it leaves pending is finished at once by the next
// check (openRelease): made if live.json names it, logged as the owner's,
// and its build asked for; the check reports the stopped make
// (stoppedMake.js).
import * as v from 'valibot';
import {issuesText} from '../src/lib/parse.js';
import {LIVE, LiveSchema, SnapshotIdSchema, liveText, snapshotId} from '../src/pipeline/snapshot.js';
import {DEPLOY, HOOK_TRIES, askBuild, lastDeploy, recordBuild} from './deploy.js';
import {TimeSchema, message, reportKey, stored} from './r2.js';

// What was made live, and a flip under way: written only by a check.
export const LIVE_LOG = 'updater/live-log.json';
// Auto-live on or off: written by Pause and Resume (status.js).
export const SWITCH = 'updater/switch.json';

// Who made it live: auto, a check; owner, "Make live" on the status page
// (make.js); hand, yarn fetch-army --publish, as the next check saw it.
const By = v.picklist(['auto', 'owner', 'hand']);
const EntrySchema = v.object({at: TimeSchema, from: v.nullable(SnapshotIdSchema), to: SnapshotIdSchema, by: By});
// `from` null: a "Make live" over a live.json that named none it could read.
const PendingSchema = v.object({at: TimeSchema, from: v.nullable(SnapshotIdSchema), to: SnapshotIdSchema, by: By});
const LiveLogSchema = v.object({pending: v.nullable(PendingSchema), log: v.array(EntrySchema)});
const SwitchSchema = v.object({on: v.boolean(), at: TimeSchema, by: v.literal('owner'), why: v.string()});
/** @typedef {v.InferOutput<typeof EntrySchema>} Entry */
/** @typedef {v.InferOutput<typeof PendingSchema>} Pending */
/** @typedef {v.InferOutput<typeof LiveLogSchema>} LiveLog */
/** @typedef {v.InferOutput<typeof SwitchSchema>} Switch */
/** @typedef {v.InferOutput<typeof By>} By */
/** @typedef {{live: string | null, unreadable: boolean}} Named what live.json names (null: none it can read), and whether it is there but can't be read */
/**
 * Which rule held a release: its checks; what changed isn't known; live.json
 * moved (or a hand publish won a flip); it isn't newer than all made live
 * (or was made live itself, then rolled back by hand: Release `landed`);
 * auto-live is paused; the Worker has no hook.
 * @typedef {'checks' | 'unknown' | 'moved' | 'older' | 'paused' | 'no-hook'} Hold
 */
/**
 * What became of a reported snapshot: made live (live.json named `from`
 * before; null for a "Make live" over one that named none it could read),
 * and the production build asked for (null: a flip finished when the
 * Worker had no hook to ask with); or held, with what live.json names
 * (`unreadable` when it is there but can't be read, so it names none), and
 * `landed`, when its flip had made it live in R2, before a hand publish
 * rolled it back. Either way `paused` when a "Make live" turned auto-live
 * off before its flip (makeLive), made or not.
 * @typedef {{made: true, from: string | null, deploy: import('./deploy.js').Deploy | null, paused?: true}
 *   | {made: false, held: Hold, live: string | null, unreadable?: boolean, landed?: string, paused?: true}} Release
 */
/**
 * Whether "Make live" of `to` over `from`, what live.json names (null: none
 * it can read), is a rollback, which turns auto-live off (D5 a, Alex,
 * 2026-12-23): older, or over a live snapshot that can't be known, taken as
 * one (Alex, 2026-12-26).
 * @param {string} to
 * @param {string | null} from
 */
export const rollsBack = (to, from) => from === null || to < from;
/** @typedef {{log: Entry[], pending: Pending | null}} Opened what a check knows of auto-live from its start: the log, and a flip left for its report */
/** @typedef {Opened & {release: Release}} Flip a release, the log as R2 holds it (with the flip, if made), and the flip pending in R2 for settle to clear */

/**
 * Why a reported snapshot isn't made live, or null when it is: the first
 * rule that holds it, in the order above. The report's `live` is what
 * live.json named when the diff read it, or for "Make live" (`by` owner)
 * when the make began (make.js), diffed or not. For "Make live", its
 * checks, live.json still naming that, and the hook: not auto-live's
 * own (older, paused), nor "unknown": with nothing to compare with (no
 * live.json, one or its snapshot that can't be read, or a diff that
 * failed), "Make live" is the way out, so one that passes its checks again
 * goes live (Alex, 2026-12-26).
 * @param {import('./check.js').Report} report
 * @param {{live: string | null, log: Entry[], on: boolean, hook: boolean}} now what live.json names, the log,
 *   whether the switch is on and the Worker has its hook
 * @param {By} [by]
 * @returns {Hold | null}
 */
export function liveDecision({snapshot, check, changes, live: diffed}, {live, log, on, hook}, by = 'auto') {
  if (snapshot === null || !check?.passed) return 'checks';
  if (by === 'auto') {
    if (changes === null || diffed === null) return 'unknown';
    if (live !== diffed) return 'moved';
    if (!(diffed < snapshot && newerThanLive(log, snapshot))) return 'older';
    if (!on) return 'paused';
  } else if (live !== diffed) return 'moved';
  return hook ? null : 'no-hook';
}

/** @param {Entry[]} log */
const lastTo = (log) => log.at(-1)?.to ?? null;
/**
 * `log` with a hand publish of `live` seen at `at` last, when live.json
 * names what its last entry doesn't; else `log` itself.
 * @param {Entry[]} log
 * @param {string | null} live
 * @param {string} at
 * @returns {Entry[]}
 */
export const withHandPublish = (log, live, at) => (live === null || live === lastTo(log) ? log : [...log, {at, from: lastTo(log), to: live, by: 'hand'}]);

/**
 * The log's last entry, when it is a flip the updater made of `live`, whose
 * build it asks for; else null.
 * @param {Entry[]} log
 * @param {string | null} live
 */
export function ownFlip(log, live) {
  const last = log.at(-1);
  return last !== undefined && last.by !== 'hand' && last.to === live ? last : null;
}

/**
 * Whether `snapshot` is newer than every snapshot the log says was made
 * live, by auto-live, "Make live" or hand: never one rolled back from, nor
 * one live before. Auto-live's rule (liveDecision), and so a re-check's
 * (recheck.js).
 * @param {Entry[]} log
 * @param {string} snapshot
 */
export const newerThanLive = (log, snapshot) => log.every((e) => e.to < snapshot);
/**
 * The last build asked for, when it is of `snapshot` and was asked for at
 * `at` or since, started or not; else null.
 * @param {import('./deploy.js').Deploy | null} deploy the last asked for
 * @param {string} snapshot
 * @param {string} at
 */
export const buildSince = (deploy, snapshot, at) => (deploy !== null && deploy.snapshot === snapshot && deploy.at >= at ? deploy : null);
/**
 * Whether a build of `snapshot` was asked for at `at` or since, and the
 * hook took it.
 * @param {import('./deploy.js').Deploy | null} deploy the last asked for
 * @param {string} snapshot
 * @param {string} at
 */
export function buildAsked(deploy, snapshot, at) {
  const asked = buildSince(deploy, snapshot, at);
  return asked !== null && asked.status !== 'not-started';
}
/**
 * The last flip `by` made of `snapshot` at `at` or since, as the log says
 * (openRelease logs one a stopped make or re-check left once live.json
 * named it), or undefined.
 * @param {Entry[]} log
 * @param {By} by
 * @param {string} snapshot
 * @param {string} at
 */
export const flipSince = (log, by, snapshot, at) => log.filter((e) => e.by === by && e.to === snapshot && e.at >= at).at(-1);

/** A pending flip, made: its log entry. @param {Pending} pending @returns {Entry} */
const entryOf = ({at, from, to, by}) => ({at, from, to, by});
/**
 * Whether a pending flip landed: live.json named `to`, and the log says so
 * (makeLive logs it at once, keeping it pending).
 * @param {Entry[]} log
 * @param {Pending} pending
 */
export function landed(log, {at, to}) {
  const last = log.at(-1);
  return last !== undefined && last.at === at && last.to === to;
}

/**
 * The log and a flip under way, as LIVE_LOG holds them (none yet: empty).
 * Read strictly: a log that can't be read would hide what was made live,
 * so it stops the check, which reports it, rather than be written over.
 * @param {import('./check.js').Bucket} bucket
 * @returns {Promise<LiveLog>}
 */
export async function liveLog(bucket) {
  const text = await bucket.get(LIVE_LOG);
  if (text === null) return {pending: null, log: []};
  let json;
  try { json = JSON.parse(text); } catch (e) { throw new Error(`${LIVE_LOG} can't be read: ${message(e)}`); }
  const result = v.safeParse(LiveLogSchema, json);
  if (!result.success) throw new Error(`${LIVE_LOG} can't be read: ${issuesText(result.issues)}`);
  return result.output;
}
/** @param {import('./check.js').Bucket} bucket @param {LiveLog} value */
const writeLog = (bucket, value) => bucket.put(LIVE_LOG, JSON.stringify(value));

/**
 * What live.json names, and its ETag, for a write only over it.
 * @param {import('./check.js').Bucket} bucket
 * @returns {Promise<Named & {etag: string | null}>}
 */
export async function readLive(bucket) {
  const object = await bucket.tagged(LIVE);
  const live = (object && stored(LiveSchema, object.text)?.snapshot) ?? null;
  return {live, unreadable: object !== null && live === null, etag: object?.etag ?? null};
}

/**
 * The switch SWITCH's text holds, or null when there is none it can read:
 * off.
 * @param {string | null} text
 */
export const switchOf = (text) => stored(SwitchSchema, text);
/** @param {import('./check.js').Bucket} bucket */
const lastSwitch = async (bucket) => switchOf(await bucket.get(SWITCH));
/**
 * Pause (off) or Resume (on) pressed on the status page, or a "Make live"
 * that pauses auto-live (`why`): the switch, written whole.
 * @param {import('./check.js').Bucket} bucket
 * @param {boolean} on
 * @param {Date} at
 * @param {string} [why]
 */
export async function setSwitch(bucket, on, at, why = `${on ? 'Resume' : 'Pause'} pressed on the status page`) {
  /** @type {Switch} */
  const value = {on, at: at.toISOString(), by: 'owner', why};
  await bucket.put(SWITCH, JSON.stringify(value));
  return value;
}

/**
 * The production build of `to`, asked for and recorded; null when the
 * Worker has no hook to ask with (the next check with one asks: openRelease).
 * A record R2 doesn't take is logged, never its hook: the build was asked
 * for, so the check goes on to report it.
 * @param {import('./check.js').IO} io
 * @param {string} to
 */
async function build(io, to) {
  if (!io.hook) return null;
  const deploy = await askBuild({...io, hook: io.hook}, to, HOOK_TRIES);
  await recordBuild(io.bucket, deploy).catch((e) => console.error(`${DEPLOY} could not record the build of ${to} asked for at ${deploy.at} ` +
    `(${deploy.status}, HTTP ${deploy.code ?? 'none'}): ${message(e)}. The next check asks for it again.`));
  return deploy;
}

/**
 * Auto-live at the start of a check, or of a "Make live", before anything
 * else. A flip a stopped check left is done at once if its report was
 * written (made if it landed), or if no check's state owes it one (the
 * state lost): made if it landed, or if live.json names it (stopped before
 * the log said so); so is one a stopped make left, and one a stopped
 * re-check left (`recheck`, the state's: its report, under the re-check's
 * id, is the next check's to write). One whose report the check's state
 * still owes (`owed`) is left for that report, which the check rebuilds.
 * Then a hand publish is logged, and the build of the last flip asked for
 * again while the hook hasn't taken one.
 * @param {import('./check.js').IO} io
 * @param {string | null} owed what the check's state names, still to report (a snapshot, or a check that left none whole)
 * @param {import('./check.js').Recheck} [recheck] the last snapshot checked again, as the state says (recheck.js)
 * @returns {Promise<Opened>}
 */
export async function openRelease(io, owed, recheck) {
  const {bucket} = io;
  const {pending, log: read} = await liveLog(bucket);
  const {live} = await readLive(bucket);
  let log = read;
  /** @type {Pending | null} */
  let left = null;
  if (pending?.by === 'owner') {
    // A "Make live" stopped in its flip: made if live.json names it, and
    // logged now if it was stopped before it could say so; else it never
    // got that far, and isn't. Done here either way: the stopped make is
    // reported by the check (check.js), never by its snapshot's report.
    if (!landed(log, pending) && live === pending.to) log = [...log, entryOf(pending)];
  } else if (pending) {
    // A re-check's flip (made at or after it began, of its snapshot) is
    // reported under the re-check's id, not its snapshot's, whose report is
    // from when it was found.
    const rechecked = recheck !== undefined && pending.to === recheck.snapshot && pending.at >= recheck.at;
    const reported = await bucket.get(reportKey(rechecked ? snapshotId(recheck.at) : pending.to)) !== null;
    if (!reported && owed === pending.to) left = pending;
    // Made if it landed, or if live.json names it: stopped before the log
    // said so. One reported and not landed was held: live.json naming it is
    // a hand publish since, which withHandPublish logs.
    else if (!reported && !landed(log, pending) && live === pending.to) log = [...log, entryOf(pending)];
    // No report, and no check to write it (a state lost): made or not,
    // nothing will mail it. A stopped re-check's, the next check writes
    // (check.js).
    if (!reported && !left && !rechecked) {
      console.error(landed(log, pending) ? `${LIVE_LOG}: ${pending.to} was made live at ${pending.at}, but its check was stopped before its report, and no ` +
        'check\'s state names it to write one: the flip is logged, with no report or email' : `${LIVE_LOG}: the flip of ${pending.to} was left with no report to finish it: not made live`);
    }
  }
  if (!left) log = withHandPublish(log, live, io.now().toISOString());
  if ((pending && !left) || log !== read) await writeLog(bucket, {pending: left, log});
  const flip = left ? null : ownFlip(log, live);
  if (flip && io.hook && !buildAsked(await lastDeploy(bucket), flip.to, flip.at)) await build(io, flip.to);
  return {log, pending: left};
}

/**
 * Steps 1 to 4 for a reported snapshot, or why not. A flip `opened` left
 * for it that got as far as live.json is finished, or held if a hand
 * publish rolled it back since; else liveDecision says whether it is made
 * live, a flip left for it included (its report was diffed against
 * `from`). Rejects when R2 does: the flip stays pending, and the check's
 * state names the snapshot (or a make's, the make: make.js), for the next
 * check to finish. For "Make live" (`by` owner), one older than live.json's
 * turns auto-live off first, when it is on.
 * @param {import('./check.js').IO} io
 * @param {Opened} opened
 * @param {import('./check.js').Report & {snapshot: string}} report a new snapshot's, or the make's
 * @param {By} [by]
 * @returns {Promise<Flip>}
 */
export async function makeLive(io, opened, report, by = 'auto') {
  const {bucket} = io;
  const to = report.snapshot;
  const resumed = opened.pending?.to === to ? opened.pending : null;
  const read = await readLive(bucket);
  const {live, etag} = read;
  /** @type {(hold: Hold, pending: Pending | null, named?: Named, also?: {landed?: string, paused?: true}) => Flip} */
  const held = (hold, pending, named = read, also = {}) => ({release: {made: false, held: hold, live: named.live,
    ...(named.unreadable ? {unreadable: true} : {}), ...also}, log: opened.log, pending});
  /** @type {(pending: Pending, log: Entry[], deploy: import('./deploy.js').Deploy | null, paused?: boolean) => Flip} */
  const made = (pending, log, deploy, paused = false) => ({release: {made: true, from: pending.from, deploy, ...(paused ? {paused: true} : {})}, log, pending});
  /**
   * Step 3: the log with the flip, written (still pending) unless it has it.
   * @type {(pending: Pending) => Promise<Entry[]>}
   */
  const logLanded = async (pending) => {
    if (landed(opened.log, pending)) return opened.log;
    const log = [...opened.log, entryOf(pending)];
    await writeLog(bucket, {pending, log});
    return log;
  };
  if (resumed && live === to) {
    // Logged first if the check was stopped before it could say so; then
    // its build, unless one was asked for since the flip, before the check
    // was stopped. With no hook (the secret deleted since) none is asked
    // for: the next check with one does (openRelease).
    const log = await logLanded(resumed);
    const deploy = await lastDeploy(bucket);
    return made(resumed, log, buildAsked(deploy, to, resumed.at) ? deploy : await build(io, to));
  }
  // Made live, then published over by hand before its report (a rollback):
  // that stays, and settle logs the publish.
  if (resumed && landed(opened.log, resumed)) return held('older', resumed, read, {landed: resumed.at});
  const on = (await lastSwitch(bucket))?.on ?? false;
  const hold = liveDecision(report, {live, log: opened.log, on, hook: Boolean(io.hook)}, by);
  // A flip left pending and held now is cleared by settle.
  if (hold) return held(hold, resumed);
  // liveDecision holds a snapshot unless live.json names the report's
  // `live`: `from` null when it names none it can read.
  const from = live;
  // A rollback with "Make live" (rollsBack): paused before anything moves,
  // so a make stopped or held from here on leaves it paused, as one that
  // gets through does.
  const paused = by === 'owner' && on && rollsBack(to, from);
  if (paused) await setSwitch(bucket, false, io.now(), `"Make live" of ${to}, ${from === null ? 'with no live snapshot that can be read' : `older than ${from}`}`);
  /** @type {Pending} */
  const pending = {at: io.now().toISOString(), from, to, by};
  await writeLog(bucket, {pending, log: opened.log});
  // live.json written since it was read (by hand): what it names now.
  if (!await bucket.putIf(LIVE, liveText(to), etag)) return held('moved', pending, await readLive(bucket), paused ? {paused: true} : {});
  // Logged before the build is asked for: once a build of `to` may run, a
  // hand publish over it is a rollback that the next check keeps.
  const log = await logLanded(pending);
  return made(pending, log, await build(io, to), paused);
}

/**
 * Step 6, once the report is written and mailed: pending cleared, and the
 * hand publish that won or rolled the release back logged if one did (a
 * flip made is logged already). A log R2 doesn't take is logged here and
 * left pending, for the next check to finish (its report is written).
 * Never rejects.
 * @param {import('./check.js').IO} io
 * @param {Flip} flip
 */
export async function settle({bucket, now}, {release, log, pending}) {
  if (!pending) return;
  await writeLog(bucket, {pending: null, log: release.made ? log : withHandPublish(log, release.live, now().toISOString())})
    .catch((e) => console.error(`${LIVE_LOG} could not say the flip of ${pending.to} is done: ${message(e)}`));
}
