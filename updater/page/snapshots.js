// The status page's snapshots (statusPage.js): every whole snapshot R2
// keeps, newest first, SNAPSHOTS_PAGE at a time. A row says when it was
// downloaded, what its check said when it was found (its report,
// reports/<id>.json) and what the last re-check (the state's: recheck.js)
// said, if it checked this one again and finished; and "Make live", with
// what it does, or that it is live. "Make live" takes a second tap: the
// first opens a <details> (no script) with the form, as the updater takes
// it, and what it does.
import {snapshotId, wholeSnapshots} from '../../src/pipeline/snapshot.js';
import {utcTime} from '../report.js';
import {escapeHtml, sig} from './html.js';
import {makeDoes} from './lines.js';
import {SAID_LOOK} from './looks.js';
import {snapshotChecks} from './read.js';

// How many snapshots a page of the status lists.
export const SNAPSHOTS_PAGE = 20;
// The columns, and the label each cell has on a phone, where a row is a card.
const COLUMNS = ['Snapshot', 'Downloaded', 'Corvus Belli\'s version', 'Its check, when found'];

/**
 * What a check said, linked to its report when there is one.
 * @param {import('./glance.js').ChecksSaid['found']} said
 * @param {string | null} report its id
 */
function saidLink(said, report) {
  const {tone, word} = SAID_LOOK[said];
  const words = `${sig(tone)}${word}`;
  return report === null ? `<span class="vd st-${tone}">${words}</span>` : `<a class="vd st-${tone}" href="/reports/${escapeHtml(report)}.json">${words}</a>`;
}

/**
 * "Make live" of `id`, behind its second tap, and what it does against
 * `live`, what live.json names (makeDoes); here and on the first screen
 * (hero.js).
 * @param {string} id
 * @param {string | null} live
 */
export function makeLive(id, live) {
  const [snapshot, does] = [escapeHtml(id), escapeHtml(makeDoes(id, live))];
  return `<details class="arm"><summary class="btn danger">${sig('warn')}<span class="when-shut">Make live<span class="vh"> ${snapshot}</span></span>` +
    '<span class="when-open">Cancel</span></summary>\n' +
    `<div class="arm-body"><p><strong>This changes production.</strong> Once its checks pass again, snapshot <span class="id">${snapshot}</span> is made ` +
    `live in R2 and a production build is asked for (${does}).</p>\n` +
    `<form method="post" action="/live"><input type="hidden" name="snapshot" value="${snapshot}"><button class="btn danger solid">Confirm make live</button></form>` +
    `</div></details><span class="does">${does}</span>`;
}

/**
 * A whole snapshot's row.
 * @param {import('../check.js').Bucket} bucket
 * @param {import('../../src/pipeline/snapshot.js').Snapshot} snapshot
 * @param {string | null} live what live.json names
 * @param {import('../check.js').Recheck} [recheck]
 */
async function snapshotRow(bucket, {id, manifest}, live, recheck) {
  const {report, said} = await snapshotChecks(bucket, id, recheck);
  const again = said.again && recheck ? `<span class="again">; checked again:</span> ${saidLink(said.again, snapshotId(recheck.at))}` : '';
  const cells = [
    escapeHtml(utcTime(manifest.fetchedAt)),
    report?.version ? `<span class="id">${escapeHtml(report.version)}</span>` : '—',
    // One box: on a phone, a cell is a grid of its label and its content.
    `<div>${saidLink(said.found, report ? id : null)}${again}</div>`,
  ];
  return `<tr${id === live ? ' class="is-live"' : ''}><td class="sid">${escapeHtml(id)}</td>` +
    cells.map((c, i) => `<td data-l="${escapeHtml(COLUMNS[i + 1])}">${c}</td>`).join('') +
    `<td class="cta">${id === live ? `<strong class="livebadge">${sig('ok')}Live</strong>` : makeLive(id, live)}</td></tr>`;
}

/**
 * The whole snapshots R2 keeps, from `from` down (null: the newest), a page
 * of them, with the links to the others; one whose manifest can't be read
 * says why, where it falls, and hides none older (wholeSnapshots onBroken).
 * @param {import('../check.js').Bucket} bucket
 * @param {string | null} from
 * @param {string | null} live what live.json names (glance.js liveNamed)
 * @param {import('../check.js').Recheck} [recheck] the last snapshot checked again (the state's)
 */
export async function snapshotsList(bucket, from, live, recheck) {
  /** @type {string[]} */
  const rows = [];
  /** @type {string | null} */
  let next = null;
  let listed = 0;
  const onBroken = (/** @type {string} */ id, /** @type {Error} */ e) => {
    rows.push(`<tr class="broken"><td class="sid">${escapeHtml(id)}</td><td colspan="4">Its manifest can't be read, so it can't be made live: ${escapeHtml(e.message)}</td></tr>`);
  };
  for await (const snapshot of wholeSnapshots(bucket, {from, onBroken})) {
    // One more than a page: the first of the next.
    if (listed === SNAPSHOTS_PAGE) {
      next = snapshot.id;
      break;
    }
    listed++;
    rows.push(await snapshotRow(bucket, snapshot, live, recheck));
  }
  const pages = [...(from ? ['<a class="btn" href="/"><span aria-hidden="true">← </span>Newest snapshots</a>'] : []),
    ...(next ? [`<a class="btn" href="/?from=${escapeHtml(next)}">Older snapshots<span aria-hidden="true"> →</span></a>`] : [])];
  return (rows.length ? `<table class="snaps">
<thead><tr>${COLUMNS.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('')}<th scope="col"><span class="vh">Make live</span></th></tr></thead>
<tbody>
${rows.join('\n')}
</tbody></table>` : `<p class="empty">None${from ? ` from ${escapeHtml(from)} down` : ''}.</p>`) +
    (pages.length ? `\n<nav class="pager" aria-label="Snapshot pages">${pages.join('\n')}</nav>` : '');
}
