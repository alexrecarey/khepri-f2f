// The status page's first screen (statusPage.js): whether all is well
// (glance.js), each thing that needs the owner with the button that sees
// to it, where the page has one, and a readout of each part.
import {LIVE} from '../../src/pipeline/snapshot.js';
import {DAILY_CHECK_UTC, STATE} from '../check.js';
import {DEPLOY} from '../deploy.js';
import {buildOutcomeLine} from '../events.js';
import {LIVE_LOG} from '../release.js';
import {HELD, deployLine, utcTime} from '../report.js';
import {escapeHtml, postButton, sig, tag} from './html.js';
import {NO_HOOK, NO_LIVE, makingLine, outcomeLine, resendLine, sentence, switchLine, unreadable} from './lines.js';
import {liveNamed} from './glance.js';
import {AUTO_LIVE_LOOK, BUILD_LOOK, CHECK_LOOK, LIVE_LOOK} from './looks.js';
import {makeLive} from './snapshots.js';

/** @typedef {import('./glance.js').StatusRead} StatusRead */
/** @typedef {import('./glance.js').Glance} Glance */
/** @typedef {{look: import('./html.js').Look, title: string, text: string, action?: string}} Issue what needs the owner: its words escaped, its action HTML */

const AUTO_LIVE_OFF = {paused: 'Auto-live is paused', never: 'Auto-live has never been on', unreadable: 'Auto-live\'s switch can\'t be read', on: ''};
/** @type {Record<typeof import('./glance.js').BUILD_NEEDS[number], string>} */
const BUILD_ENDED = {failed: 'Production build failed', canceled: 'Production build was canceled', 'not-started': 'Production build did not start'};
/** @type {Record<typeof import('./glance.js').CHECK_NEEDS[number], string>} */
const CHECK_ENDED = {failed: 'The last check failed', stopped: 'The last check was stopped'};
// The newest snapshot, not live, as its last verdict leaves it (glance.js Held).
/** @type {Record<import('./glance.js').Held['is'], {look: import('./html.js').Look, title: string}>} */
const HELD_IS = {failed: {look: {tone: 'bad', word: 'Failed'}, title: 'failed its checks'},
  held: {look: {tone: 'warn', word: 'Held'}, title: 'passed its checks, and is held'},
  unfinished: {look: {tone: 'warn', word: 'Unfinished'}, title: 'is held: its checks did not finish'}};
const checkNow = postButton('check', 'Check now', 'primary');
const rebuildNow = postButton('rebuild', 'Rebuild now', 'warn');
// How live.json came to name the live snapshot (release.js Entry `by`).
const BY = {hand: 'by hand', auto: 'by the updater', owner: 'with "Make live"'};
const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** @type {Record<import('./glance.js').Attention, (read: StatusRead, g: Glance) => Issue>} */
const ISSUES = {
  held: ({live}, g) => {
    const {id, version, report, hold, is, then} = /** @type {import('./glance.js').Held} */ (g.held);
    // Why, as its report says (report.js HELD).
    const text = is === 'failed' ? `Snapshot ${id} is not live: ${HELD.checks} Its report says what failed.`
      : is === 'held' ? `Snapshot ${id} is not live. ${hold ? `Its report says it was held: ${HELD[hold]}` : 'Nothing made it live.'}`
        : report ? `Snapshot ${id} is not live: its checks did not finish. Its report says where it stopped.`
          : `Snapshot ${id} is not live: its checks did not finish, and no report on them is written yet.`;
    const open = report ? `<a class="btn" href="/reports/${escapeHtml(report)}.json">Open report</a>` : '';
    const first = then === 'make' ? makeLive(id, liveNamed(live)) : then === 'check' ? checkNow : '';
    return {look: HELD_IS[is].look, title: `${version ? `Release ${version}` : `Snapshot ${id}`} ${HELD_IS[is].title}`, text, action: `${first}${open}`};
  },
  'auto-live': (_, {autoLive}) => ({look: AUTO_LIVE_LOOK[autoLive.is], title: AUTO_LIVE_OFF[autoLive.is], text: switchLine(autoLive),
    action: postButton('resume', 'Resume', 'primary')}),
  build: ({deploy}, {build}) => {
    const asked = /** @type {import('../deploy.js').Deploy} */ (deploy);
    return {look: BUILD_LOOK[build], title: BUILD_ENDED[/** @type {keyof BUILD_ENDED} */ (build)],
      text: asked.outcome ? buildOutcomeLine(asked.outcome) : deployLine(asked), action: rebuildNow};
  },
  check: ({state, now}, {check, due}) => {
    const last = /** @type {import('../check.js').State} */ (state);
    return due ? {look: {tone: 'bad', word: 'Overdue'}, title: 'The daily check did not begin',
      text: `No check began at ${utcTime(due)}, when the daily one is due. The last began at ${utcTime(last.checkedAt)}: ${outcomeLine(last, now)}`, action: checkNow}
      : {look: CHECK_LOOK[check], title: CHECK_ENDED[/** @type {keyof CHECK_ENDED} */ (check)], text: sentence(outcomeLine(last, now)), action: checkNow};
  },
  make: (_, {making}) => {
    const stopped = /** @type {import('./glance.js').MakingIs} */ (making);
    return {look: {tone: 'warn', word: 'Stopped'}, title: `"Make live" of ${stopped.snapshot} was stopped`, text: makingLine(stopped), action: checkNow};
  },
  live: ({live}) => (live.kind === 'broken' ? {look: LIVE_LOOK.broken, title: unreadable(LIVE), text: live.why}
    : {look: LIVE_LOOK.none, title: NO_LIVE, text: 'A production build reads it, and stops without it: production keeps what it last built.'}),
  log: ({log}) => ({look: {tone: 'bad', word: 'Unreadable'}, title: unreadable(LIVE_LOG),
    text: `${'error' in log ? `${log.error}. ` : ''}A check stops on it, reports why, and leaves it as it is: it is mended by hand.`}),
  state: () => ({look: CHECK_LOOK.unreadable, title: unreadable(STATE),
    text: 'So the page can\'t say how the last check went. The next check starts as if it were the first, and writes it again.', action: checkNow}),
  deploy: () => ({look: BUILD_LOOK.unreadable, title: unreadable(DEPLOY),
    text: 'So the page can\'t say how the last production build went. "Rebuild now" asks for one, and writes it again.', action: rebuildNow}),
  hook: () => ({look: {tone: 'bad', word: 'No hook'}, title: 'No deploy hook', text: NO_HOOK}),
  unsent: ({state}) => {
    const kept = /** @type {import('../check.js').State} */ (state);
    const n = kept.unsent.length;
    return {look: {tone: 'warn', word: 'Unsent'}, title: `${n} ${n === 1 ? 'email' : 'emails'} not sent`, text: resendLine(kept), action: checkNow};
  },
};

/** @param {Issue} issue */
const issueItem = ({look, title, text, action}) => `<li class="issue st-${look.tone}">${tag(look)}
<h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p>${action ? `\n<div class="go">${action}</div>` : ''}</li>`;

/**
 * A readout: its label, its value (HTML) with a tone's shape if it has
 * one, and a line under it.
 * @param {string} label
 * @param {string} value
 * @param {string} under
 * @param {{look?: import('./html.js').Look, wide?: boolean, id?: boolean}} [how]
 */
const readout = (label, value, under, {look, wide, id} = {}) => `<div class="ro${wide ? ' wide' : ''}"><dt class="lbl">${label}</dt>` +
  `<dd class="v${id ? ' idv' : ''}">${look ? `<span class="st-${look.tone}">${sig(look.tone)}</span>` : ''}<span>${value}</span></dd><dd class="s">${under}</dd></div>`;

/** @param {StatusRead} read @param {Glance} g */
function readouts({live, log, state, deploy}, g) {
  const last = 'log' in log ? log.log.at(-1) : undefined;
  const by = live.kind === 'live' && last?.to === live.id ? ` · ${BY[last.by]}` : '';
  // When Workers Builds said how it ended, or that a later one built
  // production (glance.js), else when it was asked for.
  const when = deploy && (g.later?.at ?? deploy.outcome?.at ?? deploy.at);
  return `<dl class="readouts">
${live.kind === 'live' ? readout('Live snapshot', escapeHtml(live.id), `Downloaded ${escapeHtml(live.fetchedAt.slice(0, 10))}${escapeHtml(by)}`, {wide: true, id: true})
    : readout('Live snapshot', LIVE_LOOK[live.kind].word, escapeHtml(live.kind === 'none' ? NO_LIVE : unreadable(LIVE)), {wide: true, look: LIVE_LOOK[live.kind]})}
${readout('Auto-live', AUTO_LIVE_LOOK[g.autoLive.is].word, g.autoLive.is === 'on' || g.autoLive.is === 'paused' ? `since ${escapeHtml(g.autoLive.at.slice(0, 10))}`
    : g.autoLive.is === 'never' ? 'never turned on' : 'can&#39;t be read', {look: AUTO_LIVE_LOOK[g.autoLive.is]})}
${readout('Last check', state ? escapeHtml(state.checkedAt.slice(11, 16)) : CHECK_LOOK[g.check].word,
    state ? `${CHECK_LOOK[g.check].word} · ${escapeHtml(state.checkedAt.slice(0, 10))}` : g.check === 'unreadable' ? escapeHtml(unreadable(STATE)) : 'none yet',
    {look: CHECK_LOOK[g.check]})}
${readout('Production', BUILD_LOOK[g.build].word, when ? escapeHtml(utcTime(when)) : g.build === 'unreadable' ? escapeHtml(unreadable(DEPLOY)) : 'none asked for yet',
    {look: BUILD_LOOK[g.build]})}
${readout('Next check', `${two(DAILY_CHECK_UTC.hour)}:${two(DAILY_CHECK_UTC.minute)}`, 'daily, UTC')}
</dl>`;
}

/**
 * @param {StatusRead} read
 * @param {Glance} g
 */
export function hero(read, g) {
  const n = g.attention.length;
  const running = g.check === 'running' ? 'check' : '"Make live"';
  const [tone, signal, headline] = g.mood === 'attention' ? ['warn', `Alert · ${n} ${n === 1 ? 'item needs' : 'items need'} you`, 'Needs attention']
    : g.mood === 'working' ? ['run', `Working · ${running} running`, `${g.check === 'running' ? 'Check' : 'Make live'} in progress`] : ['ok', 'Signal', 'All systems nominal'];
  return `<section class="hero${g.mood === 'attention' ? ' attn' : ''}" aria-labelledby="h-status"><span class="bb"></span><span class="sweep"></span>
<p class="signal st-${tone}"><span>${escapeHtml(signal)} · <span class="nw">${utcTime(read.now.toISOString())}</span></span></p>
<h2 class="headline" id="h-status">${headline}</h2>${n ? `
<ol class="issues">
${g.attention.map((key) => issueItem(ISSUES[key](read, g))).join('\n')}
</ol>` : ''}
${readouts(read, g)}
</section>`;
}
