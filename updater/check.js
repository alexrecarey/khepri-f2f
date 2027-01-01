// One check of the Army data, as the updater Worker runs it once a day and
// when asked (index.js). A release that passes every check is made live
// (live.json) and production rebuilt, while auto-live is on (release.js).
//
//   1. The newest snapshot in R2 (khepri-army) is the baseline: what the Army
//      API looked like when last downloaded, by fetch-army or by this Worker.
//   2. The state says the check runs (checking), then downloadSnapshot
//      (src/pipeline/armyApi.js, fetch-army's download) compares each file
//      the API serves with the baseline's. Nothing new: nothing else is
//      written.
//   3. Something new: the download is a new snapshot raw/<id>/ (whole once
//      its manifest is written), and the state says it is being built
//      (building) until the build returns (checking again). It is built and
//      checked by buildSnapshot, as a production build would, and diffed
//      against the snapshot live.json names (src/pipeline/changelog.js).
//      Made live, or held (release.js makeLive); the report, which says
//      which, goes to reports/<id>.json and by email.
//   4. A failure before the snapshot is whole (the API answers an error, a
//      file isn't an army) leaves no whole snapshot; it is reported the same
//      way.
//
// A check that fails the checks keeps its snapshot: it is still what the
// API serves, so the next check compares with it and doesn't report the same
// release again. Once the updater's code has changed (a new version), the
// first check that finds nothing new checks it again (recheck.js): made
// live, or held, as a release is.
//
// An email that can't be sent is named by the state (unsent) until a check
// sends it: each check sends those again, oldest first, before it asks the
// API, however many newer reports came meanwhile, and its state says at once
// which went. A report R2 doesn't read is kept as an email not sent; one
// gone from R2 is dropped, and so is the oldest past UNSENT_MAX.
//
// A check can be stopped anywhere: a Worker out of memory or CPU time ends
// where it is, with no chance to report, and so does one past RUN_MS (a slow
// API). Its state still says it runs and, from when it asks the API, names
// the snapshot it was making, so the next check finishes what it left
// (leftBehind) before it asks the API: the email of the report it wrote, or
// the report on the snapshot it made, built and checked unless the build is
// where it stopped (it would stop the same way), or, with neither a whole
// snapshot nor a report (it was stopped while it asked the API, or R2
// refused its last write), a failed report that says so, sent with the
// emails not sent. A check that fails while it finishes one (R2 doesn't
// answer) reports its failure, and its state still names what it left, for
// the next to finish. A state that says a check runs and is younger than
// RUN_MS is a check still running: another writes and sends nothing. Two
// checks begun at once (the cron and "Check now") both read a state that
// lets them run: each writes its own only if the state is still the one it
// read (R2's onlyIf), so one runs and the other writes and sends nothing.
//
// "Make live" (make.js) takes the same lock: while it runs, the state is the
// last check's with `making`, and a check writes and sends nothing. One
// that was stopped leaves `making` there, and the next check reports it
// (stoppedMake.js), once openRelease has finished its flip if it got as
// far as live.json; the state names it until then.
//
// Memory: a Worker has 128 MB. The build holds the most (both languages'
// files and the army), so it runs alone and only the army leaves it; the
// live snapshot's army is built after (English only, unchecked) for the diff.
import * as v from 'valibot';
import {downloadSnapshot} from '../src/pipeline/armyApi.js';
import {compactArmy} from '../src/pipeline/buildArmy.js';
import {armyChangelog, versionRange} from '../src/pipeline/changelog.js';
import {builtReport} from '../src/pipeline/report.js';
import {LIVE, SnapshotIdSchema, buildSnapshot, liveSnapshot, openSnapshot, sameFile, snapshotId, snapshotKey, snapshotLanguage, snapshotTime, wholeSnapshots} from '../src/pipeline/snapshot.js';
import {TimeSchema, VerdictSchema, message, reader, reportKey, stored} from './r2.js';
import {lastHeard, recheckMailed, rechecks, stoppedRecheck, withErrorsSince} from './recheck.js';
import {makeLive, openRelease, settle} from './release.js';
import {changeSummary, reportMail, utcTime} from './report.js';
import {stoppedMake} from './stoppedMake.js';

// The last check, for the status page and the next check.
export const STATE = 'updater/state.json';
// When the Cron Trigger begins the daily check, in UTC (wrangler.jsonc
// triggers: a test keeps the two the same), so the status page can say
// when the next one is.
export const DAILY_CHECK_UTC = {hour: 5, minute: 23};

// The longest a check can run: the wall time Cloudflare gives a Cron
// Trigger and a Queue consumer (15 minutes). A state that says a check runs
// and is older than this is a check that was stopped.
export const RUN_MS = 15 * 60_000;
// A check asked for by hand (POST /check, status.js) starts no sooner than
// this after the last one began, so pressing "Check now" again, or anyone
// Access lets in by mistake, never downloads the Army more often.
export const MANUAL_GAP_MS = 10 * 60_000;
// The most emails not sent the state keeps, for each check to send again
// (capped): a month of daily reports.
export const UNSENT_MAX = 30;
// The latest, after it began, that a check with nothing new begins checking
// a failed snapshot again (recheck.js): the 5 minutes left of RUN_MS are
// many times a build's (measured: README "The army updater"). Later, a slow
// API's day, it is left for the next check, untried, rather than tried by
// a check stopped while it builds, which no check of that version tries
// again.
export const RECHECK_BY_MS = 10 * 60_000;
// How many times a check works out what changed since the live snapshot
// while R2 fails a read, one after the other: a read dropped once would
// otherwise hold a release that passes for good (release.js), as the next
// check doesn't report its snapshot again. Each try reads the live
// snapshot's English files again, about 50 R2 reads.
const DIFF_TRIES = 3;
const StateFields = v.object({
  // When the check began.
  checkedAt: TimeSchema,
  // unchanged: nothing new; changed: a new snapshot; failed: none could be
  // made; checking: asking the API; building: building and checking a new
  // snapshot. The last two are a check that runs, or one that was stopped
  // (older than RUN_MS): the next check finishes what it left.
  outcome: v.picklist(['unchanged', 'changed', 'failed', 'checking', 'building']),
  // The snapshot the API was compared with.
  baseline: v.nullable(v.string()),
  // While it runs: the snapshot it makes, once it asks the API, or the one
  // it finishes (checking), or builds (building). After a check that
  // failed: what it was finishing (a snapshot, or the check that left
  // none whole), for the next.
  snapshot: v.nullable(SnapshotIdSchema),
  // The newest report (this check's or an earlier one's) and its subject.
  report: v.nullable(v.string()),
  subject: v.nullable(v.string()),
  // Why the last email that failed, of those the check tried, wasn't sent
  // (R2 didn't read its report, or the email didn't go); null when all went.
  mailError: v.nullable(v.string()),
  // The reports whose emails weren't sent, oldest first (in the order they
  // were written), UNSENT_MAX at most: the next check sends each again.
  unsent: v.optional(v.array(SnapshotIdSchema)),
  // While "Make live" runs (make.js), which holds the lock: the snapshot it
  // makes live, and when it began; the rest is the last check's state, as
  // it was. Left by a make that was stopped, or that R2 failed in its flip
  // or as it let go of the lock (make.js), until a check reports it;
  // absent otherwise.
  making: v.optional(v.object({snapshot: SnapshotIdSchema, at: TimeSchema})),
  // The last snapshot whose checks failed that a check checked again
  // (recheck.js), with the updater's version, and when that check began
  // (its report's id): written before the build, so a version tries one
  // snapshot once. Whether its checks passed: null while it runs, or when
  // it was stopped. Absent until the first.
  recheck: v.optional(v.object({snapshot: SnapshotIdSchema, code: v.string(), at: TimeSchema, passed: v.nullable(v.boolean())})),
});
// A state from before `unsent` (2026-12-23) has one email not sent at most:
// its newest report's, when it says why (mailError).
export const StateSchema = v.pipe(StateFields, v.transform(({unsent, ...state}) => ({
  ...state,
  unsent: unsent ?? (state.report !== null && state.mailError !== null ? [state.report] : []),
})));
/** @typedef {v.InferOutput<typeof StateSchema>} State */
/** @typedef {NonNullable<State['making']>} Making */
/** @typedef {NonNullable<State['recheck']>} Recheck */
/** @typedef {Pick<State, 'report' | 'subject' | 'mailError' | 'unsent'>} Kept what a state keeps of the reports */
// A stored report as the next check reads it, to send its email again.
const StoredMailSchema = v.looseObject({mail: v.object({subject: v.string(), text: v.string()})});

/**
 * Whether a check ran with this state: it runs, or ran until it was stopped.
 * @param {State | null} state
 * @returns {state is State}
 */
export const ran = (state) => state?.outcome === 'checking' || state?.outcome === 'building';
/** When (ms since the epoch) the check `state` says runs can't be running any more; 0 when it says none runs. @param {State} state */
const checkRunsUntil = (state) => (ran(state) ? Date.parse(state.checkedAt) + RUN_MS : 0);
/** When (ms since the epoch) the make `making` can't be running any more. @param {Making} making */
export const makeRunsUntil = (making) => Date.parse(making.at) + RUN_MS;
/**
 * When (ms since the epoch) the check or the "Make live" `state` says runs
 * can't be running any more; 0 when it says neither runs.
 * @param {State} state
 */
export const runsUntil = (state) => Math.max(checkRunsUntil(state), state.making ? makeRunsUntil(state.making) : 0);
/**
 * Whether the state is of a check that still runs at `at`, a make aside.
 * @param {State} state
 * @param {Date} at
 */
export const checkRuns = (state, at) => at.getTime() < checkRunsUntil(state);
/**
 * Whether the state is of a check, or a "Make live", that still runs at `at`.
 * @param {State | null} state
 * @param {Date} at
 */
export const isRunning = (state, at) => state !== null && at.getTime() < runsUntil(state);
/**
 * When (ms since the epoch) a check asked for by hand may start after the
 * one `state` is of: once that one, or a make, can't be running any more,
 * and MANUAL_GAP_MS after the check began.
 * @param {State | null} state
 */
export const manualFrom = (state) => (state === null ? 0 : Math.max(runsUntil(state), Date.parse(state.checkedAt) + MANUAL_GAP_MS));

/**
 * The R2 bucket khepri-army, as the updater reads and writes it.
 * @typedef {object} Bucket
 * @property {(key: string) => Promise<string | null>} get a key's text, or null when it isn't there
 * @property {(key: string) => Promise<{text: string, etag: string} | null>} tagged a key's text and ETag, or null
 * @property {(key: string, text: string) => Promise<void>} put
 * @property {(key: string, text: string, etag: string | null) => Promise<boolean>} putIf a put only if the key
 *   is still the one whose ETag is `etag` (with null: only if there is no such key); false when it isn't
 * @property {(prefix: string) => Promise<string[]>} folders the names of the folders under `prefix`
 */

const JSON_TYPE = {httpMetadata: {contentType: 'application/json'}};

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
  tagged: async (key) => {
    const object = await r2.get(key);
    return object ? {text: await object.text(), etag: object.etag} : null;
  },
  put: async (key, text) => {
    await r2.put(key, text, JSON_TYPE);
  },
  // R2 answers null, and writes nothing, when the condition fails.
  putIf: async (key, text, etag) => (await r2.put(key, text, {...JSON_TYPE, onlyIf: etag === null ? {etagDoesNotMatch: '*'} : {etagMatches: etag}})) !== null,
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
 * @property {typeof fetch} fetch the Army API's, and the deploy hook's
 * @property {() => Date} now
 * @property {(mail: Mail) => Promise<void>} send emails the owner (REPORT_TO)
 * @property {string} [hook] the secret DEPLOY_HOOK (deploy.js), unset until it is put
 * @property {string} [code] the updater's version (its Worker version's id, CF_VERSION_METADATA): a deploy, or a
 *   secret put, makes a new one; unknown, no failed snapshot is checked again (recheck.js)
 * @property {typeof buildSnapshot} [build] for the tests
 */

/**
 * @typedef {object} Report reports/<id>.json
 * @property {string} id the check's that found it: when it ran, as a snapshot id
 * @property {string} checkedAt
 * @property {'changed' | 'failed' | 'make' | 'recheck'} outcome a new snapshot, a check that couldn't make one, a
 *   "Make live" (make.js: its id is the make's, its snapshot the one it made live, or not), or a snapshot whose checks
 *   failed checked again (recheck.js: its id is the check's that found nothing new)
 * @property {string | null} snapshot the new snapshot (raw/<id>/); for a failed check, what an earlier check
 *   left that it was finishing (that check's id: its snapshot, or a check that left none whole), which the next
 *   check finishes
 * @property {string | null} baseline the snapshot the API was compared with
 * @property {string[]} changedFiles the API paths whose file isn't the baseline's
 * @property {string | null} live the snapshot production builds (live.json): the changes are since it
 * @property {string | null} version Corvus Belli's, of the new snapshot (versionRange)
 * @property {{passed: boolean, errors: string[], warnings: string[]} | null} check the build's (builtReport)
 * @property {import('../src/pipeline/changelog.js').Changelog | null} changes since the live snapshot
 * @property {ReturnType<typeof changeSummary> | null} summary the changes counted, with names
 * @property {string | null} error what stopped the check or one of its steps
 * @property {string} [code] the updater's version that built and checked the snapshot (IO code), or began to (a
 *   re-check stopped: recheck.js); none when no build ran, in a report from before it, or with no version known
 * @property {import('./release.js').Release} [release] made live or held (release.js); none for a failed
 *   check, nor in a report from before auto-live
 * @property {{report: string, added: string[], gone: string[]}} [errorsSince] a re-check whose checks still fail
 *   (recheck.js): the lines of its problems new, and no longer reported, since those of reports/<report>.json, the
 *   last heard of (lastHeard, errorChanges); none in a report from before it
 */
/** @typedef {{subject: string, text: string}} Mail */

/**
 * The newest snapshot the bucket holds whole (wholeSnapshots' first), or
 * null.
 * @param {Bucket} bucket
 */
export async function newestSnapshot(bucket) {
  for await (const snapshot of wholeSnapshots(bucket)) return snapshot;
  return null;
}

/**
 * The last check's state, or null when there is none it can read.
 * @param {Bucket} bucket
 * @returns {Promise<State | null>}
 */
export const lastState = async (bucket) => stored(StateSchema, await bucket.get(STATE));
/**
 * The last check's state and the ETag of the key that holds it (null when
 * there is no such key), for a check (or a make) to write its own only
 * over that one.
 * @param {Bucket} bucket
 */
export async function taggedState(bucket) {
  const object = await bucket.tagged(STATE);
  return {last: object && stored(StateSchema, object.text), etag: object?.etag ?? null};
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
 * What changed since the snapshot live.json names, or `since`: its English
 * files compacted with this code, so only the data's changes show.
 * @param {Bucket} bucket
 * @param {import('../src/types.js').Army} army
 * @param {string | null} since the snapshot a pending flip made live.json leave (release.js), else null
 */
async function sinceLive(bucket, army, since) {
  if (since === null && await bucket.get(LIVE) === null) return {live: null, changes: null};
  const read = reader(bucket);
  const live = since === null ? await liveSnapshot(read) : await openSnapshot(read, since);
  const before = compactArmy(await snapshotLanguage(read, live, 'en'), {generatedAt: live.manifest.fetchedAt}).army;
  return {live: live.id, changes: armyChangelog(before, army)};
}

/**
 * The report on a new snapshot (or one "Make live" makes live: make.js).
 * @param {IO} io
 * @param {Found} found
 * @param {import('../src/pipeline/snapshot.js').Snapshot} snapshot
 * @param {string | null} since sinceLive's
 * @returns {Promise<Report>}
 */
export async function snapshotReport({bucket, build = buildSnapshot, code}, found, snapshot, since) {
  const {army, check} = await buildChecked(reader(bucket), snapshot, build);
  /** @type {Report} */
  const report = {...found, outcome: 'changed', snapshot: snapshot.id, live: null, version: null, check, changes: null, summary: null, error: null,
    ...(code ? {code} : {})};
  if (!army) return {...report, error: 'No army was built, so what changed since the live snapshot is not known.'};
  for (let i = 1; ; i++) {
    try {
      const {live, changes} = await sinceLive(bucket, army, since);
      return {...report, live, version: versionRange(army), changes, summary: changes && changeSummary(changes)};
    } catch (e) {
      if (i === DIFF_TRIES) return {...report, version: versionRange(army), error: `The changes since the live snapshot could not be worked out: ${message(e)}`};
      console.error(`The changes since the live snapshot could not be worked out (try ${i} of ${DIFF_TRIES}), tried again: ${message(e)}`);
    }
  }
}

/**
 * The API paths whose file in `snapshot` isn't the one in `baseline`, by
 * their manifests.
 * @param {Bucket} bucket
 * @param {import('../src/pipeline/snapshot.js').Snapshot} snapshot
 * @param {string | null} baseline
 */
async function changedSince(bucket, {manifest: {files: after}}, baseline) {
  const before = baseline === null ? {} : (await openSnapshot(reader(bucket), baseline)).manifest.files;
  return Object.keys(after).filter((p) => !sameFile(after[p], before[p]));
}

/**
 * What the check its state names (`id`) left for the next to finish, when
 * the last check was stopped (its state says it runs, older than RUN_MS) or
 * failed: the report it wrote, whose email may not have gone (a re-check's
 * with the verdict it gives, which its state was to say: `tried`); else the
 * snapshot checked again (recheck.js), when the state says that check began
 * one: it found nothing new; else the snapshot, whole, and whether the
 * build is where it stopped; else a check that left neither: it was stopped
 * while it asked the API, or R2 refused its last write.
 * @param {Bucket} bucket
 * @param {State} last
 * @param {string} id
 * @returns {Promise<{reported: string, tried?: Recheck} | {rechecked: Recheck} | Left | {stopped: string}>}
 */
async function leftBehind(bucket, last, id) {
  const written = await bucket.get(reportKey(id));
  const began = last.recheck && snapshotId(last.recheck.at) === id ? last.recheck : null;
  if (written !== null) return {reported: id, ...(began ? {tried: {...began, passed: stored(VerdictSchema, written)?.check?.passed ?? null}} : {})};
  if (began) return {rechecked: began};
  const manifest = await bucket.get(snapshotKey(id, 'manifest'));
  return manifest === null ? {stopped: id} : {snapshot: await openSnapshot(async () => manifest, id), built: last.outcome === 'building'};
}
/** @typedef {{snapshot: import('../src/pipeline/snapshot.js').Snapshot, built: boolean}} Left */
/** @typedef {{id: string, checkedAt: string, baseline: string | null, changedFiles: string[]}} Found what a report says of how its snapshot was found */

/**
 * The report on the snapshot a stopped or failed check made, written by the
 * next check as the first one's (its id and time). It is built and checked
 * (`buildReport`), unless the build is where the check stopped: a Worker
 * over its memory, its CPU time or RUN_MS is stopped where it is, so it
 * isn't built again (it would stop the same way, and never be reported),
 * and the report says so.
 * @param {Bucket} bucket
 * @param {Left} left
 * @param {string | null} baseline the snapshot it was compared with
 * @param {(found: Found, snapshot: import('../src/pipeline/snapshot.js').Snapshot) => Promise<Report>} buildReport
 * @returns {Promise<Report>}
 */
async function leftReport(bucket, {snapshot, built}, baseline, buildReport) {
  const {fetchedAt} = snapshot.manifest;
  const found = {id: snapshot.id, checkedAt: fetchedAt, baseline, changedFiles: await changedSince(bucket, snapshot, baseline)};
  if (!built) return buildReport(found, snapshot);
  return {...found, outcome: 'changed', snapshot: snapshot.id, live: null, version: null, check: null, changes: null, summary: null,
    error: `The check of ${utcTime(fetchedAt)} downloaded this snapshot, then was stopped while it built and checked it: a Worker that runs out of ` +
      `memory (128 MB) or of CPU time (updater/wrangler.jsonc), or past its ${RUN_MS / 60_000} minutes, stops with no chance to report. It is not ` +
      'built again here: yarn fetch-army downloads the same files and checks them locally.'};
}

/**
 * The report on a check that began asking the API and left neither a whole
 * snapshot nor a report, written by a later check (the one of `at`) as the
 * first one's (its id and time), with its email: a failure, with no
 * snapshot. Returns its id.
 * @param {Bucket} bucket
 * @param {string} id the stopped check's
 * @param {string | null} baseline the snapshot it compared the API with
 * @param {string} at when the check that writes it began
 */
async function reportStopped(bucket, id, baseline, at) {
  // What R2 holds can't tell a check stopped while it asked from one whose
  // last write R2 refused: the state after nothing new, or the report of a
  // failure (an API error).
  await putReport(bucket, {id, checkedAt: snapshotTime(id), outcome: 'failed', snapshot: null, baseline, changedFiles: [], live: null, version: null, check: null,
    changes: null, summary: null, error: 'It began asking the Army API, and left neither a whole snapshot nor a report: it was stopped (a check runs for ' +
      `${RUN_MS / 60_000} minutes at most, and a slow API can take longer; a Worker out of memory or CPU time stops where it is, with no chance to ` +
      'report), or R2 refused its last write (the state that says nothing is new, or the report of a failure). ' +
      `The check of ${utcTime(at)} wrote this report.`});
  return id;
}

/**
 * The report on a snapshot checked again by a check that was stopped before
 * it reported (recheck.js stoppedRecheck), written by a later check (the
 * one of `at`) as that check's, with its email. Returns its id.
 * @param {Bucket} bucket
 * @param {Recheck} recheck
 * @param {import('./release.js').Entry[]} log as openRelease left it
 * @param {string} at when the check that writes it began
 */
async function reportRechecked(bucket, recheck, log, at) {
  const report = await stoppedRecheck(bucket, recheck, log, at);
  await putReport(bucket, report);
  return report.id;
}

/**
 * Writes the report with its email, kept for a check to send it again;
 * returns the email.
 * @param {Bucket} bucket
 * @param {Report} report
 */
export async function putReport(bucket, report) {
  const mail = reportMail(report);
  await bucket.put(reportKey(report.id), JSON.stringify({...report, mail}));
  return mail;
}

/**
 * `unsent` with the report `id` last, if it isn't there yet.
 * @param {string[]} unsent
 * @param {string} id
 */
export const andUnsent = (unsent, id) => (unsent.includes(id) ? unsent : [...unsent, id]);
/**
 * `kept` with the report a stopped check left (`reported`) as an email not
 * sent, and as the newest report, whose subject is read again from its
 * email; unless this check wrote it (`written`: that check left neither a
 * whole snapshot nor a report) and the one kept is newer (ids sort by
 * time): the report of a check that failed while it wrote it. A report the
 * stopped check wrote itself (a release's) is the newest even then, so the
 * status page links it.
 * @param {Kept} kept
 * @param {{reported: string, written?: boolean}} left
 * @returns {Kept}
 */
const andLeft = (kept, {reported, written = false}) => ({...kept,
  ...(written && kept.report !== null && kept.report > reported ? {} : {report: reported, subject: null}), unsent: andUnsent(kept.unsent, reported)});
/**
 * The newest UNSENT_MAX of `unsent`: each costs every check an R2 read and
 * an email, so mail that keeps failing costs a check UNSENT_MAX of each at
 * most, however long it fails. An older one is dropped (logged): its report
 * stays in R2.
 * @param {string[]} unsent
 */
export function capped(unsent) {
  for (const old of unsent.slice(0, -UNSENT_MAX)) console.error(`${reportKey(old)}'s email is not sent again: more than ${UNSENT_MAX} were not sent`);
  return unsent.slice(-UNSENT_MAX);
}

/**
 * The emails of the reports `kept` names as unsent, sent again oldest first;
 * those that still can't be stay unsent, for the next check, each failure on
 * its own: a report R2 doesn't read (it is read again) as an email not sent.
 * A report that isn't there (deleted by hand) or keeps no email has none to
 * send, now or later: it is dropped (logged). The newest report's subject is
 * read from its email (a stopped check didn't say it). Never rejects.
 * @param {IO} io
 * @param {Kept} kept
 * @returns {Promise<Kept>}
 */
async function sendAgain({bucket, send}, kept) {
  let {subject} = kept;
  /** @type {string[]} */
  const unsent = [];
  /** @type {string | null} */
  let mailError = null;
  for (const id of kept.unsent) {
    const key = reportKey(id);
    /** @type {string | null} */
    let error;
    try {
      const report = stored(StoredMailSchema, await bucket.get(key));
      if (report === null) {
        console.error(`${key} is not in R2 khepri-army, or keeps no email: it is not sent again`);
        continue;
      }
      if (id === kept.report) subject = report.mail.subject;
      error = await send(report.mail).then(() => null, message);
    } catch (e) {
      error = `${key} could not be read to send its email again: ${message(e)}`;
    }
    if (error !== null) {
      unsent.push(id);
      mailError = error;
    }
  }
  return {report: kept.report, subject, mailError, unsent};
}

/**
 * One check, unless another runs (isRunning) or, for one asked for by hand
 * (`manual`), the last began too recently (manualFrom): then nothing is
 * written nor sent. Returns the state it wrote, or else the last one.
 * @param {IO} io
 * @param {{manual?: boolean}} [how]
 * @returns {Promise<State | null>}
 */
export async function check(io, {manual = false} = {}) {
  const {bucket} = io;
  const {last, etag} = await taggedState(bucket);
  const now = io.now();
  if (isRunning(last, now) || (manual && now.getTime() < manualFrom(last))) return last;
  const checkedAt = now.toISOString();
  const id = snapshotId(checkedAt);
  // What the state keeps of the reports while there is no new one.
  /** @type {Kept} */
  let kept = {report: last?.report ?? null, subject: last?.subject ?? null, mailError: last?.mailError ?? null, unsent: last?.unsent ?? []};
  // What a check that was stopped or failed left unreported, if its state
  // names it (by that check's id: its snapshot, or a check that left none
  // whole): this check's state names it until it is reported.
  let owed = last?.snapshot ?? null;
  /** @type {string | null} */
  let baseline = owed === null ? null : last?.baseline ?? null;
  // A "Make live" that was stopped (it can't be running: isRunning), named
  // by this check's state until it is reported, for the next if this one
  // stops first.
  let making = last?.making;
  // The last snapshot checked again, and the version that tried it
  // (recheck.js): kept by every state this check writes.
  let recheck = last?.recheck;
  /** @type {(running: Pick<State, 'outcome' | 'snapshot'>, tried?: Recheck) => string} */
  const stateText = (running, tried = recheck) => JSON.stringify({checkedAt, baseline, ...running, ...kept, ...(making ? {making} : {}), ...(tried ? {recheck: tried} : {})});
  // The first write: the state that says this check runs, and still names
  // what the last left (built, unless the build is where it stopped). Only
  // over the state it read: when it isn't, another check that began at
  // once wrote first, and runs; this one does nothing.
  const first = owed !== null && last?.outcome === 'building' ? 'building' : 'checking';
  if (!await bucket.putIf(STATE, stateText({outcome: first, snapshot: owed}), etag)) return last;
  // A state that can't say a snapshot is being built, or is built, is no
  // reason not to report it: if this check is stopped, the next builds it
  // again, or reports it without (a false "stopped while it built").
  const saveRunning = (/** @type {'checking' | 'building'} */ outcome, /** @type {string} */ snapshot) => bucket.put(STATE, stateText({outcome, snapshot}))
    .catch((e) => console.error(`The state could not say ${snapshot} is ${outcome === 'building' ? 'being built' : 'built'}: ${message(e)}`));
  /** @type {import('./release.js').Opened | null} */
  let opened = null;
  // `building` covers the build only: once it returns the state says
  // checking, so a check stopped (or failing) while it reports leaves the
  // snapshot for the next to build and report. One a flip left pending is
  // diffed against what live.json named before it.
  const buildReport = async (/** @type {Found} */ found, /** @type {import('../src/pipeline/snapshot.js').Snapshot} */ snapshot) => {
    await saveRunning('building', snapshot.id);
    const pending = opened?.pending;
    const built = await snapshotReport(io, found, snapshot, pending?.to === snapshot.id ? pending.from : null);
    await saveRunning('checking', snapshot.id);
    return built;
  };
  /** @type {Report | null} */
  let report = null;
  try {
    // A flip a stopped check or make left, and a hand publish, first (release.js).
    opened = await openRelease(io, owed, recheck);
    // A make that was stopped, made live or not as openRelease left it: its
    // report, unless the make wrote one (stoppedMake.js).
    const stopped = making ? await stoppedMake(bucket, making, opened.log, checkedAt) : null;
    if (stopped?.report) await putReport(bucket, stopped.report);
    const made = stopped && {reported: stopped.id, written: stopped.report !== null};
    const found = owed === null ? null : await leftBehind(bucket, /** @type {State} */ (last), owed);
    // A re-check stopped after its report: whether it passed, so a newer
    // version doesn't check again one that passed and was held.
    if (found && 'tried' in found && found.tried) recheck = found.tried;
    // A check that left neither a whole snapshot nor a report, or a
    // snapshot checked again and no report: this one writes its report (a
    // re-check's once openRelease has finished its flip, if it got as far
    // as live.json), and sends its email with those not sent.
    const left = found && 'stopped' in found ? {reported: await reportStopped(bucket, found.stopped, baseline, checkedAt), written: true}
      : found && 'rechecked' in found ? {reported: await reportRechecked(bucket, found.rechecked, opened.log, checkedAt), written: true}
        : found;
    if (!left || 'reported' in left) owed = null;
    // The emails not sent, again; with a stopped check's report (its own, or
    // the one just written), then a stopped make's (it began after that
    // check), their emails last: they were stopped before they could say
    // they went. Each is tried before the oldest past UNSENT_MAX is dropped.
    const resend = [left && 'reported' in left ? left : null, made].reduce((k, l) => (l ? andLeft(k, l) : k), kept);
    const sent = await sendAgain(io, resend);
    kept = {...sent, unsent: capped(sent.unsent)};
    making = undefined;
    // Said at once whenever it had something to send, even if none went, so
    // a check stopped from here on doesn't send again those that went. A
    // state R2 doesn't take doesn't stop the check: at worst, the next sends
    // them again.
    if (resend.unsent.length) {
      await bucket.put(STATE, stateText({outcome: owed === null ? 'checking' : first, snapshot: owed}))
        .catch((e) => console.error(`The state could not say which emails were sent again: ${message(e)}`));
    }
    if (left && 'snapshot' in left) {
      // Its report is this check's; the API is asked at the next.
      report = await leftReport(bucket, left, baseline, buildReport);
    } else {
      const base = await newestSnapshot(bucket);
      baseline = base?.id ?? null;
      // Before anything is downloaded, so a snapshot this check makes is
      // named by the state until it is reported: one with neither a whole
      // snapshot nor a report is a check stopped while it asked the API, or
      // whose last write R2 refused. Not before: one stopped earlier asked
      // nothing, and the next asks the API again.
      await bucket.put(STATE, stateText({outcome: 'checking', snapshot: id}));
      const {snapshot, changed} = await downloadSnapshot({fetch: io.fetch, get: reader(bucket), put: bucket.put}, checkedAt, base && {snapshot: base, get: bucket.get});
      if (snapshot) {
        owed = id;
        report = await buildReport({id, checkedAt, baseline, changedFiles: changed}, snapshot);
      } else if (base && io.code && io.now().getTime() - now.getTime() < RECHECK_BY_MS) {
        const own = stored(VerdictSchema, await bucket.get(reportKey(base.id)));
        if (rechecks(base.id, own, recheck, io.code, opened.log)) {
          // Nothing new, and the newest snapshot failed with older code:
          // built and checked again (recheck.js), its errors set against
          // those last heard of. Said before the build, so this version
          // tries it once: stopped from here on, it is reported by the next
          // check, never built again by this version. R2 failing to read
          // the errors, or to take the state, fails the check, untried.
          const heard = await lastHeard(bucket, base.id, own, recheck);
          /** @type {Recheck} */
          const trying = {snapshot: base.id, code: io.code, at: checkedAt, passed: null};
          await bucket.put(STATE, stateText({outcome: 'checking', snapshot: id}, trying));
          recheck = trying;
          report = withErrorsSince({...await snapshotReport(io, {id, checkedAt, baseline, changedFiles: []}, base, null), outcome: 'recheck'}, heard);
        }
      }
    }
  } catch (e) {
    report = {id, checkedAt, outcome: 'failed', snapshot: owed, baseline, changedFiles: [], live: null, version: null, check: null, changes: null, summary: null, error: message(e)};
  }
  if (!report) {
    /** @type {State} */
    const state = {checkedAt, outcome: 'unchanged', baseline, snapshot: null, ...kept, ...(recheck ? {recheck} : {})};
    await bucket.put(STATE, JSON.stringify(state));
    return state;
  }
  // Made live, or held, before its report says which. Outside the try: R2
  // failing here leaves the snapshot to the next check, not reported failed
  // (a re-check, reported stopped).
  const flip = opened && (report.outcome === 'changed' || report.outcome === 'recheck') && report.snapshot !== null
    ? await makeLive(io, opened, {...report, snapshot: report.snapshot}) : null;
  if (flip) report = {...report, release: flip.release};
  const mail = await putReport(bucket, report);
  // A snapshot checked again whose checks still fail with the errors last
  // heard of: none is sent; the status page links the report (recheck.js
  // recheckMailed).
  const mailed = report.outcome !== 'recheck' || recheckMailed(report);
  const mailError = mailed ? await io.send(mail).then(() => null, message) : null;
  const rechecked = report.outcome === 'recheck' && recheck ? {...recheck, passed: report.check?.passed ?? null} : recheck;
  if (flip) await settle(io, flip);
  /** @type {State} */
  // A failed check's state names what it was finishing, for the next.
  const state = {checkedAt, outcome: report.outcome === 'failed' ? 'failed' : report.outcome === 'recheck' ? 'unchanged' : 'changed', baseline,
    snapshot: report.outcome === 'failed' ? report.snapshot : null,
    report: report.id, subject: mail.subject, mailError: mailError ?? kept.mailError, unsent: mailError === null ? kept.unsent : capped(andUnsent(kept.unsent, report.id)),
    // Still to report when this check failed before it could.
    ...(making ? {making} : {}), ...(rechecked ? {recheck: rechecked} : {})};
  await bucket.put(STATE, JSON.stringify(state));
  return state;
}
