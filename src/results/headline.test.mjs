// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {headlineChoice} from '../state/headlines.js';
import {headline, nextHeadline} from './headline.js';

// The FinalPeek fixture's numbers (Squalos HMG vs Fennec Missile L.).
/** @type {import('../types.js').Summary} */
const s = /** @type {import('../types.js').Summary} */ ({
  wpo: {active: 0.81, reactive: 0.46},
  win: {active: 0.568, reactive: 0.356, none: 0.076},
  atLeast: {active: [0.477, 0.24, 0.1], reactive: [0.286, 0.14, 0.03]},
});
/** @type {import('../types.js').Summary} */
const unopposed = /** @type {import('../types.js').Summary} */ ({
  unopposed: true, win: {active: 0, reactive: 0, none: 1}, wpo: {active: 0, reactive: 0},
  attacks: {active: {wpo: 1.2, wounded: 0.62}, reactive: {wpo: 0.5, wounded: 0.38}},
});

test('unknown or missing prefs show wounds per order', () => {
  assert.equal(headlineChoice({}), 'wpo');
  assert.equal(headlineChoice({headline: 'nonsense'}), 'wpo');
  assert.equal(headlineChoice({headline: 'win'}), 'win');
});

test('the swipe wraps round both ways', () => {
  assert.equal(nextHeadline('wpo', 1), 'win');
  assert.equal(nextHeadline('win', -1), 'wpo');
  assert.equal(nextHeadline('wound', 1), 'wpo');
  assert.equal(nextHeadline('wpo', -1), 'wound');
});

test('each headline moves wounds per order or 1+ wound to the small line', () => {
  const w = headline(s, 'wpo');
  assert.deepEqual(w.text, {active: '0.81', reactive: '0.46'});
  assert.deepEqual(w.small, ['47.7% at least one wound', '28.6%']);
  const f = headline(s, 'win');
  assert.deepEqual(f.text, {active: '56.8%', reactive: '35.6%'});
  assert.equal(f.label.active, 'wins face to face');
  assert.deepEqual(f.small, ['0.81 wounds / order', '0.46']);
  const one = headline(s, 'wound');
  assert.deepEqual(one.text, {active: '47.7%', reactive: '28.6%'});
  assert.deepEqual(one.small, ['0.81 wounds / order', '0.46']);
});

test('a Dodging side wins by dodging', () => {
  assert.equal(headline(s, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'N', ammoB: 'DODGE'})).label.reactive, 'dodges');
  assert.equal(headline(s, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'N', ammoB: 'DODGE'})).label.active, 'wins face to face');
});

test('a Dodging side shows its chance to dodge whatever the headline, and the small line leaves it out', () => {
  const dodgeB = /** @type {import('../types.js').Params} */ ({ammoA: 'N', ammoB: 'DODGE'});
  const w = headline(s, 'wpo', dodgeB);
  assert.deepEqual(w.text, {active: '0.81', reactive: '35.6%'});
  assert.deepEqual(w.label, {active: 'wounds / order', reactive: 'dodges'});
  assert.deepEqual(w.kinds, {active: 'wpo', reactive: 'win'});
  assert.deepEqual(w.small, ['47.7% at least one wound', '']);
  const one = headline(s, 'wound', dodgeB);
  assert.deepEqual(one.text, {active: '47.7%', reactive: '35.6%'});
  assert.deepEqual(one.small, ['0.81 wounds / order', '']);
  // An active Dodge: the reactive figure carries the label.
  const a = headline(s, 'wpo', /** @type {import('../types.js').Params} */ ({ammoA: 'DODGE', ammoB: 'N'}));
  assert.deepEqual(a.text, {active: '56.8%', reactive: '0.46'});
  assert.deepEqual(a.small, ['', '28.6% at least one wound']);
});

test('a Dodge against a Direct Template: the chance nobody hits', () => {
  const h = headline({...s, win: {active: 0.4, reactive: 0, none: 0.6}}, 'wpo', /** @type {import('../types.js').Params} */ ({templateA: true, ammoB: 'DODGE'}));
  assert.equal(h.text.reactive, '60.0%');
  assert.equal(headline({...s, win: {active: 0.4, reactive: 0, none: 0.6}}, 'win', /** @type {import('../types.js').Params} */ ({templateA: true, ammoB: 'DODGE'})).text.reactive, '60.0%');
});

test('not face to face: wins face to face falls back to at least one wound', () => {
  const h = headline(unopposed, 'win');
  assert.equal(h.kind, 'wound');
  assert.equal(h.fallback, true);
  assert.deepEqual(h.text, {active: '62.0%', reactive: '38.0%'});
  assert.deepEqual(h.small, ['Not face to face · 1.20 wounds / order', '0.50']);
  assert.deepEqual(headline(unopposed, 'wpo').text, {active: '1.20', reactive: '0.50'});
});

test('a side whose hits only Isolate shows the chance of Isolated, and a Reset "resets"', () => {
  const iso = /** @type {import('../types.js').Summary} */ ({...s, states: {active: [{key: 'isolated', label: 'Isolated', state: true}], reactive: [{key: 'unc'}, {key: 'dead'}]}});
  const w = headline(iso, 'wpo');
  assert.deepEqual([w.text.active, w.label.active], ['47.7%', 'Isolated']);
  assert.deepEqual([w.text.reactive, w.label.reactive], ['0.46', 'wounds / order']);
  assert.deepEqual(w.small, ['47.7% Isolated', '28.6%']);
  assert.equal(headline(iso, 'wound').label.active, 'Isolated');
  const stun = /** @type {import('../types.js').Summary} */ ({...s, states: {active: [{key: 'stunned', label: 'Stunned', state: true}], reactive: [{key: 'unc'}, {key: 'dead'}]}});
  assert.deepEqual(headline(stun, 'wpo').small, ['47.7% Stunned', '28.6%']);
  const r = headline(s, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'N', ammoB: 'DODGE'}), /** @type {import('../types.js').Ledger} */ ({A: {kind: 'attack'}, B: {kind: 'reset'}}));
  assert.equal(r.label.reactive, 'resets');
  assert.equal(headline(s, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'N', ammoB: 'DODGE'})).label.reactive, 'dodges');
});

test('a Resetting side is labelled resets, with the same chance to dodge', () => {
  const sides = /** @type {import('../types.js').Ledger} */ (/** @type {unknown} */ ({A: {kind: 'attack'}, B: {kind: 'reset'}}));
  const h = headline(s, 'wound', /** @type {import('../types.js').Params} */ ({ammoA: 'N', ammoB: 'DODGE'}), sides);
  assert.deepEqual(h.label, {active: 'at least one wound', reactive: 'resets'});
  assert.equal(h.text.reactive, '35.6%');
  assert.deepEqual(h.small, ['0.81 wounds / order', '']);
});

test('the not-face-to-face note goes with the first figure shown, even after a Dodge', () => {
  const h = headline(unopposed, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'DODGE', ammoB: 'N'}));
  assert.deepEqual(h.small, ['', 'Not face to face · 0.50 wounds / order']);
});

test('not face to face, a side whose hit places Smoke shows the chance of Smoke placed', () => {
  const smoke = /** @type {import('../types.js').Summary} */ ({...unopposed,
    attacks: {active: {wpo: 1.2, wounded: 0.62, state: null}, reactive: {wpo: 0.55, wounded: 0.55, state: 'Smoke placed'}}});
  const h = headline(smoke, 'wpo');
  assert.deepEqual([h.text.reactive, h.label.reactive], ['55.0%', 'Smoke placed']);
  assert.deepEqual([h.text.active, h.label.active], ['1.20', 'wounds / order']);
});

test('a Dodge against Smoke (not face to face) shows its chance of Dodged, not of winning', () => {
  const dodged = /** @type {import('../types.js').Summary} */ ({...unopposed,
    attacks: {active: {wpo: 0.6, wounded: 0.6, state: 'Smoke placed'}, reactive: {wpo: 0.6, wounded: 0.6, state: 'Dodged'}}});
  const h = headline(dodged, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'SMOKE', ammoB: 'DODGE'}));
  assert.deepEqual([h.text.reactive, h.label.reactive], ['60.0%', 'Dodged']);
});

test('the headline carries what each side\'s roll is, for the not-opposed sheet\'s titles', () => {
  const evading = /** @type {import('../types.js').Summary} */ ({...unopposed,
    attacks: {active: {wpo: 0.7, wounded: 0.7, state: 'Dodged'}, reactive: {wpo: 1.1, wounded: 0.5, state: null}}});
  // Classic (no ledger): its Dodge button, against a shot.
  const classic = headline(evading, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'DODGE', ammoB: 'N'}), null);
  assert.deepEqual(classic.evasion, {active: 'dodge', reactive: null});
  // Matchup: the ledger says a Dodge and a Reset (both DODGE ammunition).
  const sides = /** @type {import('../types.js').Ledger} */ (/** @type {unknown} */ ({A: {kind: 'dodge'}, B: {kind: 'reset'}}));
  const matchup = headline(evading, 'win', /** @type {import('../types.js').Params} */ ({ammoA: 'DODGE', ammoB: 'DODGE'}), sides);
  assert.deepEqual(matchup.evasion, {active: 'dodge', reactive: 'reset'});
});
