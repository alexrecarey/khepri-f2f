// The not-opposed sheet's tiles (results/unopposed.js). Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {tEn} from '../i18n/index.js';
import {unopposedTiles} from './unopposed.js';

/** @typedef {import('./unopposed.js').UnopposedSummary} UnopposedSummary */

/**
 * An unopposed summary with each side's State (key and rendered label), or none.
 * @param {[string, string] | null} a
 * @param {[string, string] | null} r
 * @returns {UnopposedSummary}
 */
const summary = (a, r) => /** @type {UnopposedSummary} */ (/** @type {unknown} */ ({
  unopposed: true,
  attacks: {active: {state: a?.[1] ?? null, stateKey: a?.[0] ?? null}, reactive: {state: r?.[1] ?? null, stateKey: r?.[0] ?? null}},
  joint: {both: 0.2, onlyActive: 0.3, onlyReactive: 0.4, neither: 0.1},
}));
const names = {A: 'Fusilier', B: 'Zhanshi'};
/** @param {UnopposedSummary} s */
const texts = (s) => unopposedTiles(s, names, tEn).map((x) => [x.k, x.text]);

test('two attacks: who wounds whom', () => {
  const tiles = texts(summary(null, null));
  assert.deepEqual(tiles.map(([k]) => k), ['both', 'a', 'r', 'n']);
  assert.deepEqual(tiles.map(([, text]) => text), [tEn('unopposed.both'), tEn('unopposed.only', {name: 'Zhanshi'}),
    tEn('unopposed.only', {name: 'Fusilier'}), tEn('unopposed.nobody')]);
});

test('the same State on both sides (two Dodges) names who causes it; different States don\'t', () => {
  /** @type {[string, string]} */
  const dodged = ['dodged', 'Dodged'];
  assert.deepEqual(texts(summary(dodged, dodged)).map(([, text]) => text), [tEn('unopposed.bothHappen'),
    tEn('unopposed.onlyStateBy', {state: 'Dodged', name: 'Fusilier'}), tEn('unopposed.onlyStateBy', {state: 'Dodged', name: 'Zhanshi'}),
    tEn('unopposed.neither')]);
  const mixed = texts(summary(['smoke', 'Smoke placed'], dodged));
  assert.deepEqual([mixed[1][1], mixed[2][1]], [tEn('unopposed.onlyState', {state: 'Smoke placed'}), tEn('unopposed.onlyState', {state: 'Dodged'})]);
});

test('a tile with no chance worth showing is left out', () => {
  const s = summary(null, null);
  assert.deepEqual(unopposedTiles({...s, joint: {...s.joint, both: 0}}, names, tEn).map((x) => x.k), ['a', 'r', 'n']);
});
