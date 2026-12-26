// "Make live" (status.js POST /live): a whole snapshot kept in R2 made live
// by the owner, an older one (a rollback) or a newer one (back again),
// with no terminal. Nothing deletes raw/<id>/, so every snapshot made is
// one to go back to (Alex, 2026-12-23: "store every version we've made in
// R2, so we can always roll back to any previous version by just
// re-pointing"). The page puts {make, at, live, tries} on the queue CHECKS
// (`at`: when it was pressed; `live`: what live.json named then), and it
// runs as a check does, as the queue's consumer (index.js, checksBatch),
// under the check's lock (check.js STATE):
//   1. The state says a make runs (`making`), written only over the state
//      it read, unless a check or another make runs, or R2 fails as it
//      reads or writes it: then the message is sent again MAKE_DELAY_S
//      later, MAKE_TRIES times at most (longer than a check can run), then
//      the owner is mailed that it gave up, and why the last try failed.
//      Never dropped: the queue retries nothing (wrangler.jsonc). With no
//      state yet, or one that names a make that was stopped, which the
//      next check reports, it is mailed instead, as the page says.
//   2. A flip a stopped check or make left, and a hand publish, first
//      (release.js openRelease). A release's flip left for the next check
//      to report holds the make: one flip at a time. So does a flip by the
//      owner or by hand since the press: a message that waited for the lock
//      never undoes one made after it was pressed. A publish by hand of
//      what live.json named at the press was made before it, even when
//      openRelease logs it only now.
//   3. The snapshot is built and checked again with this updater's code,
//      and diffed against the live one, as a release is (check.js
//      snapshotReport): no manual gap, as it never asks Corvus Belli.
//   4. It is made live as a release is (release.js makeLive), `by: owner`:
//      its checks must pass with today's code, live.json name what it did
//      when the make began, diffed or not (a publish by hand while it built
//      holds it), and the Worker have its hook; neither the switch nor the
//      newer-than-all rule holds it, nor what changed not being known.
//      One older than live.json's turns auto-live off (D5 a, Alex,
//      2026-12-23), and auto-live never makes a snapshot made live before
//      live again by itself: a rollback sticks, and Corvus Belli's next
//      release goes live once Resume is pressed.
//   5. Its report (the make's own id: when it began) and its email say how
//      it went; its state, with `making` gone, names it as the newest
//      report, and keeps its email if it wasn't sent (unsent).
// R2 failing stops it, and the owner is mailed at once. Before the flip, or
// after it, the lock is let go: the report says why, or the email does if
// R2 didn't take the report either. In the flip, live.json may name the
// snapshot or not, so the lock stays, as for a make the runtime stops (out
// of memory: it builds as much as a release's check does), which leaves
// `making` in the state and no chance to say so: the next check finishes
// its flip if it got as far as live.json, and reports it (check.js,
// stoppedMake.js). The hand recipe, yarn fetch-army --offline <id>
// --publish, stays for when it can't (D6 a).
import * as v from 'valibot';
import {issuesText} from '../src/lib/parse.js';
import {SnapshotIdSchema, openSnapshot, snapshotId, snapshotKey} from '../src/pipeline/snapshot.js';
import {RUN_MS, STATE, andUnsent, capped, check, isRunning, makeRunsUntil, putReport, runsUntil, snapshotReport, taggedState} from './check.js';
import {TimeSchema, message} from './r2.js';
import {makeLive, openRelease, readLive, settle} from './release.js';
import {reportMail, utcTime} from './report.js';

// The queue "Check now" and "Make live" put their messages on: wrangler.jsonc's first consumer.
export const CHECKS_QUEUE = 'khepri-army-checks';
// How many times a make that can't take the lock is sent again, and how
// long after: 20 minutes in all, past the RUN_MS (15) a check can hold it.
export const MAKE_TRIES = 10;
export const MAKE_DELAY_S = 120;

const MakeSchema = v.object({make: SnapshotIdSchema, at: TimeSchema, live: v.optional(v.nullable(SnapshotIdSchema)),
  tries: v.pipe(v.number(), v.integer(), v.minValue(0))});
// A message on CHECKS: "Check now"'s, or "Make live"'s, with when it was
// pressed, what live.json named then (null: none the page could read;
// absent from one an earlier updater put, which counts every publish by
// hand logged since the press), and how many times it was sent again.
const ChecksBodySchema = v.union([v.literal('check'), MakeSchema]);
/** @typedef {v.InferOutput<typeof MakeSchema>} Make */
/** @typedef {(body: Make, delaySeconds: number) => Promise<void>} Again puts `body` on CHECKS again, delivered `delaySeconds` later */

/**
 * Why "Make live" can't take the check's lock at `now`, or null: a check or
 * a make runs (`runs`: when it can't be running any more), or it is
 * refused, worded: no check has run yet (its state is the lock), or a make
 * was stopped, which only a check reports. Read by the page too.
 * @param {import('./check.js').State | null} state
 * @param {Date} now
 * @returns {{runs: number} | {refused: string} | null}
 */
export function makeBlocked(state, now) {
  if (state === null) {
    return {refused: 'no check has run yet: R2 has no check\'s state it can read (updater/state.json), which "Make live" takes as its lock. ' +
      'Press "Check now", then "Make live" again.'};
  }
  if (isRunning(state, now)) return {runs: runsUntil(state)};
  if (state.making) {
    return {refused: `the last "Make live" (of ${state.making.snapshot}, begun at ${utcTime(state.making.at)}) was stopped before it finished, and the ` +
      'next check reports it, made live or not. Press "Check now", then "Make live" again.'};
  }
  return null;
}

/**
 * An email on a make that no report says: logged when it can't go, as
 * nothing else would say so.
 * @param {import('./check.js').IO} io
 * @param {string} snapshot
 * @param {{subject: string, text: string}} mail
 */
async function mailOwner({send}, snapshot, mail) {
  await send(mail).catch((e) => console.error(`${CHECKS_QUEUE}: an email on "Make live" of ${snapshot} could not be sent (${message(e)}): ${mail.text}`));
}
/**
 * The email of a make that never took the lock.
 * @param {import('./check.js').IO} io
 * @param {string} snapshot
 * @param {string} why
 */
const notDone = (io, snapshot, why) => mailOwner(io, snapshot, {subject: `Army data: "Make live" of snapshot ${snapshot}: not made live`,
  text: `"Make live" was pressed on the army updater's status page for snapshot ${snapshot}, and nothing was done: ${why}`});
/**
 * When the next check may run after the make `making`, worded: the daily
 * one, or "Check now" once the make can't be running (check.js manualFrom).
 * @param {import('./check.js').Making} making
 */
const nextCheck = (making) => `the next check (the daily one, or "Check now" from ${utcTime(new Date(makeRunsUntil(making)).toISOString())})`;

/**
 * Step 1: the check's lock, taken for a make of `snapshot` over the state
 * it read; or why not: refused (makeBlocked), or held. Rejects when R2 does.
 * @param {import('./check.js').IO} io
 * @param {string} snapshot
 * @returns {Promise<{last: import('./check.js').State, making: import('./check.js').Making} | {refused: string} | {held: string}>}
 */
async function takeLock({bucket, now}, snapshot) {
  const {last, etag} = await taggedState(bucket);
  const at = now();
  const blocked = makeBlocked(last, at);
  if (blocked && 'refused' in blocked) return blocked;
  if (blocked === null && last !== null) {
    const making = {snapshot, at: at.toISOString()};
    // Only over the state it read: one written since is a check that began.
    if (await bucket.putIf(STATE, JSON.stringify({...last, making}), etag)) return {last, making};
  }
  return {held: 'a check (or another "Make live") held it'};
}

/**
 * A make, under the lock it took: steps 2 to 5. Returns the state it wrote,
 * or null when R2 failed in the flip, or as the lock was let go: then the
 * state still names the make, for the next check, and the owner is mailed.
 * @param {import('./check.js').IO} io
 * @param {import('./check.js').State} last the state it took the lock over
 * @param {import('./check.js').Making} making
 * @param {Make} press the message: when it was pressed, and what live.json named then
 */
async function makeUnderLock(io, last, making, {at: pressed, live: seen}) {
  const {bucket} = io;
  const {snapshot: to, at} = making;
  const id = snapshotId(at);
  /** @type {import('./check.js').Report} */
  let report = {id, checkedAt: at, outcome: 'make', snapshot: to, baseline: null, changedFiles: [], live: null, version: null, check: null, changes: null,
    summary: null, error: null};
  /** @type {import('./release.js').Opened | null} */
  let opened = null;
  // What live.json names as the make begins: it flips only over that (makeLive).
  /** @type {string | null} */
  let live = null;
  try {
    opened = await openRelease(io, last.snapshot, last.recheck);
    ({live} = await readLive(bucket));
    // The last flip since the press by the owner or by hand: a hand publish
    // openRelease logged just now is taken as made after the press, so the
    // make never undoes one, unless it is of what live.json named at the
    // press, which the page read.
    const since = opened.log.filter((e) => e.by !== 'auto' && e.at > pressed && !(e.by === 'hand' && e.to === seen)).at(-1);
    if (opened.pending) {
      report = {...report, live, error: `a release's flip (snapshot ${opened.pending.to}) was left pending by a check that was stopped, for the next ` +
        'check to finish, and there is one flip at a time. Press "Check now", then "Make live" again.'};
    } else if (live === to) {
      report = {...report, live, error: `live.json names ${to} already: nothing was done. "Rebuild now" builds production from it again.`};
    } else if (since) {
      report = {...report, live, error: `it was pressed at ${utcTime(pressed)}, and since then ${since.by === 'hand' ? 'a publish by hand' : 'another "Make live"'} ` +
        `made ${since.to} live (logged at ${utcTime(since.at)}): a press never undoes a flip made after it. To make ${to} live all the same, press "Make live" again.`};
    } else {
      const manifest = await bucket.get(snapshotKey(to, 'manifest'));
      if (manifest === null) report = {...report, live, error: `R2 holds no whole snapshot ${to} (raw/${to}/manifest.json).`};
      else report = {...await snapshotReport(io, {id, checkedAt: at, baseline: null, changedFiles: []}, await openSnapshot(async () => manifest, to), null), outcome: 'make'};
    }
  } catch (e) {
    report = {...report, error: `it stopped before its flip, so nothing was made live: ${message(e)}. Press "Make live" again.`};
  }
  // Only a snapshot built again goes through the rules (its checks may
  // fail). R2 failing in the flip may have left live.json naming it or not:
  // the lock stays, for the next check to finish the flip and report it.
  /** @type {import('./release.js').Flip | null} */
  let flip = null;
  if (opened && !opened.pending && report.check !== null) {
    try {
      flip = await makeLive(io, opened, {...report, snapshot: to, live}, 'owner');
    } catch (e) {
      await mailOwner(io, to, {subject: `Army data: "Make live" of snapshot ${to}: stopped in its flip`,
        text: `"Make live" of snapshot ${to}, begun at ${utcTime(at)}, built and checked it again, then R2 failed in its flip (${message(e)}), so live.json ` +
          `may name it or not: when the status page's Live line names ${to}, "Rebuild now" builds production from it without waiting. The check's lock ` +
          `stays: ${nextCheck(making)} finishes the flip if it got as far as live.json, and reports it, made live or not. "Make live" is refused until then.`});
      return null;
    }
  }
  if (flip) report = {...report, release: flip.release};
  // A report R2 doesn't take is mailed all the same, saying so, and keeps
  // no lock: the state then doesn't name it.
  const mail = reportMail(report);
  const lost = await putReport(bucket, report).then(() => null, message);
  const sent = lost === null ? mail : {...mail, text: `${mail.text}\n\nR2 did not take this report (${lost}): the status page doesn't show it.`};
  const mailError = await io.send(sent).then(() => null, message);
  if (flip) await settle(io, flip);
  // The last check's state, the lock let go (no `making`: makeBlocked
  // refuses a state with one), with this make's report the newest.
  /** @type {import('./check.js').State} */
  const state = {...last, ...(lost === null ? {report: id, subject: mail.subject} : {}), mailError: mailError ?? last.mailError,
    unsent: mailError === null || lost !== null ? last.unsent : capped(andUnsent(last.unsent, id))};
  try {
    await bucket.put(STATE, JSON.stringify(state));
  } catch (e) {
    await mailOwner(io, to, {subject: `Army data: "Make live" of snapshot ${to}: the check's lock stays`,
      text: `"Make live" of snapshot ${to}, begun at ${utcTime(at)}, is done, as its email says, but R2 failed as it let go of the check's lock ` +
        `(${message(e)}): ${nextCheck(making)} lets go of it, and sends that email again. "Make live" is refused until then.`});
    return null;
  }
  return state;
}

/**
 * One "Make live" from the queue: made live or not, under the lock; else
 * sent again, or the owner mailed why not. Returns the state it wrote, or
 * null when it took no lock, or kept it (makeUnderLock).
 * @param {import('./check.js').IO} io
 * @param {Make} press
 * @param {Again} again
 */
export async function make(io, press, again) {
  const {make: snapshot, tries} = press;
  // R2 failing as it reads or writes the state is a lock not taken: the
  // state is as it was, or names a make that, never run, the next check
  // reports as stopped.
  const lock = await takeLock(io, snapshot).catch((e) => ({held: `R2 failed as it took it (${message(e)})`}));
  if ('making' in lock) return makeUnderLock(io, lock.last, lock.making, press);
  if ('refused' in lock) {
    await notDone(io, snapshot, lock.refused);
    return null;
  }
  let why = `it could not take the check's lock, ${MAKE_TRIES + 1} tries over ${MAKE_TRIES * MAKE_DELAY_S / 60} minutes: longer than a check can ` +
    `hold it (${RUN_MS / 60_000} minutes). The last time, ${lock.held}. Press "Make live" again.`;
  if (tries < MAKE_TRIES) {
    const error = await again({...press, tries: tries + 1}, MAKE_DELAY_S).then(() => null, message);
    if (error === null) return null;
    why = `it could not take the check's lock (${lock.held}), and could not be put on ${CHECKS_QUEUE} again to wait for it (${error}). ` +
      'Press "Make live" again.';
  }
  await notDone(io, snapshot, why);
  return null;
}

/**
 * A batch of CHECKS, one message at a time: each "Make live", and each
 * "Check now" press (check.js refuses one too soon after the last, so
 * presses close together make one check); a message that is neither is
 * dropped, logged. A batch is one message (wrangler.jsonc max_batch_size),
 * so each has an invocation's CPU and wall time to itself. Never rejects: a
 * check reports its own failures, and a make mails its own (makeUnderLock).
 * @param {import('./check.js').IO} io
 * @param {readonly {body: unknown}[]} messages
 * @param {Again} again
 */
export async function checksBatch(io, messages, again) {
  for (const {body} of messages) {
    const read = v.safeParse(ChecksBodySchema, body);
    if (!read.success) {
      console.error(`${CHECKS_QUEUE}: dropped a message that is neither "Check now"'s nor "Make live"'s: ${issuesText(read.issues)}`);
      continue;
    }
    const asked = read.output;
    await (asked === 'check' ? check(io, {manual: true}) : make(io, asked, again))
      .catch((e) => console.error(asked === 'check' ? 'The check asked for by hand stopped:' : `"Make live" of ${asked.make} stopped:`, e));
  }
}
