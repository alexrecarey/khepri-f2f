// The updater's pages, behind Cloudflare Access (set up outside the repo;
// README "The army updater"):
//
//   GET  /                     the status: what is live, the last check,
//                              the last report, the emails not sent yet
//   GET  /reports/<id>.json    a report as stored
//   POST /check                asks for a check now (check.js), which runs
//                              on its own (index.js): the page can close
//
// A GET only reads: nothing that writes answers one. A POST from another
// site's page (its Origin) is refused, so a page the owner visits can't
// start checks with the owner's Access session; so is one Access didn't
// let through (access.js), and one sooner than check.js manualFrom, which
// the check refuses too.
import {LIVE, SNAPSHOT_ID, liveSnapshot} from '../src/pipeline/snapshot.js';
import {MANUAL_GAP_MS, isRunning, lastState, manualFrom, reader, reportKey} from './check.js';
import {utcTime} from './report.js';

const REPORT = /^\/reports\/([^/]+)\.json$/;

/**
 * What the Worker hands the pages.
 * @typedef {object} Pages
 * @property {import('./check.js').Bucket} bucket
 * @property {() => Date} now
 * @property {(request: Request) => Promise<boolean>} fromAccess whether Cloudflare Access let the request through (access.js)
 * @property {() => Promise<void>} start asks for a check, which runs after the answer (index.js)
 */

/** @param {string} s */
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const text = (/** @type {string} */ body, status = 200) => new Response(body, {status, headers: {'content-type': 'text/plain; charset=utf-8'}});
/**
 * A page of the updater's: `body` is HTML, escaped where it must be.
 * @param {string} body
 * @param {number} [status]
 * @param {Record<string, string>} [headers]
 */
const page = (body, status = 200, headers = {}) => new Response(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Army updater</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.4}</style></head>
<body>
<h1>Army updater</h1>
${body}
</body>
</html>
`, {status, headers: {'content-type': 'text/html; charset=utf-8', ...headers}});

/**
 * What live.json names, worded; a broken one says what is wrong.
 * @param {import('./check.js').Bucket} bucket
 */
async function liveLine(bucket) {
  if (await bucket.get(LIVE) === null) return 'Nothing: R2 has no live.json.';
  try {
    const {id, manifest} = await liveSnapshot(reader(bucket));
    return `Snapshot ${id}, downloaded ${manifest.fetchedAt}.`;
  } catch (e) {
    return `live.json can't be read: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/**
 * The last check's outcome, worded.
 * @param {import('./check.js').State} state
 * @param {Date} now
 */
function outcomeLine(state, now) {
  const runs = isRunning(state, now);
  switch (state.outcome) {
    case 'unchanged': return `nothing new since snapshot ${state.baseline}.`;
    case 'changed': return 'new files: a new snapshot and a report.';
    case 'failed': return state.snapshot ? `it failed while it finished snapshot ${state.snapshot}: see the report. The next check finishes it.`
      : 'it failed: see the report.';
    case 'checking': return runs ? 'asking the Army API: it is still running.'
      : 'it was stopped (out of memory or CPU time) before it finished: the next check finishes what it left.';
    case 'building': return runs ? `building and checking the new snapshot ${state.snapshot}.`
      : `it was stopped (out of memory or CPU time) while it built snapshot ${state.snapshot}: the next check reports it.`;
  }
}

/**
 * The status page.
 * @param {Pages} io
 */
async function statusPage({bucket, now}) {
  const state = await lastState(bucket);
  const last = state
    ? `<p>${escapeHtml(state.checkedAt)}: ${escapeHtml(outcomeLine(state, now()))}</p>`
    : '<p>None yet.</p>';
  const link = (/** @type {string} */ id) => `<a href="/reports/${escapeHtml(id)}.json">${escapeHtml(id)}</a>`;
  const report = state?.report
    ? `<p>${link(state.report)}: ${escapeHtml(state.subject ?? '')}</p>` +
      (state.unsent.length ? `<p>Emails not sent yet: ${state.unsent.map(link).join(', ')}${state.mailError ? ` (last failure: ${escapeHtml(state.mailError)})` : ''}. ` +
        'The next check sends them again, oldest first.</p>' : '')
    : '<p>None yet.</p>';
  return page(`<p>Checks Corvus Belli's Army files once a day and reports what changed. Report-only: it never changes what production builds.</p>
<h2>Live</h2>
<p>${escapeHtml(await liveLine(bucket))}</p>
<h2>Last check</h2>
${last}
<h2>Last report</h2>
${report}
<form method="post" action="/check"><button>Check now</button> (a new release takes a minute or two)</form>`);
}

/**
 * POST /check: a check started, or why not.
 * @param {Request} request
 * @param {Pages} io
 */
async function startCheck(request, io) {
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== new URL(request.url).origin) return text('Not from this site', 403);
  if (!await io.fromAccess(request)) return text('Not let through by Cloudflare Access', 403);
  const from = manualFrom(await lastState(io.bucket));
  const wait = from - io.now().getTime();
  if (wait > 0) {
    return page(`<p>Not now: a check began less than ${MANUAL_GAP_MS / 60_000} minutes ago, or still runs. The next can start at ${escapeHtml(utcTime(new Date(from).toISOString()))}.</p>
<p><a href="/">Back to the status</a></p>`, 429, {'retry-after': String(Math.ceil(wait / 1000))});
  }
  await io.start();
  return page(`<p>Check started. It runs on its own, so this page can be closed: the status page shows how it goes, and a report comes by email.</p>
<p><a href="/">Back to the status</a></p>`, 202);
}

/**
 * @param {Request} request
 * @param {Pages} io
 */
export async function handle(request, io) {
  const url = new URL(request.url);
  const reading = request.method === 'GET' || request.method === 'HEAD';
  if (url.pathname === '/' && reading) return statusPage(io);
  const report = REPORT.exec(url.pathname);
  if (report && reading) {
    const stored = SNAPSHOT_ID.test(report[1]) ? await io.bucket.get(reportKey(report[1])) : null;
    return stored === null ? text('No such report', 404) : new Response(stored, {headers: {'content-type': 'application/json; charset=utf-8'}});
  }
  if (url.pathname === '/check') {
    if (request.method !== 'POST') return new Response('Use POST', {status: 405, headers: {allow: 'POST'}});
    return startCheck(request, io);
  }
  return text('Not found', 404);
}
