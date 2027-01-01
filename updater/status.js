// The updater's pages, behind Cloudflare Access (set up outside the repo;
// README "The army updater"):
//
//   GET  /                     the status (page/statusPage.js): first,
//                              whether all is well, and what needs the
//                              owner, with its button (page/glance.js);
//                              then what is live and how it got there,
//                              auto-live, the last check, the last
//                              snapshot checked again once the code
//                              changed (recheck.js), the last
//                              report, the emails not sent yet, the last
//                              production build asked for and how it ended,
//                              and the whole snapshots R2 keeps, newest
//                              first, SNAPSHOTS_PAGE at a time, each with
//                              "Make live" behind a second tap
//   GET  /?from=<id>           the same, its snapshots from <id> down
//   GET  /reports/<id>.json    a report as stored
//   POST /check                asks for a check now (check.js), which runs
//                              on its own (index.js): the page can close
//   POST /rebuild              asks main's deploy hook for a production
//                              build (deploy.js), once, then sends the
//                              browser back to the status, which shows it
//   POST /pause, /resume       auto-live off or on (release.js SWITCH),
//                              then back to the status
//   POST /live                 "Make live" of the snapshot the form names
//                              (make.js), with when it was pressed and
//                              what live.json named then, which runs on
//                              its own, as a check does; refused while a
//                              check runs
//
// A GET only reads: nothing that writes answers one. A POST from another
// site's page (its Origin) is refused, so a page the owner visits can't
// start checks or builds, or turn auto-live on, with the owner's Access
// session; so is one Access didn't let through (access.js), a check
// sooner than check.js manualFrom, which the check refuses too, and a make
// while the lock is taken (make.js makeBlocked). Every page is one
// response, with no script and nothing from another host (page/html.js).
import {SNAPSHOT_ID, snapshotKey} from '../src/pipeline/snapshot.js';
import {MANUAL_GAP_MS, lastState, manualFrom} from './check.js';
import {makeBlocked} from './make.js';
import {message, reportKey} from './r2.js';
import {readLive, rollsBack, setSwitch} from './release.js';
import {utcTime} from './report.js';
import {escapeHtml, page, reply} from './page/html.js';
import {statusPage} from './page/statusPage.js';

const REPORT = /^\/reports\/([^/]+)\.json$/;

/**
 * What the Worker hands the pages.
 * @typedef {object} Pages
 * @property {import('./check.js').Bucket} bucket
 * @property {() => Date} now
 * @property {(request: Request) => Promise<boolean>} fromAccess whether Cloudflare Access let the request through (access.js)
 * @property {() => Promise<void>} start asks for a check, which runs after the answer (index.js)
 * @property {(press: import('./make.js').Make) => Promise<void>} make asks for "Make live" (make.js), which runs after the answer
 * @property {() => ReturnType<typeof import('./deploy.js').rebuild>} rebuild asks for a production build
 *   and records it, or says why not (deploy.js rebuild)
 * @property {(promise: Promise<unknown>) => void} waitUntil keeps the Worker running until `promise`
 *   settles, even once the tab that asked is closed (ctx.waitUntil)
 * @property {boolean} hasHook whether the Worker has its deploy hook (the secret DEPLOY_HOOK)
 */

const text = (/** @type {string} */ body, status = 200) => new Response(body, {status, headers: {'content-type': 'text/plain; charset=utf-8'}});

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
    return page(reply(`<p>Not now: a check began less than ${MANUAL_GAP_MS / 60_000} minutes ago, or a check or "Make live" still runs. The next can start at ${escapeHtml(utcTime(new Date(from).toISOString()))}.</p>`), 429, {'retry-after': String(Math.ceil(wait / 1000))});
  }
  await io.start();
  return page(reply(`<p>Check started. It runs on its own, so this page can be closed: the status page shows how it goes, and a report comes by email.</p>`), 202);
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
  if ('refused' in answer) return page(reply(`<p>Not started: ${escapeHtml(answer.refused)}</p>`), 502);
  return new Response(null, {status: 303, headers: {location: '/'}});
}

/**
 * POST /live: "Make live" of the snapshot the form names, asked for, or why
 * not: no such whole snapshot, the lock taken (409, with until when a check
 * runs), or it is live already. No gap since the last check: it never asks
 * Corvus Belli.
 * @param {Request} request
 * @param {Pages} io
 */
async function startMake(request, io) {
  const refused = await refusal(request, io);
  if (refused) return refused;
  const {bucket} = io;
  const snapshot = (await request.formData().catch(() => null))?.get('snapshot');
  if (typeof snapshot !== 'string' || !SNAPSHOT_ID.test(snapshot) || await bucket.get(snapshotKey(snapshot, 'manifest')) === null) {
    return page(reply(`<p>Not made live: R2 holds no whole snapshot of that name.</p>`), 404);
  }
  const blocked = makeBlocked(await lastState(bucket), io.now());
  if (blocked && 'runs' in blocked) {
    const wait = blocked.runs - io.now().getTime();
    return page(reply(`<p>Not now: a check or "Make live" runs. Try again once it is done: by ${escapeHtml(utcTime(new Date(blocked.runs).toISOString()))} at the latest.</p>`), 409, {'retry-after': String(Math.ceil(wait / 1000))});
  }
  if (blocked) return page(reply(`<p>Not now: ${escapeHtml(blocked.refused)}</p>`), 409);
  const {live} = await readLive(bucket);
  if (live === snapshot) return page(reply(`<p>Snapshot ${escapeHtml(snapshot)} is live already. "Rebuild now" builds production from it again.</p>`), 409);
  await io.make({make: snapshot, at: io.now().toISOString(), live, tries: 0});
  const older = !rollsBack(snapshot, live) ? ''
    : ` ${live === null ? 'R2 has no live snapshot it can read' : `It is older than the live snapshot, ${escapeHtml(live)}`}: once its checks pass, auto-live ` +
      'is paused too, so Corvus Belli\'s next release waits for "Resume".';
  return page(reply(`<p>Making snapshot ${escapeHtml(snapshot)} live: the updater builds and checks it again with its code first (a minute or two), then makes it live in R2 and asks for a production build, or says why not.${older} It runs on its own, so this page can be closed: an email says how it went, and so does the status page.</p>`), 202);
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
const POSTS = new Map([['/check', startCheck], ['/rebuild', startBuild], ['/pause', turn(false)], ['/resume', turn(true)], ['/live', startMake]]);

/**
 * @param {Request} request
 * @param {Pages} io
 */
export async function handle(request, io) {
  const url = new URL(request.url);
  const reading = request.method === 'GET' || request.method === 'HEAD';
  if (url.pathname === '/' && reading) {
    const from = url.searchParams.get('from');
    if (from !== null && !SNAPSHOT_ID.test(from)) return text('Not a snapshot id', 400);
    return statusPage(io, from);
  }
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
