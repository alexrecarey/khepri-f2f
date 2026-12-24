// What a check found, worded for the owner: the changes since the live
// snapshot counted and named (changeSummary, kept in the report), the email
// (reportMail), whether it was made live (releaseLines; release.js) and the
// message the Worker sends it as (mimeMessage). Made live is "live in R2,
// production build <id> started", never "is live": the build may fail.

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

// Each group's lines the email lists; the report has them all.
const MAX_LINES = 25;
const indent = (/** @type {string[]} */ lines) => lines.map((l) => `  ${l}`);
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
const HELD = {
  checks: 'its checks do not pass.',
  unknown: 'what changed since the live snapshot is not known (no live.json, or the diff failed), so nothing says what it would change.',
  moved: 'live.json changed while it was checked or made live (published by hand?).',
  older: 'it is not newer than every snapshot made live: auto-live never goes back to one, so a rollback sticks.',
  paused: 'auto-live is paused ("Resume" on the status page turns it on).',
  'no-hook': 'the Worker has no deploy hook (the secret DEPLOY_HOOK) to build production with.',
};

/**
 * What the email says of live.json: made live and the build asked for, or
 * held and why (each new snapshot's report says one: check.js).
 * @param {Report} report a new snapshot's
 */
function releaseLines({release, snapshot, check}) {
  const byHand = 'To release it by hand, run yarn fetch-army --publish from main, then press "Rebuild now" (README, "Updating the Army data").';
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
    return [`Not live: ${why} ${builds}${release.held === 'checks' ? '' : ` ${byHand}`}`];
  }
  return [
    `Live in R2: live.json names ${snapshot} (it named ${release.from}).`,
    release.deploy ? deployLine(release.deploy) : 'No production build was asked for: the Worker has no deploy hook. The next check that has one asks for it.',
    ...(release.deploy?.status === 'not-started' ? ['The next check asks for it again, until the hook takes one.'] : []),
  ];
}

/** @param {SummaryGroup[]} summary */
const summaryText = (summary) => summary.flatMap((g) => [
  `${g.title}: ${g.count}`,
  ...indent(g.lines.slice(0, MAX_LINES)),
  ...(g.lines.length > MAX_LINES ? [`  ... and ${g.lines.length - MAX_LINES} more (in the report)`] : []),
]);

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
      ...indent([...(report.check?.errors ?? []), ...(report.check?.warnings ?? [])]),
      '',
      ...(report.summary ? [`What changed since the live snapshot (${report.live}):`, ...indent(report.summary.length ? summaryText(report.summary) : ['Nothing the calculator reads.'])]
        : [report.error ?? 'No live snapshot to compare with.']),
      '',
      where,
    ].join('\n'),
  };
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
