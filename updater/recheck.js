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
// new but runs the same code checks it once more, to the same verdict, and
// mails nothing (Alex, 2026-12-27). Each report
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
// whose report still says how it was found. It is mailed only when the
// verdict changed (D8 b): checks that pass now; checks that still fail are
// reported, on the status page, with no email (Alex, 2026-12-27).
//
// A re-check stopped anywhere, by the runtime or by R2, is never built
// again to finish it, as a release's check is: the next check reports it
// (stoppedRecheck), mailed, and finishes its flip first if it got as far as
// live.json (release.js openRelease); only a newer version tries it again
// (Alex, 2026-12-27). Not in check.js, which
// runs it, so that it never imports check.js back.
import {snapshotId} from '../src/pipeline/snapshot.js';
import {lastDeploy} from './deploy.js';
import {buildSince, flipSince, newerThanLive} from './release.js';
import {flippedWhy, liveAllTheSame, stoppedWhy, utcTime} from './report.js';

/** @typedef {import('./check.js').Recheck} Recheck */

/**
 * Whether the newest whole snapshot `snapshot` is checked again (the rules
 * above, the time aside; with no version known, check.js asks nothing).
 * @param {string} snapshot
 * @param {import('./r2.js').Verdict | null} report its own (reports/<snapshot>.json), or null when R2 has none it can read
 * @param {Recheck | undefined} last the last snapshot checked again (the state's)
 * @param {string} code this updater's version
 * @param {import('./release.js').Entry[]} log what was made live (release.js LIVE_LOG), a publish by hand included
 */
export function rechecks(snapshot, report, last, code, log) {
  if (!report?.check || !newerThanLive(log, snapshot)) return false;
  if (last?.snapshot === snapshot) return last.code !== code && last.passed !== true;
  return !report.check.passed && report.code !== code;
}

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
