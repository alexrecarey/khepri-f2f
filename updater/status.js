// The updater's pages, behind Cloudflare Access (set up outside the repo;
// README "The army updater"):
//
//   GET  /                     the status: what is live, the last check,
//                              the last report, the emails not sent yet
//   GET  /reports/<id>.json    a report as stored
//   POST /check                asks for a check now (check.js), which runs
//                              on its own (index.js): the page can close
//   POST /rebuild              asks main's deploy hook for a production
//                              build (deploy.js), once, then sends the
//                              browser back to the status, which shows it
//
// A GET only reads: nothing that writes answers one. A POST from another
// site's page (its Origin) is refused, so a page the owner visits can't
// start checks or builds with the owner's Access session; so is one Access
// didn't let through (access.js), and a check sooner than check.js
// manualFrom, which the check refuses too.
import {LIVE, SNAPSHOT_ID, liveSnapshot} from '../src/pipeline/snapshot.js';
import {MANUAL_GAP_MS, RUN_MS, isRunning, lastState, manualFrom, message, reader, reportKey} from './check.js';
import {lastDeploy} from './deploy.js';
import {utcTime} from './report.js';

const REPORT = /^\/reports\/([^/]+)\.json$/;

/**
 * What the Worker hands the pages.
 * @typedef {object} Pages
 * @property {import('./check.js').Bucket} bucket
 * @property {() => Date} now
 * @property {(request: Request) => Promise<boolean>} fromAccess whether Cloudflare Access let the request through (access.js)
 * @property {() => Promise<void>} start asks for a check, which runs after the answer (index.js)
 * @property {() => ReturnType<typeof import('./deploy.js').rebuild>} rebuild asks for a production build
 *   and records it, or says why not (deploy.js rebuild)
 * @property {(promise: Promise<unknown>) => void} waitUntil keeps the Worker running until `promise`
 *   settles, even once the tab that asked is closed (ctx.waitUntil)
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
    return `live.json can't be read: ${message(e)}`;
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
    case 'failed': return state.snapshot ? `it failed while it finished what the check ${state.snapshot} left (its snapshot, or a report that it left none whole): ` +
      'see the report. The next check finishes it.'
      : 'it failed: see the report.';
    case 'checking': return runs ? 'asking the Army API: it is still running.'
      : `it was stopped (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU time) before it finished: the next check finishes what it left.`;
    case 'building': return runs ? `building and checking the new snapshot ${state.snapshot}.`
      : `it was stopped (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU time) while it built snapshot ${state.snapshot}: the next check reports it.`;
  }
}

/**
 * When a production build was asked for and what became of it, worded.
 * @param {import('./deploy.js').Deploy} deploy
 */
function deployLine({at, build, status, code, snapshot}) {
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
  const deploy = await lastDeploy(bucket);
  const build = deploy ? `<p>${escapeHtml(deployLine(deploy))}</p>` : '<p>None asked for from here yet.</p>';
  return page(`<p>Checks Corvus Belli's Army files once a day and reports what changed. Report-only: it never makes a snapshot live. "Rebuild now" builds production again, from main and the snapshot live.json names.</p>
<h2>Live</h2>
<p>${escapeHtml(await liveLine(bucket))}</p>
<h2>Last check</h2>
${last}
<h2>Last report</h2>
${report}
<form method="post" action="/check"><button>Check now</button> (a new release takes a minute or two)</form>
<h2>Production build</h2>
${build}
<form method="post" action="/rebuild"><button>Rebuild now</button> (Workers Builds builds and deploys main: a few minutes)</form>`);
}

const back = '<p><a href="/">Back to the status</a></p>';

/**
 * Why a POST is refused (another site's page, or past Access), or null.
 * @param {Request} request
 * @param {Pages} io
 */
async function refusal(request, io) {
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== new URL(request.url).origin) return text('Not from this site', 403);
  if (!await io.fromAccess(request)) return text('Not let through by Cloudflare Access', 403);
  return null;
}

/**
 * POST /check: a check started, or why not.
 * @param {Request} request
 * @param {Pages} io
 */
async function startCheck(request, io) {
  const refused = await refusal(request, io);
  if (refused) return refused;
  const from = manualFrom(await lastState(io.bucket));
  const wait = from - io.now().getTime();
  if (wait > 0) {
    return page(`<p>Not now: a check began less than ${MANUAL_GAP_MS / 60_000} minutes ago, or still runs. The next can start at ${escapeHtml(utcTime(new Date(from).toISOString()))}.</p>
${back}`, 429, {'retry-after': String(Math.ceil(wait / 1000))});
  }
  await io.start();
  return page(`<p>Check started. It runs on its own, so this page can be closed: the status page shows how it goes, and a report comes by email.</p>
${back}`, 202);
}

/**
 * POST /rebuild: a production build asked for, once, then back to the
 * status page, which shows how the hook answered (a reload there asks for
 * no second build); or why it wasn't asked for. Pressing again is the
 * retry.
 * @param {Request} request
 * @param {Pages} io
 */
async function startBuild(request, io) {
  const refused = await refusal(request, io);
  if (refused) return refused;
  const asked = io.rebuild();
  // A closed tab cancels the request, which could stop it after the POST
  // and before the record's put: the runtime sees it through, and logs a
  // record it couldn't put (R2's error only: the hook never reaches it).
  io.waitUntil(asked.catch((e) => console.error('Rebuild asked, its record not written:', message(e))));
  const answer = await asked;
  if ('refused' in answer) return page(`<p>Not started: ${escapeHtml(answer.refused)}</p>\n${back}`, 502);
  return new Response(null, {status: 303, headers: {location: '/'}});
}

// What each POST does.
const POSTS = new Map([['/check', startCheck], ['/rebuild', startBuild]]);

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
  const post = POSTS.get(url.pathname);
  if (post) {
    if (request.method !== 'POST') return new Response('Use POST', {status: 405, headers: {allow: 'POST'}});
    return post(request, io);
  }
  return text('Not found', 404);
}
