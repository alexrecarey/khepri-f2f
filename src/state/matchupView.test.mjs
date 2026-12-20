// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pickTrooper, pickWeapon, setUpgrade} from './actions.js';
import {stateFromUrl} from './url.js';
import {matchupCore, matchupView, renderMatchup} from './matchupView.js';
import {tEn, translator} from '../i18n/index.js';
import {render} from '../i18n/message.js';
import {SKILL} from '../army/ids.js';
import es from '../i18n/es.js';
import {reduce} from './reduce.js';
import {EMPTY_SIDE, initialState} from './schema.js';
import {unitById} from '../army/lookup.js';
import {modeName} from '../army/names.js';
import {army, unitByIsc} from '../army/testArmy.mjs';
import {matchupRollSummary, matchupShareCard} from './rolls.js';
import {headline} from '../results/headline.js';
import {LIMITS} from '../engine/params.js';
import {initSync, calculate as runEngine} from '../engine/wasm/khepri_engine.js';
import {calculate} from '../engine/calculate.js';
import {summarize} from '../results/summary.js';

/** @typedef {import('../types.js').MatchupView} MatchupView */
/** @typedef {import('../types.js').LedgerSide} LedgerSide */
/** @typedef {import('../types.js').Section} Section */
/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */
/** @typedef {import('../types.js').AppState} AppState */

initSync({module: readFileSync(new URL('../engine/wasm/khepri_engine_bg.wasm', import.meta.url))});

// Share-link ids: Corax-1 (Viral) and Chaksa.
const corax = {...EMPTY_SIDE, unitId: 1934, factionId: 603, groupId: 1, optionId: 4};
const chaksa = {...EMPTY_SIDE, unitId: 1310, factionId: 801, groupId: 1, optionId: 1};

test('no weapon picked: each side rolls its default weapon, and the matchup is complete', () => {
  const v = matchupView(army, {A: corax, B: chaksa, rangeCm: 40});
  assert.ok(v.A.sel.weaponKey);
  assert.ok(v.B.sel.weaponKey);
  assert.ok(v.complete);
  assert.ok(v.params && v.ledger);
  assert.ok(v.params.burstA >= 1);
  assert.match(/** @type {LedgerSide} */ (v.ledger.ledger.A).dice, /^B\d/);
  // The default is derived, never written back into the document.
  assert.equal(corax.weaponKey, null);
});

test('without the army data the view is empty but keeps the selections', () => {
  const v = matchupView(null, {A: corax, B: chaksa, rangeCm: 40});
  assert.equal(v.ready, false);
  assert.equal(v.complete, false);
  assert.ok(v.hasSelection);
  // The empty side is sideView's own shape, not a copy of it.
  const full = matchupView(army, {A: corax, B: chaksa, rangeCm: 40});
  assert.deepEqual(Object.keys(v.A), Object.keys(full.A));
  assert.equal(v.A.sel.unitId, corax.unitId);
  assert.deepEqual([v.A.resolved, v.A.weapons, v.A.groups, v.A.pseudo, v.A.cc, v.A.hacked], [null, [], [], [], false, false]);
});

test('matchupCore resolves each side once and its view reads that resolution\'s lists', () => {
  // resolveSelection reaches the unit through army.units (army/lookup.js) and
  // nothing else in the core does, so those reads count the resolutions.
  let reads = 0;
  const counted = new Proxy(army, {get: (t, k) => { if (k === 'units') reads++; return t[/** @type {keyof typeof t} */ (k)]; }});
  unitById(counted, corax.unitId);   // the lookup builds its map on the first read
  reads = 0;
  const core = matchupCore(counted, {A: corax, B: chaksa, rangeCm: 40});
  assert.equal(reads, 2);
  for (const x of [core.A, core.B]) {
    assert.ok(x.resolved);
    assert.equal(x.weapons, x.resolved.weapons);
    assert.equal(x.ccWeapons, x.resolved.ccWeapons);
    assert.equal(x.programs, x.resolved.programs);
    // The default pick is in the lists it was picked from.
    assert.ok(x.weapons.includes(/** @type {import('../types.js').WeaponEntry} */ (x.resolved.weapon)));
  }
  // The reactive side alone is offered No ARO.
  assert.ok(!core.A.pseudo.some((w) => w.kind === 'none'));
  assert.ok(core.B.pseudo.some((w) => w.kind === 'none'));
});

test('pickTrooper preselects the weapon the query matched', () => {
  const view = matchupView(army, {A: corax, B: chaksa, rangeCm: 40});
  const other = view.A.weapons.find((w) => w.key !== view.A.sel.weaponKey);
  assert.ok(other);
  // A weapon's id is the Army's number (a program's would be its key).
  const hit = /** @type {import('../types.js').ProfileHit} */ ({unitId: 1934, armyFactionId: 603, groupId: 1, profileId: null, optionId: 4, weaponId: other.id});
  const s = reduce(initialState(), pickTrooper(army, 'A', hit));
  assert.equal(army.weapons[other.id] !== undefined, true);
  assert.equal(/** @type {import('../types.js').WeaponEntry} */ (/** @type {ResolvedSide} */ (matchupView(army, s.matchup).A.resolved).weapon).id, other.id);
});

test('side cards: weapon groups, names, faction and the chips that apply', () => {
  const v = matchupView(army, {A: corax, B: chaksa, rangeCm: 40});
  for (const s of /** @type {import('../types.js').Side[]} */ (['A', 'B'])) {
    const side = v[s];
    assert.ok(side.resolved);
    assert.ok(side.groups.length > 0);
    // Every weapon, CC weapon, program and pseudo-weapon (Dodge...) is in exactly one group.
    const keys = side.groups.flatMap((g) => (g.modes ? g.modes.map((w) => w.key) : [g.w.key]));
    assert.deepEqual([...keys].sort(), [...side.weapons, ...side.ccWeapons, ...side.programs, ...side.pseudo].map((w) => w.key).sort());
    assert.equal(side.short, side.resolved.unit.isc.split(',')[0].trim());
    assert.ok(side.faction);
  }
  assert.equal(v.B.surprise, 0);   // Surprise Attack is offered on the active side only
});

test('range bands: each side\'s Range MOD per band; none for a Dodge', () => {
  const v = matchupView(army, {A: corax, B: {...chaksa, weaponKey: 'dodge'}, rangeCm: 40});
  assert.equal(v.bands.length, 7);
  assert.ok(v.bands.some((b) => typeof b.A === 'number'));
  assert.ok(v.bands.every((b) => b.B === undefined));
});

test('Smoke is passed to the rules: a side without MSV that cannot see rolls nothing', () => {
  const plain = matchupView(army, {A: corax, B: chaksa, rangeCm: 40});
  const smoke = matchupView(army, {A: corax, B: chaksa, rangeCm: 40, smoke: true});
  assert.deepEqual(smoke.zones, {smoke: true, whiteNoise: false});
  assert.ok(smoke.vis && smoke.vis.A && smoke.vis.B);
  // Whatever these two carry, Smoke changes the dice or blocks a side.
  assert.notDeepEqual(smoke.params, plain.params);
});

// The first loadout (in army order) carrying weapon `id`, as a selection.
function withWeapon(id) {
  for (const u of army.units) {
    for (const [fid, {groups}] of Object.entries(u.byFaction)) {
      for (const g of groups) {
        const o = g.options.find((x) => x.weapons.some((w) => w.id === id));
        if (o) return {...EMPTY_SIDE, unitId: u.id, factionId: Number(fid), groupId: g.id, profileId: g.profiles[0].id, optionId: o.id};
      }
    }
  }
  return null;
}

test('CC weapons are in the weapon list; a CC Mode joins its weapon as a BS / CC mode', () => {
  const kobra = withWeapon(221);
  assert.ok(kobra);
  const v = matchupView(army, {A: kobra, B: chaksa, rangeCm: 40});
  const g = v.A.groups.find((x) => x.id === 221);
  assert.ok(g && g.modes);
  assert.deepEqual(g.modes.map((w) => modeName(w, tEn)), ['BS', 'CC']);
  assert.ok(v.A.groups.some((x) => x.w.kind === 'cc' && !x.modes));
  // The default stays a shot.
  assert.equal(v.A.resolved?.weapon?.kind, 'bs');
});

test('Team-Ops chips: the chart and TacBall options show for Team-Ops troopers only', () => {
  const v = matchupView(army, {A: corax, B: chaksa, rangeCm: 40});
  assert.ok(v.A.teamOps);
  assert.ok(v.A.teamOps.chart.includes('BS+1'));
  assert.ok(v.A.teamOps.ball.includes('Plasma Carbine'));
  assert.equal(v.B.teamOps, null);
});

test('Team-Ops picks: a weapon joins the weapon list, a stat shows in the ledger, dropping it resets the weapon', () => {
  const at = (A) => matchupView(army, {A, B: chaksa, rangeCm: 40});
  const t = at(corax).A.teamOps;
  assert.ok(t);
  const plain = at(corax);
  assert.ok(!plain.A.weapons.some((w) => w.row.name === 'Plasma Carbine'));

  /** @type {AppState} */
  let s = {...initialState(), matchup: {...initialState().matchup, A: corax, B: chaksa}};
  s = reduce(s, setUpgrade(army, s, 'A', {ball: t.ball.indexOf('Plasma Carbine')}));
  const plasma = at(s.matchup.A).A.weapons.find((w) => w.row.name === 'Plasma Carbine');
  assert.ok(plasma);
  // No kind: a plain weapon pick.
  s = reduce(s, /** @type {import('../types.js').Action} */ ({type: 'pickWeapon', side: 'A', key: plasma.key}));
  assert.equal(at(s.matchup.A).A.resolved?.weapon?.row?.name, 'Plasma Carbine');
  // The TacBall pick goes: so does its weapon, back to the default.
  s = reduce(s, setUpgrade(army, s, 'A', {ball: null}));
  assert.equal(s.matchup.A.weaponKey, null);
  assert.equal(at(s.matchup.A).A.resolved?.weapon?.key, plain.A.resolved?.weapon?.key);

  s = reduce(s, setUpgrade(army, s, 'A', {upgrade: t.chart.indexOf('BS+1')}));
  const v = at(s.matchup.A);
  assert.ok(v.A.resolved?.profile && plain.A.resolved?.profile && v.ledger);
  assert.equal(v.A.resolved.profile.bs, plain.A.resolved.profile.bs + 1);
  assert.deepEqual(/** @type {Section} */ (/** @type {LedgerSide} */ (v.ledger.ledger.A).sv).lines[0], {value: plain.A.resolved.profile.bs + 1, label: 'BS (Team-Ops: BS+1)', by: null});
});

test('a Stun Pistol: its target can only be Stunned, however many wounds it has', () => {
  const magistrate = {...EMPTY_SIDE, unitId: /** @type {import('../types.js').UnitRow} */ (army.units.find((x) => x.slug === 'bca-magistrates')).id, factionId: 101, groupId: 1, optionId: 1};
  const plain = matchupView(army, {A: magistrate, B: chaksa, rangeCm: 20});
  const stun = plain.A.weapons.find((w) => w.row.name === 'Stun Pistol');
  assert.ok(stun, 'the Stun Pistol is a weapon button');
  const v = matchupView(army, {A: {...magistrate, weaponKey: stun.key}, B: chaksa, rangeCm: 20});
  assert.ok(v.targets?.active && v.targets.reactive && v.ledger);
  assert.deepEqual(v.targets.active.map((t) => t.label), ['Stunned']);
  assert.notDeepEqual(v.targets.reactive.map((t) => t.label), ['Stunned']);
  assert.ok(v.ledger.notes.includes('Active: Stun Pistol; a failed save leaves the target Stunned, not wounded'));
});

test('a Team-Ops Jammer: Reset shows against it, and its target can only be Isolated', () => {
  const u = army.units.find((x) => x.slug === 'confessor-team-ops');
  assert.ok(u && u.upgrades);
  const f = u.inFactions[0];
  const g = u.byFaction[f].groups.find((x) => /Heavy/i.test(/** @type {string} */ (x.isc)));
  assert.ok(g);
  const A = {...EMPTY_SIDE, unitId: u.id, factionId: f, groupId: g.id, optionId: g.options[0].id, ball: u.upgrades.ball.findIndex((i) => i.label === 'Jammer')};
  const plain = matchupView(army, {A, B: chaksa, rangeCm: 20});
  assert.ok(!plain.B.groups.some((x) => x.w?.kind === 'reset'), 'no Reset against a shot');
  const jam = plain.A.weapons.find((w) => w.row.name === 'Jammer');
  assert.ok(jam, 'the Jammer is a weapon button');
  const v = matchupView(army, {A: {...A, weaponKey: jam.key}, B: chaksa, rangeCm: 20});
  assert.ok(v.B.groups.some((x) => x.w?.kind === 'reset'));
  assert.ok(v.targets?.active && v.ledger);
  assert.deepEqual(v.targets.active.map((t) => t.label), ['Isolated']);
  assert.ok(!v.ledger.notes.some((n) => n.includes('Not rolled')));
  const reset = matchupView(army, {A: {...A, weaponKey: jam.key}, B: {...chaksa, weaponKey: 'reset'}, rangeCm: 20});
  assert.ok(reset.ledger && reset.params && reset.B.resolved?.profile);
  assert.equal(/** @type {LedgerSide} */ (reset.ledger.ledger.B).kind, 'reset');
  assert.equal(reset.params.successValueB, reset.B.resolved.profile.wip);
});

test('a language change renders the same core again: the rules are not re-applied', () => {
  const core = matchupCore(army, {A: corax, B: {...chaksa, inCover: true}, rangeCm: 40});
  const en = renderMatchup(core);
  const esView = renderMatchup(core, translator(es, 'es'));
  // The core is untouched and shared: the rules' output is one object both renders read.
  assert.equal(en.params, core.params);
  assert.equal(esView.params, core.params);
  assert.equal(en.derived, core.derived, 'the view hands the core\'s derivation through untouched');
  assert.ok(core.derived && esView.ledger && en.ledger && en.targets?.active);
  assert.equal(typeof core.derived.notes[0], 'object', 'the core keeps descriptors');
  // Only the words differ.
  assert.notDeepEqual(esView.ledger.notes, en.ledger.notes);
  const esSv = /** @type {Section} */ (/** @type {LedgerSide} */ (esView.ledger.ledger.B).sv);
  const enSv = /** @type {Section} */ (/** @type {LedgerSide} */ (en.ledger.ledger.B).sv);
  assert.deepEqual(esSv.lines.map((l) => l.value), enSv.lines.map((l) => l.value));
  assert.notDeepEqual(esSv.lines.map((l) => l.label), enSv.lines.map((l) => l.label));
  assert.equal(typeof en.ledger.notes[0], 'string');
  assert.equal(typeof en.targets.active[0].label, 'string');
  // matchupView is the two passes composed.
  assert.deepEqual(matchupView(army, {A: corax, B: {...chaksa, inCover: true}, rangeCm: 40}), en);
});

test('the side view holds the allies in contact to what fits, as the CC Attack counts them', () => {
  const cc = /** @type {import('../types.js').WeaponGroup} */ (matchupCore(army, {A: corax, B: chaksa, rangeCm: 40}).A.groups.find((g) => g.w.kind === 'cc')).w;
  const v = matchupCore(army, {A: {...corax, weaponKey: cc.key, ccAllies: 99}, B: chaksa, rangeCm: 40}).A;
  assert.ok(v.ccAlliesMax > 0);
  assert.equal(v.ccAllies, v.ccAlliesMax);
  // Not CC attacking: no allies count.
  assert.equal(matchupCore(army, {A: {...corax, ccAllies: 3}, B: chaksa, rangeCm: 40}).A.ccAllies, 0);
});

// Supportware (rules/supportware.js): a Pathfinder Dronbot (REM) in
// PanOceania, which fields EVO hackers; a Vystrel (REM) in Ariadna, which
// doesn't; a Fusilier (no REM).
/**
 * @param {import('../types.js').UnitRow} unit
 * @param {number} factionId
 * @param {Partial<import('../types.js').Selection>} [over]
 */
const first = (unit, factionId, over = {}) => {
  const group = unit.byFaction[factionId].groups[0];
  return {...EMPTY_SIDE, unitId: unit.id, factionId, groupId: group.id, profileId: group.profiles[0].id, optionId: group.options[0].id, ...over};
};

test('Supportware: the side card offers the chips that change the pick, the saved roll names the one in use', () => {
  const pathfinder = first(unitByIsc('Pathfinder Dronbot'), 101, {weaponKey: '33:', supportware: 'enhancedReaction'});
  const matchup = {A: first(unitByIsc('Fusiliers'), 101), B: pathfinder, rangeCm: 40};
  const view = matchupView(army, matchup);
  assert.deepEqual(view.B.supportware, ['assistedFire', 'enhancedReaction']);
  assert.deepEqual(view.A.supportware, []);
  assert.equal(view.params?.burstB, 2);
  assert.match(matchupRollSummary(view, null).setup, /Enhanced Reaction/);
  // Its B1 Flash Pulse is B2 in ARO too.
  const pulse = matchupView(army, {...matchup, B: {...pathfinder, weaponKey: '72:'}});
  assert.deepEqual(pulse.B.supportware, ['assistedFire', 'enhancedReaction']);
  assert.equal(pulse.params?.burstB, 2);
  // A Dodge: no chips, and the saved roll doesn't name the one left on.
  const dodge = matchupView(army, {...matchup, B: {...pathfinder, weaponKey: 'dodge'}});
  assert.deepEqual(dodge.B.supportware, []);
  assert.doesNotMatch(matchupRollSummary(dodge, null).setup, /Enhanced Reaction/);
  // Ariadna has no EVO hacker: no chips.
  assert.deepEqual(matchupView(army, {...matchup, B: first(unitByIsc('Vystrel Mobile Artillery Regiment'), 301)}).B.supportware, []);
});

test('No LoF on the reactive: beyond its ZoC only No ARO can be picked; inside it, a Dodge or No ARO', () => {
  // Chaksa shoots its Combi Rifle at Corax, who can't see it. (Chaksa has
  // Sixth Sense: as the reactive it would get no chip.)
  const blind = {...corax, noLof: true};
  const far = matchupView(army, {A: chaksa, B: blind, rangeCm: 40});
  assert.equal(far.A.resolved?.weapon?.kind, 'bs');
  assert.ok(far.B.noLofChip);
  assert.equal(far.B.sel.weaponKey, 'none');
  assert.deepEqual(far.B.groups.filter((g) => !g.off).map((g) => g.key), ['none']);
  assert.equal(far.params?.burstB, 0);
  assert.equal(/** @type {LedgerSide} */ (far.ledger?.ledger.B).dice, 'No ARO: not rolled');
  // Derived, like a default weapon: the document keeps what was picked.
  assert.equal(blind.weaponKey, null);
  const close = matchupView(army, {A: chaksa, B: blind, rangeCm: 20});
  assert.equal(close.B.sel.weaponKey, 'dodge');
  assert.deepEqual(close.B.groups.filter((g) => !g.off).map((g) => g.key), ['dodge', 'none']);
  // Chip off: every button, and the default weapon.
  const seen = matchupView(army, {A: chaksa, B: corax, rangeCm: 40});
  assert.ok(seen.B.groups.every((g) => !g.off));
  assert.notEqual(seen.B.sel.weaponKey, 'none');
  // Sixth Sense: never out of LoF, no chip.
  assert.equal(matchupView(army, {A: corax, B: {...chaksa, noLof: true}, rangeCm: 40}).B.noLofChip, false);
  // The active side's chip only shows on a Dodge it changes (not against a shot).
  assert.equal(matchupView(army, {A: {...corax, weaponKey: 'dodge'}, B: chaksa, rangeCm: 20}).A.noLofChip, false);
});

test('No LoF and a Fireteam: both chips stay, and a team of 5 (Sixth Sense) lifts the limits', () => {
  // Zhanshi can join a Core of 5. Corax shoots it from beyond its ZoC.
  const zhanshi = first(unitByIsc('Zhanshi'), 201, {noLof: true});
  const alone = matchupView(army, {A: corax, B: zhanshi, rangeCm: 40});
  assert.equal(alone.B.sel.weaponKey, 'none');
  assert.ok(alone.B.noLofChip);
  assert.ok(alone.B.fireteamChip, 'No ARO gets nothing from the team, but a team of 5 would lift No LoF');
  const team = matchupView(army, {A: corax, B: {...zhanshi, ftSize: 5}, rangeCm: 40});
  assert.ok(team.B.noLofChip);
  assert.ok(team.B.fireteamChip);
  assert.ok(team.B.groups.every((g) => !g.off));
  assert.notEqual(team.B.sel.weaponKey, 'none');
  // Its Dodge: no -3 (struck by Sixth Sense).
  const dodge = matchupView(army, {A: corax, B: {...zhanshi, ftSize: 5, weaponKey: 'dodge'}, rangeCm: 40});
  const lines = /** @type {import('../types.js').Section} */ (/** @type {LedgerSide} */ (dodge.ledger?.ledger.B).sv).lines;
  assert.deepEqual(lines.find((l) => l.label === 'No LoF'), {value: -3, label: 'No LoF', by: 'B', struck: 'Sixth Sense (Dodge)'});
});

// Suppressive Fire (rules/suppressiveFire.js): an Alguacil (Combi Rifle)
// shoots a Fusilier (HMG); both weapons have the Trait.
const alguacil = {...EMPTY_SIDE, unitId: 296, factionId: 501, groupId: 1, optionId: 1};
const fusilier = {...EMPTY_SIDE, unitId: 1, factionId: 101, groupId: 1, optionId: 2};
/** @param {Partial<import('../types.js').Selection>} [over] @param {number} [rangeCm] */
const suppressing = (over = {}, rangeCm = 40) => matchupView(army, {A: alguacil, B: {...fusilier, suppressiveFire: true, ...over}, rangeCm});
/** @param {MatchupView} v */
const sfLine = (v) => /** @type {Section} */ (/** @type {LedgerSide} */ (v.ledger?.ledger.A).sv).lines.find((l) => l.label === 'Suppressive Fire');

test('Suppressive Fire on the reactive: the chip, SF Mode on the picked HMG, and nothing else off', () => {
  const plain = matchupView(army, {A: alguacil, B: fusilier, rangeCm: 40});
  assert.ok(plain.B.suppressiveFireChip);
  assert.equal(plain.B.suppressiveFireOn, false);
  assert.equal(plain.A.suppressiveFireChip, false, 'the active side');
  // The active side's chip, left on, does nothing.
  assert.deepEqual(matchupView(army, {A: {...alguacil, suppressiveFire: true}, B: fusilier, rangeCm: 40}).params, plain.params);
  const v = suppressing();
  assert.ok(v.B.suppressiveFireOn);
  assert.ok(v.B.groups.every((g) => !g.off), 'Dodge, No ARO and the Pistol stay open');
  assert.equal(v.params?.burstB, 3);
  assert.equal(v.params?.successValueA, /** @type {import('../types.js').Params} */ (plain.params).successValueA - 3);
  assert.deepEqual(sfLine(v), {value: -3, label: 'Suppressive Fire', by: 'B'});
  // The range selector's stripes are SF Mode's: 0, 0, -3, then out of range.
  assert.deepEqual(v.bands.map((b) => b.B), [0, 0, -3, null, null, null, null]);
  assert.match(matchupRollSummary(v, null).setup, /Suppressive Fire/);
  assert.doesNotMatch(matchupRollSummary(plain, null).setup, /Suppressive Fire/);
});

test('Suppressive Fire: a Dodge, No ARO or the Pistol roll as with the chip off; picking one drops the chip (Alex, 2026-12-10)', () => {
  for (const key of ['dodge', 'none', '69:']) {
    const v = suppressing({weaponKey: key});
    assert.equal(v.B.suppressiveFireChip, false, key);
    assert.equal(v.B.suppressiveFireOn, false, key);
    assert.deepEqual(v.params, matchupView(army, {A: alguacil, B: {...fusilier, weaponKey: key}, rangeCm: 40}).params, key);
  }
  /** @param {AppState} s @param {import('../types.js').Action} a */
  const after = (s, a) => reduce(s, a).matchup.B.suppressiveFire;
  const s = /** @type {AppState} */ ({...initialState(), matchup: {...initialState().matchup, A: alguacil, B: {...fusilier, suppressiveFire: true}}});
  assert.equal(after(s, {type: 'pickWeapon', side: 'B', key: 'dodge', kind: 'dodge'}), false);
  assert.equal(after(s, {type: 'pickWeapon', side: 'B', key: '69:', kind: 'bs'}), false);
  assert.equal(after(s, {type: 'pickWeapon', side: 'B', key: '2:', kind: 'bs', keepsSuppressiveFire: true}), true);
});

test('Suppressive Fire: a stale sfB=1 on a Dodge stays off when the HMG is picked again', () => {
  // A shared link (or saved roll) with the chip left on and a Dodge picked.
  const link = '?mode=matchup&unitA=296&factionA=501&groupA=1&profileA=1&optionA=1&unitB=1&factionB=101&groupB=1&profileB=1&optionB=2&weaponB=dodge&sfB=1&range=40';
  const s = /** @type {AppState} */ ({...initialState(), ...stateFromUrl(link)});
  const before = matchupView(army, s.matchup);
  assert.equal(before.B.suppressiveFireOn, false);
  const hmg = /** @type {import('../types.js').Choice} */ (before.B.weapons.find((w) => w.suppressive));
  const next = reduce(s, pickWeapon('B', hmg, before.B.suppressiveFireOn));
  assert.equal(next.matchup.B.suppressiveFire, false);
  assert.equal(matchupView(army, next.matchup).B.suppressiveFireOn, false);
});

test('a smoke weapon\'s button pick carries its best band to the reducer: a Smoke Grenade Launcher splits the range at 16-24"', () => {
  // 112 Emergency Service (Motorized): a Smoke Grenade Launcher (army.json 195).
  const ses = {...EMPTY_SIDE, unitId: unitByIsc('112, Emergency Service (Motorized)').id, factionId: 301, groupId: 1, profileId: 1, optionId: 4761};
  const s = /** @type {AppState} */ ({...initialState(), matchup: {...initialState().matchup, A: alguacil, B: ses, rangeCm: 80}});
  const v = matchupView(army, s.matchup);
  const launcher = /** @type {import('../types.js').Choice} */ (v.B.weapons.find((w) => w.id === 195));
  const action = pickWeapon('B', launcher, v.B.suppressiveFireOn);
  assert.equal(action.type === 'pickWeapon' && action.band, 60);
  const m = reduce(s, action).matchup;
  assert.deepEqual([m.B.weaponKey, m.rangeCm, m.rangeCmB, m.splitBy], [launcher.key, 80, 60, 'B']);
  // Any other weapon carries no band.
  const other = /** @type {import('../types.js').Choice} */ (v.B.weapons.find((w) => w.kind !== 'smoke'));
  const plain = pickWeapon('B', other, false);
  assert.equal(plain.type === 'pickWeapon' && plain.band, undefined);
});

test('Suppressive Fire: in the State, switching to another Fire Mode with the Trait keeps it', () => {
  // Agent Dukash's MULTI Rifle: its AP and Shock Modes both have the Trait.
  const dukash = {...EMPTY_SIDE, unitId: 1514, factionId: 603, groupId: 1, optionId: 2};
  const modes = /** @type {import('../types.js').WeaponEntry[]} */ (matchupView(army, {A: corax, B: dukash, rangeCm: 40}).B.weapons.filter((w) => w.suppressive));
  assert.ok(modes.length >= 2);
  const s = /** @type {AppState} */ ({...initialState(), matchup: {...initialState().matchup, A: corax, B: {...dukash, weaponKey: modes[0].key, suppressiveFire: true}}});
  const v = matchupView(army, s.matchup);
  assert.ok(v.B.suppressiveFireOn);
  const next = reduce(s, pickWeapon('B', modes[1], v.B.suppressiveFireOn));
  assert.equal(next.matchup.B.weaponKey, modes[1].key);
  assert.equal(next.matchup.B.suppressiveFire, true);
  assert.ok(matchupView(army, next.matchup).B.suppressiveFireOn);
});

test('Suppressive Fire under No LoF: the chip hides, the State is kept, and switching No LoF off gives it back', () => {
  /** @param {AppState} st @param {boolean} on */
  const noLof = (st, on) => reduce(st, {type: 'patchSide', side: 'B', patch: {noLof: on}});
  for (const ftSize of [1, 4, 5]) {
    // HMG vs the Alguacil at 8-16", in the State.
    const s = /** @type {AppState} */ ({...initialState(), matchup: {...initialState().matchup, A: alguacil, B: {...fusilier, ftSize, suppressiveFire: true}, rangeCm: 40}});
    assert.equal(matchupView(army, s.matchup).params?.burstB, 3, `team ${ftSize}`);
    const blind = noLof(s, true);
    const bv = matchupView(army, blind.matchup);
    assert.equal(bv.B.suppressiveFireChip, false, `team ${ftSize}`);
    assert.equal(bv.B.suppressiveFireOn, false, `team ${ftSize}`);
    assert.equal(blind.matchup.B.suppressiveFire, true, `team ${ftSize}: kept`);
    const back = matchupView(army, noLof(blind, false).matchup);
    assert.ok(back.B.suppressiveFireOn, `team ${ftSize}`);
    assert.equal(back.params?.burstB, 3, `team ${ftSize}`);
  }
  // A CC Attack: No LoF limits nothing against it, so the State applies again.
  const s = /** @type {AppState} */ ({...initialState(), matchup: {...initialState().matchup, A: alguacil, B: {...fusilier, suppressiveFire: true, noLof: true}, rangeCm: 20}});
  const ccKey = /** @type {string} */ (matchupView(army, s.matchup).A.ccWeapons[0]?.key);
  assert.ok(matchupView(army, {...s.matchup, A: {...alguacil, weaponKey: ccKey}}).B.suppressiveFireOn);
});

test('Suppressive Fire: in a team of 5 under No LoF, picking a weapon is a declared reaction and drops the chip', () => {
  const s = /** @type {AppState} */ ({...initialState(), matchup: {...initialState().matchup, A: alguacil, B: {...fusilier, noLof: true, ftSize: 5, suppressiveFire: true}}});
  const v = matchupView(army, s.matchup);
  assert.equal(v.B.suppressiveFireChip, false);
  const hmg = /** @type {import('../types.js').Choice} */ (v.B.weapons.find((w) => w.suppressive));
  assert.equal(reduce(s, pickWeapon('B', hmg, v.B.suppressiveFireOn)).matchup.B.suppressiveFire, false);
});

test('Suppressive Fire beyond 24": the HMG is out of SF Mode\'s range, no -3, and a Dodge is open', () => {
  const far = suppressing({}, 80);
  assert.equal(far.params?.successValueB, 0);
  assert.equal(sfLine(far), undefined);
  assert.ok(far.B.groups.every((g) => !g.off));
  assert.ok(suppressing({weaponKey: 'dodge'}, 80).complete);
});

test('Suppressive Fire against a CC Attack: the chip stays, the CC roll takes -3 (Alex, 2026-12-10)', () => {
  const ccKey = /** @type {string} */ (matchupView(army, {A: alguacil, B: fusilier, rangeCm: 20}).A.ccWeapons[0]?.key);
  const v = matchupView(army, {A: {...alguacil, weaponKey: ccKey}, B: {...fusilier, suppressiveFire: true}, rangeCm: 20});
  assert.ok(v.B.suppressiveFireChip);
  assert.ok(v.B.suppressiveFireOn);
  assert.equal(v.params?.burstB, 3);
  assert.deepEqual(sfLine(v), {value: -3, label: 'Suppressive Fire', by: 'B'});
});

test('Suppressive Fire x Fireteam: no chip, no bonus, a ledger note; the State dropped gives the team back', () => {
  assert.ok(matchupView(army, {A: alguacil, B: {...fusilier, ftSize: 4}, rangeCm: 40}).B.fireteamChip);
  const team = suppressing({ftSize: 4});
  assert.equal(team.B.fireteamChip, false);
  assert.equal(team.B.resolved?.ftSize, 1);
  assert.deepEqual(team.params, suppressing().params);
  assert.ok(team.ledger?.notes.some((n) => /out of its Fireteam of 4/.test(n)));
  assert.ok(suppressing({ftSize: 4, weaponKey: 'dodge'}).B.fireteamChip);
});

test('Suppressive Fire x No LoF: No LoF wins, a team of 5 doesn\'t lift it', () => {
  const blind = suppressing({noLof: true}, 40);
  assert.equal(blind.B.suppressiveFireChip, false);
  assert.equal(blind.B.sel.weaponKey, 'none');
  assert.doesNotMatch(matchupRollSummary(blind, null).setup, /Suppressive Fire/);
  // A team of 5 lifts No LoF: it shoots, as a team member, not in the State.
  const five = suppressing({noLof: true, ftSize: 5}, 40);
  assert.equal(five.B.suppressiveFireOn, false);
  assert.equal(five.B.resolved?.ftSize, 5);
});

test('Suppressive Fire x a Hacking Program and a Smoke throw: -3 on the hacker\'s and the thrower\'s roll', () => {
  // Acontecimento Regulars (Hacking Device): Spotlight.
  const hacker = {...EMPTY_SIDE, unitId: 21, factionId: 102, groupId: 1, optionId: 5, weaponKey: 'hack:spotlight'};
  const hacked = (on = true) => matchupView(army, {A: hacker, B: {...fusilier, suppressiveFire: on}, rangeCm: 40});
  assert.ok(hacked().B.suppressiveFireOn);
  assert.deepEqual(sfLine(hacked()), {value: -3, label: 'Suppressive Fire', by: 'B'});
  assert.equal(hacked().params?.successValueA, /** @type {import('../types.js').Params} */ (hacked(false).params).successValueA - 3);
  // A 112 throws Smoke Grenades (PH) at 0-8".
  const smoker = {...EMPTY_SIDE, unitId: 1284, factionId: 301, groupId: 1, optionId: 4761, weaponKey: '45:'};
  const smoke = (on = true) => matchupView(army, {A: smoker, B: {...fusilier, suppressiveFire: on}, rangeCm: 20});
  assert.deepEqual(sfLine(smoke()), {value: -3, label: 'Suppressive Fire', by: 'B'});
  assert.equal(smoke().params?.successValueA, /** @type {import('../types.js').Params} */ (smoke(false).params).successValueA - 3);
  assert.equal(smoke().params?.burstB, 3);
});

test('Suppressive Fire: a MULTI Rifle\'s AP and Shock Modes fire in SF Mode, its Anti-materiel Mode cancels the State', () => {
  // Agent Dukash: MULTI Rifle. Its Anti-Materiel Mode has no Suppressive Fire Trait.
  const dukash = {...EMPTY_SIDE, unitId: 1514, factionId: 603, groupId: 1, optionId: 2, suppressiveFire: true};
  const v = matchupView(army, {A: corax, B: dukash, rangeCm: 40});
  const multi = /** @type {import('../types.js').WeaponGroup} */ (v.B.groups.find((g) => g.w.row?.name === 'MULTI Rifle'));
  const am = /** @type {import('../types.js').WeaponEntry} */ (multi.modes?.find((w) => w.mode === 'Anti-Materiel Mode'));
  assert.ok(multi.modes?.filter((w) => w !== am).every((w) => w.suppressive));
  assert.equal(am.suppressive, undefined);
  const amView = matchupView(army, {A: corax, B: {...dukash, weaponKey: am.key}, rangeCm: 40});
  assert.equal(amView.B.suppressiveFireChip, false);
  assert.equal(amView.B.suppressiveFireOn, false);
});

test('army.json: every weapon with the Suppressive Fire Trait is a BS Attack that fires in SF Mode on the reactive', () => {
  let checked = 0;
  for (const unit of army.units) {
    for (const [factionId, f] of Object.entries(unit.byFaction)) {
      for (const group of f.groups) {
        for (const o of group.options) {
          const base = {...EMPTY_SIDE, unitId: unit.id, factionId: Number(factionId), groupId: group.id, profileId: group.profiles[0].id, optionId: o.id};
          const plain = matchupView(army, {A: alguacil, B: base, rangeCm: 40});
          for (const w of plain.B.weapons.filter((x) => x.row.props.includes('Suppressive Fire'))) {
            const where = `${unit.isc} ${o.name} ${w.key}`;
            assert.equal(w.kind, 'bs', where);
            assert.equal(w.suppressive, true, where);
            const v = matchupView(army, {A: alguacil, B: {...base, weaponKey: w.key, suppressiveFire: true}, rangeCm: 40});
            assert.ok(v.B.suppressiveFireChip && v.B.suppressiveFireOn, where);
            assert.equal(v.params?.burstB, 3, where);
            checked++;
          }
        }
      }
    }
  }
  assert.ok(checked > 500, `${checked} weapons`);
});

test('Dodge toggles: the view lists them for the picked Dodge, on or off; none for another pick', () => {
  const dodging = (over = {}) => matchupView(army, {A: corax, B: {...chaksa, weaponKey: 'dodge', ...over}, rangeCm: 40}).B.dodgeToggles;
  assert.deepEqual(dodging(), [{key: 'immA', on: false}]);
  assert.deepEqual(dodging({immA: true}), [{key: 'immA', on: true}]);
  assert.deepEqual(matchupView(army, {A: corax, B: chaksa, rangeCm: 40}).B.dodgeToggles, []);
});

// Forward Observer (army/forwardObserver.js): a Fusilier with the skill
// (option 8) against a Fusilier with an HMG (option 2, the Suppressive Fire
// tests' `fusilier`).
const observer = {...EMPTY_SIDE, unitId: 1, factionId: 101, groupId: 1, optionId: 8};
/** @param {Parameters<typeof matchupView>[1]} m */
const rolled = (m) => {
  const v = matchupView(army, m);
  const p = /** @type {import('../types.js').Params} */ (v.params);
  return {v, p, s: /** @type {import('../types.js').Summary} */ (summarize(calculate(p, runEngine), v.targets, p))};
};

test('Monofilament CC Weapon: one failed save or more is Dead on every screen; Immunity (ARM) keeps the wound states', () => {
  const speculo = {...EMPTY_SIDE, unitId: 503, factionId: 601, groupId: 1, optionId: 1, weaponKey: '9:'};
  const {v, s} = rolled({A: speculo, B: fusilier, rangeCm: 20});
  assert.ok(s.states);
  assert.deepEqual(s.states.active.map((x) => x.label), ['Dead']);
  // Every failed save counts, a Critical's second one no more than the first.
  assert.equal(s.states.active[0].exactly, s.atLeast.active[0]);
  assert.ok(s.states.active[0].exactly > s.atLeast.active[1]);
  const h = headline(s, 'wpo', v.params, v.ledger?.ledger);
  assert.deepEqual([h.text.active, h.label.active], ['68.6%', 'Dead']);
  // Caledonian Mormaers: Immunity (ARM), NWI.
  const mormaer = unitByIsc('Caledonian Mormaers');
  const [factionId, {groups: [group]}] = Object.entries(mormaer.byFaction)[0];
  const immune = {...EMPTY_SIDE, unitId: mormaer.id, factionId: Number(factionId), groupId: group.id, optionId: group.options[0].id};
  assert.deepEqual(rolled({A: speculo, B: immune, rangeCm: 20}).s.states?.active.map((x) => x.label), ['NWI', 'Dead']);
});

test('a Fusilier Forward Observer: a weapon button from the skill, Face to Face, "Targeted"', () => {
  const plain = matchupView(army, {A: observer, B: fusilier, rangeCm: 40});
  assert.deepEqual(plain.A.weapons.filter((w) => w.key === 'fo').map((w) => [w.row.name, w.kind]), [['Forward Observer', 'bs']]);
  assert.notEqual(plain.A.resolved?.weapon?.key, 'fo', 'not the default weapon');
  assert.equal(plain.B.weapons.some((w) => w.key === 'fo'), false, 'no skill, no button');
  const v = matchupView(army, {A: {...observer, weaponKey: 'fo'}, B: fusilier, rangeCm: 40});
  assert.ok(v.params && v.targets?.active && v.ledger);
  // WIP 12, no Range MOD at 16".
  assert.deepEqual([v.params.ammoA, v.params.burstA, v.params.successValueA, v.params.unopposed], ['STATE', 2, 12, false]);
  assert.deepEqual(v.targets.active.map((t) => t.label), ['Targeted']);
  assert.equal(v.ledger.weapons.A, 'Forward Observer');
  assert.ok(v.bands.some((b) => b.A === -6), 'its range bands show on the range selector');
});

test('Forward Observer: Targeted is its win chance, in the Active Turn and in ARO (no Saving Roll, so no wounds to count)', () => {
  const fo = {...observer, weaponKey: 'fo'};
  for (const [m, role] of /** @type {const} */ ([[{A: fo, B: fusilier, rangeCm: 40}, 'active'], [{A: fusilier, B: fo, rangeCm: 40}, 'reactive']])) {
    const {s} = rolled(m);
    const targeted = /** @type {NonNullable<typeof s.states>} */ (s.states)[role];
    assert.deepEqual(targeted.map((t) => t.atLeast), [s.win[role]], role);
    assert.ok(s.win[role] > 0, role);
  }
});

test('Forward Observer on the share card and a saved roll: "Targeted", the dice with no PS', () => {
  const {v, s: summary} = rolled({A: {...observer, weaponKey: 'fo'}, B: fusilier, rangeCm: 40});
  const card = matchupShareCard(v, headline(summary, 'wound', v.params, v.ledger?.ledger));
  assert.deepEqual([card.a.w, card.a.n, card.a.l], ['Forward Observer', '60.3%', 'Targeted']);
  const roll = matchupRollSummary(v, summary);
  assert.deepEqual([roll.aw, roll.ad, roll.ap], ['Forward Observer', 'B2 SV12', '60%']);
});

// Every trooper in army.json with the skill gets the choice, never as
// its default, rolled within LIMITS at every range band.
test('army.json sweep: every Forward Observer loadout offers it, never by default, its SV within LIMITS', () => {
  let loadouts = 0;
  for (const u of army.units) {
    for (const [fid, f] of Object.entries(u.byFaction)) {
      for (const g of f.groups) {
        for (const o of g.options) {
          const A = {...EMPTY_SIDE, unitId: u.id, factionId: Number(fid), groupId: g.id, profileId: g.profiles[0].id, optionId: o.id};
          const plain = matchupView(army, {A, B: fusilier, rangeCm: 40});
          const has = Boolean(plain.A.resolved?.traits?.skills.some((k) => k.id === SKILL.FORWARD_OBSERVER));
          const where = [u.isc, fid, o.name].join(' / ');
          assert.equal(plain.A.weapons.filter((w) => w.key === 'fo').length, has ? 1 : 0, where);
          if (!has) continue;
          loadouts++;
          assert.notEqual(plain.A.resolved?.weapon?.key, 'fo', where);
          for (const rangeCm of [20, 60, 120, 240, 300]) {
            const v = matchupView(army, {A: {...A, weaponKey: 'fo'}, B: fusilier, rangeCm});
            // A profile with no WIP (a Seed-Embryo's "-") can't roll it, as with
            // any BS Weapon (WIP): rules/matchup.js names the profile.
            if (/** @type {number} */ (plain.A.resolved?.profile?.wip) <= 0) {
              assert.equal(v.params, null, where);
              assert.deepEqual((v.derived?.errors ?? []).map((e) => render(tEn, e)), ['Active: this profile cannot make BS attacks; pick Dodge'], where);
              continue;
            }
            const p = /** @type {import('../types.js').Params} */ (v.params);
            assert.ok(p.successValueA >= LIMITS.successValue[0] && p.successValueA <= LIMITS.successValue[1], where);
            assert.equal(p.ammoA, 'STATE', where);
          }
        }
      }
    }
  }
  assert.ok(loadouts > 100, String(loadouts));
});

test('Forward Observer against Suppressive Fire: -3 within 24", like any BS Attack; none beyond', () => {
  const fo = {...observer, weaponKey: 'fo'};
  const plain = rolled({A: fo, B: fusilier, rangeCm: 40}).p;
  const {v, p} = rolled({A: fo, B: {...fusilier, suppressiveFire: true}, rangeCm: 40});
  // WIP 12 - 3, against SF Mode's B 3.
  assert.deepEqual([p.successValueA, p.burstB], [plain.successValueA - 3, 3]);
  assert.deepEqual(sfLine(v), {value: -3, label: 'Suppressive Fire', by: 'B'});
  // 32": Forward Observer's -3 band, outside Suppressive Fire Range.
  const far = rolled({A: fo, B: {...fusilier, suppressiveFire: true}, rangeCm: 80});
  assert.equal(sfLine(far.v), undefined);
  assert.equal(far.p.successValueA, 12 - 3);
});

test('Yojimbo throws Smoke in ARO: a weapon button, Face to Face against a Fusilier, "Smoke placed"', () => {
  const yojimbo = {...EMPTY_SIDE, unitId: 224, factionId: 904, groupId: 1, optionId: 741};
  const fusilier = {...EMPTY_SIDE, unitId: 1, factionId: 101, groupId: 1, optionId: 1};
  const nisse = {...EMPTY_SIDE, unitId: 3, factionId: 101, groupId: 1, optionId: 2};
  const plain = matchupView(army, {A: fusilier, B: yojimbo, rangeCm: 20});
  const smoke = plain.B.weapons.filter((w) => w.kind === 'smoke').map((w) => w.row.name);
  assert.deepEqual(smoke, ['Smoke Grenades', 'Smoke Grenade Launcher']);
  assert.notEqual(plain.B.resolved?.weapon?.kind, 'smoke', 'not the default weapon');
  const v = matchupView(army, {A: fusilier, B: {...yojimbo, weaponKey: '45:'}, rangeCm: 20});
  assert.ok(v.params && v.targets?.reactive && v.ledger);
  assert.deepEqual([v.params.ammoB, v.params.burstB, v.params.successValueB, v.params.unopposed], ['SMOKE', 1, 14, false]);
  assert.deepEqual(v.targets.reactive.map((t) => t.label), ['Smoke placed']);
  assert.ok(v.bands.some((b) => b.B === 0), 'its range bands show on the range selector');
  // A Nisse's MSV2 sees through: two Normal Rolls.
  const n = matchupView(army, {A: nisse, B: {...yojimbo, weaponKey: '45:'}, rangeCm: 20});
  assert.equal(n.params?.unopposed, true);
});
