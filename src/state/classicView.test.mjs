// Run with: yarn test:js
// Classic: what each side's inputs show, Smoke as a Dodge, Not opposed, and
// the results a not-opposed roll gives (the WASM engine, as the app runs it).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initSync, calculate as runEngine} from '../engine/wasm/khepri_engine.js';
import {calculate, isUnopposed} from '../engine/calculate.js';
import {AMMO_KEYS, DEFAULT_PARAMS, fullParams} from '../engine/params.js';
import {summarize} from '../results/summary.js';
import {headline} from '../results/headline.js';
import {army} from '../army/testArmy.mjs';
import en from '../i18n/en.js';
import es from '../i18n/es.js';
import {CLASSIC_AMMO_LABEL, classicSide, classicTargets, fixedDieHelps, toClassic} from './classicView.js';
import {matchupView} from './matchupView.js';
import {reduce} from './reduce.js';
import {classicRollSummary, currentSetup, makeRoll, matchupRollSummary, setupKey} from './rolls.js';
import {EMPTY_SIDE, initialState} from './schema.js';
import {stateFromUrl, urlFromState} from './url.js';
import {ONE_VERSION} from './testVersions.mjs';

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

test('causesSaves reads the AMMO table: a Dodge, Smoke, STATE and NONE get no PS or ARM steppers', () => {
  for (const ammo of /** @type {const} */ (['DODGE', 'SMOKE', 'STATE', 'NONE'])) {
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

test('Modify in Classic: Forward Observer keeps its STATE roll, the Matchup\'s dice, a win with no wounds (no Classic button)', () => {
  const observer = {...EMPTY_SIDE, unitId: 1, factionId: 101, groupId: 1, optionId: 8, weaponKey: 'fo'};
  const {matchup, classic} = openInClassic(observer, chaksa);
  assert.equal(matchup.ammoA, 'STATE');
  assert.deepEqual(classic, matchup, 'toClassic changes only Smoke');
  assert.equal(classicSide(classic, 'A').causesSaves, false);
  const s = /** @type {import('../types.js').Summary} */ (results(classic));
  assert.deepEqual(s.win, /** @type {import('../types.js').Summary} */ (summarize(calculate(matchup, runEngine))).win);
  assert.deepEqual(s.atLeast.active, [0, 0, 0], 'Classic has no troopers, so no Targeted step');
});

test('a saved Classic roll names every ammunition and shows no PS where there is no Saving Roll (Forward Observer, an attack with no effect, a Dodge)', () => {
  const observer = {...EMPTY_SIDE, unitId: 1, factionId: 101, groupId: 1, optionId: 8, weaponKey: 'fo'};
  const {classic} = openInClassic(observer, chaksa);
  const fo = classicRollSummary(classic, /** @type {import('../types.js').Summary} */ (results(classic)));
  assert.match(fo.setup, /^no Saving Roll vs /);
  assert.doesNotMatch(fo.ad, /PS/);
  assert.match(fo.rd, /PS\d+$/);
  const none = fullParams({ammoA: 'NONE', ammoB: 'DODGE'});
  const line = classicRollSummary(none, /** @type {import('../types.js').Summary} */ (results(none)));
  assert.deepEqual([line.setup, line.ad, line.rd], ['no effect vs Dodge', 'B3 SV13', 'B1 SV13']);
  // Burst 0 rolls nothing, so no PS either, whatever its ammunition (the screen hides it too).
  const out = fullParams({burstB: 0, damageB: 7});
  assert.equal(classicSide(out, 'B').causesSaves, false);
  assert.equal(classicRollSummary(out, /** @type {import('../types.js').Summary} */ (results(out))).rd, 'B0 SV13');
  assert.equal(classicRollSummary(fullParams({damageB: 7}), null).rd, 'B1 SV13 PS7');
  // Every ammunition has a label in both languages: none shows as its raw key.
  for (const a of AMMO_KEYS) {
    for (const lang of [en, es]) assert.equal(typeof lang[/** @type {keyof typeof en} */ (CLASSIC_AMMO_LABEL[a])], 'string', a);
  }
});

test('Not opposed round-trips through the Classic URL; a link without it is a Face to Face Roll', () => {
  const on = reduce({...initialState(), mode: 'basic'}, {type: 'setClassic', key: 'unopposed', value: true});
  const url = urlFromState(on, ONE_VERSION);
  assert.match(url, /unopposed=true/);
  assert.equal(stateFromUrl(url).classic?.unopposed, true);
  const off = reduce(on, {type: 'setClassic', key: 'unopposed', value: false});
  assert.doesNotMatch(urlFromState(off, ONE_VERSION), /unopposed/);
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

test('Smoke setups: Classic after "Modify in Classic" rolls the Matchup\'s dice (a Direct Template, a shot or a Dodge opposite)', () => {
  // 'Gator' Chain Rifle and a Chain Rifle ARO (Direct Templates), Corax's Viral Combi Rifle, a Chaksa's Dodge, a 112's Smoke Grenades.
  const gator = {...EMPTY_SIDE, unitId: 1580, factionId: 501, groupId: 1, optionId: 1, weaponKey: '18:'};
  const chainAro = {...EMPTY_SIDE, unitId: 239, factionId: 302, groupId: 1, optionId: 2, weaponKey: '18:'};
  for (const [A, B, name] of /** @type {const} */ ([
    [gator, smoker, 'a Chain Rifle against a Smoke ARO'],
    [smoker, chainAro, 'Smoke against a Chain Rifle ARO'],
    [corax, smoker, 'a rifle against a Smoke ARO'],
    [smoker, corax, 'Smoke against a rifle ARO'],
    [smoker, {...chaksa, weaponKey: 'dodge'}, 'Smoke against a Dodge'],
  ])) {
    const {matchup, classic} = openInClassic(A, B);
    assert.ok(matchup.ammoA === 'SMOKE' || matchup.ammoB === 'SMOKE', name);
    assert.ok(classic.ammoA !== 'SMOKE' && classic.ammoB !== 'SMOKE', name);
    // Win chances and wounds, row for row.
    assert.deepEqual(calculate(classic, runEngine), calculate(matchup, runEngine), name);
  }
  // Against the Direct Template it is two rolls: Classic's Not opposed is on.
  assert.equal(openInClassic(gator, smoker).matchup.templateA, true);
  assert.equal(openInClassic(gator, smoker).classic.unopposed, true);
  // An old link with Smoke against a template opens the same way.
  assert.equal(stateFromUrl('?mode=basic&ammoB=SMOKE&templateA=true').classic?.unopposed, true);
});

test('a Dodge whose roll is not really two rolls never shows as wounds, whatever Not opposed says', () => {
  // Not opposed on, the other side rolls nothing (burst 0): one roll. Both ways round.
  for (const [dodger, idle, role] of /** @type {const} */ ([['A', 'B', 'active'], ['B', 'A', 'reactive']])) {
    const p = fullParams({[`burst${dodger}`]: 2, [`successValue${dodger}`]: 14, [`ammo${dodger}`]: 'DODGE', [`burst${idle}`]: 0, unopposed: true});
    assert.equal(classicTargets(p), null, dodger);
    const s = /** @type {import('../types.js').Summary} */ (results(p));
    assert.equal(s.wpo[role], 0, dodger);
    assert.equal(s.atLeast[role][0], 0, dodger);
    assert.ok(s.win[role] > 0.9, dodger);
  }
});

test('a Classic roll saved with Smoke loads as a Dodge, still counts as saved, and the stored roll is left as it was', () => {
  const stored = fullParams({burstA: 1, successValueA: 14, ammoA: 'SMOKE', burstB: 1, successValueB: 11, ammoB: 'DODGE', unopposed: true});
  const roll = makeRoll({mode: 'basic', setup: stored, summary: {a: '', r: '', ad: '', rd: '', setup: '', ap: '', rp: ''}, now: 1});
  const before = {...initialState(), lists: {...initialState().lists, saved: [roll]}};
  const loaded = reduce(before, {type: 'loadRoll', id: roll.id});
  assert.equal(loaded.mode, 'basic');
  assert.equal(loaded.classic.ammoA, 'DODGE');
  // Loading doesn't rewrite the stored roll.
  assert.deepEqual(loaded.lists.saved, before.lists.saved);
  assert.equal(/** @type {Params} */ (loaded.lists.saved[0].setup).ammoA, 'SMOKE');
  // The Save button's check (ui/useSaveRoll.js): this setup is that roll.
  const key = setupKey(loaded.mode, currentSetup(loaded));
  assert.equal(loaded.lists.saved.find((r) => setupKey(r.mode, r.setup) === key)?.id, roll.id);
  // So tapping it removes the stored roll instead of adding a second one.
  assert.deepEqual(reduce(loaded, {type: 'deleteRoll', id: roll.id}).lists.saved, []);
});

test('the fixed die hides while Not opposed is on, and comes back as the player left it', () => {
  const s0 = reduce({...initialState(), mode: 'basic'}, {type: 'setClassic', key: 'fixedFaceToFace', value: true});
  assert.equal(fixedDieHelps(s0.classic), true);
  const on = reduce(s0, {type: 'setClassic', key: 'unopposed', value: true});
  assert.equal(fixedDieHelps(on.classic), false);
  assert.equal(on.classic.fixedFaceToFace, true);                   // kept, only hidden
  const off = reduce(on, {type: 'setClassic', key: 'unopposed', value: false});
  assert.equal(fixedDieHelps(off.classic), true);
  assert.equal(off.classic.fixedFaceToFace, true);
});

test('the fixed die\'s chip shows exactly when it changes the roll; where the controls reach, exactly while Not opposed is off', () => {
  // What the player reads: who wins and the wounds, not the roll count
  // (Special Dice against Reactive burst 0 change only that).
  /** @param {Params} c */
  const read = (c) => {
    const r = calculate(c, runEngine);
    return JSON.stringify([r.faceToFace.map((x) => [x.player, x.chance]), r.expectedWounds.map((x) => [x.player, x.wounds, x.chance])]);
  };
  // Not opposed on, links and saved rolls included (Active burst 0, which
  // Classic's stepper can't reach). Default Success Values (13) and N, which
  // causes saves: no value where a fixed and a rolled die always agree.
  let shown = 0;
  let states = 0;
  for (const burstA of [0, 1, 3]) for (const burstB of [0, 1, 4]) for (const templateA of [false, true]) for (const templateB of [false, true]) {
    for (const ammoA of /** @type {const} */ (['N', 'DODGE'])) for (const ammoB of /** @type {const} */ (['N', 'DODGE'])) {
      const p = {...DEFAULT_PARAMS, burstA, burstB, templateA, templateB, ammoA, ammoB, unopposed: true};
      const changes = read({...p, fixedFaceToFace: true}) !== read({...p, fixedFaceToFace: false});
      assert.equal(fixedDieHelps(p), changes, JSON.stringify(p));
      states++;
      if (changes) shown++;
    }
  }
  assert.equal(states, 144);
  assert.ok(shown > 0);    // the link-only states where it counts are in the grid
  // The one from the review: Active burst 0 against a Reactive Direct Template: no roll to fix.
  assert.equal(fixedDieHelps(/** @type {Params} */ (stateFromUrl('?mode=basic&burstA=0&templateB=true&unopposed=true').classic)), false);
  assert.equal(fixedDieHelps(/** @type {Params} */ (stateFromUrl('?mode=basic&burstA=0&fixedFaceToFace=true&unopposed=true').classic)), true);
  // Everywhere Classic's controls reach (Active burst 1+), the chip is as before: hidden exactly while Not opposed is on.
  for (const burstA of [1, 3]) for (const burstB of [0, 1, 4]) for (const templateA of [false, true]) for (const templateB of [false, true]) {
    for (const ammoB of /** @type {const} */ (['N', 'DODGE'])) for (const unopposed of [false, true]) {
      const p = {...DEFAULT_PARAMS, burstA, burstB, templateA, templateB, ammoB, unopposed};
      assert.equal(fixedDieHelps(p), !unopposed, JSON.stringify(p));
    }
  }
});

test('a Dodge against a Direct Template: the saved line gives the Dodge the chance the headline shows', () => {
  // The headline's figure, as the saved line rounds it ("45%").
  /** @param {import('../types.js').Headline} h @param {'active' | 'reactive'} side */
  const shown = (h, side) => `${Math.round(100 * h.value[side])}%`;
  // Matchup: a 'Gator' Chain Rifle against a Chaksa's Dodge, one roll.
  const gator = {...EMPTY_SIDE, unitId: 1580, factionId: 501, groupId: 1, optionId: 1, weaponKey: '18:'};
  const v = matchupView(army, {A: gator, B: {...chaksa, weaponKey: 'dodge'}, rangeCm: 20});
  const mp = /** @type {Params} */ (v.params);
  assert.deepEqual([mp.templateA, mp.ammoB, isUnopposed(mp)], [true, 'DODGE', false]);
  const ms = /** @type {import('../types.js').Summary} */ (summarize(calculate(mp, runEngine), v.targets, mp));
  const ml = matchupRollSummary(v, ms);
  assert.equal(ml.rp, shown(headline(ms, 'win', mp, v.ledger?.ledger), 'reactive'));
  assert.notEqual(ml.rp, '0%');
  // Classic with Not opposed off: the same kind of roll typed in.
  const cp = fullParams({burstA: 2, templateA: true, damageA: 14, burstB: 1, successValueB: 12, ammoB: 'DODGE'});
  const cs = /** @type {import('../types.js').Summary} */ (results(cp));
  const cl = classicRollSummary(cp, cs);
  assert.equal(cl.rp, shown(headline(cs, 'win', cp), 'reactive'));
  assert.notEqual(cl.rp, '0%');
});
