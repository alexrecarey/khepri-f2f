// Run with: yarn test:js
// Classic: what each side's inputs show, Smoke as a Dodge, Not opposed, and
// the results a not-opposed roll gives (the WASM engine, as the app runs it).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initSync, calculate as runEngine} from '../engine/wasm/khepri_engine.js';
import {calculate} from '../engine/calculate.js';
import {DEFAULT_PARAMS, fullParams} from '../engine/params.js';
import {summarize} from '../results/summary.js';
import {headline} from '../results/headline.js';
import {army} from '../army/testArmy.mjs';
import {classicSide, classicTargets, toClassic} from './classicView.js';
import {matchupView} from './matchupView.js';
import {reduce} from './reduce.js';
import {classicRollSummary} from './rolls.js';
import {EMPTY_SIDE, initialState} from './schema.js';
import {stateFromUrl, urlFromState} from './url.js';

/** @typedef {import('../types.js').Params} Params */

initSync({module: readFileSync(new URL('../engine/wasm/khepri_engine_bg.wasm', import.meta.url))});

// Corax-1 (Viral Combi Rifle), a Chaksa, and a 112 with Smoke Grenades (45).
const corax = {...EMPTY_SIDE, unitId: 1934, factionId: 603, groupId: 1, optionId: 4};
const chaksa = {...EMPTY_SIDE, unitId: 1310, factionId: 801, groupId: 1, optionId: 1};
const smoker = {...EMPTY_SIDE, unitId: 1284, factionId: 301, groupId: 1, optionId: 4761, weaponKey: '45:'};

/**
 * "Modify in Classic" on a matchup.
 * @param {import('../types.js').Matchup['A']} A
 * @param {import('../types.js').Matchup['B']} B
 */
const openInClassic = (A, B) => {
  const params = /** @type {Params} */ (matchupView(army, {A, B, rangeCm: 20}).params);
  return {matchup: params, classic: reduce(initialState(), {type: 'openInClassic', params}).classic};
};

/** @param {Params} p */
const results = (p) => summarize(calculate(p, runEngine), classicTargets(p), p);

test('causesSaves reads the AMMO table: a Dodge, Smoke and NONE get no PS or ARM steppers', () => {
  for (const ammo of /** @type {const} */ (['DODGE', 'SMOKE', 'NONE'])) {
    assert.equal(classicSide({...DEFAULT_PARAMS, ammoA: ammo}, 'A').causesSaves, false, ammo);
  }
  for (const ammo of /** @type {const} */ (['N', 'DA', 'EXP', 'T2', 'PLASMA'])) {
    assert.equal(classicSide({...DEFAULT_PARAMS, ammoA: ammo}, 'A').causesSaves, true, ammo);
  }
  assert.equal(classicSide({...DEFAULT_PARAMS, burstB: 0}, 'B').causesSaves, false);
});

test('Modify in Classic: a Smoke throw against a Dodge is a Dodge on the thrower\'s side, Not opposed on', () => {
  const {matchup, classic} = openInClassic(smoker, {...chaksa, weaponKey: 'dodge'});
  assert.deepEqual([matchup.ammoA, matchup.unopposed], ['SMOKE', true]);
  assert.deepEqual([classic.ammoA, classic.ammoB, classic.unopposed], ['DODGE', 'DODGE', true]);
  assert.equal(classicSide(classic, 'A').causesSaves, false);
  const s = /** @type {import('../types.js').Summary} */ (results(classic));
  // Each side's success is "Dodged", not a wound; neither wounds.
  assert.equal(s.attacks?.active.state, 'Dodged');
  assert.equal(s.attacks?.reactive.state, 'Dodged');
});

test('Modify in Classic: a rifle against a Smoke ARO is a Dodge on the Smoke side, a Face to Face Roll', () => {
  const {matchup, classic} = openInClassic(corax, smoker);
  assert.deepEqual([matchup.ammoB, matchup.unopposed], ['SMOKE', false]);
  assert.deepEqual([classic.ammoA, classic.ammoB, classic.unopposed], ['DA', 'DODGE', false]);
  assert.equal(classicSide(classic, 'B').causesSaves, false);
  assert.equal(classicSide(classic, 'A').causesSaves, true);
  const s = /** @type {import('../types.js').Summary} */ (results(classic));
  assert.equal(s.unopposed, false);
  assert.equal(s.atLeast.reactive[0], 0);   // the Smoke side wins, but wounds nobody
  assert.ok(s.win.reactive > 0);
  // The dice are the Matchup's: Smoke and a Dodge both win without a save.
  assert.deepEqual(results(matchup)?.win, s.win);
});

test('toClassic: only Smoke changes, to a Dodge; an old Classic link with Smoke opens as a Dodge', () => {
  assert.deepEqual(toClassic({...DEFAULT_PARAMS, ammoA: 'SMOKE', ammoB: 'NONE'}), {...DEFAULT_PARAMS, ammoA: 'DODGE', ammoB: 'NONE'});
  const p = /** @type {Params} */ ({...DEFAULT_PARAMS, ammoB: 'DA'});
  assert.equal(toClassic(p), p);
  assert.equal(stateFromUrl('?mode=basic&ammoA=SMOKE&unopposed=true').classic?.ammoA, 'DODGE');
});

test('Not opposed round-trips through the Classic URL; a link without it is a Face to Face Roll', () => {
  const on = reduce({...initialState(), mode: 'basic'}, {type: 'setClassic', key: 'unopposed', value: true});
  const url = urlFromState(on);
  assert.match(url, /unopposed=true/);
  assert.equal(stateFromUrl(url).classic?.unopposed, true);
  const off = reduce(on, {type: 'setClassic', key: 'unopposed', value: false});
  assert.doesNotMatch(urlFromState(off), /unopposed/);
  assert.equal(stateFromUrl('?mode=basic&burstA=4&ammoB=DODGE').classic?.unopposed, false);
});

test('classicTargets: a Dodge rolled on its own is "Dodged"; nothing else has a State', () => {
  assert.equal(classicTargets({...DEFAULT_PARAMS, ammoB: 'DODGE'}), null);                 // a Face to Face Roll
  const t = classicTargets({...DEFAULT_PARAMS, ammoB: 'DODGE', unopposed: true});
  assert.equal(t?.active, null);                                                            // the shot wounds
  assert.deepEqual(t?.reactive?.map((st) => [st.label, st.onWin]), [['Dodged', true]]);
});

test('a not-opposed Classic roll: each side\'s own chance in the results and the saved line (Smoke 14 against Dodge 11)', () => {
  const p = fullParams({burstA: 1, successValueA: 14, ammoA: 'DODGE', burstB: 1, successValueB: 11, ammoB: 'DODGE', unopposed: true});
  const s = /** @type {import('../types.js').Summary} */ (results(p));
  assert.equal(s.unopposed, true);
  const line = classicRollSummary(p, s);
  assert.deepEqual([line.ap, line.rp], ['70%', '55%']);
  // The headline says the same.
  const h = headline(s, 'win', p);
  assert.deepEqual([h.text.active, h.text.reactive], ['70.0%', '55.0%']);
  // A shot against a Dodge, not opposed: the shot's wounds, the Dodge's own chance.
  const shot = fullParams({burstA: 1, successValueA: 14, burstB: 1, successValueB: 11, ammoB: 'DODGE', unopposed: true});
  const r = classicRollSummary(shot, /** @type {import('../types.js').Summary} */ (results(shot)));
  assert.equal(r.rp, '55%');
  assert.notEqual(r.ap, '0%');
});
