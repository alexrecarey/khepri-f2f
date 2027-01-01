// What the status page reads from R2 (statusPage.js), once a page: it
// writes nothing, and asks nothing but R2.
import * as v from 'valibot';
import {liveSnapshot, snapshotId, wholeSnapshots} from '../../src/pipeline/snapshot.js';
import {STATE, StateSchema} from '../check.js';
import {DEPLOY, DeploySchema} from '../deploy.js';
import {VerdictSchema, message, reader, reportKey, stored} from '../r2.js';
import {HELD} from '../report.js';
import {SWITCH, liveLog, readLive, switchOf} from '../release.js';
import {checksSaid} from './glance.js';

/** @typedef {import('../check.js').Bucket} Bucket */

// What a report says became of its snapshot (check.js Report `release`):
// only why it was held is read.
const HeldSchema = v.object({release: v.optional(v.nullable(v.object({made: v.boolean(),
  held: v.optional(v.picklist(/** @type {import('../release.js').Hold[]} */ (Object.keys(HELD))))})))});

/**
 * `bucket` for one page view: R2's folders are listed once, for the
 * newest snapshot (newestRead) and the snapshot list (snapshots.js) both.
 * @param {Bucket} bucket
 * @returns {Bucket}
 */
export function pageView(bucket) {
  /** @type {Map<string, Promise<string[]>>} */
  const listed = new Map();
  return {...bucket, folders: (prefix) => {
    const names = listed.get(prefix) ?? bucket.folders(prefix);
    listed.set(prefix, names);
    return names;
  }};
}

/**
 * What live.json names; a broken one says what is wrong, and which
 * snapshot it names, if it names one (release.js readLive, as "Make live"
 * reads it).
 * @param {Bucket} bucket
 * @returns {Promise<import('./glance.js').LiveRead>}
 */
async function liveRead(bucket) {
  const {live: named, unreadable} = await readLive(bucket);
  if (named === null && !unreadable) return {kind: 'none'};
  try {
    const {id, manifest} = await liveSnapshot(reader(bucket));
    return {kind: 'live', id, fetchedAt: manifest.fetchedAt};
  } catch (e) {
    return {kind: 'broken', why: message(e), named};
  }
}

/**
 * A snapshot's report (reports/<id>.json), and what its checks said.
 * @param {Bucket} bucket
 * @param {string} id
 * @param {import('../check.js').Recheck} [recheck] the last snapshot checked again (the state's)
 */
export async function snapshotChecks(bucket, id, recheck) {
  const report = stored(VerdictSchema, await bucket.get(reportKey(id)));
  return {report, said: checksSaid(report, recheck, id)};
}

/**
 * The newest whole snapshot, what its checks said, and the report with the
 * last of it (a re-check's has the id of the check that made it), with why
 * that one held it; one whose manifest can't be read is passed over (the
 * list says why).
 * @param {Bucket} bucket
 * @param {import('../check.js').Recheck} [recheck]
 * @returns {Promise<import('./glance.js').Newest | null>}
 */
async function newestRead(bucket, recheck) {
  for await (const {id} of wholeSnapshots(bucket, {onBroken: () => {}})) {
    const text = await bucket.get(reportKey(id));
    const own = stored(VerdictSchema, text);
    // Checked again: the re-check's report (the check's id), once R2 has
    // it (a stopped one's is the next check's to write); else its own.
    const again = recheck?.snapshot === id ? snapshotId(recheck.at) : null;
    const againText = again && await bucket.get(reportKey(again));
    const [report, last] = again ? [againText ? again : null, againText] : [own ? id : null, text];
    const release = last ? stored(HeldSchema, last)?.release : null;
    return {id, version: own?.version ?? null, said: checksSaid(own, recheck, id), report, hold: release && !release.made ? release.held ?? null : null};
  }
  return null;
}

/**
 * Everything the status page shows, read. The state and the last build
 * asked for are read as lastState and lastDeploy read them, from their
 * text, so the page can tell one that isn't there (a fresh bucket) from
 * one that can't be read.
 * @param {Bucket} bucket
 * @param {Date} now
 * @param {boolean} hasHook
 * @returns {Promise<import('./glance.js').StatusRead>}
 */
export async function statusRead(bucket, now, hasHook) {
  const stateText = await bucket.get(STATE);
  const state = stored(StateSchema, stateText);
  const recheck = state?.recheck;
  // Its report has the check's id, linked once R2 has it: a stopped one's
  // is written by the next check.
  const recheckId = recheck ? snapshotId(recheck.at) : null;
  const [switchText, deployText, live, log, newest, recheckReport] = await Promise.all([
    bucket.get(SWITCH), bucket.get(DEPLOY), liveRead(bucket),
    liveLog(bucket).catch((/** @type {unknown} */ e) => ({error: message(e)})),
    newestRead(bucket, recheck),
    recheckId !== null && bucket.get(reportKey(recheckId)).then((text) => text !== null),
  ]);
  const deploy = stored(DeploySchema, deployText);
  return {now, state, on: switchOf(switchText), switchThere: switchText !== null, deploy, live, log, newest,
    recheckReport: recheckReport ? recheckId : null, hasHook,
    unreadable: {state: stateText !== null && state === null, deploy: deployText !== null && deploy === null}};
}
