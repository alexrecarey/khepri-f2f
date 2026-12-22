// One check of the Army data, as the updater Worker runs it once a day and
// when asked (index.js). Report-only: it never writes live.json, so what
// production builds never changes here.
//
//   1. The newest snapshot in R2 (khepri-army) is the baseline: what the Army
//      API looked like when last downloaded, by fetch-army or by this Worker.
//   2. downloadSnapshot (src/pipeline/armyApi.js, fetch-army's download)
//      asks the API for each file with the ETag of the baseline's copy.
//      Nothing new: nothing is written but the state (STATE).
//   3. Something new: the download is a new snapshot raw/<id>/ (whole once
//      its manifest is written), and the state says it is being built
//      (building). It is built and checked by buildSnapshot, as a
//      production build would, and diffed against the snapshot live.json
//      names (src/pipeline/changelog.js); the report goes to
//      reports/<id>.json and by email.
//   4. A failure before the snapshot is whole (the API answers an error, a
//      file isn't an army) writes no snapshot; it is reported the same way.
//
// A check that fails the checks keeps its snapshot: it is still what the
// API serves, so the next check compares with it and doesn't report the same
// release again. So does a check stopped while it builds (a Worker out of
// memory or CPU time ends where it is): the state still says building, and
// the next check reports that snapshot instead of asking the API.
//
// Memory: a Worker has 128 MB. The build holds the most (both languages'
// files and the army), so it runs alone and only the army leaves it; the
// live snapshot's army is built after (English only, unchecked) for the diff.
import * as v from 'valibot';
import {parseOr} from '../src/lib/parse.js';
import {downloadSnapshot} from '../src/pipeline/armyApi.js';
import {compactArmy} from '../src/pipeline/buildArmy.js';
import {armyChangelog, versionRange} from '../src/pipeline/changelog.js';
import {builtReport} from '../src/pipeline/report.js';
import {LIVE, buildSnapshot, liveSnapshot, openSnapshot, sameFile, snapshotId, snapshotKey, snapshotLanguage} from '../src/pipeline/snapshot.js';
import {changeSummary, reportMail, utcTime} from './report.js';

// The last check, for the status page and the next check.
export const STATE = 'updater/state.json';
/** @param {string} id a check's id (snapshotId of when it ran) */
export const reportKey = (id) => `reports/${id}.json`;

export const StateSchema = v.object({
  checkedAt: v.pipe(v.string(), v.isoTimestamp()),
  // unchanged: nothing new; changed: a new snapshot; failed: none could be
  // made; building: a new snapshot, snapshotId(checkedAt), being built and
  // checked. A check stopped there (out of memory or CPU time) leaves it so,
  // and the next check reports that snapshot.
  outcome: v.picklist(['unchanged', 'changed', 'failed', 'building']),
  // The snapshot the API was compared with.
  baseline: v.nullable(v.string()),
  // The newest report (this check's or an earlier one's) and its subject.
  report: v.nullable(v.string()),
  subject: v.nullable(v.string()),
  // Why that report's email wasn't sent.
  mailError: v.nullable(v.string()),
});
/** @typedef {v.InferOutput<typeof StateSchema>} State */

/**
 * The R2 bucket khepri-army, as the updater reads and writes it.
 * @typedef {object} Bucket
 * @property {(key: string) => Promise<string | null>} get a key's text, or null when it isn't there
 * @property {(key: string, text: string) => Promise<void>} put
 * @property {(prefix: string) => Promise<string[]>} folders the names of the folders under `prefix`
 */

/**
 * The R2 binding as a Bucket.
 * @param {ArmyR2Bucket} r2
 * @returns {Bucket}
 */
export const armyBucket = (r2) => ({
  get: async (key) => {
    const object = await r2.get(key);
    return object ? object.text() : null;
  },
  put: async (key, text) => {
    await r2.put(key, text, {httpMetadata: {contentType: 'application/json'}});
  },
  folders: async (prefix) => {
    /** @type {string[]} */
    const names = [];
    /** @type {string | undefined} */
    let cursor;
    do {
      const page = await r2.list({prefix, delimiter: '/', cursor});
      names.push(...page.delimitedPrefixes.map((p) => p.slice(prefix.length, -1)));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return names;
  },
});

/**
 * What the Worker hands a check.
 * @typedef {object} IO
 * @property {Bucket} bucket
 * @property {typeof fetch} fetch the Army API's
 * @property {() => Date} now
 * @property {(mail: {subject: string, text: string}) => Promise<void>} send emails the owner (REPORT_TO)
 * @property {typeof buildSnapshot} [build] for the tests
 */

/**
 * @typedef {object} Report reports/<id>.json
 * @property {string} id the check's: when it ran, as a snapshot id
 * @property {string} checkedAt
 * @property {'changed' | 'failed'} outcome a new snapshot, or a check that couldn't make one
 * @property {string | null} snapshot the new snapshot (raw/<id>/)
 * @property {string | null} baseline the snapshot the API was compared with
 * @property {string[]} changedFiles the API paths whose file isn't the baseline's
 * @property {string | null} live the snapshot production builds (live.json): the changes are since it
 * @property {string | null} version Corvus Belli's, of the new snapshot (versionRange)
 * @property {{passed: boolean, errors: string[], warnings: string[]} | null} check the build's (builtReport)
 * @property {import('../src/pipeline/changelog.js').Changelog | null} changes since the live snapshot
 * @property {ReturnType<typeof changeSummary> | null} summary the changes counted, with names
 * @property {string | null} error what stopped the check or one of its steps
 */

const message = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));

/**
 * The bucket as a snapshot.js Get: rejects for a key it doesn't hold.
 * @param {Bucket} bucket
 * @returns {import('../src/pipeline/snapshot.js').Get}
 */
export const reader = (bucket) => async (key) => {
  const text = await bucket.get(key);
  if (text === null) throw new Error(`${key} is not in R2 khepri-army`);
  return text;
};

/**
 * The newest snapshot the bucket holds whole (ids sort by time), or null.
 * One without a manifest is a download that stopped: skipped.
 * @param {Bucket} bucket
 */
export async function newestSnapshot(bucket) {
  for (const id of (await bucket.folders('raw/')).sort().reverse()) {
    const text = await bucket.get(snapshotKey(id, 'manifest'));
    if (text !== null) return openSnapshot(async () => text, id);
  }
  return null;
}

/**
 * The last check's state, or null when there is none it can read.
 * @param {Bucket} bucket
 * @returns {Promise<State | null>}
 */
export async function lastState(bucket) {
  const text = await bucket.get(STATE);
  if (text === null) return null;
  try {
    return parseOr(StateSchema, JSON.parse(text), null);
  } catch {
    return null;
  }
}

/**
 * The new snapshot built and checked as a production build would. Only the
 * army and what the checks said leave: the built files and the raw files
 * are let go before the live snapshot is read.
 * @param {import('../src/pipeline/snapshot.js').Get} read
 * @param {import('../src/pipeline/snapshot.js').Snapshot} snapshot
 * @param {typeof buildSnapshot} build
 */
async function buildChecked(read, snapshot, build) {
  try {
    const built = await build(read, snapshot);
    const {errors, warnings} = builtReport(built);
    return {army: built.army, check: {passed: built.files !== null, errors, warnings}};
  } catch (e) {
    return {army: null, check: {passed: false, errors: [`The build stopped: ${message(e)}`], warnings: []}};
  }
}

/**
 * What changed since the snapshot live.json names: its English files
 * compacted with this code, so only the data's changes show.
 * @param {Bucket} bucket
 * @param {import('../src/types.js').Army} army
 */
async function sinceLive(bucket, army) {
  if (await bucket.get(LIVE) === null) return {live: null, changes: null};
  const read = reader(bucket);
  const live = await liveSnapshot(read);
  const before = compactArmy(await snapshotLanguage(read, live, 'en'), {generatedAt: live.manifest.fetchedAt}).army;
  return {live: live.id, changes: armyChangelog(before, army)};
}

/**
 * The report on a new snapshot.
 * @param {IO} io
 * @param {{id: string, checkedAt: string, baseline: string | null, changedFiles: string[]}} found
 * @param {import('../src/pipeline/snapshot.js').Snapshot} snapshot
 * @returns {Promise<Report>}
 */
async function snapshotReport({bucket, build = buildSnapshot}, found, snapshot) {
  const {army, check} = await buildChecked(reader(bucket), snapshot, build);
  /** @type {Report} */
  const report = {...found, outcome: 'changed', snapshot: snapshot.id, live: null, version: null, check, changes: null, summary: null, error: null};
  if (!army) return report;
  try {
    const {live, changes} = await sinceLive(bucket, army);
    return {...report, live, version: versionRange(army), changes, summary: changes && changeSummary(changes)};
  } catch (e) {
    return {...report, version: versionRange(army), error: `The changes since the live snapshot could not be worked out: ${message(e)}`};
  }
}

/**
 * The report on the snapshot a check made and never finished building: a
 * Worker over its memory or CPU time is stopped where it is, with no chance
 * to report. It isn't built again (it would stop the same way, and never be
 * reported); its files are compared with the baseline's by their manifests.
 * @param {Bucket} bucket
 * @param {State} last the stopped check's state (outcome building)
 * @param {{id: string, checkedAt: string}} found
 * @returns {Promise<Report>}
 */
async function stoppedReport(bucket, last, found) {
  const read = reader(bucket);
  // A check's snapshot is named after its time (downloadSnapshot).
  const made = snapshotId(last.checkedAt);
  const files = async (/** @type {string | null} */ id) => (id === null ? {} : (await openSnapshot(read, id)).manifest.files);
  const [after, before] = await Promise.all([files(made), files(last.baseline)]);
  const changedFiles = Object.keys(after).filter((p) => !sameFile(after[p], before[p]));
  return {...found, outcome: 'changed', snapshot: made, baseline: last.baseline, changedFiles, live: null, version: null, check: null, changes: null, summary: null,
    error: `The check of ${utcTime(last.checkedAt)} downloaded this snapshot, then was stopped while it built and checked it: a Worker that runs out of ` +
      'memory (128 MB) or of CPU time (updater/wrangler.jsonc) stops with no chance to report. It is not built again here: yarn fetch-army ' +
      'downloads the same files and checks them locally.'};
}

/**
 * One check. Returns the state it wrote.
 * @param {IO} io
 * @returns {Promise<State>}
 */
export async function check(io) {
  const {bucket, fetch: fetchFn, now, send} = io;
  const checkedAt = now().toISOString();
  const id = snapshotId(checkedAt);
  const last = await lastState(bucket);
  // What the state keeps of the last report while there is no new one.
  const kept = {report: last?.report ?? null, subject: last?.subject ?? null, mailError: last?.mailError ?? null};
  /** @type {string | null} */
  let baseline = null;
  /** @type {Report | null} */
  let report = null;
  try {
    if (last?.outcome === 'building') {
      // The last check was stopped: its report is this check, and the API
      // is asked at the next.
      baseline = last.baseline;
      report = await stoppedReport(bucket, last, {id, checkedAt});
    } else {
      const base = await newestSnapshot(bucket);
      baseline = base?.id ?? null;
      const read = reader(bucket);
      const {snapshot, changed} = await downloadSnapshot({fetch: fetchFn, get: read, put: bucket.put}, checkedAt, base && {snapshot: base, get: read});
      if (snapshot) {
        /** @type {State} */
        const building = {checkedAt, outcome: 'building', baseline, ...kept};
        await bucket.put(STATE, JSON.stringify(building));
        report = await snapshotReport(io, {id, checkedAt, baseline, changedFiles: changed}, snapshot);
      }
    }
  } catch (e) {
    report = {id, checkedAt, outcome: 'failed', snapshot: null, baseline, changedFiles: [], live: null, version: null, check: null, changes: null, summary: null, error: message(e)};
  }
  if (!report) {
    /** @type {State} */
    const state = {checkedAt, outcome: 'unchanged', baseline, ...kept};
    await bucket.put(STATE, JSON.stringify(state));
    return state;
  }
  await bucket.put(reportKey(id), JSON.stringify(report));
  const mail = reportMail(report);
  const mailError = await send(mail).then(() => null, message);
  /** @type {State} */
  const state = {checkedAt, outcome: report.outcome, baseline, report: id, subject: mail.subject, mailError};
  await bucket.put(STATE, JSON.stringify(state));
  return state;
}
