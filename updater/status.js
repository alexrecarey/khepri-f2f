// The updater's pages, behind Cloudflare Access (set up outside the repo;
// README "The army updater"): the Worker itself asks no one who they are.
//
//   GET  /                     the status: what is live, the last check,
//                              the last report
//   GET  /reports/<id>.json    a report as stored
//   POST /check                a check now (check.js), then back to /
//
// A GET only reads: nothing that writes answers one. A POST from another
// site's page (its Origin) is refused, so a page the owner visits can't
// start checks with the owner's Access session.
import {LIVE, SNAPSHOT_ID, liveSnapshot, snapshotId} from '../src/pipeline/snapshot.js';
import {check, lastState, reader, reportKey} from './check.js';

const REPORT = /^\/reports\/([^/]+)\.json$/;

/** @param {string} s */
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (/** @type {string} */ body, status = 200) => new Response(body, {status, headers: {'content-type': 'text/html; charset=utf-8'}});
const text = (/** @type {string} */ body, status = 200) => new Response(body, {status, headers: {'content-type': 'text/plain; charset=utf-8'}});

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
 * The status page.
 * @param {import('./check.js').Bucket} bucket
 */
async function statusPage(bucket) {
  const state = await lastState(bucket);
  const outcome = state && {
    unchanged: `nothing new since snapshot ${state.baseline}.`,
    changed: 'new files: a new snapshot and a report.',
    failed: 'it failed: see the report.',
    building: `building and checking the new snapshot ${snapshotId(state.checkedAt)}. If this stays, the check was stopped ` +
      '(out of memory or CPU time), and the next one reports it.',
  }[state.outcome];
  const last = state
    ? `<p>${escapeHtml(state.checkedAt)}: ${escapeHtml(outcome ?? '')}</p>`
    : '<p>None yet.</p>';
  const report = state?.report
    ? `<p><a href="/reports/${escapeHtml(state.report)}.json">${escapeHtml(state.report)}</a>: ${escapeHtml(state.subject ?? '')}</p>` +
      (state.mailError ? `<p>Its email was not sent: ${escapeHtml(state.mailError)}</p>` : '')
    : '<p>None yet.</p>';
  return html(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Army updater</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.4}</style></head>
<body>
<h1>Army updater</h1>
<p>Checks Corvus Belli's Army files once a day and reports what changed. Report-only: it never changes what production builds.</p>
<h2>Live</h2>
<p>${escapeHtml(await liveLine(bucket))}</p>
<h2>Last check</h2>
${last}
<h2>Last report</h2>
${report}
<form method="post" action="/check"><button>Check now</button> (a new release takes a minute or two)</form>
</body>
</html>
`);
}

/**
 * @param {Request} request
 * @param {import('./check.js').IO} io
 */
export async function handle(request, io) {
  const url = new URL(request.url);
  const reading = request.method === 'GET' || request.method === 'HEAD';
  if (url.pathname === '/' && reading) return statusPage(io.bucket);
  const report = REPORT.exec(url.pathname);
  if (report && reading) {
    const stored = SNAPSHOT_ID.test(report[1]) ? await io.bucket.get(reportKey(report[1])) : null;
    return stored === null ? text('No such report', 404) : new Response(stored, {headers: {'content-type': 'application/json; charset=utf-8'}});
  }
  if (url.pathname === '/check') {
    if (request.method !== 'POST') return new Response('Use POST', {status: 405, headers: {allow: 'POST'}});
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== url.origin) return text('Not from this site', 403);
    await check(io);
    return Response.redirect(new URL('/', url).href, 303);
  }
  return text('Not found', 404);
}
