// Run with: yarn test:js
// What a roll is, as the not-opposed results title it (rules/evade.js evasionOf).
import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_PARAMS} from '../engine/params.js';
import {dodgesByAmmo, evasionOf} from './evade.js';

/** @typedef {import('../types.js').Ledger} Ledger */

const p = {...DEFAULT_PARAMS, ammoA: /** @type {const} */ ('DODGE'), ammoB: /** @type {const} */ ('N')};
/** @param {string | null} a @param {string | null} b */
const ledger = (a, b) => /** @type {Ledger} */ (/** @type {unknown} */ ({A: a && {kind: a}, B: b && {kind: b}}));

test('dodgesByAmmo: DODGE ammunition, nothing else', () => {
  assert.equal(dodgesByAmmo(p, 'A'), true);
  assert.equal(dodgesByAmmo(p, 'B'), false);
  assert.equal(dodgesByAmmo(null, 'A'), false);
});

test('evasionOf with no ledger (Classic): a side with DODGE ammunition is a Dodge, an attack is nothing', () => {
  assert.equal(evasionOf(p, 'A', null), 'dodge');
  assert.equal(evasionOf(p, 'B', null), null);
  for (const ammo of /** @type {const} */ (['N', 'DA', 'EXP', 'T2', 'PLASMA', 'NONE', 'SMOKE'])) {
    assert.equal(evasionOf({...p, ammoA: ammo}, 'A', null), null, ammo);
  }
});

test('evasionOf with a ledger (Matchup): the ledger\'s kind only, whatever the ammunition', () => {
  // DODGE ammo on both sides: a Dodge, a Reset, and an attack or nothing say what the ledger says.
  const both = {...p, ammoB: /** @type {const} */ ('DODGE')};
  assert.equal(evasionOf(both, 'A', ledger('dodge', 'reset')), 'dodge');
  assert.equal(evasionOf(both, 'B', ledger('dodge', 'reset')), 'reset');
  assert.equal(evasionOf(both, 'A', ledger('attack', 'none')), null);
  assert.equal(evasionOf(both, 'B', ledger('attack', 'none')), null);
  // A side the ledger has no entry for is no Dodge either, DODGE ammo or not.
  assert.equal(evasionOf(both, 'A', ledger(null, 'reset')), null);
  // And the ledger's Dodge holds whatever the ammunition says.
  assert.equal(evasionOf({...p, ammoA: 'N'}, 'A', ledger('dodge', null)), 'dodge');
  assert.equal(evasionOf({...p, ammoA: 'N'}, 'A', ledger('reset', null)), 'reset');
});
