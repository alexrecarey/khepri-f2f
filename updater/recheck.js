// A snapshot whose checks failed, checked again once the updater's code
// changed (Alex, 2026-12-23: D8 b). A release can fail because the code
// didn't handle something new in it; once that is fixed and the updater
// redeployed, the next check that finds nothing new (check.js) builds and
// checks the newest snapshot again, as a release's check does, and makes it
// live, or holds it, by the same rules (release.js makeLive). No step by
// hand.
//
// The code is the Worker's version (its CF_VERSION_METADATA binding's id):
// every deploy, and every secret put, is a new one, so a version that is
// new but runs the same code checks it once more, to the same verdict and
// errors, and mails nothing (Alex, 2026-12-27). Each report
// a build makes says the version that built it (Report `code`).
//
// rechecks says when; the snapshot is checked again only when all hold:
//   - it is the newest whole snapshot (what Corvus Belli serves: the check
//     found nothing new), and its own report says its checks ran and
//     failed. One with no report (published by hand) or whose check was
//     stopped while it built ("checks did not finish") was never built
//     here, and is left (D8 b: "skip snapshots never built"; read as both,
//     Alex, 2026-12-27);
//   - it was never made live, and is newer than every snapshot that was
//     (release.js newerThanLive, liveDecision's own rule, asked first so
//     that nothing is built): a snapshot rolled back from is never made
//     live again by itself;
//   - this version has not tried it yet: the state (check.js State
//     `recheck`) says the last snapshot tried, with which version, written
//     before its build, so one the runtime stops (out of memory) is not
//     built again daily with that version; a newer version tries again.
//     One whose re-check passed was made live, or held as a release that
//     passes is (paused, no hook): it is not checked again, and "Make live"
//     releases it (Alex, 2026-12-27);
//   - the check began less than RECHECK_BY_MS ago (check.js), so a slow
//     API leaves the build its time; else the next check with nothing new
//     tries it (Alex, 2026-12-27).
// Its report (outcome `recheck`) has the check's id, never the snapshot's,
// whose report still says how it was found. It is mailed (recheckMailed)
// when its checks pass now (D8 b), or still fail with other errors than
// the reader last heard of, some new or some no longer reported, so that
// a fix that only half works is news; checks that fail with the same
// errors are reported, on the status page, with no email (Alex,
// 2026-12-27, amending D8 b). The errors last heard of are the last
// re-check's of the snapshot that set its own against them, else (the
// first re-check, after one that was stopped, or one from before this)
// its own report's (lastHeard): only the newest, so errors that come back
// after a fix are mailed again (Alex, 2026-12-27). A build that throws, or
// a check that does, is a verdict all the same: a failed check whose error
// says so (check.js buildChecked, data/invariants.js armyInvariants),
// mailed by the same rule, once that error is new; the same one again,
// from a newer version, is not (Alex, 2026-12-27).
//
// A re-check stopped anywhere, by the runtime or by R2, is never built
// again to finish it, as a release's check is: the next check reports it
// (stoppedRecheck), mailed, and finishes its flip first if it got as far as
// live.json (release.js openRelease); only a newer version tries it again
// (Alex, 2026-12-27). Not in check.js, which
// runs it, so that it never imports check.js back.
import * as v from 'valibot';
import {problemLines} from '../src/pipeline/report.js';
import {snapshotId} from '../src/pipeline/snapshot.js';
import {lastDeploy} from './deploy.js';
import {reportKey, stored} from './r2.js';
import {buildSince, flipSince, newerThanLive} from './release.js';
import {flippedWhy, hasNewOrGone, liveAllTheSame, stoppedWhy, utcTime} from './report.js';

/** @typedef {import('./check.js').Recheck} Recheck */
/** @typedef {import('./check.js').Report} Report */
/** @typedef {import('./r2.js').Verdict} Verdict */
/** @typedef {Verdict & {check: NonNullable<Verdict['check']>}} Checked a report whose checks ran */
/** @typedef {{report: string, errors: string[]}} Heard a report's id, and the errors of its checks */

/**
 * Whether the newest whole snapshot `snapshot` is checked again (the rules
 * above, the time aside; with no version known, check.js asks nothing).
 * @param {string} snapshot
 * @param {import('./r2.js').Verdict | null} report its own (reports/<snapshot>.json), or null when R2 has none it can read
 * @param {Recheck | undefined} last the last snapshot checked again (the state's)
 * @param {string} code this updater's version
 * @param {import('./release.js').Entry[]} log what was made live (release.js LIVE_LOG), a publish by hand included
 * @returns {report is Checked}
 */
export function rechecks(snapshot, report, last, code, log) {
  if (!report?.check || !newerThanLive(log, snapshot)) return false;
  if (last?.snapshot === snapshot) return last.code !== code && last.passed !== true;
  return !report.check.passed && report.code !== code;
}

// A re-check's report whose errors were set against those last heard of
// (errorsSince): mailed, or the same as those. Only its errors are kept.
const ComparedSchema = v.object({check: v.object({errors: v.array(v.string())}), errorsSince: v.object({})});

/**
 * The errors the reader last heard of on `snapshot`, which is checked
 * again: the state's last re-check's (`last`), when it was of this snapshot
 * and its report set them against those heard before (errorsSince: it was
 * mailed, or had the same); else those of the snapshot's own report
 * (`own`), whose email gave them first. So a re-check that was stopped
 * (its report has no checks), one from before errorsSince (never mailed
 * with its checks failing) or one whose report R2 no longer has falls back
 * on it. R2 failing to answer rejects: the check fails before it tries the
 * snapshot (check.js).
 * @param {Pick<import('./check.js').Bucket, 'get'>} bucket
 * @param {string} snapshot
 * @param {Checked} own reports/<snapshot>.json
 * @param {Recheck | undefined} last the state's
 * @returns {Promise<Heard>}
 */
export async function lastHeard(bucket, snapshot, own, last) {
  const first = {report: snapshot, errors: own.check.errors};
  if (last?.snapshot !== snapshot) return first;
  const id = snapshotId(last.at);
  const compared = stored(ComparedSchema, await bucket.get(reportKey(id)));
  return compared ? {report: id, errors: compared.check.errors} : first;
}

// Errors are compared as the reports keep them, every line the build gave,
// none cut, by their problems alone (problemLines: not the headings, whose
// counts change with a problem twice, nor what to do). The checks'
// problems name only the data (its ids too) and the check, never a time,
// a run's id or a timing, so two builds of a snapshot with the same code
// give the same; a set of them, so that their order and repeats don't
// count. The text of an error the build stopped with is the error's: one
// from R2 may name its own request, and is then new each time.
/**
 * The problems of `now` that `heard` hasn't, and those of `heard` that
 * `now` hasn't, each once, in their report's order.
 * @param {string[]} heard a report's errors
 * @param {string[]} now
 */
export function errorChanges(heard, now) {
  const before = new Set(problemLines(heard));
  const after = new Set(problemLines(now));
  return {added: [...after].filter((line) => !before.has(line)), gone: [...before].filter((line) => !after.has(line))};
}

/**
 * A re-check's report with its errors against those last heard of
 * (`heard`), when its checks still fail; as it is otherwise.
 * @param {Report} report
 * @param {Heard} heard
 * @returns {Report}
 */
export const withErrorsSince = (report, heard) => (report.check?.passed === false
  ? {...report, errorsSince: {report: heard.report, ...errorChanges(heard.errors, report.check.errors)}} : report);

/**
 * Whether a re-check's report is mailed as the check writes it (check.js):
 * its checks pass now, or they still fail with other errors than the ones
 * last heard of. A stopped re-check's is always mailed, by the next check.
 * @param {Report} report
 */
export const recheckMailed = ({check, errorsSince}) => check?.passed === true || hasNewOrGone(errorsSince);

/**
 * The report on a re-check that was stopped (`recheck`, which the stopped
 * check's state names), written by the next check, the one of `at`, as the
 * re-check's (the id and time of the check that began it): made live if the
 * log says auto-live made its snapshot live since it began (openRelease
 * logs a flip that got as far as live.json), with the last build of it
 * asked for since; else not, saying what live.json names now: its snapshot
 * all the same when "Make live" or a publish by hand since made it live.
 * @param {import('./check.js').Bucket} bucket
 * @param {Recheck} recheck
 * @param {import('./release.js').Entry[]} log as openRelease left it
 * @param {string} at when the check that reports it began
 * @returns {Promise<import('./check.js').Report>}
 */
export async function stoppedRecheck(bucket, {snapshot, code, at: began}, log, at) {
  const entry = flipSince(log, 'auto', snapshot, began);
  const deploy = entry ? await lastDeploy(bucket) : null;
  const stopped = `The check of ${utcTime(began)} found nothing new, and began checking snapshot ${snapshot} again with the updater's new code (version ` +
    `${code}), then was stopped before it reported: ${stoppedWhy(at)}`;
  /** @type {import('./check.js').Report} */
  const report = {id: snapshotId(began), checkedAt: began, outcome: 'recheck', snapshot, baseline: snapshot, changedFiles: [], live: entry?.from ?? null, version: null,
    check: null, changes: null, summary: null, code, error: null};
  if (entry) {
    // A flip is written only once the checks pass (release.js makeLive).
    return {...report, error: `${stopped} ${flippedWhy('auto-live\'s')}`, release: {made: true, from: entry.from, deploy: buildSince(deploy, snapshot, entry.at)}};
  }
  // Not live: this version doesn't check it again (the state says it
  // tried), a newer one does while no snapshot as new was made live.
  const live = liveAllTheSame(snapshot, log) ?? `It had not got as far as live.json, so ${snapshot} is not live` +
    `${newerThanLive(log, snapshot) ? ', and this version does not check it again: a newer one does, at the first check that finds nothing new' : ''}. ` +
    '"Make live" on the status page builds and checks it again now.';
  return {...report, error: `${stopped} ${live}`};
}
