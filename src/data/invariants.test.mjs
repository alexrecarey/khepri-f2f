// armyInvariants, the one entry point fetch-army (and the updater Worker)
// call: it runs every check, and never throws. Each check's own test, with
// the rule it guards, runs it on the committed army.json and on a broken
// copy.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import * as armyChecks from '../army/invariants.js';
import * as rulesChecks from '../rules/invariants.js';
import {validateArmy} from '../rules/validateArmy.js';
import * as dataChecks from './invariants.js';
import {army} from '../army/testArmy.mjs';

const {ALGUACIL, FUSILIER, armyInvariants, forwardObserverProblems, suppressiveFireProblems} = dataChecks;

/** @typedef {import('../types.js').UnitRow} UnitRow */

/** @param {number} id */
const unit = (id) => /** @type {UnitRow} */ (army.units.find((u) => u.id === id));
// A release of the two opponents (and `more`): the checks that shoot at one need it.
/** @param {UnitRow[]} [more] */
const release = (more = []) => ({...army, units: [unit(FUSILIER.unitId), unit(ALGUACIL.unitId), ...more]});

test('armyInvariants runs every check: each ...Problems of army/, rules/ and data/, and validateArmy', () => {
  const exported = [armyChecks, rulesChecks, dataChecks].flatMap((m) => Object.entries(m))
    .filter(([name]) => name.endsWith('Problems')).map(([, check]) => check);
  assert.deepEqual(new Set(dataChecks.CHECKS), new Set([validateArmy, ...exported]));
  assert.equal(dataChecks.CHECKS.length, exported.length + 1, 'each check once');
});

test('armyInvariants: a release with an unknown ammo and a crest that is no slug gives both problems, unknown values first', () => {
  const weapons = {...army.weapons, 1: army.weapons[1].map((r) => ({...r, ammo: ['Nanotech']}))};
  const units = release().units.map((u) => (u.id === 1 ? {...u, crest: 'Unit 1'} : u));
  const broken = {...army, weapons, units};
  const unknown = validateArmy(broken);
  assert.ok(unknown.some((p) => p.startsWith('ammunition "Nanotech"')), unknown.join('\n'));
  assert.deepEqual(armyInvariants(broken), {problems: [...unknown, 'Fusiliers: crest "Unit 1" is not a slug in CB\'s file-name form'], failed: []});
});

// The opponent's loadout renumbered: resolveSelection finds the unit but no
// option, which the checks would read as a trooper with no weapons.
/** @param {UnitRow} u */
const renumbered = (u) => ({...u, byFaction: Object.fromEntries(Object.entries(u.byFaction).map(([f, e]) => [f, {
  ...e, groups: e.groups.map((g) => ({...g, options: g.options.map((o) => ({...o, id: o.id + 100}))})),
}]))});

test('a check whose opponent is gone, as a unit or a loadout, reports that alone', () => {
  const alguacil = 'the check\'s opponent, Alguacil (unit 296, group 1, option 1 in faction 501), is not in the data: pick another in data/invariants.js';
  const fusilier = 'the check\'s opponent, Fusilier (unit 1, group 1, option 2 in faction 101), is not in the data: pick another in data/invariants.js';
  const others = (/** @type {number} */ gone) => release().units.filter((u) => u.id !== gone);
  for (const [check, id, problem] of /** @type {const} */ ([[suppressiveFireProblems, ALGUACIL.unitId, alguacil], [forwardObserverProblems, FUSILIER.unitId, fusilier]])) {
    assert.deepEqual(check({...army, units: others(id)}), [problem], `${check.name}: unit gone`);
    assert.deepEqual(check({...army, units: [...others(id), renumbered(unit(id))]}), [problem], `${check.name}: option gone`);
  }
});

// The opponent at BS 0: it resolves, but no BS Attack can be rolled with
// it (Forward Observer read its null roll and threw before). A Zhanshi
// (unit 124) gives Forward Observer a trooper to check.
/** @param {UnitRow} u */
const bs0 = (u) => ({...u, byFaction: Object.fromEntries(Object.entries(u.byFaction).map(([f, e]) => [f, {
  ...e, groups: e.groups.map((g) => ({...g, profiles: g.profiles.map((p) => ({...p, bs: 0}))})),
}]))});

test('a check whose opponent can\'t be rolled against reports that alone', () => {
  const why = 'Active: this profile cannot make BS attacks; pick Dodge / Reactive: this profile cannot make BS attacks; pick Dodge or No ARO';
  const alguacil = `the check's opponent, Alguacil (unit 296, group 1, option 1 in faction 501), can't be rolled against (${why}): pick another in data/invariants.js`;
  const fusilier = `the check's opponent, Fusilier (unit 1, group 1, option 2 in faction 101), can't be rolled against (${why}): pick another in data/invariants.js`;
  for (const [check, id, problem] of /** @type {const} */ ([[suppressiveFireProblems, ALGUACIL.unitId, alguacil], [forwardObserverProblems, FUSILIER.unitId, fusilier]])) {
    const units = release([unit(124)]).units.map((u) => (u.id === id ? bs0(u) : u));
    assert.deepEqual(check({...army, units}), [problem], check.name);
    assert.deepEqual(armyInvariants({...army, units}).failed, [], `${check.name}: no check fails`);
  }
});

// Three shapes no check expects, each a throw before armyInvariants caught
// them: reported by the check's name, and the other checks still report
// (a crest that is no slug, given to the same unit).
test('armyInvariants never throws: a check that can\'t run on a release is reported as one, by name', () => {
  /** @param {{problems: string[], failed: string[]}} result */
  const names = ({failed}) => failed.map((f) => f.slice(0, f.indexOf(':')));
  /** @param {UnitRow} u */
  const badCrest = (u) => ({...u, crest: 'Bad Crest'});
  const crest = (/** @type {UnitRow} */ u) => `${u.isc}: crest "Bad Crest" is not a slug in CB's file-name form`;
  // A profile group with no profiles: the checks that shoot with its first one.
  const zhanshi = unit(124);
  const empty = badCrest({...zhanshi, byFaction: Object.fromEntries(Object.entries(zhanshi.byFaction).map(([f, e]) => [f, {...e, groups: e.groups.map((g) => ({...g, profiles: []}))}]))});
  const noProfiles = armyInvariants(release([empty]));
  assert.deepEqual(names(noProfiles), ['check suppressiveFireProblems could not run', 'check forwardObserverProblems could not run'], noProfiles.failed.join('\n'));
  assert.ok(noProfiles.problems.includes(crest(empty)), noProfiles.problems.join('\n'));
  // A weapon row with no properties.
  const weapons = {...army.weapons, 1: army.weapons[1].map(({props, ...r}) => r)};
  const noProps = armyInvariants({...army, weapons: /** @type {typeof army.weapons} */ (/** @type {unknown} */ (weapons)), units: [...release().units, empty]});
  assert.ok(names(noProps).includes('check validateArmy could not run'), noProps.failed.join('\n'));
  assert.ok(noProps.problems.includes(crest(empty)), noProps.problems.join('\n'));
  // A Team-Ops unit whose first faction has no entry: the check that reads
  // that entry can't run, the one of a unit's armies reports it.
  const teamOps = /** @type {UnitRow} */ (army.units.find((u) => u.upgrades));
  const lost = badCrest({...teamOps, inFactions: [999, ...teamOps.inFactions]});
  const noFaction = armyInvariants(release([lost]));
  assert.ok(names(noFaction).includes('check teamOpsWeaponProblems could not run'), noFaction.failed.join('\n'));
  assert.ok(noFaction.problems.includes(crest(lost)), noFaction.problems.join('\n'));
  assert.ok(noFaction.problems.some((p) => p.startsWith(`${lost.isc}: inFactions 999,`)), noFaction.problems.join('\n'));
});
