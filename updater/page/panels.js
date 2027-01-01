// The status page's panels (statusPage.js), one a part: what is live and
// how it got there, auto-live, the last check and the last snapshot
// checked again once the code changed (recheck.js), the last report and
// the emails not sent yet, and the last production build asked for and
// how it ended, and a later one that built production where it didn't;
// each with its buttons.
import {STATE} from '../check.js';
import {DEPLOY} from '../deploy.js';
import {buildOutcomeLine, laterLine} from '../events.js';
import {deployLine, utcTime} from '../report.js';
import {actions, escapeHtml, facts, panel, postButton, reportLink} from './html.js';
import {NO_HOOK, lastEntryLine, liveLine, makingLine, outcomeLine, pendingLine, recheckLine, resendLine, sentence, switchLine, unreadable} from './lines.js';
import {AUTO_LIVE_LOOK, BUILD_LOOK, CHECK_LOOK, LIVE_LOOK} from './looks.js';
import {nextCheck} from './glance.js';

/** @typedef {import('./glance.js').StatusRead} StatusRead */
/** @typedef {import('./glance.js').Glance} Glance */
/** @typedef {[string, string][]} Rows */

/** @param {StatusRead} read @param {Glance} g */
export function livePanel({live, log}, g) {
  /** @type {Rows} */
  const how = 'error' in log ? [['Log', log.error]]
    : [...log.log.slice(-1).map((last) => /** @type {[string, string]} */ (['How', lastEntryLine(last)])),
      ...(log.pending ? /** @type {Rows} */ ([['Under way', pendingLine(log.pending, log.log)]]) : [])];
  /** @type {Rows} */
  const rows = [['live.json', liveLine(live)], ...how, ...(g.making ? /** @type {Rows} */ ([['Make live', makingLine(g.making)]]) : [])];
  return panel({id: 'live', title: 'Live', look: LIVE_LOOK[live.kind], body: facts(rows.map(([label, line]) => [label, escapeHtml(line)]))});
}

/** @param {StatusRead} read @param {Glance} g */
export function autoLivePanel({hasHook}, g) {
  /** @type {Rows} */
  const rows = [['Now', escapeHtml(switchLine(g.autoLive))], ...(hasHook ? [] : /** @type {Rows} */ ([['Hook', escapeHtml(NO_HOOK)]]))];
  return panel({id: 'auto', title: 'Auto-live', look: AUTO_LIVE_LOOK[g.autoLive.is], body: `${facts(rows)}
<p class="explain">While auto-live is on, a release that passes every check is made live in R2 (live.json) and main's deploy hook builds production from it.</p>
${actions(g.autoLive.is === 'on' ? postButton('pause', 'Pause') : postButton('resume', 'Resume', 'primary'))}`});
}

/** @param {StatusRead} read @param {Glance} g */
export function checkPanel({state, now, recheckReport}, g) {
  /** @type {[string, string]} */
  const next = ['Next', escapeHtml(utcTime(nextCheck(now)))];
  const rechecked = state && recheckLine(state, now);
  const found = state ? facts([['At', escapeHtml(utcTime(state.checkedAt))], ['Found', escapeHtml(sentence(outcomeLine(state, now)))], next])
    : `<p class="empty">${g.check === 'unreadable' ? `${escapeHtml(unreadable(STATE))}.` : 'None yet.'}</p>\n${facts([next])}`;
  return panel({id: 'check', title: 'Last check', look: CHECK_LOOK[g.check], body: `${found}${rechecked ? `
<div class="sub"><span class="lbl">Checked again</span><p>${escapeHtml(rechecked)}${recheckReport ? ` Report: ${reportLink(recheckReport)}.` : ''}</p></div>` : ''}
<p class="explain">Checks Corvus Belli's Army files once a day and reports what changed. A release whose checks failed is checked again once this updater's code has changed, on a day with nothing new.</p>
${actions(postButton('check', 'Check now', 'primary'), 'A new release takes a minute or two.')}`});
}

/** @param {StatusRead} read */
export function reportPanel({state}) {
  const unsent = state?.unsent.length ? `\n<p class="alert">Emails not sent yet: ${state.unsent.map(reportLink).join(', ')}. ${escapeHtml(resendLine(state))}</p>` : '';
  const body = state?.report ? `<p class="subject">${escapeHtml(state.subject ?? '')}</p>
${actions(`<a class="btn" href="/reports/${escapeHtml(state.report)}.json">Report <span class="id">${escapeHtml(state.report)}</span></a>`)}${unsent}`
    : '<p class="empty">None yet.</p>';
  return panel({id: 'report', title: 'Last report', look: unsent ? {tone: 'warn', word: 'Unsent'} : undefined, body});
}

/** @param {StatusRead} read @param {Glance} g */
export function buildPanel({deploy}, g) {
  // How it ended, once Workers Builds said so, and the later build that
  // built production where it failed, was canceled or didn't start (events.js).
  const asked = deploy ? facts([['Asked', escapeHtml(deployLine(deploy))], ...(deploy.outcome
    ? /** @type {Rows} */ ([['Outcome', escapeHtml(buildOutcomeLine(deploy.outcome))]]) : []),
    ...(g.later ? /** @type {Rows} */ ([['Later', escapeHtml(laterLine(g.later))]]) : [])])
    : `<p class="empty">${g.build === 'unreadable' ? `${escapeHtml(unreadable(DEPLOY))}.` : 'None asked for from here yet.'}</p>`;
  return panel({id: 'build', title: 'Production build', look: BUILD_LOOK[g.build], body: `${asked}
<p class="explain">"Rebuild now" builds production again, from main and the snapshot live.json names.</p>
${actions(postButton('rebuild', 'Rebuild now', g.attention.includes('build') ? 'warn' : ''), 'Workers Builds builds and deploys main: a few minutes.')}`});
}
