// Auto-live's pure rules (release.js): which rule holds a release, or a
// "Make live", a hand publish logged, a build owed; each on deep-frozen
// inputs, where a write throws.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {deepFreeze} from '../src/lib/deepFreeze.js';
import {buildAsked, buildSince, flipSince, liveDecision, ownFlip, withHandPublish} from './release.js';

const OLD = '20261217T155616Z';
const ID = '20261222T052300Z';
const LATER = '20261230T000000Z';
const AT = '2026-12-22T05:23:00.000Z';
const SEED = deepFreeze([{at: '2026-12-17T15:56:16.834Z', from: null, to: OLD, by: /** @type {const} */ ('hand')}]);
/** A report on ID that passes, diffed against OLD; `with` changed. @param {object} [with_] */
const report = (with_ = {}) => deepFreeze(/** @type {import('./check.js').Report} */ ({
  id: ID, checkedAt: AT, outcome: 'changed', snapshot: ID, baseline: OLD, changedFiles: [], live: OLD, version: '7.2',
  check: {passed: true, errors: [], warnings: ['es names, kept in English for now:']}, changes: {from: {version: '7.1', date: AT}, to: {version: '7.2', date: AT}, factions: [], units: [], weapons: []},
  summary: [], error: null, ...with_,
}));
const ON = deepFreeze({live: OLD, log: SEED, on: true, hook: true});

test('a release that passes, with warnings, newer than all made live, auto-live on and a hook: made live', () => {
  assert.equal(liveDecision(report(), ON), null);
});

test('each rule holds a release, the first that does in order: checks, changes not known, live.json moved, older, paused, no hook', () => {
  assert.equal(liveDecision(report({check: {passed: false, errors: ['x'], warnings: []}}), ON), 'checks');
  // Stopped while it built: no checks.
  assert.equal(liveDecision(report({check: null}), {...ON, on: false}), 'checks');
  // No live.json: nothing to diff against.
  assert.equal(liveDecision(report({live: null, changes: null}), {...ON, live: null}), 'unknown');
  // The diff failed.
  assert.equal(liveDecision(report({changes: null}), ON), 'unknown');
  assert.equal(liveDecision(report(), {...ON, live: LATER}), 'moved');
  assert.equal(liveDecision(report({live: LATER}), {...ON, live: LATER}), 'older');
  // Rolled back by hand from LATER: auto-live doesn't go back to ID.
  assert.equal(liveDecision(report(), {...ON, log: deepFreeze([...SEED, {at: AT, from: OLD, to: LATER, by: 'auto'}, {at: AT, from: LATER, to: OLD, by: 'hand'}])}), 'older');
  // The same snapshot again (a report rebuilt): not newer than itself.
  assert.equal(liveDecision(report(), {...ON, log: deepFreeze([...SEED, {at: AT, from: OLD, to: ID, by: 'auto'}, {at: AT, from: ID, to: OLD, by: 'hand'}])}), 'older');
  assert.equal(liveDecision(report(), {...ON, on: false}), 'paused');
  assert.equal(liveDecision(report(), {...ON, on: false, hook: false}), 'paused');
  assert.equal(liveDecision(report(), {...ON, hook: false}), 'no-hook');
});

test('"Make live" (by the owner): neither older, paused nor changes not known holds it; checks, live.json moved and no hook still do', () => {
  const back = deepFreeze({...ON, live: LATER, log: deepFreeze([...SEED, {at: AT, from: OLD, to: LATER, by: /** @type {const} */ ('auto')}]), on: false});
  // Back to ID from LATER, diffed against it, auto-live paused.
  const rollback = report({live: LATER});
  assert.equal(liveDecision(rollback, back), 'older');
  assert.equal(liveDecision(rollback, back, 'owner'), null);
  assert.equal(liveDecision(report(), {...ON, on: false}, 'owner'), null);
  assert.equal(liveDecision(report({check: {passed: false, errors: ['x'], warnings: []}}), back, 'owner'), 'checks');
  // Nothing to compare with: a diff that failed, live.json that names none it can read, or none at all (Alex, 2026-12-26).
  assert.equal(liveDecision(report({live: LATER, changes: null}), back), 'unknown');
  assert.equal(liveDecision(report({live: LATER, changes: null}), back, 'owner'), null);
  assert.equal(liveDecision(report({live: null, changes: null}), {...back, live: null}, 'owner'), null);
  // Its `live` is what live.json named as the make began (make.js), diffed or not: one that names another now was published by hand since.
  assert.equal(liveDecision(report({live: null, changes: null}), back, 'owner'), 'moved');
  assert.equal(liveDecision(report({changes: null}), back, 'owner'), 'moved');
  assert.equal(liveDecision(report(), back, 'owner'), 'moved');
  assert.equal(liveDecision(rollback, {...back, hook: false}, 'owner'), 'no-hook');
});

test('a hand publish is logged when live.json names what the log\'s last entry doesn\'t, once; no live.json logs nothing', () => {
  assert.equal(withHandPublish(SEED, OLD, AT), SEED);
  assert.equal(withHandPublish(SEED, null, AT), SEED);
  assert.deepEqual(withHandPublish(SEED, LATER, AT), [...SEED, {at: AT, from: OLD, to: LATER, by: 'hand'}]);
  assert.deepEqual(withHandPublish(deepFreeze([]), OLD, AT), [{at: AT, from: null, to: OLD, by: 'hand'}]);
});

test('a build is owed for the updater\'s own last flip of what is live, until the hook takes one asked for since', () => {
  const log = deepFreeze([...SEED, {at: AT, from: OLD, to: ID, by: /** @type {const} */ ('auto')}]);
  assert.deepEqual(ownFlip(log, ID), log[1]);
  // Published by hand since, or by hand itself: not the updater's to build.
  assert.equal(ownFlip(log, OLD), null);
  assert.equal(ownFlip(SEED, OLD), null);
  assert.equal(ownFlip(deepFreeze([]), null), null);
  const deploy = (/** @type {object} */ d) => deepFreeze(/** @type {import('./deploy.js').Deploy} */ ({snapshot: ID, build: 'b', at: AT, status: 'started', code: 200, ...d}));
  assert.equal(buildAsked(deploy({}), ID, AT), true);
  assert.equal(buildAsked(deploy({status: 'queued'}), ID, AT), true);
  assert.equal(buildAsked(deploy({status: 'not-started', build: null, code: 500}), ID, AT), false);
  assert.equal(buildAsked(deploy({snapshot: OLD}), ID, AT), false);
  // Asked for before the flip: it built what live.json named then.
  assert.equal(buildAsked(deploy({at: '2026-12-22T05:22:00.000Z'}), ID, AT), false);
  assert.equal(buildAsked(null, ID, AT), false);
  // The record itself, started or not: what a stopped make's or re-check's report says.
  assert.deepEqual(buildSince(deploy({status: 'not-started', build: null, code: 500}), ID, AT), deploy({status: 'not-started', build: null, code: 500}));
  assert.equal(buildSince(deploy({at: '2026-12-22T05:22:00.000Z'}), ID, AT), null);
  assert.equal(buildSince(null, ID, AT), null);
});

test('the last flip by one of them of a snapshot since a time: what a stopped make or re-check made live', () => {
  const log = deepFreeze([...SEED, {at: AT, from: OLD, to: ID, by: /** @type {const} */ ('auto')}, {at: AT, from: ID, to: OLD, by: /** @type {const} */ ('owner')}]);
  assert.deepEqual(flipSince(log, 'auto', ID, AT), log[1]);
  assert.equal(flipSince(log, 'owner', ID, AT), undefined);
  // Made before it began: another flip's.
  assert.equal(flipSince(log, 'auto', ID, '2026-12-22T05:24:00.000Z'), undefined);
});
