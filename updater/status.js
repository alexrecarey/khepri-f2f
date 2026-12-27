// The updater's pages, behind Cloudflare Access (set up outside the repo;
// README "The army updater"):
//
//   GET  /                     the status: what is live and how it got
//                              there, auto-live, the last check, the last
//                              snapshot checked again once the code
//                              changed (recheck.js), the last
//                              report, the emails not sent yet, the last
//                              production build asked for and how it ended,
//                              and the whole snapshots R2 keeps, newest
//                              first, SNAPSHOTS_PAGE at a time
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
// while the lock is taken (make.js makeBlocked).
import {LIVE, SNAPSHOT_ID, liveSnapshot, snapshotId, snapshotKey, wholeSnapshots} from '../src/pipeline/snapshot.js';
import {MANUAL_GAP_MS, RUN_MS, checkRuns, lastState, makeRunsUntil, manualFrom} from './check.js';
import {lastDeploy} from './deploy.js';
import {buildOutcomeLine} from './events.js';
import {makeBlocked} from './make.js';
import {VerdictSchema, message, reader, reportKey, stored} from './r2.js';
import {SWITCH, landed, liveLog, readLive, rollsBack, setSwitch, switchOf} from './release.js';
import {deployLine, utcTime} from './report.js';

const REPORT = /^\/reports\/([^/]+)\.json$/;
// How many snapshots a page of the status lists.
export const SNAPSHOTS_PAGE = 20;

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
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.4}th,td{text-align:left;padding:.1rem .5rem .1rem 0}form{margin:0}button{white-space:nowrap}</style></head>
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
 * The last check's outcome, worded: a "Make live" that runs since is no
 * check (makingLines says it).
 * @param {import('./check.js').State} state
 * @param {Date} now
 */
function outcomeLine(state, now) {
  const runs = checkRuns(state, now);
  switch (state.outcome) {
    case 'unchanged': return `nothing new since snapshot ${state.baseline}.`;
    case 'changed': return 'new files: a new snapshot and a report.';
    case 'failed': return state.snapshot ? `it failed while it finished what the check ${state.snapshot} left (its snapshot, or a report that it left none whole): ` +
      'see the report. The next check finishes it.'
      : 'it failed: see the report.';
    case 'checking': return runs ? (state.recheck?.at === state.checkedAt && state.recheck.passed === null
      ? `nothing new; checking snapshot ${state.recheck.snapshot} again with the updater's new code: it is still running.` : 'asking the Army API: it is still running.')
      : `it was stopped (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU time) before it finished: the next check finishes what it left.`;
    case 'building': return runs ? `building and checking the new snapshot ${state.snapshot}.`
      : `it was stopped (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU time) while it built snapshot ${state.snapshot}: the next check reports it.`;
  }
}

/**
 * The last snapshot checked again once the updater's code changed
 * (recheck.js), worded; none while its check still runs (outcomeLine says
 * it), or before the first.
 * @param {import('./check.js').State} state
 * @param {Date} now
 * @returns {string | null}
 */
function recheckLine(state, now) {
  const {recheck} = state;
  if (!recheck || (recheck.at === state.checkedAt && checkRuns(state, now))) return null;
  const how = recheck.passed === null ? 'it was stopped before it finished: the check after it reports how far it got, and only a newer version checks it again'
    : recheck.passed ? 'its checks pass, so it was made live, or held as a release is (its report says which)'
      : 'its checks still fail, mailed only if its errors changed (its report says which are new and which are no longer reported); a newer ' +
        'version checks it again';
  return `Snapshot ${recheck.snapshot}, whose checks had failed, was checked again with the updater's version ${recheck.code} by the check of ` +
    `${utcTime(recheck.at)}: ${how}.`;
}

/**
 * A flip under way, worded. Once live.json named it, the log's last entry
 * (the line before) says so, and only its report is to come (release.js
 * makeLive). One by "Make live" that was stopped is finished by the next
 * check, which reports the make, never decides again (openRelease).
 * @param {import('./release.js').Pending} pending
 * @param {import('./release.js').Entry[]} log
 */
function pendingLine(pending, log) {
  const owner = pending.by === 'owner';
  if (landed(log, pending)) {
    return owner ? 'Its "Make live" is still to report it. If it was stopped, the next check reports it, and asks for its build unless one was.'
      : 'Its report is not written yet. If no check runs now, the next writes it and asks for its build, unless one was; a publish by hand since stays, and holds it.';
  }
  return `Being made live${owner ? ' by "Make live"' : ''} since ${utcTime(pending.at)}: snapshot ${pending.to}${pending.from ? `, after ${pending.from}` : ''}. ` +
    (owner ? 'If it was stopped, the next check finishes it if live.json names it; else it is not made live.'
      : 'If no check runs now, the next finishes it if live.json names it; else it decides again, and holds it if a rule does.');
}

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
        : `Snapshot ${last.to} was made live ${last.by === 'owner' ? 'with "Make live"' : 'by the updater'} at ${utcTime(last.at)}${last.from ? `, after ${last.from}` : ''}.`] : []),
      ...(pending ? [pendingLine(pending, log)] : []),
    ];
  } catch (e) {
    return [message(e)];
  }
}

/**
 * A "Make live" that runs, or was stopped and is still to report, worded
 * (check.js State `making`).
 * @param {import('./check.js').State | null} state
 * @param {Date} now
 * @returns {string[]}
 */
function makingLines(state, now) {
  if (!state?.making) return [];
  const {snapshot, at} = state.making;
  return [now.getTime() < makeRunsUntil(state.making)
    ? `"Make live" of ${snapshot} runs, since ${utcTime(at)}: it builds and checks it again, then makes it live, or says why not.`
    : `"Make live" of ${snapshot}, begun at ${utcTime(at)}, was stopped before it finished (past its ${RUN_MS / 60_000} minutes, or out of memory or CPU ` +
      'time): the next check reports it, made live or not, and "Make live" is refused until then.'];
}

/**
 * What "Make live" of `snapshot` does against `live`, what live.json names
 * (null: none it can read), in a few words: a rollback pauses auto-live
 * (release.js rollsBack).
 * @param {string} snapshot
 * @param {string | null} live
 */
const makeDoes = (snapshot, live) => (!rollsBack(snapshot, live) ? 'goes forward'
  : live === null ? 'pauses auto-live: no live snapshot it can read' : 'rolls back, and pauses auto-live');

/**
 * A whole snapshot's row: when it was downloaded, what its check said when
 * it was found (its report, reports/<id>.json; "unknown" with none: one
 * published by hand, or one whose check was stopped, reported by the next
 * under its own id), and what the last re-check (the state's: recheck.js)
 * said, if it checked this one again and finished; and "Make live" with
 * what it does, or that it is live.
 * @param {import('./check.js').Bucket} bucket
 * @param {import('../src/pipeline/snapshot.js').Snapshot} snapshot
 * @param {string | null} live what live.json names
 * @param {import('./check.js').Recheck} [recheck]
 */
async function snapshotRow(bucket, {id, manifest}, live, recheck) {
  const report = stored(VerdictSchema, await bucket.get(reportKey(id)));
  const verdict = !report ? 'unknown' : !report.check ? 'checks did not finish' : report.check.passed ? 'checks pass' : 'checks FAIL';
  // `passed` is said once its report is written (check.js).
  const again = recheck?.snapshot === id && recheck.passed !== null
    ? `; checked again: <a href="/reports/${escapeHtml(snapshotId(recheck.at))}.json">${recheck.passed ? 'checks pass' : 'checks FAIL'}</a>` : '';
  const cells = [
    escapeHtml(id),
    escapeHtml(utcTime(manifest.fetchedAt)),
    escapeHtml(report?.version ?? ''),
    (report ? `<a href="/reports/${escapeHtml(id)}.json">${verdict}</a>` : verdict) + again,
    id === live ? '<strong>Live</strong>'
      : `<form method="post" action="/live"><input type="hidden" name="snapshot" value="${escapeHtml(id)}"><button>Make live</button> ` +
        `${escapeHtml(makeDoes(id, live))}</form>`,
  ];
  return `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
}

/**
 * The whole snapshots R2 keeps, from `from` down (null: the newest), a page
 * of them, with the link to the next; one whose manifest can't be read
 * says why, where it falls, and hides none older (wholeSnapshots onBroken).
 * @param {import('./check.js').Bucket} bucket
 * @param {string | null} from
 * @param {import('./check.js').Recheck} [recheck] the last snapshot checked again (the state's)
 */
async function snapshotsList(bucket, from, recheck) {
  const {live} = await readLive(bucket);
  /** @type {string[]} */
  const rows = [];
  /** @type {string | null} */
  let next = null;
  let listed = 0;
  const onBroken = (/** @type {string} */ id, /** @type {Error} */ e) => {
    rows.push(`<tr><td>${escapeHtml(id)}</td><td colspan="4">Its manifest can't be read, so it can't be made live: ${escapeHtml(e.message)}</td></tr>`);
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
  const pages = [...(from ? ['<a href="/">Newest snapshots</a>'] : []), ...(next ? [`<a href="/?from=${escapeHtml(next)}">Older snapshots</a>`] : [])];
  return (rows.length ? `<table>
<tr><th>Snapshot</th><th>Downloaded</th><th>Corvus Belli's version</th><th>Its check, when found</th><th></th></tr>
${rows.join('\n')}
</table>` : `<p>None${from ? ` from ${escapeHtml(from)} down` : ''}.</p>`) + (pages.length ? `\n<p>${pages.join(' · ')}</p>` : '');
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
 * The status page, its snapshots from `from` down (null: the newest).
 * @param {Pages} io
 * @param {string | null} from
 */
async function statusPage({bucket, now, hasHook}, from) {
  const state = await lastState(bucket);
  const link = (/** @type {string} */ id) => `<a href="/reports/${escapeHtml(id)}.json">${escapeHtml(id)}</a>`;
  const rechecked = state?.recheck && recheckLine(state, now());
  // Its report has the check's id, linked once R2 has it: a stopped one's
  // is written by the next check.
  const recheckId = rechecked && state?.recheck ? snapshotId(state.recheck.at) : null;
  const recheckReport = recheckId !== null && await bucket.get(reportKey(recheckId)) !== null ? ` Report: ${link(recheckId)}.` : '';
  const last = state
    ? `<p>${escapeHtml(state.checkedAt)}: ${escapeHtml(outcomeLine(state, now()))}</p>` +
      (rechecked ? `\n<p>${escapeHtml(rechecked)}${recheckReport}</p>` : '')
    : '<p>None yet.</p>';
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
  const live = [await liveLine(bucket), ...await logLines(bucket), ...makingLines(state, now())].map((l) => `<p>${escapeHtml(l)}</p>`).join('\n');
  return page(`<p>Checks Corvus Belli's Army files once a day and reports what changed. While auto-live is on, a release that passes every check is made live in R2 (live.json) and main's deploy hook builds production from it. A release whose checks failed is checked again once this updater's code has changed, on a day with nothing new. "Rebuild now" builds production again, from main and the snapshot live.json names.</p>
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
<form method="post" action="/rebuild"><button>Rebuild now</button> (Workers Builds builds and deploys main: a few minutes)</form>
<h2>Snapshots</h2>
<p>Every whole snapshot kept in R2, newest first. "Make live" builds and checks one again with this updater's code, then makes it live in R2 and asks for a production build, as auto-live does for a release that passes; one older than the live snapshot (a rollback), or any while none live can be read, also pauses auto-live, so a rollback sticks. An email says how it went.</p>
${await snapshotsList(bucket, from, state?.recheck)}`);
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
    return page(`<p>Not now: a check began less than ${MANUAL_GAP_MS / 60_000} minutes ago, or a check or "Make live" still runs. The next can start at ${escapeHtml(utcTime(new Date(from).toISOString()))}.</p>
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
    return page(`<p>Not made live: R2 holds no whole snapshot of that name.</p>\n${back}`, 404);
  }
  const blocked = makeBlocked(await lastState(bucket), io.now());
  if (blocked && 'runs' in blocked) {
    const wait = blocked.runs - io.now().getTime();
    return page(`<p>Not now: a check or "Make live" runs. Try again once it is done: by ${escapeHtml(utcTime(new Date(blocked.runs).toISOString()))} at the latest.</p>
${back}`, 409, {'retry-after': String(Math.ceil(wait / 1000))});
  }
  if (blocked) return page(`<p>Not now: ${escapeHtml(blocked.refused)}</p>\n${back}`, 409);
  const {live} = await readLive(bucket);
  if (live === snapshot) return page(`<p>Snapshot ${escapeHtml(snapshot)} is live already. "Rebuild now" builds production from it again.</p>\n${back}`, 409);
  await io.make({make: snapshot, at: io.now().toISOString(), live, tries: 0});
  const older = !rollsBack(snapshot, live) ? ''
    : ` ${live === null ? 'R2 has no live snapshot it can read' : `It is older than the live snapshot, ${escapeHtml(live)}`}: once its checks pass, auto-live ` +
      'is paused too, so Corvus Belli\'s next release waits for "Resume".';
  return page(`<p>Making snapshot ${escapeHtml(snapshot)} live: the updater builds and checks it again with its code first (a minute or two), then makes it live in R2 and asks for a production build, or says why not.${older} It runs on its own, so this page can be closed: an email says how it went, and so does the status page.</p>
${back}`, 202);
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
