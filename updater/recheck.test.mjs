// When a snapshot whose checks failed is checked again (recheck.js
// rechecks): each rule on deep-frozen inputs, where a write throws.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {deepFreeze} from '../src/lib/deepFreeze.js';
import {rechecks} from './recheck.js';

const OLD = '20261217T155616Z';
const ID = '20261222T052300Z';
const LATER = '20261230T000000Z';
const AT = '2026-12-23T05:23:00.000Z';
const V1 = 'v1';
const V2 = 'v2';
const SEED = deepFreeze([{at: '2026-12-17T15:56:16.834Z', from: null, to: OLD, by: /** @type {const} */ ('hand')}]);
/** ID's own report: its checks failed with V1; `with` changed. @param {object} [with_] */
const failed = (with_ = {}) => deepFreeze({version: '7.2', check: {passed: false}, code: V1, ...with_});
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
