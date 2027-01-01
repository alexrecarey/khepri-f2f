// What a check found, a "Make live" did (make.js), or a snapshot checked
// again once the code changed (recheck.js), worded for the owner:
// the changes since the live snapshot counted and named (changeSummary,
// kept in the report), the email (reportMail), whether it was made live
// (releaseLines; release.js) and the message the Worker sends it as
// (mimeMessage). Made live is "live in R2, production build <id> started",
// never "is live": the build may fail.

/** @typedef {import('../src/pipeline/changelog.js').Changelog} Changelog */
/** @typedef {import('../src/pipeline/changelog.js').UnitEntry} UnitEntry */
/** @typedef {import('../src/pipeline/changelog.js').Change} Change */
/** @typedef {import('./check.js').Report} Report */
/** @typedef {{title: string, count: number, lines: string[]}} SummaryGroup */

/**
 * A unit's lines counted together: what they are about (the changelog's
 * keys and ops) and how one is named. In the order the email lists them.
 * @typedef {{title: string, keys: string[], ops: string[], line: (entry: UnitEntry, change: Change, armies: string) => string}} UnitGroup
 */
/** @type {(entry: UnitEntry, change: Change, armies: string) => string} */
const unitLine = (entry, _change, armies) => `${entry.unit} (${armies})`;
// A loadout's target is "NAME|pts · SWC · kit" (changelog.js loadoutLabel):
// its first bar parts the name from the rest, as the changelog page reads it.
const targetText = (/** @type {string | null} */ target) => {
  const bar = target?.indexOf('|') ?? -1;
  return target === null ? '' : bar < 0 ? target : `${target.slice(0, bar)}, ${target.slice(bar + 1)}`;
};
/** @type {(entry: UnitEntry, change: Change, armies: string) => string} */
const targetLine = (entry, change, armies) => `${entry.unit} (${armies}): ${targetText(change.target)}`;
/** @type {(entry: UnitEntry, change: Change, armies: string) => string} */
const changeLine = (entry, change, armies) => `${targetLine(entry, change, armies)}: ${change.text}`;
/** @type {UnitGroup[]} */
const UNIT_GROUPS = [
  {title: 'New units', keys: ['unit'], ops: ['add'], line: unitLine},
  {title: 'Units removed', keys: ['unit'], ops: ['remove'], line: unitLine},
  {title: 'Units added to an army', keys: ['army'], ops: ['add'], line: unitLine},
  {title: 'Units no longer in an army', keys: ['army'], ops: ['remove'], line: unitLine},
  {title: 'Profiles added', keys: ['profile', 'group'], ops: ['add'], line: targetLine},
  {title: 'Profiles removed', keys: ['profile', 'group'], ops: ['remove'], line: targetLine},
  {title: 'Loadouts added', keys: ['loadout'], ops: ['add'], line: targetLine},
  {title: 'Loadouts removed', keys: ['loadout'], ops: ['remove'], line: targetLine},
  {title: 'Points changed', keys: ['points'], ops: ['up', 'down'], line: changeLine},
  {title: 'SWC changed', keys: ['swc'], ops: ['up', 'down'], line: changeLine},
];

/**
 * @param {SummaryGroup[]} groups
 * @param {string} title
 * @param {string[]} lines one per change
 */
const pushGroup = (groups, title, lines) => (lines.length ? [...groups, {title, count: lines.length, lines: [...new Set(lines)]}] : groups);

/**
 * The changes counted by what they are about, each group with its lines
 * named (repeats merged); the other lines (stats, skills, equipment, names...)
 * counted with the units they are on.
 * @param {Changelog} changes
 * @returns {SummaryGroup[]}
 */
export function changeSummary(changes) {
  const armyName = new Map(changes.factions.map((f) => [f.id, f.name]));
  const lines = changes.units.flatMap((entry) => {
    const armies = entry.factions.map((id) => armyName.get(id) ?? String(id)).join(', ');
    return entry.changes.map((change) => ({entry, change, armies}));
  });
  /** @type {(g: {keys: string[], ops: string[]}, c: Change) => boolean} */
  const inGroup = (g, c) => g.keys.includes(c.key) && g.ops.includes(c.op);
  const units = UNIT_GROUPS.reduce((groups, g) => pushGroup(groups, g.title,
    lines.filter(({change}) => inGroup(g, change)).map(({entry, change, armies}) => g.line(entry, change, armies))), /** @type {SummaryGroup[]} */ ([]));
  const other = lines.filter(({change}) => !UNIT_GROUPS.some((g) => inGroup(g, change)))
    .map(({entry, armies}) => `${entry.unit} (${armies})`);
  const weapons = (/** @type {string} */ key, /** @type {string} */ op) => changes.weapons
    .filter((w) => w.changes.some((c) => c.key === key && c.op === op)).map((w) => w.weapon);
  const changedWeapons = changes.weapons.filter((w) => w.changes.some((c) => c.key !== 'weapon'))
    .flatMap((w) => w.changes.map((c) => `${w.weapon}: ${c.text}`));
  return [
    ['Other unit changes (stats, skills, equipment, names...)', other],
    ['New weapons', weapons('weapon', 'add')],
    ['Weapons removed', weapons('weapon', 'remove')],
    ['Weapons changed', changedWeapons],
  ].reduce((groups, [title, ls]) => pushGroup(groups, /** @type {string} */ (title), /** @type {string[]} */ (ls)), units);
}

// The lines the email lists of each group, and of a re-check's errors new
// and no longer reported; the report has them all.
export const MAX_LINES = 25;
const indent = (/** @type {string[]} */ lines) => lines.map((l) => `  ${l}`);
/** A group's lines, indented, MAX_LINES at most, then how many more. @param {string[]} lines */
const firstLines = (lines) => [...indent(lines.slice(0, MAX_LINES)), ...(lines.length > MAX_LINES ? [`  ... and ${lines.length - MAX_LINES} more (in the report)`] : [])];
/** An ISO time to the minute, as the mail and the reports word it. @param {string} iso */
export const utcTime = (iso) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * When a production build was asked for and what became of it, worded:
 * the status page's line, and the email's for a release made live.
 * @param {import('./deploy.js').Deploy} deploy
 */
export function deployLine({at, build, status, code, snapshot}) {
  const when = `${utcTime(at)}: `;
  const named = build === null ? 'A production build (the hook gave no id)' : `Production build ${build}`;
  switch (status) {
    case 'started': return `${when}${named} started, of snapshot ${snapshot}: Workers Builds builds and deploys it, and its dashboard shows how it goes.`;
    case 'queued': return `${when}${named} was already queued, so no second one was started. It builds the snapshot live.json names when it runs (${snapshot} when asked).`;
    case 'not-started': return when + (code === null
      ? 'The deploy hook did not answer, so the build may not have started: Workers Builds\' dashboard shows whether it did. If not, press "Rebuild now" again.'
      : `No build started, as the deploy hook answered HTTP ${code}. Press "Rebuild now" again.`);
  }
}

// Why a release was held (release.js Hold), after "Not live: ".
/** @type {Record<import('./release.js').Hold, string>} */
export const HELD = {
  checks: 'its checks do not pass.',
  unknown: 'what changed since the live snapshot is not known (no live.json, or the diff failed), so nothing says what it would change.',
  moved: 'live.json changed while it was checked or made live (published by hand?).',
  older: 'it is not newer than every snapshot made live: auto-live never goes back to one, so a rollback sticks.',
  paused: 'auto-live is paused ("Resume" on the status page turns it on).',
  'no-hook': 'the Worker has no deploy hook (the secret DEPLOY_HOOK) to build production with.',
};

/**
 * How to make `snapshot` live by hand, from a checkout of main: the
 * fallback when "Make live" can't (README, "Updating the Army data").
 * `--offline` reads only .cache/army, and nothing copies a snapshot there
 * from R2.
 * @param {string} snapshot
 */
export const handRecipe = (snapshot) => `yarn fetch-army --offline ${snapshot} --publish, from a checkout of main whose .cache/army holds ${snapshot} ` +
  '(not one only the updater downloaded: no script copies a snapshot from R2), then "Rebuild now" (README, "Updating the Army data")';

// What the report on a "Make live" or a re-check that was stopped
// (stoppedMake.js, recheck.js) says of how it stopped, written by the
// check of `at`.
/** @param {string} at */
export const stoppedWhy = (at) => 'a Worker the runtime stops (out of memory at 128 MB, or out of CPU or wall time) stops where it is, with no chance to ' +
  `report, and R2 failing stops it too. The check of ${utcTime(at)} wrote this report.`;
// ...of a flip that got as far as live.json: logged by that check as
// `whose`, its build asked for.
/** @param {string} whose */
export const flippedWhy = (whose) => `It had got as far as live.json, after its checks passed: that check logged the flip as ${whose}, and asked for its ` +
  'build unless one was.';
/** @type {Record<import('./release.js').By, string>} */
const MADE_BY = {auto: 'made live by auto-live', owner: 'made live with "Make live"', hand: 'published by hand'};
/**
 * ...of one that had not got as far as live.json, when live.json names its
 * snapshot all the same: the log's last entry (as openRelease left it,
 * naming what live.json does) is of it, made live or published by hand
 * since. Else null: not live.
 * @param {string} snapshot
 * @param {import('./release.js').Entry[]} log
 * @returns {string | null}
 */
export function liveAllTheSame(snapshot, log) {
  const now = log.at(-1);
  return now?.to === snapshot ? `It had not got as far as live.json, but live.json names ${snapshot} now all the same: ${MADE_BY[now.by]}, as the log ` +
    `says (${utcTime(now.at)}).` : null;
}

/**
 * What the email says of live.json: made live and the build asked for, or
 * held and why (each new snapshot's report says one: check.js; a "Make
 * live"'s: make.js; and a re-check's: recheck.js). A held release, or a
 * snapshot checked again, can go live with "Make live";
 * a held make, by hand: `--offline`, as --publish alone would publish
 * Corvus Belli's files of today.
 * @param {Report} report a new snapshot's, a make's, or a re-check's
 */
function releaseLines({release, snapshot, check, outcome, summary, error}) {
  const byHand = outcome === 'make' ? `To make it live by hand: ${handRecipe(/** @type {string} */ (snapshot))}.`
    : 'To release it by hand, press "Make live" on it on the updater\'s status page, or run yarn fetch-army --publish from main, then press ' +
      '"Rebuild now" (README, "Updating the Army data").';
  // Turned off before a make's flip, which then stopped or was held (release.js makeLive).
  const pausedHeld = 'Auto-live was paused before the flip, and stays paused: "Resume" on the status page turns it on again.';
  if (!release) return [];
  if (!release.made) {
    // Made live, then rolled back by hand before this report (release.js
    // makeLive). No checks: the check was stopped while it built (check.js
    // leftReport).
    const why = release.landed ? `it was made live in R2 at ${utcTime(release.landed)}, then live.json was published by hand before this report was written: ` +
      'a publish by hand stays, and auto-live never makes this release live again.'
      : release.held === 'checks' && check === null ? 'its checks did not finish.' : HELD[release.held];
    // A build without live.json, or with one it can't read, stops before it deploys (deploy.js).
    const builds = release.live !== null ? `Production ${release.landed ? 'now' : 'still'} builds ${release.live}.`
      : release.unreadable ? 'R2\'s live.json can\'t be read, so a production build stops before it deploys: production keeps what it last built.'
        : 'R2 has no live.json, so production keeps what it last built.';
    return [`Not live: ${why} ${builds}${release.held === 'checks' ? '' : ` ${byHand}`}`, ...(release.paused ? [pausedHeld] : [])];
  }
  return [
    `Live in R2: live.json names ${snapshot} (${release.from ? `it named ${release.from}` : 'before, it named no snapshot that could be read'}).`,
    // Only "Make live" goes on without a diff: none to compare with, or a diff that failed (release.js liveDecision). A stopped one's report
    // has neither checks nor diff (stoppedMake.js).
    ...(outcome === 'make' && check !== null && summary === null
      ? [error === null ? 'There was no live snapshot to compare it with, so what it changes is not known.'
        : 'What it changes since the live snapshot is not known: working it out failed (below).'] : []),
    release.deploy ? deployLine(release.deploy) : 'No production build was asked for: the Worker has no deploy hook. The next check that has one asks for it.',
    ...(release.deploy?.status === 'not-started' ? ['The next check asks for it again, until the hook takes one.'] : []),
    // A rollback by "Make live", or one over a live.json whose snapshot can't be known (release.js makeLive).
    ...(release.paused ? [`Auto-live is paused, as ${release.from ? `${snapshot} is older than ${release.from}` : 'what was live could not be known'}: ` +
      'Corvus Belli\'s next release waits for "Resume" on the status page.'] : []),
  ];
}

/** @param {SummaryGroup[]} summary */
const summaryText = (summary) => summary.flatMap((g) => [`${g.title}: ${g.count}`, ...firstLines(g.lines)]);

/**
 * The report as an email: its subject (also the status page's line for
 * it) and its text.
 * @param {Report} report
 * @returns {{subject: string, text: string}}
 */
export function reportMail(report) {
  const where = `The full report is reports/${report.id}.json in R2 khepri-army, linked from the updater's status page.`;
  if (report.outcome === 'failed') {
    return {
      subject: `Army data: the check of ${utcTime(report.checkedAt)} failed`,
      text: [
        `The army updater could not check the Army data at ${utcTime(report.checkedAt)}:`,
        '',
        `  ${report.error}`,
        '',
        // Finishing what an earlier check left (check.js leftBehind): not reported yet. It may have left no whole snapshot.
        report.snapshot
          ? `It was finishing what the check ${report.snapshot} left and did not report: its snapshot, or, if it left none whole, a report ` +
            'that says so. The next check finishes it (tomorrow, or now from its status page).'
          : `No whole snapshot was written: the newest is still ${report.baseline ?? 'none'}. A download cut short leaves its files in ` +
            `raw/${report.id}/ with no manifest, which no check or build reads. It tries again tomorrow, or now from its status page.`,
        '',
        where,
      ].join('\n'),
    };
  }
  if (report.outcome === 'make') return makeMail(report, where);
  if (report.outcome === 'recheck') return recheckMail(report, where);
  // No checks: the check was stopped while it built (check.js leftReport).
  const checks = !report.check ? 'did not finish' : report.check.passed ? 'pass' : 'FAIL';
  const release = report.version ? `release ${report.version}` : 'Army files';
  return {
    subject: `Army data: new ${release}, checks ${checks}${report.release?.made ? ', live in R2' : ''}`,
    text: [
      `Corvus Belli's Army files changed: the army updater found it at ${utcTime(report.checkedAt)}.`,
      '',
      `New snapshot: ${report.snapshot} (raw/${report.snapshot}/ in R2 khepri-army), ${report.changedFiles.length} file(s) changed since ${report.baseline ?? 'no snapshot'}.`,
      `Corvus Belli's version: ${report.version ?? 'unknown'}.`,
      ...releaseLines(report),
      '',
      `Checks: ${checks}`,
      ...checkLines(report),
      '',
      ...changeLines(report),
      '',
      where,
    ].join('\n'),
  };
}

/** The checks' problems, one per line. @param {Report} report */
const checkLines = ({check}) => indent([...(check?.errors ?? []), ...(check?.warnings ?? [])]);
/** What changed since the live snapshot, or why that isn't known. @param {Report} report */
const changeLines = ({summary, live, error}) => (summary
  ? [`What changed since the live snapshot (${live}):`, ...indent(summary.length ? summaryText(summary) : ['Nothing the calculator reads.'])]
  : [error ?? 'No live snapshot to compare with.']);

/**
 * A "Make live"'s report as an email (make.js): built and checked again, or
 * not (refused, or stopped: its error says why), and made live or held.
 * @param {Report} report
 * @param {string} where
 * @returns {{subject: string, text: string}}
 */
function makeMail(report, where) {
  const {snapshot, check, release} = report;
  const checks = !check ? null : check.passed ? 'pass' : 'FAIL';
  const made = release?.made === true;
  return {
    subject: made ? `Army data: snapshot ${snapshot} made live in R2 by "Make live"`
      : `Army data: "Make live" of snapshot ${snapshot}: not made live${checks ? `, checks ${checks}` : ''}`,
    text: [
      `"Make live" was pressed on the army updater's status page for snapshot ${snapshot} (raw/${snapshot}/ in R2 khepri-army)` +
        (check ? `: the updater built and checked it again with its code at ${utcTime(report.checkedAt)}.` : '.'),
      ...(report.version ? [`Corvus Belli's version: ${report.version}.`] : []),
      ...releaseLines(report),
      // Refused or stopped: no checks ran, or none finished.
      ...(!release || !check ? ['', `${made ? '' : 'Not made live: '}${report.error}`] : []),
      ...(check ? ['', `Checks: ${checks}`, ...checkLines(report), '', ...changeLines(report)] : []),
      '',
      where,
    ].join('\n'),
  };
}

/**
 * Whether a re-check whose checks still fail has other errors than those
 * last heard of (recheck.js errorChanges): some new, or some no longer
 * reported.
 * @param {Report['errorsSince']} errorsSince
 */
export const hasNewOrGone = (errorsSince) => errorsSince !== undefined && errorsSince.added.length + errorsSince.gone.length > 0;

/**
 * A snapshot checked again once the updater's code changed (recheck.js), as
 * an email: built and checked again, made live or held; or stopped before
 * it reported (its error says how far it got). One whose checks still fail
 * with the errors last heard of is written, never sent (recheck.js
 * recheckMailed).
 * @param {Report} report
 * @param {string} where
 * @returns {{subject: string, text: string}}
 */
function recheckMail(report, where) {
  const {snapshot, check, code, errorsSince} = report;
  const checks = !check ? 'stopped before it finished' : check.passed ? 'checks pass'
    : `checks still FAIL${hasNewOrGone(errorsSince) ? ', errors changed' : ''}`;
  return {
    subject: `Army data: snapshot ${snapshot} checked again with new code, ${checks}${report.release?.made ? ', live in R2' : ''}`,
    text: [
      `Snapshot ${snapshot} (raw/${snapshot}/ in R2 khepri-army) failed its checks with the army updater's code of then, and Corvus Belli still serves ` +
        `it. The updater's code has changed since (version ${code}), so it was built and checked again at ${utcTime(report.checkedAt)}, as ` +
        `a release is, by a check that found nothing new. How it was found: reports/${snapshot}.json.`,
      ...(report.version ? [`Corvus Belli's version: ${report.version}.`] : []),
      ...releaseLines(report),
      ...(errorsSince ? ['', ...errorsSinceLines(errorsSince)] : []),
      ...(check ? ['', `Checks: ${check.passed ? 'pass' : 'FAIL'}`, ...checkLines(report), '', ...changeLines(report)] : ['', `${report.error}`]),
      '',
      where,
    ].join('\n'),
  };
}

/** @param {string[]} lines */
const orNone = (lines) => (lines.length ? firstLines(lines) : ['  none']);
/**
 * A re-check's errors, its checks still failing, against those last heard
 * of, and what to do about them. "No longer reported", not fixed: after a
 * build that stopped, none of the checks ran.
 * @param {NonNullable<Report['errorsSince']>} errorsSince
 */
function errorsSinceLines(errorsSince) {
  const since = `reports/${errorsSince.report}.json`;
  if (!hasNewOrGone(errorsSince)) return [`Its checks still fail with the same errors as in ${since}.`];
  return [
    `Its checks still fail, with other errors than in ${since}. New:`,
    ...orNone(errorsSince.added),
    'No longer reported:',
    ...orNone(errorsSince.gone),
    'To release it, teach the updater\'s code about the errors left (each says what it needs), then deploy the updater again: the first check ' +
      'after that which finds nothing new checks it again, and mails if its checks pass or its errors change. yarn fetch-army downloads the ' +
      'same files and checks them locally.',
  ];
}

// Base64 of `text`'s UTF-8 bytes, a slice at a time (btoa takes one byte
// per character).
/** @param {string} text */
function base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The email as the send_email binding takes it (RFC 5322, a plain-text
 * body in base64; a subject with anything but ASCII as an RFC 2047 word).
 * @param {{from: string, to: string, subject: string, text: string, date: Date, messageId: string}} mail
 */
export function mimeMessage({from, to, subject, text, date, messageId}) {
  const domain = from.slice(from.lastIndexOf('@') + 1);
  return [
    `From: Army updater <${from}>`,
    `To: ${to}`,
    `Subject: ${/^[\x20-\x7e]*$/.test(subject) ? subject : `=?UTF-8?B?${base64(subject)}?=`}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: <${messageId}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...(base64(text).match(/.{1,76}/g) ?? []),
  ].join('\r\n');
}
