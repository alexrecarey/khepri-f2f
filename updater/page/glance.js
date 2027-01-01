// What the status page says at a glance (hero.js): how each part stands,
// and what needs the owner, derived once from what the page read
// (read.js), with the updater's own helpers. Pure: the tests hand it what
// R2 would have held. All is well only when the page could read what it
// needs to say so.
//
// Needs the owner (Alex, 2027-01-01):
//   held       the newest whole snapshot is not live, and is newer than
//              every snapshot the log says was made live (auto-live's own
//              rule, release.js newerThanLive), whatever its checks said;
//              not while the check or the "Make live" handling it runs
//   auto-live  the switch is off: paused, never turned on, or unreadable
//   build      the last production build asked for failed, was
//              canceled or didn't start, and no later production build
//              succeeded (Alex, 2027-01-02)
//   check      the last check failed, or was stopped, or the daily one
//              didn't begin
//   make       a "Make live" was stopped, and is still to report
//   live       R2 has no live.json, or it can't be read
//   log, state, deploy
//              live-log.json, state.json or deploy.json is there but can't
//              be read
//   hook       the Worker has no deploy hook
//   unsent     an email the state keeps to send again
import {DAILY_CHECK_UTC, RUN_MS, checkRuns, makeRunsUntil, ran} from '../check.js';
import {makeBlocked} from '../make.js';
import {newerThanLive} from '../release.js';

/** @typedef {{kind: 'live', id: string, fetchedAt: string} | {kind: 'none'} | {kind: 'broken', why: string, named: string | null}} LiveRead what live.json names */
/** @typedef {{is: 'on' | 'paused', at: string, why: string} | {is: 'never' | 'unreadable'}} AutoLive */
/** @typedef {'none' | 'unreadable' | 'running' | 'stopped' | 'unchanged' | 'changed' | 'failed'} CheckIs */
/** @typedef {'none' | 'unreadable' | import('../deploy.js').Deploy['status'] | NonNullable<import('../deploy.js').Deploy['outcome']>['status']} BuildIs */
/** @typedef {{is: 'runs' | 'stopped', snapshot: string, at: string}} MakingIs a "Make live" under way, or stopped and still to report */
/**
 * What a snapshot's checks said: its own report, when it was found
 * (unknown with none: one published by hand, or one whose check was
 * stopped, reported by the next under its own id), and the last re-check
 * of it (recheck.js), once that finished; null otherwise.
 * @typedef {{found: 'unknown' | 'unfinished' | 'pass' | 'fail', again: 'pass' | 'fail' | null}} ChecksSaid
 */
/**
 * The newest whole snapshot; the report with its last verdict, and why
 * that one held it, if it did.
 * @typedef {{id: string, version: string | null, said: ChecksSaid, report: string | null, hold: import('../release.js').Hold | null}} Newest
 */
/**
 * The newest, not live, as its last verdict leaves it: failed, passed, or
 * none finished; and what sees to it besides its report: "Make live", a
 * check first, or neither.
 * @typedef {Newest & {is: 'failed' | 'held' | 'unfinished', then: 'make' | 'check' | null}} Held
 */
/** @typedef {{log: import('../release.js').Entry[], pending: import('../release.js').Pending | null} | {error: string}} LogRead */
/**
 * What the status page read.
 * @typedef {object} StatusRead
 * @property {Date} now
 * @property {import('../check.js').State | null} state
 * @property {import('../release.js').Switch | null} on
 * @property {boolean} switchThere whether R2 has a switch, read or not
 * @property {import('../deploy.js').Deploy | null} deploy
 * @property {LiveRead} live
 * @property {LogRead} log
 * @property {Newest | null} newest
 * @property {string | null} recheckReport the id of the last re-check's report, once R2 has it
 * @property {boolean} hasHook
 * @property {{state: boolean, deploy: boolean}} unreadable the state, the last build asked for: there, but not read
 */
/** @typedef {'held' | 'auto-live' | 'build' | 'check' | 'make' | 'live' | 'log' | 'state' | 'deploy' | 'hook' | 'unsent'} Attention */
/**
 * @typedef {object} Glance
 * @property {AutoLive} autoLive
 * @property {CheckIs} check
 * @property {string | null} due the daily check's start no check followed (ISO)
 * @property {BuildIs} build the last production build asked for; succeeded when it failed, was canceled or didn't start, and a later one did
 * @property {NonNullable<import('../deploy.js').Deploy['later']> | null} later that later one, then (events.js)
 * @property {MakingIs | null} making
 * @property {Held | null} held the newest snapshot, when it needs the owner
 * @property {Attention[]} attention in the order the page lists them
 * @property {'attention' | 'working' | 'nominal'} mood needs the owner; else a check or a make runs; else all is well
 */
/** @typedef {Omit<Glance, 'attention' | 'mood'>} Parts */

/**
 * @param {import('../r2.js').Verdict | null} report the snapshot's own
 * @param {import('../check.js').Recheck | undefined} recheck the state's
 * @param {string} id
 * @returns {ChecksSaid}
 */
export const checksSaid = (report, recheck, id) => ({
  found: !report ? 'unknown' : !report.check ? 'unfinished' : report.check.passed ? 'pass' : 'fail',
  // `passed` is said once its report is written (check.js).
  again: recheck?.snapshot === id && recheck.passed !== null ? (recheck.passed ? 'pass' : 'fail') : null,
});

/**
 * The snapshot live.json names, even one that can't be opened: what
 * "Make live" goes forward or rolls back from (lines.js makeDoes).
 * @param {LiveRead} live
 */
export const liveNamed = (live) => (live.kind === 'live' ? live.id : live.kind === 'broken' ? live.named : null);

// The builds that need the owner (production still serves what it last
// deployed), and the checks: each with its title on the page (hero.js).
export const BUILD_NEEDS = /** @type {const} */ (['failed', 'canceled', 'not-started']);
export const CHECK_NEEDS = /** @type {const} */ (['failed', 'stopped']);
/** @param {readonly string[]} list @param {string} is */
const among = (list, is) => list.includes(is);

/** @type {[Attention, (read: StatusRead, parts: Parts) => boolean][]} */
const NEEDS = [
  ['held', (_, {held}) => held !== null],
  ['auto-live', (_, {autoLive}) => autoLive.is !== 'on'],
  ['build', (_, {build}) => among(BUILD_NEEDS, build)],
  ['check', (_, {check, due}) => among(CHECK_NEEDS, check) || due !== null],
  ['make', (_, {making}) => making?.is === 'stopped'],
  ['live', ({live}) => live.kind !== 'live'],
  ['log', ({log}) => 'error' in log],
  ['state', (_, {check}) => check === 'unreadable'],
  ['deploy', (_, {build}) => build === 'unreadable'],
  ['hook', ({hasHook}) => !hasHook],
  ['unsent', ({state}) => Boolean(state?.unsent.length)],
];

/**
 * The newest snapshot, when it needs the owner (the rule above). A check
 * handles the snapshot its state names (one it downloads, builds or
 * finishes), and the one it checks again; a make, its own.
 * @param {StatusRead} read
 * @param {boolean} checking whether the state's check runs
 * @param {MakingIs | null} making
 * @returns {Held | null}
 */
function heldOf({newest, live, log, state, now, hasHook}, checking, making) {
  if (!newest || liveNamed(live) === newest.id || 'error' in log || !newerThanLive(log.log, newest.id)) return null;
  const {id} = newest;
  const handled = (checking && (state?.snapshot === id || (state?.recheck?.snapshot === id && state.recheck.at === state.checkedAt)))
    || (making?.is === 'runs' && making.snapshot === id);
  if (handled) return null;
  // Checked again and no verdict, not running (above): the re-check was
  // stopped, and finished nothing (check.js State `recheck`).
  const stopped = state?.recheck?.snapshot === id && state.recheck.passed === null;
  const verdict = stopped ? null : newest.said.again ?? newest.said.found;
  const is = verdict === 'fail' ? 'failed' : verdict === 'pass' ? 'held' : 'unfinished';
  // Checks that fail fail again: their report says what to mend. "Make
  // live" is refused as POST /live refuses it (make.js makeBlocked: no
  // state, or a make stopped), and waits for a check that left this
  // snapshot (its state names it: the next finishes it, release.js
  // openRelease), so "Check now" first; with no hook, it is held again.
  const blocked = makeBlocked(state, now);
  const then = is === 'failed' ? null : (blocked && 'refused' in blocked) || state?.snapshot === id ? 'check' : hasHook ? 'make' : null;
  return {...newest, is, then};
}

/**
 * The daily check's start (the cron's, DAILY_CHECK_UTC) at or before `at`.
 * @param {number} at ms since the epoch
 */
function dailyStart(at) {
  const start = new Date(at);
  start.setUTCHours(DAILY_CHECK_UTC.hour, DAILY_CHECK_UTC.minute, 0, 0);
  if (start.getTime() > at) start.setUTCDate(start.getUTCDate() - 1);
  return start;
}

/**
 * The daily check that didn't begin: its start, RUN_MS past (the cron may
 * begin it late), when no check began since RUN_MS before it (one begun
 * then may have held the lock at its start: check.js). A check that runs
 * began less than RUN_MS ago; with no state (a fresh bucket, or one that
 * can't be read, an item of its own), none is said.
 * @param {import('../check.js').State | null} state
 * @param {Date} now
 * @returns {string | null} ISO
 */
function missedDaily(state, now) {
  const start = dailyStart(now.getTime() - RUN_MS);
  return state && Date.parse(state.checkedAt) < start.getTime() - RUN_MS ? start.toISOString() : null;
}

/**
 * @param {StatusRead} read
 * @returns {Glance}
 */
export function glance(read) {
  const {now, state, on, switchThere, deploy, unreadable} = read;
  const checking = state !== null && checkRuns(state, now);
  // A check that says it runs does, or was stopped (check.js); any other
  // outcome is how the last one ended.
  const ended = /** @type {CheckIs} */ (state?.outcome ?? (unreadable.state ? 'unreadable' : 'none'));
  /** @type {MakingIs | null} */
  const making = state?.making ? {is: now.getTime() < makeRunsUntil(state.making) ? 'runs' : 'stopped', ...state.making} : null;
  // How it ended, once Workers Builds said so (events.js).
  const asked = deploy?.outcome?.status ?? deploy?.status ?? (unreadable.deploy ? 'unreadable' : 'none');
  // Where it failed, was canceled or didn't start: production built since,
  // by a build begun after the ask (events.js).
  const later = deploy?.later && among(BUILD_NEEDS, asked) ? deploy.later : null;
  /** @type {Parts} */
  const parts = {
    autoLive: on ? {is: on.on ? 'on' : 'paused', at: on.at, why: on.why} : {is: switchThere ? 'unreadable' : 'never'},
    check: checking ? 'running' : ran(state) ? 'stopped' : ended,
    due: missedDaily(state, now),
    build: later ? 'succeeded' : asked,
    later,
    making,
    held: heldOf(read, checking, making),
  };
  const attention = NEEDS.filter(([, needs]) => needs(read, parts)).map(([key]) => key);
  const working = parts.check === 'running' || making?.is === 'runs';
  return {...parts, attention, mood: attention.length ? 'attention' : working ? 'working' : 'nominal'};
}

/**
 * When the next daily check begins, after `now` (ISO).
 * @param {Date} now
 */
export function nextCheck(now) {
  const next = dailyStart(now.getTime());
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}
