// What a check found, worded for the owner: the changes since the live
// snapshot counted and named (changeSummary, kept in the report), the email
// (reportMail) and the message the Worker sends it as (mimeMessage).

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
    subject: `Army data: new ${release}, checks ${checks}`,
    text: [
      `Corvus Belli's Army files changed: the army updater found it at ${utcTime(report.checkedAt)}.`,
      '',
      `New snapshot: ${report.snapshot} (raw/${report.snapshot}/ in R2 khepri-army), ${report.changedFiles.length} file(s) changed since ${report.baseline ?? 'no snapshot'}.`,
      `Corvus Belli's version: ${report.version ?? 'unknown'}.`,
      `Not live: production still builds ${report.live ?? 'what live.json names'}. To release it, run yarn fetch-army --publish from main, then POST to main's deploy hook (README, "Updating the Army data").`,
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
