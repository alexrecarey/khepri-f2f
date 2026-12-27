// When a snapshot whose checks failed is checked again (recheck.js
// rechecks), and when a re-check whose checks still fail is mailed (its
// problems against those last heard of: problemLines, lastHeard,
// errorChanges, recheckMailed): each rule on deep-frozen inputs, where a
// write throws.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {deepFreeze} from '../src/lib/deepFreeze.js';
import {builtReport, problemLines} from '../src/pipeline/report.js';
import {VerdictSchema, stored} from './r2.js';
import {errorChanges, lastHeard, recheckMailed, rechecks, withErrorsSince} from './recheck.js';

const OLD = '20261217T155616Z';
const ID = '20261222T052300Z';
const LATER = '20261230T000000Z';
const AT = '2026-12-23T05:23:00.000Z';
const V1 = 'v1';
const V2 = 'v2';
const SEED = deepFreeze([{at: '2026-12-17T15:56:16.834Z', from: null, to: OLD, by: /** @type {const} */ ('hand')}]);
/** ID's own report: its checks failed with V1; `with` changed. @param {object} [with_] */
const failed = (with_ = {}) => deepFreeze({version: '7.2', check: {passed: false, errors: ['x']}, code: V1, ...with_});
/** The state's last re-check, of ID unless `with` says. @param {object} [with_] */
const tried = (with_ = {}) => deepFreeze({snapshot: ID, code: V1, at: AT, passed: false, ...with_});

// With no version known (no binding), check.js asks nothing: updater.test.mjs.
test('a release whose checks failed with another version, or none known, is checked again; with this version, not', () => {
  assert.equal(rechecks(ID, failed(), undefined, V2, SEED), true);
  // Checked before reports said their version.
  assert.equal(rechecks(ID, failed({code: undefined}), undefined, V1, SEED), true);
  assert.equal(rechecks(ID, failed(), undefined, V1, SEED), false);
});

test('never built here, or its checks passed: not checked again', () => {
  // No report: published by hand.
  assert.equal(rechecks(ID, null, undefined, V2, SEED), false);
  // Its check stopped while it built: checks did not finish.
  assert.equal(rechecks(ID, failed({check: null}), undefined, V2, SEED), false);
  // Passed, and was held (paused, no hook) or made live.
  assert.equal(rechecks(ID, failed({check: {passed: true}}), undefined, V2, SEED), false);
});

test('made live before, or older than one that was: never checked again by itself, whatever the version', () => {
  // Made live, then rolled back.
  assert.equal(rechecks(ID, failed(), undefined, V2, deepFreeze([...SEED, {at: AT, from: OLD, to: ID, by: 'owner'}, {at: AT, from: ID, to: OLD, by: 'owner'}])), false);
  // Live now, published by hand.
  assert.equal(rechecks(ID, failed(), undefined, V2, deepFreeze([...SEED, {at: AT, from: OLD, to: ID, by: 'hand'}])), false);
  // A newer one was made live.
  assert.equal(rechecks(ID, failed(), undefined, V2, deepFreeze([...SEED, {at: AT, from: OLD, to: LATER, by: 'auto'}, {at: AT, from: LATER, to: OLD, by: 'hand'}])), false);
});

test('the state\'s last re-check of it: a version tries it once, stopped or not; one that passed is not checked again; another snapshot\'s is no answer', () => {
  // Tried by this version: failed again, or stopped (out of memory).
  assert.equal(rechecks(ID, failed(), tried({code: V2}), V2, SEED), false);
  assert.equal(rechecks(ID, failed(), tried({code: V2, passed: null}), V2, SEED), false);
  // Tried by an older version: this one tries again.
  assert.equal(rechecks(ID, failed(), tried(), V2, SEED), true);
  assert.equal(rechecks(ID, failed(), tried({passed: null}), V2, SEED), true);
  // Passed, and held: as a release that passes is, "Make live" releases it.
  assert.equal(rechecks(ID, failed(), tried({passed: true}), V2, SEED), false);
  // Another snapshot's: its own report decides.
  assert.equal(rechecks(ID, failed({code: V2}), tried({snapshot: OLD}), V2, SEED), false);
  assert.equal(rechecks(ID, failed(), tried({snapshot: OLD, code: V2}), V2, SEED), true);
});

// Errors as a report keeps them (src/pipeline/report.js builtReport): ID's
// own, a fix that only half works, and a build that throws (check.js
// buildChecked).
const HEADING = (/** @type {number} */ n) => `${n} problem(s) the calculator can't take yet:`;
const SKILL = '  - skill id 61 ("Total Reaction", src/army/ids.js) is on no trooper any more';
const WEAPON = '  - weapon 4 (rules/weaponModes.js MODE_ORDER) is not in the data any more';
const TEACH = 'For each one, teach the rules about it, or list a new value as known in src/rules/validateArmy.js.';
const FOUND = deepFreeze([HEADING(2), SKILL, WEAPON, TEACH]);
const HALF = deepFreeze([HEADING(1), SKILL, TEACH]);
const STOPPED = 'The build stopped: Faction 101 returned no units (unknown faction id?)';
// A section of its own: the Spanish names'.
const ES = deepFreeze(['1 problem(s) with the es names:', '  - es upgrades of FUSILIER don\'t match English']);

test('the problems among the errors: the lines builtReport listed under a heading, not the headings nor what to do; all, from a build that stopped', () => {
  const {errors} = builtReport({army: /** @type {any} */ (null), log: [], unresolved: [], problems: ['p1', 'p2'], failed: ['check c could not run: x'],
    files: null, languages: {es: {problems: ['p3'], warnings: []}}});
  assert.deepEqual(problemLines(errors), ['  - p1', '  - p2', '  - check c could not run: x', '  - p3']);
  assert.deepEqual(problemLines([STOPPED]), [STOPPED]);
  assert.deepEqual(problemLines([]), []);
});

test('problems new and no longer reported: each once, in its report\'s order; their order, a problem twice or a heading\'s count alone are no change', () => {
  assert.deepEqual(errorChanges(FOUND, HALF), {added: [], gone: [WEAPON]});
  assert.deepEqual(errorChanges(HALF, FOUND), {added: [WEAPON], gone: []});
  assert.deepEqual(errorChanges(FOUND, [...FOUND].reverse()), {added: [], gone: []});
  // The same problems, one listed twice: its heading counts 3.
  assert.deepEqual(errorChanges(FOUND, [HEADING(3), SKILL, WEAPON, SKILL, TEACH]), {added: [], gone: []});
  // A whole section goes, and nothing comes.
  assert.deepEqual(errorChanges([...FOUND, ...ES], FOUND), {added: [], gone: [ES[1]]});
  // The build stopped: its error is new, and none of the checks ran.
  assert.deepEqual(errorChanges(FOUND, [STOPPED]), {added: [STOPPED], gone: [SKILL, WEAPON]});
});

/** A re-check's report on ID; `with` changed. @param {object} [with_] */
const rechecked = (with_ = {}) => deepFreeze(/** @type {import('./check.js').Report} */ ({
  id: '20261224T052300Z', checkedAt: '2026-12-24T05:23:00.000Z', outcome: 'recheck', snapshot: ID, baseline: ID, changedFiles: [], live: OLD, version: '7.2',
  check: {passed: false, errors: FOUND, warnings: []}, changes: null, summary: null, error: null, code: V2, ...with_,
}));
/** Its checks failing with `errors`. @param {string[]} errors */
const failing = (errors) => rechecked({check: {passed: false, errors, warnings: []}});

test('a re-check is mailed when its checks pass, or still fail with other problems than those last heard of; with the same, in any order or counted again, not', () => {
  const heard = deepFreeze({report: ID, errors: FOUND});
  for (const errors of [[...FOUND].reverse(), [HEADING(3), SKILL, WEAPON, SKILL, TEACH]]) {
    const same = withErrorsSince(failing(errors), heard);
    assert.deepEqual([same.errorsSince, recheckMailed(same)], [{report: ID, added: [], gone: []}, false]);
  }
  const half = withErrorsSince(failing(HALF), heard);
  assert.deepEqual([half.errorsSince, recheckMailed(half)], [{report: ID, added: [], gone: [WEAPON]}, true]);
  const more = withErrorsSince(failing([...FOUND, ...ES]), heard);
  assert.deepEqual([more.errorsSince, recheckMailed(more)], [{report: ID, added: [ES[1]], gone: []}, true]);
  const broke = withErrorsSince(failing([STOPPED]), heard);
  assert.deepEqual([broke.errorsSince?.added, recheckMailed(broke)], [[STOPPED], true]);
  // Its checks pass: mailed, with nothing to set against.
  const passes = withErrorsSince(rechecked({check: {passed: true, errors: [], warnings: []}}), heard);
  assert.deepEqual([passes.errorsSince, recheckMailed(passes)], [undefined, true]);
});

test('a report\'s verdict keeps only what is read (not its changes, nor its email), and errors that are not text are no verdict', () => {
  const report = {version: '7.2', check: {passed: false, errors: FOUND, warnings: ['w']}, code: V1, changes: {units: [{}]}, mail: {subject: 's', text: 't'}};
  assert.deepEqual(stored(VerdictSchema, JSON.stringify(report)), {version: '7.2', check: {passed: false, errors: FOUND}, code: V1});
  assert.equal(stored(VerdictSchema, JSON.stringify({...report, check: {passed: false, errors: [1, 2]}})), null);
});

/**
 * R2 as lastHeard reads it: `keys`, and a get that rejects for `fails`.
 * @param {Record<string, string>} keys
 * @param {string} [fails]
 */
const bucket = (keys, fails) => ({get: async (/** @type {string} */ key) => {
  if (key === fails) throw new Error('R2 is down');
  return keys[key] ?? null;
}});
const RECHECK_REPORT = 'reports/20261223T052300Z.json';
/** The state's last re-check's report, as this code writes it; `with` changed. @param {object} [with_] */
const recheckReport = (with_ = {}) => JSON.stringify({id: '20261223T052300Z', outcome: 'recheck', snapshot: ID, version: '7.2',
  check: {passed: false, errors: HALF, warnings: []}, errorsSince: {report: ID, added: [], gone: [WEAPON]}, ...with_});

test('the errors last heard of: the last re-check\'s of the snapshot, set against those before it; else the snapshot\'s own; R2 failing rejects', async () => {
  const own = /** @type {import('./recheck.js').Checked} */ (failed({check: {passed: false, errors: FOUND}}));
  const keys = deepFreeze({[RECHECK_REPORT]: recheckReport()});
  assert.deepEqual(await lastHeard(bucket(keys), ID, own, tried({code: V2})), {report: '20261223T052300Z', errors: HALF});
  // The first re-check, or the state's last of another snapshot: the snapshot's own.
  for (const last of [undefined, tried({snapshot: OLD})]) {
    assert.deepEqual(await lastHeard(bucket(keys), ID, own, last), {report: ID, errors: FOUND});
  }
  // Its report gone from R2; a stopped one's (no checks); one from before errorsSince, its errors never mailed; errors that aren't text.
  assert.deepEqual(await lastHeard(bucket({}), ID, own, tried()), {report: ID, errors: FOUND});
  for (const text of [JSON.stringify({outcome: 'recheck', version: null, check: null}), recheckReport({errorsSince: undefined}),
    recheckReport({check: {passed: false, errors: [1], warnings: []}})]) {
    assert.deepEqual(await lastHeard(bucket({[RECHECK_REPORT]: text}), ID, own, tried()), {report: ID, errors: FOUND}, text);
  }
  await assert.rejects(lastHeard(bucket(keys, RECHECK_REPORT), ID, own, tried()), /R2 is down/);
});
