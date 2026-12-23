// Run with: yarn test:js
// The Army data pipeline: normalize.js (used by src/pipeline/buildArmy.js) and
// the checks in rules/validateArmy.js, the Team-Ops shape, the units'
// armies and the army chunk's size (army/invariants.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {UnknownValue, fixName, normalizeAmmo, normalizeSave, normalizeWeaponRow, statOverrides} from './normalize.js';
import {validateArmy} from '../rules/validateArmy.js';
import {ARMY_CHUNK_MARGIN, armyChunkBytes, armyChunkProblems, factionIdProblems, teamOpsGroupProblems} from './invariants.js';
import {PRECACHE_MAX_BYTES} from '../lib/precache.js';
import {army} from './testArmy.mjs';
import {SKILL} from './ids.js';


test('Saving Roll columns become {attr, halved, armZero, alsoBts} and a roll count', () => {
  assert.deepEqual(normalizeSave('ARM', '1'), {save: {attr: 'ARM'}, saveRolls: 1});
  assert.deepEqual(normalizeSave('ARM/2', '3'), {save: {attr: 'ARM', halved: true}, saveRolls: 3});
  assert.deepEqual(normalizeSave('BTS/2', '2'), {save: {attr: 'BTS', halved: true}, saveRolls: 2});
  assert.deepEqual(normalizeSave('ARM=0', '1'), {save: {attr: 'ARM', armZero: true}, saveRolls: 1});
  assert.deepEqual(normalizeSave('ARM and BTS', '1 and 1'), {save: {attr: 'ARM', alsoBts: true}, saveRolls: 1});
  assert.deepEqual(normalizeSave('PH-6', '1'), {save: {attr: 'PH', mod: -6}, saveRolls: 1});
  assert.deepEqual(normalizeSave('-', '-'), {save: null, saveRolls: null});
  assert.throws(() => normalizeSave('ARM/3', '1'), UnknownValue);
  assert.throws(() => normalizeSave('ARM', '4'), UnknownValue);
  assert.throws(() => normalizeSave('ARM', '1 and 1'), UnknownValue);
});

test('ammo becomes a list, misspelt names are fixed', () => {
  assert.deepEqual(normalizeAmmo('AP+Exp'), ['AP', 'Exp']);
  assert.equal(normalizeAmmo(null), null);
  assert.equal(fixName('Continous Damage'), 'Continuous Damage');
  const row = normalizeWeaponRow({name: 'X', ammo: 'N', saving: 'ARM', saves: '1', props: ['Continous Damage']});
  assert.deepEqual(row, {name: 'X', ammo: ['N'], save: {attr: 'ARM'}, saveRolls: 1, props: ['Continuous Damage']});
});

test('"BS=12"-style loadout skills become statOverrides', () => {
  assert.deepEqual(statOverrides([{name: 'BS=12'}, {name: 'BTS=3'}, {name: 'Lieutenant'}]), {bs: 12, bts: 3});
  assert.equal(statOverrides([{name: 'Lieutenant'}]), null);
  assert.throws(() => statOverrides([{name: 'XYZ=3'}]), UnknownValue);
});

test('the committed army.json passes validation', () => {
  assert.deepEqual(validateArmy(army), []);
});

// A copy of the data with one change, and the problems it causes.
function problemsAfter(change) {
  const copy = structuredClone(army);
  change(copy);
  return validateArmy(copy);
}
const firstProfile = (a) => Object.values(a.units[0].byFaction)[0].groups[0].profiles[0];
const combiRifleOption = (a) => {
  for (const u of a.units) for (const {groups} of Object.values(u.byFaction)) for (const g of groups) {
    for (const o of g.options) if (o.weapons.some((w) => w.name === 'Combi Rifle')) return o;
  }
  return null;
};

test('validation catches what a new release could change under the rules', () => {
  // A skill id the rules use now means something else.
  const renamed = problemsAfter((a) => {
    for (const u of a.units) for (const {groups} of Object.values(u.byFaction)) for (const g of groups) {
      for (const p of g.profiles) for (const s of p.skills) if (s.id === 28) s.name = 'Camouflage';
    }
  });
  assert.ok(renamed.some((p) => p.includes('skill id 28 is now "Camouflage"')), renamed.join('\n'));

  // New weapon property, new ammunition.
  const weapon = problemsAfter((a) => {
    a.weapons[Object.keys(a.weapons)[0]][0].props.push('Fancy New Trait');
    a.weapons[Object.keys(a.weapons)[0]][0].ammo = ['Nanotech'];
  });
  assert.ok(weapon.some((p) => p.startsWith('weapon property "Fancy New Trait"')), weapon.join('\n'));
  assert.ok(weapon.some((p) => p.startsWith('ammunition "Nanotech"')), weapon.join('\n'));

  // A loadout extra on a BS weapon that parseWeaponMods can't read.
  const extra = problemsAfter((a) => {
    const w = combiRifleOption(a).weapons.find((x) => x.name === 'Combi Rifle');
    w.extra = ['+1 Burst'];
  });
  assert.ok(extra.some((p) => p.startsWith('weapon extra "+1 Burst" on Combi Rifle')), extra.join('\n'));

  // A loadout weapon whose chart is gone: it would have no button.
  const uncharted = problemsAfter((a) => { combiRifleOption(a).weapons.find((x) => x.name === 'Combi Rifle').id = 99999; });
  assert.deepEqual(uncharted, ['weapon id 99999 has no chart in the data (Acmon, Sergeant of Dactyls (702) ACMON)']);

  // Forward Observer reads no bracketed value (army/forwardObserver.js): any one stops the pipeline.
  const fo = problemsAfter((a) => {
    for (const u of a.units) for (const {groups} of Object.values(u.byFaction)) for (const g of groups) {
      for (const o of g.options) for (const s of o.skills ?? []) if (s.id === SKILL.FORWARD_OBSERVER) s.extra = ['+1SD'];
    }
  });
  assert.ok(fo.some((p) => p.startsWith('Forward Observer (+1SD)')), fo.join('\n'));

  // A new bracketed value on a skill the rules read.
  const immunity = problemsAfter((a) => firstProfile(a).skills.push({id: 162, name: 'Immunity', extra: ['Plasma']}));
  assert.ok(immunity.some((p) => p.startsWith('Immunity (Plasma)')), immunity.join('\n'));
});

// isTeamOpsUnit reads one faction's groups, and the picker lists each group
// of a Team-Ops unit on its own (army/invariants.js teamOpsGroupProblems).
test('Infinity Team-Ops is on every profile group of its unit, in every faction', () => {
  assert.deepEqual(teamOpsGroupProblems(army), []);
  // A release dropping it from one group of the Morat Team-Ops: the check sees it.
  const unit = structuredClone(/** @type {import('../types.js').UnitRow} */ (army.units.find((u) => u.slug === 'morat-team-ops')));
  const [factionId, {groups}] = Object.entries(unit.byFaction)[0];
  for (const p of groups[1].profiles) p.skills = p.skills.filter((s) => s.id !== SKILL.TEAM_OPS);
  assert.deepEqual(teamOpsGroupProblems({...army, units: [unit]}), [
    'morat-team-ops: Infinity Team-Ops, but isTeamOpsUnit says no',
    `morat-team-ops in ${factionId}: Infinity Team-Ops is not on every one of two or more profile groups`,
  ]);
});

// Ids that point nowhere (army/invariants.js factionIdProblems): a unit in
// an army the data doesn't list, or whose two lists of armies disagree.
test('a unit\'s armies are in army.factions, and inFactions lists byFaction\'s', () => {
  assert.deepEqual(factionIdProblems(army), []);
  const fusiliers = /** @type {import('../types.js').UnitRow} */ (army.units.find((u) => u.id === 1));
  const [entry] = Object.values(fusiliers.byFaction);
  const unlisted = {...fusiliers, byFaction: {...fusiliers.byFaction, 999: entry}, inFactions: [...fusiliers.inFactions, 999]};
  assert.deepEqual(factionIdProblems({...army, units: [unlisted]}), ['Fusiliers: in faction 999, which army.factions doesn\'t list']);
  const extra = {...fusiliers, inFactions: [999, ...fusiliers.inFactions]};
  assert.deepEqual(factionIdProblems({...army, units: [extra]}),
    [`Fusiliers: inFactions 999, ${fusiliers.inFactions.join(', ')}, byFaction ${Object.keys(fusiliers.byFaction).join(', ')}`]);
});

// A release too big for the PWA precache (army/invariants.js
// armyChunkProblems) fails its checks: the army updater holds it instead of
// shipping a site that is no longer whole offline.
test('the army data chunk, with its margin, fits the PWA precache', () => {
  assert.deepEqual(armyChunkProblems(army), []);
  // The fixture grown to the largest estimate the margin allows, then one byte past it.
  const bound = Math.floor(PRECACHE_MAX_BYTES / ARMY_CHUNK_MARGIN); // 4 MiB / 1.1 = 3,813,003
  const grown = (/** @type {number} */ bytes) => ({...army, generatedAt: army.generatedAt + 'x'.repeat(bytes - armyChunkBytes(army))});
  assert.deepEqual(armyChunkProblems(grown(bound)), []);
  assert.deepEqual(armyChunkProblems(grown(bound + 1)), [
    'the army data chunk would be about 3.64 MB: with its 10% margin, over the 4.00 MB the PWA precaches for offline use (src/lib/precache.js)',
  ]);
});
