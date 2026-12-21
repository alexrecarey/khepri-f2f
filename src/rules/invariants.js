// Army data invariants that need the rules: what the rules assume of any Army
// release, checked by running them over every trooper. Each check takes the
// army and returns the problems it finds (empty: fine); data/invariants.js
// armyInvariants runs them all, for src/pipeline/buildArmy.js and the updater
// Worker, and a test runs each on the committed army.json. Pure: no Node, no
// test runner.
import {SKILL, SKILL_NAME} from '../army/ids.js';
import {loadoutWeaponNameMsg} from '../army/names.js';
import {effectiveTraits} from '../army/traits.js';
import {bsWeapons, ccWeapons, isBsAttackWeapon} from '../army/weapons.js';
import {ARMY_CHECKS} from '../army/invariants.js';
import {buildLedger} from './ledger.js';
import {deriveInputs} from './matchup.js';
import {LIMITS} from './modifiers.js';
import {killsOutright} from './saves.js';
import {resolveSelection} from './trooper.js';
import {validateArmy} from './validateArmy.js';
import {MODE_ORDER, modeKey} from './weaponModes.js';

/** @typedef {import('../types.js').Army} Army */
/** @typedef {import('../types.js').ProfileRow} ProfileRow */
/** @typedef {import('../types.js').OptionRow} OptionRow */
/** @typedef {import('../types.js').UnitRow} UnitRow */
/** @typedef {import('../types.js').GroupRow} GroupRow */
/** @typedef {import('../types.js').TraitRef} TraitRef */
/** @typedef {import('../types.js').WeaponRow} WeaponRow */
/** @typedef {import('../types.js').Trooper} Trooper */
/** @typedef {import('../types.js').LedgerSide} LedgerSide */

// A stand-in trooper for a check (BS 12, PH 12, ARM 2, BTS 3, W 1): the
// fields the rules read.
/** @param {Partial<ProfileRow>} [over] */
const standInProfile = (over = {}) => /** @type {ProfileRow} */ ({id: 1, name: 'P', bs: 12, ph: 12, arm: 2, bts: 3, w: 1, skills: [], equip: [], ...over});
/** @param {TraitRef[]} weapons */
const standInOption = (weapons) => /** @type {OptionRow} */ ({id: 1, name: 'O', points: 10, swc: '0', weapons, skills: [], equip: []});
// A loadout's ref to chart weapon `id`, as the army writes one.
/** @param {Army} army @param {string} id @returns {TraitRef} */
const chartRef = (army, id) => ({id: Number(id), name: army.weapons[id][0].name});

// Every loadout of every profile, once per unit: [unit, factionId, group,
// profile, option], in the first faction that has it. A loadout alike in two
// armies resolves alike (the army decides only whether a Supportware may be
// chosen, and the checks choose none); one that differs (a sectorial's
// variant) is kept too.
/** @param {Army} army */
const loadouts = (army) => army.units.flatMap((u) => {
  /** @type {Map<string, readonly [UnitRow, number, GroupRow, ProfileRow, OptionRow]>} */
  const first = new Map();
  for (const [f, {groups}] of Object.entries(u.byFaction)) {
    for (const g of groups) {
      for (const p of g.profiles) {
        for (const o of g.options) {
          const key = JSON.stringify([g.id, p, o]);
          if (!first.has(key)) first.set(key, [u, Number(f), g, p, o]);
        }
      }
    }
  }
  return [...first.values()];
});

// orderModes ranks a listed weapon's modes by name: each must still be the
// weapon's modes in the data, in both roles.
/** @param {Army} army */
export const modeOrderProblems = (army) => Object.entries(MODE_ORDER).flatMap(([id, roles]) => {
  if (!army.weapons[id]) return [`weapon ${id} (rules/weaponModes.js MODE_ORDER) is not in the data any more`];
  const ref = chartRef(army, id);
  const keys = bsWeapons(standInOption([ref]), army.weapons).map((w) => modeKey(w.mode)).sort();
  return (/** @type {const} */ (['active', 'reactive']))
    .filter((role) => JSON.stringify([...roles[role]].sort()) !== JSON.stringify(keys))
    .map((role) => `${ref.name} (weapon ${id}): MODE_ORDER ${role} lists ${roles[role].join(', ')}, the data has ${keys.join(', ')}`);
});

// The ARM input must fit LIMITS.arm. Every trooper as the app resolves it
// (loadout stat overrides, each Team-Ops chart and TacBall pick), in cover
// and Dodging where it can (Dodge's extra ARM), against a BS weapon that
// saves on ARM and the PH save with the smallest MOD (PARA). Troopers alike
// in stats and traits are derived once.
/** @param {Army} army */
export function armLimitProblems(army) {
  /** @param {(r: WeaponRow) => boolean} ok */
  const shooterWith = (ok) => {
    const id = Object.keys(army.weapons).find((i) => ok(army.weapons[i][0]) && isBsAttackWeapon(army.weapons[i][0]));
    if (!id) return null;
    const option = standInOption([chartRef(army, id)]);
    return /** @type {Trooper} */ ({profile: standInProfile(), option, traits: effectiveTraits(standInProfile(), option), weapon: bsWeapons(option, army.weapons)[0]});
  };
  const phMod = Math.max(...Object.values(army.weapons).flat().filter((r) => r.save?.attr === 'PH').map((r) => r.save?.mod ?? 0));
  const para = shooterWith((r) => r.save?.attr === 'PH' && r.save.mod === phMod);
  const combi = shooterWith((r) => r.name === 'Combi Rifle');
  if (!para || !combi) return ['LIMITS.arm: no PH-save weapon or no Combi Rifle in the data to shoot with'];
  /** @param {unknown[] | undefined} list */
  const picks = (list) => [null, ...(list ?? []).map((_, i) => i)];
  const seen = new Set();
  /** @type {string[]} */
  const problems = [];
  for (const [u, factionId, g, p, o] of loadouts(army)) {
    for (const upgrade of picks(u.upgrades?.chart)) {
      for (const ball of picks(u.upgrades?.ball)) {
        const sel = {unitId: u.id, factionId, groupId: g.id, profileId: p.id, optionId: o.id, weaponKey: 'dodge', inCover: true, upgrade, ball};
        const reactive = /** @type {Trooper} */ (resolveSelection(army, sel, 'B'));
        const key = JSON.stringify([reactive.profile, reactive.traits, reactive.weapon?.kind]);
        if (seen.has(key)) continue;
        seen.add(key);
        for (const active of [para, combi]) {
          const r = deriveInputs({active, reactive, rangeCm: 40});
          if (!r.ok) continue;
          // The ledger's save, before the input is clamped: PS + the ARM input.
          const save = /** @type {LedgerSide} */ (buildLedger({active, reactive, derived: r}).A).save;
          if (!save) continue;
          const arm = /** @type {number} */ (save.total) - /** @type {number} */ (r.inputs.damageA);
          if (arm > LIMITS.arm[1]) problems.push(`${u.isc} ${p.name} (option ${o.id}, upgrade ${upgrade}, ball ${ball}) against ${active.weapon?.key}: ARM input ${arm} > LIMITS.arm ${LIMITS.arm[1]}`);
        }
      }
    }
  }
  return problems;
}

// State: Dead (killsOutright) is read from every weapon a trooper can pick
// that carries it, and only those: one spelling only, so causesDead's exact
// match misses none; every one saves on ARM, so Immunity (ARM) ignores it.
/** @param {Army} army */
export function stateDeadProblems(army) {
  const plain = {traits: effectiveTraits(standInProfile(), standInOption([]))};
  const immuneArm = {traits: effectiveTraits(standInProfile({skills: [{id: SKILL.IMMUNITY, name: SKILL_NAME[SKILL.IMMUNITY], extra: ['ARM']}]}), standInOption([]))};
  /** @type {Set<string>} A weapon several loadouts carry is one problem. */
  const problems = new Set();
  for (const u of army.units) {
    for (const {groups} of Object.values(u.byFaction)) {
      for (const g of groups) {
        for (const o of g.options) {
          for (const w of [...bsWeapons(o, army.weapons), ...ccWeapons(o, army.weapons)]) {
            const trait = (w.row.props ?? []).filter((p) => /\bDead\b/i.test(p));
            for (const p of trait) if (p !== 'State: Dead') problems.add(`${w.key}: "${p}" is not spelt "State: Dead"`);
            const kills = killsOutright(w.row, plain);
            if (kills !== trait.length > 0) problems.add(`${w.key}: killsOutright is ${kills}, the weapon has ${trait.length ? '' : 'no '}State: Dead`);
            if (trait.length > 0 && killsOutright(w.row, immuneArm)) problems.add(`${w.key}: State: Dead, but Immunity (ARM) doesn't stop it`);
          }
        }
      }
    }
  }
  return [...problems];
}

// A Team-Ops upgrade weapon has a weapon button or is in the "not rolled"
// warning, never both: none is lost, none is shown twice.
/** @param {Army} army */
export function teamOpsWeaponProblems(army) {
  /** @type {string[]} */
  const problems = [];
  for (const unit of army.units) {
    if (!unit.upgrades) continue;
    const f = unit.inFactions[0];
    for (const group of unit.byFaction[f].groups) {
      for (const o of group.options) {
        for (const [key, items] of /** @type {const} */ ([['upgrade', unit.upgrades.chart], ['ball', unit.upgrades.ball]])) {
          (items ?? []).forEach((item, i) => {
            const r = /** @type {Trooper} */ (resolveSelection(army, {unitId: unit.id, factionId: f, groupId: group.id, optionId: o.id, [key]: i}));
            if (!r.teamOps) return;
            for (const a of item.attrs) {
              if (a.type !== 'weapon') continue;
              const button = [...r.weapons, ...r.ccWeapons].some((w) => w.id === a.id);
              // Message descriptors, built by the one function: their JSON is equal when they are.
              const name = JSON.stringify(loadoutWeaponNameMsg(a, army.weapons));
              const warned = r.unsupportedUpgradeWeapons.some((m) => JSON.stringify(m) === name);
              if (button === warned) problems.push(`${unit.isc} ${key} ${i} (${item.label}), option ${o.id}: ${a.name}: button ${button}, warned ${warned}`);
            }
          });
        }
      }
    }
  }
  return problems;
}

// The checks above and the army/ ones, for data/invariants.js.
export const RULES_CHECKS = [validateArmy, ...ARMY_CHECKS, modeOrderProblems, armLimitProblems, stateDeadProblems, teamOpsWeaponProblems];
