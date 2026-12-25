// The updater's pages, behind Cloudflare Access (set up outside the repo;
// README "The army updater"):
//
//   GET  /                     the status: what is live and how it got
//                              there, auto-live, the last check, the last
//                              report, the emails not sent yet, the last
//                              production build asked for and how it ended
//   GET  /reports/<id>.json    a report as stored
//   POST /check                asks for a check now (check.js), which runs
//                              on its own (index.js): the page can close
//   POST /rebuild              asks main's deploy hook for a production
//                              build (deploy.js), once, then sends the
//                              browser back to the status, which shows it
//   POST /pause, /resume       auto-live off or on (release.js SWITCH),
//                              then back to the status
//
// A GET only reads: nothing that writes answers one. A POST from another
// site's page (its Origin) is refused, so a page the owner visits can't
// start checks or builds, or turn auto-live on, with the owner's Access
// session; so is one Access didn't let through (access.js), and a check
// sooner than check.js manualFrom, which the check refuses too.
import {LIVE, SNAPSHOT_ID, liveSnapshot} from '../src/pipeline/snapshot.js';
import {MANUAL_GAP_MS, RUN_MS, isRunning, lastState, manualFrom} from './check.js';
import {lastDeploy} from './deploy.js';
import {buildOutcomeLine} from './events.js';
import {message, reader, reportKey} from './r2.js';
import {SWITCH, landed, liveLog, setSwitch, switchOf} from './release.js';
import {deployLine, utcTime} from './report.js';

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
 * @property {boolean} hasHook whether the Worker has its deploy hook (the secret DEPLOY_HOOK)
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
 * A flip under way, worded. Once live.json named it, the log's last entry
 * (the line before) says so, and only its report is to come (release.js
 * makeLive).
 * @param {import('./release.js').Pending} pending
 * @param {import('./release.js').Entry[]} log
 */
const pendingLine = (pending, log) => (landed(log, pending)
  ? 'Its report is not written yet. If no check runs now, the next writes it and asks for its build, unless one was; a publish by hand since stays, and holds it.'
  : `Being made live since ${utcTime(pending.at)}: snapshot ${pending.to}, after ${pending.from}. If no check runs now, the next finishes it if live.json names it; ` +
    'else it decides again, and holds it if a rule does.');

/**
 * How live.json came to name what it does, and a flip under way, worded
 * (release.js LIVE_LOG); a log that can't be read says what is wrong.
 * @param {import('./check.js').Bucket} bucket
 */
async function logLines(bucket) {
  try {
    const {pending, log} = await liveLog(bucket);
    const last = log.at(-1);
    return [
      ...(last ? [last.by === 'hand' ? `Snapshot ${last.to} was published by hand: the check of ${utcTime(last.at)} saw it.`
        : `Snapshot ${last.to} was made live by the updater at ${utcTime(last.at)}${last.from ? `, after ${last.from}` : ''}.`] : []),
      ...(pending ? [pendingLine(pending, log)] : []),
    ];
  } catch (e) {
    return [message(e)];
  }
}

/**
 * Auto-live, on or off, worded.
 * @param {import('./release.js').Switch | null} on the switch
 * @param {boolean} there whether R2 has a switch, read or not
 * @param {boolean} hasHook
 */
function switchLine(on, there, hasHook) {
  const line = !on ? (there ? `Off: ${SWITCH} can't be read. "Resume" writes it again, on.` : `Off: it has never been turned on (R2 has no ${SWITCH}). "Resume" turns it on.`)
    : on.on ? `On since ${utcTime(on.at)} (${on.why}): a release that passes every check is made live in R2, and production is built from it.`
      : `Paused since ${utcTime(on.at)} (${on.why}): a release is reported, not made live, until "Resume".`;
  return hasHook ? line : `${line} The Worker has no deploy hook (the secret DEPLOY_HOOK), so every release is held until it has one.`;
}

/**
 * The status page.
 * @param {Pages} io
 */
async function statusPage({bucket, now, hasHook}) {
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
  // How it ended, once Workers Builds said so (events.js).
  const build = deploy ? [deployLine(deploy), ...(deploy.outcome ? [buildOutcomeLine(deploy.outcome)] : [])].map((l) => `<p>${escapeHtml(l)}</p>`).join('\n')
    : '<p>None asked for from here yet.</p>';
  const switchText = await bucket.get(SWITCH);
  const on = switchOf(switchText);
  const live = [await liveLine(bucket), ...await logLines(bucket)].map((l) => `<p>${escapeHtml(l)}</p>`).join('\n');
  return page(`<p>Checks Corvus Belli's Army files once a day and reports what changed. While auto-live is on, a release that passes every check is made live in R2 (live.json) and main's deploy hook builds production from it. "Rebuild now" builds production again, from main and the snapshot live.json names.</p>
<h2>Live</h2>
${live}
<h2>Auto-live</h2>
<p>${escapeHtml(switchLine(on, switchText !== null, hasHook))}</p>
<form method="post" action="/${on?.on ? 'pause' : 'resume'}"><button>${on?.on ? 'Pause' : 'Resume'}</button></form>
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

/**
 * POST /pause or /resume: auto-live off or on, then back to the status
 * page, which says so.
 * @param {boolean} on
 */
const turn = (on) => async (/** @type {Request} */ request, /** @type {Pages} */ io) => {
  const refused = await refusal(request, io);
  if (refused) return refused;
  await setSwitch(io.bucket, on, io.now());
  return new Response(null, {status: 303, headers: {location: '/'}});
};

// What each POST does.
const POSTS = new Map([['/check', startCheck], ['/rebuild', startBuild], ['/pause', turn(false)], ['/resume', turn(true)]]);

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
