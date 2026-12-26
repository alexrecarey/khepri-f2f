// A "Make live" that was stopped (make.js): the report the next check
// writes on it (check.js), once openRelease has finished its flip if it got
// as far as live.json. A make the runtime stops (out of memory or CPU time,
// or past its time) leaves the check's state naming it (`making`) and no
// chance to report; one R2 stopped in its flip mailed at once, and is
// reported here too, with what became of it. The report has the make's id
// (when it began), as one the make wrote would. Not in check.js, which runs
// it, so that it never imports check.js back.
import {snapshotId} from '../src/pipeline/snapshot.js';
import {lastDeploy} from './deploy.js';
import {reportKey} from './r2.js';
import {SWITCH, buildSince, flipSince, rollsBack, switchOf} from './release.js';
import {flippedWhy, handRecipe, liveAllTheSame, stoppedWhy, utcTime} from './report.js';

/**
 * The report on the stopped make `making`, or null when the make wrote its
 * own (with its id either way):
 * - made live if the log says the owner made its snapshot live since it
 *   began (openRelease logs a flip that got as far as live.json), with the
 *   last build of it asked for since, started or not;
 * - else not, saying what live.json names now: its snapshot all the same
 *   when a publish by hand (or a flip) since made it live.
 * Either way, whether it turned auto-live off: the switch written off since
 * it began (makeLive pauses before the flip, so even one stopped before
 * live.json leaves it paused).
 * @param {import('./check.js').Bucket} bucket
 * @param {import('./check.js').Making} making
 * @param {import('./release.js').Entry[]} log as openRelease left it: its last entry names what live.json does
 * @param {string} at when the check that reports it began
 * @returns {Promise<{id: string, report: import('./check.js').Report | null}>}
 */
export async function stoppedMake(bucket, {snapshot, at: began}, log, at) {
  const id = snapshotId(began);
  if (await bucket.get(reportKey(id)) !== null) return {id, report: null};
  const entry = flipSince(log, 'owner', snapshot, began);
  const deploy = entry ? await lastDeploy(bucket) : null;
  const switched = switchOf(await bucket.get(SWITCH));
  const paused = switched !== null && !switched.on && switched.at >= began ? switched : null;
  const stopped = `"Make live" of ${snapshot}, begun at ${utcTime(began)}, was stopped before it finished: ${stoppedWhy(at)}`;
  /** @type {import('./check.js').Report} */
  const report = {id, checkedAt: began, outcome: 'make', snapshot, baseline: null, changedFiles: [], live: entry?.from ?? null, version: null, check: null,
    changes: null, summary: null, error: null};
  if (entry) {
    // The make writes pending only once the checks pass (release.js makeLive).
    return {id, report: {...report, error: `${stopped} ${flippedWhy('yours')}`,
    release: {made: true, from: entry.from, deploy: buildSince(deploy, snapshot, entry.at),
      ...(paused && rollsBack(snapshot, entry.from) ? {paused: true} : {})}}};
  }
  const live = liveAllTheSame(snapshot, log) ?? `It had not got as far as live.json, so ${snapshot} is not live. It builds as much as a release's ` +
    `check: if it stops again, make it live by hand: ${handRecipe(snapshot)}.`;
  const switchedOff = paused ? ` Auto-live was turned off at ${utcTime(paused.at)} (${paused.why}), and stays off: "Resume" on the status page turns it on again.` : '';
  return {id, report: {...report, error: `${stopped} ${live}${switchedOff}`}};
}
