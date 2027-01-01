// The status page's sentences (statusPage.js): each part of what it read,
// worded, as plain text the views escape.
import {LIVE} from '../../src/pipeline/snapshot.js';
import {RUN_MS, checkRuns} from '../check.js';
import {SWITCH, landed, rollsBack} from '../release.js';
import {utcTime} from '../report.js';

// The Worker with no deploy hook: a part of auto-live's line, and a thing to see to.
export const NO_HOOK = 'The Worker has no deploy hook (the secret DEPLOY_HOOK), so every release is held until it has one.';

/** `s` with its first letter a capital: a line that followed a time, standing alone. @param {string} s */
export const sentence = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// live.json not there: the first screen's words, and the Live panel's.
export const NO_LIVE = `R2 has no ${LIVE}`;
/** A key that is there but can't be read (live.json, or a record the updater keeps), as each part says it. @param {string} key */
export const unreadable = (key) => `${key} can't be read`;

/**
 * What live.json names, worded; a broken one says what is wrong.
 * @param {import('./glance.js').LiveRead} live
 */
export const liveLine = (live) => (live.kind === 'none' ? `Nothing: ${NO_LIVE}.`
  : live.kind === 'live' ? `Snapshot ${live.id}, downloaded ${live.fetchedAt}.` : `${unreadable(LIVE)}: ${live.why}`);

/**
 * The emails the state keeps to send again: when they go, and why the last
 * try failed, if it did.
 * @param {import('../check.js').State} state
 */
export const resendLine = ({unsent, mailError}) => `The next check sends ${unsent.length === 1 ? 'it' : 'them'} again, oldest first` +
  `${mailError ? ` (last failure: ${mailError})` : ''}.`;

/**
 * The last check's outcome, worded: a "Make live" that runs since is no
 * check (makingLine says it).
 * @param {import('../check.js').State} state
 * @param {Date} now
 */
export function outcomeLine(state, now) {
  const runs = checkRuns(state, now);
  switch (state.outcome) {
    case 'unchanged': return `nothing new since snapshot ${state.baseline}.`;
    case 'changed': return 'new files: a new snapshot and a report.';
    case 'failed': return state.snapshot ? `it failed while it finished what the check ${state.snapshot} left (its snapshot, or a report that it left none whole): ` +
      'see the report. The next check finishes it.'
      : 'it failed: see the report.';
    case 'checking': return runs ? (state.recheck?.at === state.checkedAt && state.recheck.passed === null
      ? `nothing new; checking snapshot ${state.recheck.snapshot} again with the updater's new code: it is still running.` : 'asking the Army API: it is still running.')
      : `it was stopped (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU time) before it finished: the next check finishes what it left.`;
    case 'building': return runs ? `building and checking the new snapshot ${state.snapshot}.`
      : `it was stopped (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU time) while it built snapshot ${state.snapshot}: the next check reports it.`;
  }
}

/**
 * The last snapshot checked again once the updater's code changed
 * (recheck.js), worded; none while its check still runs (outcomeLine says
 * it), or before the first.
 * @param {import('../check.js').State} state
 * @param {Date} now
 * @returns {string | null}
 */
export function recheckLine(state, now) {
  const {recheck} = state;
  if (!recheck || (recheck.at === state.checkedAt && checkRuns(state, now))) return null;
  const how = recheck.passed === null ? 'it was stopped before it finished: the check after it reports how far it got, and only a newer version checks it again'
    : recheck.passed ? 'its checks pass, so it was made live, or held as a release is (its report says which)'
      : 'its checks still fail, mailed only if its errors changed (its report says which are new and which are no longer reported); a newer ' +
        'version checks it again';
  return `Snapshot ${recheck.snapshot}, whose checks had failed, was checked again with the updater's version ${recheck.code} by the check of ` +
    `${utcTime(recheck.at)}: ${how}.`;
}

/**
 * How live.json came to name what it does: the log's last entry
 * (release.js LIVE_LOG), worded.
 * @param {import('../release.js').Entry} last
 */
export const lastEntryLine = (last) => (last.by === 'hand' ? `Snapshot ${last.to} was published by hand: the check of ${utcTime(last.at)} saw it.`
  : `Snapshot ${last.to} was made live ${last.by === 'owner' ? 'with "Make live"' : 'by the updater'} at ${utcTime(last.at)}${last.from ? `, after ${last.from}` : ''}.`);

/**
 * A flip under way, worded. Once live.json named it, the log's last entry
 * (lastEntryLine) says so, and only its report is to come (release.js
 * makeLive). One by "Make live" that was stopped is finished by the next
 * check, which reports the make, never decides again (openRelease).
 * @param {import('../release.js').Pending} pending
 * @param {import('../release.js').Entry[]} log
 */
export function pendingLine(pending, log) {
  const owner = pending.by === 'owner';
  if (landed(log, pending)) {
    return owner ? 'Its "Make live" is still to report it. If it was stopped, the next check reports it, and asks for its build unless one was.'
      : 'Its report is not written yet. If no check runs now, the next writes it and asks for its build, unless one was; a publish by hand since stays, and holds it.';
  }
  return `Being made live${owner ? ' by "Make live"' : ''} since ${utcTime(pending.at)}: snapshot ${pending.to}${pending.from ? `, after ${pending.from}` : ''}. ` +
    (owner ? 'If it was stopped, the next check finishes it if live.json names it; else it is not made live.'
      : 'If no check runs now, the next finishes it if live.json names it; else it decides again, and holds it if a rule does.');
}

/**
 * A "Make live" that runs, or was stopped and is still to report, worded
 * (check.js State `making`).
 * @param {import('./glance.js').MakingIs} making
 */
export const makingLine = ({is, snapshot, at}) => (is === 'runs'
  ? `"Make live" of ${snapshot} runs, since ${utcTime(at)}: it builds and checks it again, then makes it live, or says why not.`
  : `"Make live" of ${snapshot}, begun at ${utcTime(at)}, was stopped before it finished (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU ` +
    'time): the next check reports it, made live or not, and "Make live" is refused until then.');

/**
 * What "Make live" of `snapshot` does against `live`, what live.json names
 * (null: none it can read), in a few words: a rollback pauses auto-live
 * (release.js rollsBack).
 * @param {string} snapshot
 * @param {string | null} live
 */
export const makeDoes = (snapshot, live) => (!rollsBack(snapshot, live) ? 'goes forward'
  : live === null ? 'pauses auto-live: no live snapshot it can read' : 'rolls back, and pauses auto-live');

/**
 * Auto-live, on or off, worded.
 * @param {import('./glance.js').AutoLive} autoLive
 */
export function switchLine(autoLive) {
  switch (autoLive.is) {
    case 'unreadable': return `Off: ${SWITCH} can't be read. "Resume" writes it again, on.`;
    case 'never': return `Off: it has never been turned on (R2 has no ${SWITCH}). "Resume" turns it on.`;
    case 'on': return `On since ${utcTime(autoLive.at)} (${autoLive.why}): a release that passes every check is made live in R2, and production is built from it.`;
    case 'paused': return `Paused since ${utcTime(autoLive.at)} (${autoLive.why}): a release is reported, not made live, until "Resume".`;
  }
}
