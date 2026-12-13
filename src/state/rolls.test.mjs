// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {matchupView} from './matchupView.js';
import {matchupRollSummary, matchupShareCard, rollRow} from './rolls.js';
import {EMPTY_SIDE} from './schema.js';
import {army} from '../army/testArmy.mjs';

// Share-link ids: Corax-1 (Viral, Combined Army sectorial 603) and Chaksa (Tohaa).
const corax = {...EMPTY_SIDE, unitId: 1934, factionId: 603, groupId: 1, optionId: 4};
const chaksa = {...EMPTY_SIDE, unitId: 1310, factionId: 801, groupId: 1, optionId: 1, inCover: true};

test('a Matchup roll keeps each side\'s unit, weapon, crest and vanilla faction for its crest row', () => {
  const v = matchupView(army, {A: corax, B: chaksa, rangeCm: 40});
  const s = matchupRollSummary(v, null);
  assert.equal(s.a, `${s.au} · ${s.aw}`);
  assert.match(/** @type {string} */ (s.ca), /^[a-z0-9-]+$/);
  assert.match(/** @type {string} */ (s.cr), /^[a-z0-9-]+$/);
  assert.equal(s.fa, 601);   // the sectorial's vanilla army
  assert.equal(s.fr, 801);
  assert.match(s.setup, /Cover/);
});

test('rolls saved before the crests still make a row, from "Unit · Weapon"', () => {
  const r = rollRow(/** @type {import('../types.js').RollSummary} */ ({a: 'Squalos · HMG', r: 'Fennec · ML', setup: '24-32"'}));
  assert.deepEqual([r.au, r.aw, r.ru, r.rw, r.ca, r.fr], ['Squalos', 'HMG', 'Fennec', 'ML', null, null]);
});

test('the share card puts each side\'s own situation under it, with the headline the sender sees', () => {
  const v = matchupView(army, {A: {...corax, surpriseAttack: true}, B: chaksa, rangeCm: 40});
  const h = /** @type {import('../types.js').Headline} */ ({kind: 'win', kinds: {active: 'win', reactive: 'win'}, fallback: false, text: {active: '61%', reactive: '22%'}, label: {active: 'wins face to face', reactive: 'dodges'}});
  const card = matchupShareCard(v, h);
  assert.equal(card.k, 'win');
  assert.deepEqual([card.a.n, card.a.l, card.b.n, card.b.l], ['61%', 'wins face to face', '22%', 'dodges']);
  assert.equal(card.a.s, 'Surprise attack');
  assert.equal(card.b.s, 'Cover');
  assert.equal(card.x, matchupRollSummary(v, null).setup.split(' · ')[0]);
  assert.match(card.a.c, /^[a-z0-9-]+$/);
});

test('Smoke is part of the saved setup line and the share card', () => {
  const v = matchupView(army, {A: corax, B: chaksa, rangeCm: 40, smoke: true});
  assert.match(matchupRollSummary(v, null).setup, /Smoke/);
  const h = /** @type {import('../types.js').Headline} */ ({kind: 'wpo', kinds: {active: 'wpo', reactive: 'win'}, fallback: false, text: {active: '1', reactive: '2'}, label: {active: 'a', reactive: 'r'}});
  assert.match(matchupShareCard(v, h).x, / · Smoke$/);
  // The reactive side's number is a chance to dodge, not wounds per order.
  assert.equal(matchupShareCard(v, h).b.k, 'win');
  assert.equal(matchupShareCard(v, h).a.k, undefined);
});

test('Team-Ops picks go in the saved line and on the share card', () => {
  const v = matchupView(army, {A: {...corax, upgrade: 1, ball: 1}, B: chaksa, rangeCm: 40});
  assert.ok(v.A.teamOps);
  const pick = `Team-Ops: ${v.A.teamOps.chart[1]}, TacBall: ${v.A.teamOps.ball[1]}`;
  const {setup} = matchupRollSummary(v, null);
  assert.ok(setup.includes(pick.replace(', ', ' · ')), setup);
  const h = /** @type {import('../types.js').Headline} */ ({kind: 'win', kinds: {active: 'win', reactive: 'win'}, fallback: false, text: {active: '', reactive: ''}, label: {active: '', reactive: ''}});
  assert.equal(matchupShareCard(v, h).a.s, pick);
});

test('a No ARO that No LoF forces names no Fireteam, though the chip still shows (a team of 5 would lift No LoF)', () => {
  // A Zhanshi (can join a Core of 5) with No LoF on, against a shot at 16-24".
  const zhanshi = {...EMPTY_SIDE, unitId: 124, factionId: 204, groupId: 1, optionId: 1, noLof: true};
  const v = matchupView(army, {A: corax, B: {...zhanshi, ftSize: 3}, rangeCm: 60});
  assert.equal(v.B.resolved?.weapon?.kind, 'none');
  assert.equal(v.B.fireteamChip, true);
  const {setup} = matchupRollSummary(v, null);
  assert.equal(setup, matchupRollSummary(matchupView(army, {A: corax, B: {...zhanshi, ftSize: 1}, rangeCm: 60}), null).setup);
  assert.doesNotMatch(setup, /Fireteam/);
  const h = /** @type {import('../types.js').Headline} */ ({kind: 'win', kinds: {active: 'win', reactive: 'win'}, fallback: false, text: {active: '', reactive: ''}, label: {active: '', reactive: ''}});
  assert.doesNotMatch(matchupShareCard(v, h).b.s, /Fireteam/);
  // A pick the team helps (a Dodge) still names it.
  assert.match(matchupRollSummary(matchupView(army, {A: corax, B: {...zhanshi, noLof: false, ftSize: 3, weaponKey: 'dodge'}, rangeCm: 60}), null).setup, /Fireteam 3/);
});

test('a team of 5 is named where it lets the pick be made under No LoF; a No ARO never names it', () => {
  const zhanshi = {...EMPTY_SIDE, unitId: 124, factionId: 204, groupId: 1, optionId: 1, noLof: true, ftSize: 5};
  /** @param {import('../types.js').Matchup['B']} B */
  const line = (B) => matchupRollSummary(matchupView(army, {A: corax, B, rangeCm: 60}), null).setup;
  // A CC Attack: No LoF alone leaves No ARO; the team's Sixth Sense allows it.
  assert.match(line({...zhanshi, weaponKey: '5:'}), /Fireteam 5/);
  // A Direct Template (a Chain Rifle, 0-8"): the same.
  const chain = {...EMPTY_SIDE, unitId: 239, factionId: 302, groupId: 1, optionId: 2, noLof: true, ftSize: 5, weaponKey: '18:'};
  const v = matchupView(army, {A: corax, B: chain, rangeCm: 20});
  assert.equal(v.B.resolved?.weapon?.key, '18:');
  assert.match(matchupRollSummary(v, null).setup, /Fireteam 5/);
  // No ARO picked with the team at 5: the chip shows, the team is not named.
  const noAro = matchupView(army, {A: corax, B: {...zhanshi, weaponKey: 'none'}, rangeCm: 60});
  assert.equal(noAro.B.fireteamChip, true);
  assert.doesNotMatch(matchupRollSummary(noAro, null).setup, /Fireteam/);
  // A Dodge gets the team's bonus: named, as before.
  assert.match(line({...zhanshi, weaponKey: 'dodge'}), /Fireteam 5/);
});
