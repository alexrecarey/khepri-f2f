// The status page's parts that need no R2: what it says at a glance
// (glance.js), when the next check is, and the fonts it inlines (fonts.js).
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {RUN_MS} from '../check.js';
import {FONT_FACES} from './fonts.js';
import {glance, nextCheck} from './glance.js';
import {STYLE} from './style.js';

const NOW = new Date('2026-12-31T17:48:00.000Z');
const LIVE_ID = '20261217T155616Z';
const NEWEST = '20261231T170326Z';
const ON = {on: true, at: '2026-12-28T13:43:00.000Z', by: /** @type {const} */ ('owner'), why: 'Resume pressed on the status page'};
const STATE = {checkedAt: '2026-12-31T05:23:00.000Z', outcome: /** @type {const} */ ('unchanged'), baseline: LIVE_ID, snapshot: null, report: LIVE_ID, subject: 's',
  mailError: null, unsent: []};
const DEPLOY = {snapshot: LIVE_ID, build: 'b', at: '2026-12-29T12:01:00.000Z', status: /** @type {const} */ ('started'), code: 200};
// The log: LIVE_ID made live by auto-live.
const LOG = [{at: '2026-12-17T16:00:00.000Z', from: null, to: LIVE_ID, by: /** @type {const} */ ('auto')}];
// Begun a minute ago (runs), or RUN_MS ago (stopped: check.js checkRuns, makeRunsUntil).
const RECENT = new Date(NOW.getTime() - 60_000).toISOString();
const LONG_AGO = new Date(NOW.getTime() - RUN_MS).toISOString();
// All is well: the live snapshot is the newest, auto-live on, the last
// check found nothing new, the last build succeeded, the Worker has its
// hook, and the page read all it needs.
/** @type {import('./glance.js').StatusRead} */
const WELL = {
  now: NOW,
  state: STATE,
  on: ON,
  switchThere: true,
  deploy: {...DEPLOY, outcome: {status: 'succeeded', at: '2026-12-29T12:04:00.000Z'}},
  live: {kind: 'live', id: LIVE_ID, fetchedAt: '2026-12-17T15:56:16.834Z'},
  log: {log: LOG, pending: null},
  newest: {id: LIVE_ID, version: null, said: {found: 'pass', again: null}, report: LIVE_ID, hold: null},
  recheckReport: null,
  hasHook: true,
  unreadable: {state: false, deploy: false},
};
/**
 * The newest snapshot, not live, with what its checks said, and why its
 * last report held it.
 * @param {import('./glance.js').ChecksSaid} said
 * @param {import('../release.js').Hold | null} [hold]
 */
const newest = (said, hold = said.found === 'fail' ? 'checks' : null) => ({id: NEWEST, version: '7.26365.2', said, report: NEWEST, hold});
/** @param {Partial<import('./glance.js').StatusRead>} edit */
const seen = (edit) => glance({...WELL, ...edit});

test('all well: nothing needs the owner, and the page says so', () => {
  assert.deepEqual(glance(WELL), {autoLive: {is: 'on', at: ON.at, why: ON.why}, check: 'unchanged', due: null, build: 'succeeded', later: null, making: null,
    held: null, attention: [], mood: 'nominal'});
});

test('the build asked for failed, was canceled or didn\'t start, and a later production build succeeded: built, nothing needs the owner; under way or succeeded itself, the later one says nothing', () => {
  const later = {build: 'later-build', begun: '2026-12-30T10:00:00.000Z', at: '2026-12-30T10:04:00.000Z'};
  /** @type {[string, import('../deploy.js').Deploy, import('./glance.js').BuildIs, typeof later | null][]} */
  const cases = [
    ['failed', {...DEPLOY, outcome: {status: 'failed', at: NOW.toISOString(), mailError: null}, later}, 'succeeded', later],
    ['canceled', {...DEPLOY, outcome: {status: 'canceled', at: NOW.toISOString()}, later}, 'succeeded', later],
    ['did not start', {...DEPLOY, status: 'not-started', code: 500, build: null, later}, 'succeeded', later],
    ['started, not heard of since', {...DEPLOY, later}, 'started', null],
    ['queued', {...DEPLOY, status: 'queued', later}, 'queued', null],
    ['succeeded itself', {...DEPLOY, outcome: {status: 'succeeded', at: NOW.toISOString()}, later}, 'succeeded', null],
  ];
  for (const [what, deploy, build, counted] of cases) {
    const g = seen({deploy});
    assert.deepEqual([g.build, g.later, g.attention, g.mood], [build, counted, [], 'nominal'], what);
  }
});

test('the newest snapshot needs the owner when it isn\'t live and is newer than all made live, whatever its checks said: failed, held, or not finished', () => {
  /** @type {[string, Partial<import('./glance.js').StatusRead>, import('./glance.js').Held['is']][]} */
  const cases = [
    ['its checks failed', {newest: newest({found: 'fail', again: null})}, 'failed'],
    ['it passed when found, and fails checked again', {newest: newest({found: 'pass', again: 'fail'})}, 'failed'],
    // The review's blocker: held while auto-live was paused, then Resume (auto-live doesn't go back to it).
    ['held while auto-live was paused, auto-live on since', {newest: newest({found: 'pass', again: null}, 'paused')}, 'held'],
    ['held: what it changes not known', {newest: newest({found: 'pass', again: null}, 'unknown')}, 'held'],
    ['held: live.json moved while it was checked', {newest: newest({found: 'pass', again: null}, 'moved')}, 'held'],
    ['held: not newer than all made live, then', {newest: newest({found: 'pass', again: null}, 'older')}, 'held'],
    ['held: no deploy hook, then', {newest: newest({found: 'pass', again: null}, 'no-hook')}, 'held'],
    ['failed, passed checked again, and held', {newest: newest({found: 'fail', again: 'pass'}, 'paused')}, 'held'],
    ['its build stopped before its checks finished', {newest: newest({found: 'unfinished', again: null})}, 'unfinished'],
    ['no report on it yet, and no check runs', {newest: {...newest({found: 'unknown', again: null}), version: null, report: null}}, 'unfinished'],
    // Review 2: its re-check stopped before a verdict, so nothing failed again; its report is the next check's to write.
    ['failed, and its re-check was stopped', {newest: {...newest({found: 'fail', again: null}), report: null},
      state: {...STATE, recheck: {snapshot: NEWEST, code: 'v2', at: '2026-12-30T05:23:00.000Z', passed: null}}}, 'unfinished'],
  ];
  for (const [what, edit, is] of cases) {
    const g = seen(edit);
    assert.deepEqual([g.attention, g.mood, g.held?.is, g.held?.then], [['held'], 'attention', is, is === 'failed' ? null : 'make'], what);
    assert.equal(g.held?.id, NEWEST, what);
  }
  // Stopped while it built: the check, and the snapshot it left, which the next check finishes ("Check now").
  const stopped = seen({newest: {...newest({found: 'unknown', again: null}), report: null}, state: {...STATE, outcome: 'building', snapshot: NEWEST, checkedAt: LONG_AGO}});
  assert.deepEqual([stopped.attention, stopped.held?.is, stopped.held?.then], [['held', 'check'], 'unfinished', 'check']);
});

test('what sees to the newest snapshot: "Make live"; "Check now" where POST /live refuses it, or a check left it; nothing with no hook, or checks that fail', () => {
  const held = newest({found: 'pass', again: null}, 'paused');
  /** @type {[string, Partial<import('./glance.js').StatusRead>, import('./glance.js').Held['then'], import('./glance.js').Attention[]][]} */
  const cases = [
    ['a "Make live" stopped, still to report (make.js makeBlocked)', {newest: held, state: {...STATE, making: {snapshot: LIVE_ID, at: LONG_AGO}}}, 'check', ['held', 'make']],
    ['no check\'s state yet (makeBlocked: the lock)', {newest: held, state: null}, 'check', ['held']],
    ['a state that can\'t be read', {newest: held, state: null, unreadable: {state: true, deploy: false}}, 'check', ['held', 'state']],
    ['a check that failed as it finished it (its state names it, for the next)', {newest: held, state: {...STATE, outcome: 'failed', snapshot: NEWEST}}, 'check',
      ['held', 'check']],
    ['no deploy hook: held again', {newest: held, hasHook: false}, null, ['held', 'hook']],
    ['a check that runs on another snapshot: the make waits for it', {newest: held, state: {...STATE, outcome: 'checking', snapshot: null, checkedAt: RECENT}}, 'make',
      ['held']],
    ['checks that fail, a make stopped: its report only', {newest: newest({found: 'fail', again: null}), state: {...STATE, making: {snapshot: LIVE_ID, at: LONG_AGO}}},
      null, ['held', 'make']],
  ];
  for (const [what, edit, then, attention] of cases) {
    const g = seen(edit);
    assert.deepEqual([g.held?.then, g.attention], [then, attention], what);
  }
});

test('the daily check that didn\'t begin needs the owner once its start is RUN_MS past: not after a check begun up to RUN_MS before it, nor while one runs, nor with no state', () => {
  const yesterday = {...STATE, checkedAt: '2026-12-30T05:23:00.000Z'};
  /** @param {string} at @param {import('../check.js').State | null} [state] */
  const when = (at, state = yesterday) => glance({...WELL, state, now: new Date(at)});
  assert.deepEqual([when('2026-12-31T05:37:59.999Z').due, when('2026-12-31T05:37:59.999Z').attention], [null, []]);
  const late = when('2026-12-31T05:38:00.000Z');
  assert.deepEqual([late.due, late.check, late.attention, late.mood], ['2026-12-31T05:23:00.000Z', 'unchanged', ['check'], 'attention']);
  assert.equal(when('2027-01-03T12:00:00.000Z').due, '2027-01-03T05:23:00.000Z');
  // Begun up to RUN_MS before the start, a check may have held the lock then, and the cron's did nothing; one begun before had ended.
  assert.equal(when(NOW.toISOString(), {...STATE, checkedAt: '2026-12-31T05:08:00.000Z'}).due, null);
  assert.equal(when(NOW.toISOString(), {...STATE, checkedAt: '2026-12-31T05:07:59.999Z'}).due, '2026-12-31T05:23:00.000Z');
  // A check that runs began less than RUN_MS ago.
  const runs = when('2027-01-03T12:00:00.000Z', {...STATE, outcome: 'checking', checkedAt: '2027-01-03T11:59:00.000Z'});
  assert.deepEqual([runs.due, runs.check, runs.mood], [null, 'running', 'working']);
  // No state: none ran yet (a fresh bucket), or it can't be read (an item of its own).
  assert.equal(when('2027-01-03T12:00:00.000Z', null).due, null);
  // With a check that failed: one item.
  assert.deepEqual(when(NOW.toISOString(), {...yesterday, outcome: 'failed'}).attention, ['check']);
});

test('the newest snapshot needs nothing when it is live, was rolled back from, or the check or "Make live" handling it runs; a running check hides nothing else', () => {
  const failed = newest({found: 'fail', again: null});
  const unknown = {...newest({found: 'unknown', again: null}), report: null};
  /** @type {[string, Partial<import('./glance.js').StatusRead>, import('./glance.js').Glance['mood']][]} */
  const cases = [
    ['live.json names it', {newest: failed, live: {kind: 'live', id: NEWEST, fetchedAt: NOW.toISOString()}}, 'nominal'],
    ['live.json names it, and its snapshot can\'t be opened', {newest: failed, live: {kind: 'broken', why: 'x', named: NEWEST}}, 'attention'],
    ['made live, then rolled back from', {newest: failed, log: {log: [...LOG, {at: '2026-12-31T06:00:00.000Z', from: LIVE_ID, to: NEWEST, by: 'auto'},
      {at: '2026-12-31T07:00:00.000Z', from: NEWEST, to: LIVE_ID, by: 'owner'}], pending: null}}, 'nominal'],
    ['the check that downloads and builds it runs', {newest: unknown, state: {...STATE, outcome: 'building', snapshot: NEWEST, checkedAt: RECENT}}, 'working'],
    ['the check that finishes one a stopped check left runs', {newest: unknown, state: {...STATE, outcome: 'checking', snapshot: NEWEST, checkedAt: RECENT}}, 'working'],
    ['the check that checks it again runs', {newest: failed, state: {...STATE, outcome: 'checking', snapshot: '20261231T174700Z', checkedAt: RECENT,
      recheck: {snapshot: NEWEST, code: 'v2', at: RECENT, passed: null}}}, 'working'],
    ['its "Make live" runs', {newest: failed, state: {...STATE, making: {snapshot: NEWEST, at: RECENT}}}, 'working'],
  ];
  for (const [what, edit, mood] of cases) {
    const g = seen(edit);
    assert.deepEqual([g.held, g.mood], [null, mood], what);
  }
  // A check that runs but handles another snapshot: it still needs the owner, and the page says so first.
  const other = seen({newest: failed, state: {...STATE, outcome: 'checking', snapshot: '20261231T174700Z', checkedAt: RECENT}});
  assert.deepEqual([other.attention, other.check, other.mood], [['held'], 'running', 'attention']);
  // So does a "Make live" of another snapshot (a rollback) that runs.
  const rollback = seen({newest: failed, state: {...STATE, making: {snapshot: '20261203T052311Z', at: RECENT}}});
  assert.deepEqual([rollback.attention, rollback.held?.id, rollback.mood], [['held'], NEWEST, 'attention']);
  // Its "Make live" stopped: it needs the owner again, as does the make.
  assert.deepEqual(seen({newest: failed, state: {...STATE, making: {snapshot: NEWEST, at: LONG_AGO}}}).attention, ['held', 'make']);
});

test('each other thing that needs the owner, alone', () => {
  /** @type {[string, Partial<import('./glance.js').StatusRead>, import('./glance.js').Attention][]} */
  const cases = [
    ['auto-live paused', {on: {...ON, on: false}}, 'auto-live'],
    ['auto-live never turned on', {on: null, switchThere: false}, 'auto-live'],
    ['the switch unreadable', {on: null, switchThere: true}, 'auto-live'],
    ['the last build failed', {deploy: {...DEPLOY, outcome: {status: 'failed', at: NOW.toISOString(), mailError: null}}}, 'build'],
    ['the last build canceled', {deploy: {...DEPLOY, outcome: {status: 'canceled', at: NOW.toISOString()}}}, 'build'],
    ['the last build did not start', {deploy: {...DEPLOY, status: 'not-started', code: 500, build: null}}, 'build'],
    ['the last check failed', {state: {...STATE, outcome: 'failed'}}, 'check'],
    ['the last check stopped while it asked', {state: {...STATE, outcome: 'checking', checkedAt: LONG_AGO}}, 'check'],
    ['a "Make live" stopped, still to report', {state: {...STATE, making: {snapshot: LIVE_ID, at: LONG_AGO}}}, 'make'],
    ['no live.json, and no snapshot yet', {newest: null, live: {kind: 'none'}}, 'live'],
    ['live.json unreadable', {live: {kind: 'broken', why: 'live.json: not JSON', named: LIVE_ID}}, 'live'],
    ['live-log.json unreadable', {log: {error: 'updater/live-log.json can\'t be read: x'}}, 'log'],
    ['state.json unreadable', {state: null, unreadable: {state: true, deploy: false}}, 'state'],
    ['deploy.json unreadable', {deploy: null, unreadable: {state: false, deploy: true}}, 'deploy'],
    ['no deploy hook', {hasHook: false}, 'hook'],
    ['an email not sent', {state: {...STATE, unsent: [LIVE_ID]}}, 'unsent'],
  ];
  for (const [what, edit, key] of cases) {
    const g = seen(edit);
    assert.deepEqual([g.attention, g.mood], [[key], 'attention'], what);
  }
  // Said by the readouts too.
  assert.equal(seen({state: null, unreadable: {state: true, deploy: false}}).check, 'unreadable');
  assert.equal(seen({deploy: null, unreadable: {state: false, deploy: true}}).build, 'unreadable');
});

test('what needs nothing from the owner: a build under way, none asked for yet, no check yet, a check or "Make live" that runs', () => {
  /** @type {[string, Partial<import('./glance.js').StatusRead>, import('./glance.js').Glance['mood']][]} */
  const cases = [
    ['a build started, not heard of since', {deploy: DEPLOY}, 'nominal'],
    ['a build queued', {deploy: {...DEPLOY, status: 'queued'}}, 'nominal'],
    ['no build asked for yet, no check yet (a fresh bucket: nothing to read)', {deploy: null, state: null}, 'nominal'],
    ['a check that runs', {state: {...STATE, outcome: 'checking', checkedAt: RECENT}}, 'working'],
    ['a "Make live" that runs', {state: {...STATE, making: {snapshot: LIVE_ID, at: RECENT}}}, 'working'],
  ];
  for (const [what, edit, mood] of cases) {
    const g = seen(edit);
    assert.deepEqual([g.attention, g.mood], [[], mood], what);
  }
});

test('everything at once: each thing that needs the owner, in the page\'s order', () => {
  const g = seen({newest: newest({found: 'fail', again: null}), on: null, deploy: {...DEPLOY, status: 'not-started', code: null, build: null},
    state: {...STATE, outcome: 'failed', unsent: [LIVE_ID], making: {snapshot: LIVE_ID, at: LONG_AGO}}, live: {kind: 'broken', why: 'x', named: null},
    hasHook: false});
  assert.deepEqual(g.attention, ['held', 'auto-live', 'build', 'check', 'make', 'live', 'hook', 'unsent']);
  // What can't be read: the log (so nothing says whether the newest is held), the state, the last build.
  const lost = seen({newest: newest({found: 'fail', again: null}), log: {error: 'x'}, state: null, deploy: null, live: {kind: 'none'}, unreadable: {state: true, deploy: true}});
  assert.deepEqual(lost.attention, ['live', 'log', 'state', 'deploy']);
});

test('the next daily check: today\'s before 05:23 UTC, tomorrow\'s from then', () => {
  assert.equal(nextCheck(new Date('2026-12-31T05:22:59.000Z')), '2026-12-31T05:23:00.000Z');
  assert.equal(nextCheck(new Date('2026-12-31T05:23:00.000Z')), '2027-01-01T05:23:00.000Z');
  assert.equal(nextCheck(NOW), '2027-01-01T05:23:00.000Z');
});

test('the fonts: a WOFF2 face for each family and weight the styles use, cut down, each with its licence beside it', async () => {
  const faces = [...FONT_FACES.matchAll(/@font-face\{font-family:'([^']+)';src:url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\) format\('woff2'\);font-weight:(\d+);/g)];
  assert.deepEqual(faces.map(([, family, , weight]) => `${family} ${weight}`).sort(),
    ['Barlow Semi Condensed 400', 'JetBrains Mono 400', 'JetBrains Mono 700', 'Michroma 400']);
  assert.ok(faces.every(([, , data]) => Buffer.from(data, 'base64').subarray(0, 4).toString('latin1') === 'wOF2'));
  // The styles name each family the faces hold, and no other.
  assert.deepEqual([...STYLE.matchAll(/--(?:display|data|body):'([^']+)'/g)].map((m) => m[1]).sort(), ['Barlow Semi Condensed', 'JetBrains Mono', 'Michroma']);
  // Cut down (scripts/updater/fonts.mjs): every status page carries them.
  assert.ok(FONT_FACES.length < 40_000, `${FONT_FACES.length} bytes of fonts`);
  const folder = new URL('./font-licences/', import.meta.url);
  const licences = await Promise.all((await readdir(folder)).map((f) => readFile(new URL(f, folder), 'utf8')));
  for (const family of ['Michroma', 'JetBrains Mono', 'Barlow']) {
    assert.ok(licences.some((l) => l.split('\n')[0].includes(`The ${family} Project Authors`) && l.includes('SIL OPEN FONT LICENSE Version 1.1')), family);
  }
});
