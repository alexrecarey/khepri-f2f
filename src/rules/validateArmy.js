// Checks a freshly built army.json against what the calculator understands:
// every value the rules read is one they know. Returns a list of problems;
// one of the army invariants (data/invariants.js armyInvariants), so
// src/pipeline/buildArmy.js gives no file to write if there are any. In src/,
// not scripts/: the updater Worker will check each new Army release with it.
// When a new Army release trips one of these, either teach the rules about
// the new value or add it to the matching KNOWN_* list below with a note on
// why it doesn't matter.

import {EXPECTED_NAMES, SKILL, EQUIP} from '../army/ids.js';
import {isRolledWeapon, unreadWeaponExtras} from '../army/weapons.js';
import {unreadHackingExtras} from '../army/hacking.js';
import {MODELED_IMMUNITIES, STATE_IMMUNITIES} from './matchup.js';

// Ammunition names. The rules read AP, T2, Shock (and N); the default-weapon
// ranking reads the rest by name (rules/defaultWeapon.js).
const KNOWN_AMMO = ['N', 'AP', 'DA', 'Exp', 'T2', 'Shock', 'E/M', 'PARA', 'Stun', 'Eclipse', 'Smoke'];

// Weapon properties. Read by army/weapons.js: templates, BS Weapon (PH/WIP),
// Bioweapon, Continuous Damage, Non-lethal, State: Stunned, State: Dead
// (causesDead), Reflective (Eclipse), and the ones that make a weapon not a
// BS Attack (CC, Deployable, Perimeter, Technical Weapon). Targetless weapons are BS Attacks only with
// Smoke / Eclipse ammo (army/weapons.js isSmoke). The others don't change a
// single BS Attack.
const KNOWN_PROPS = [
  'Direct Template (Small Teardrop)', 'Direct Template (Large Teardrop)', 'Impact Template (Circular)',
  'BS Weapon (PH)', 'BS Weapon (WIP)', 'Bioweapon (DA+SHOCK)', 'Continuous Damage', 'Non-lethal',
  'State: Stunned', 'State: Stunned / Immbolized-B', 'State: Dead',
  'CC', 'CC Attack (+3)', 'Deployable', 'Perimeter', 'Comms. Attack', 'Technical Weapon', 'Targetless',
  // Not modelled (a single BS Attack plays the same):
  'Suppressive Fire', 'Anti-materiel', 'Intuitive Attack', 'Speculative Attack', 'Disposable (1)', 'Disposable (2)',
  'Disposable (3)', 'Non-Reloadable', 'Concealed', 'State: IMM-A', 'State: Sepsitorized',
  'State: Isolated', 'No LoF', 'Zone of Control', 'Reflective', 'Double Shot', 'Silent (-6)', 'Boost',
  'Burst: Single Target', 'Target (VITA)', 'Throwing Weapon', 'Indiscriminate',
  // Read by rules/closeCombat.js: -6 to the user's CC (D-Charges in CC Mode).
  'Improvised',
  '[*]', '[**]', '[***]',
];

// Loadout weapons the Army gives no chart (army.weapons has no rows for
// them): deployed (a turret, a SymbioBomb), not fired by the trooper, so the
// calculator lists no button for them
// (army/weapons.js loadoutWeapons skips an id with no rows). A new id
// without a chart is a weapon that would drop out of the calculator.
const KNOWN_UNCHARTED = [
  144, // SymbioBomb
  209, 215, 219, 222, 228, // Armed Turret (Combi R., Marksman R., AP Rifle, Rifle, E/Mitter)
];

// Bracketed values of the skills and equipment the rules read. `read` is what
// the rules parse; `known` is seen in the data but not modelled yet.
/** @type {{kind: 'skill' | 'equip', id: number, name: string, read: RegExp, known: string[]}[]} */
const TRAIT_EXTRAS = [
  // +1" etc. is extra movement: read, and correctly nothing to roll.
  {kind: 'skill', id: SKILL.DODGE, name: 'Dodge', read: /^(PH=\d+|[+-]\d+|\+\d+SD|ARM \+\d+|\+\d+")$/, known: []},
  {kind: 'skill', id: SKILL.MIMETISM, name: 'Mimetism', read: /^-\d+$/, known: []},
  {kind: 'skill', id: SKILL.SURPRISE_ATTACK, name: 'Surprise Attack', read: /^-\d+$/, known: []},
  {kind: 'equip', id: EQUIP.ALBEDO, name: 'Albedo', read: /^-\d+$/, known: []},
  {kind: 'skill', id: SKILL.BS_ATTACK, name: 'BS Attack', read: /^(\+\d+(B|SD)|AP|T2|SR-\d+|Continuous Damage|-\d+)$/,
    known: ['Shock', 'Guided']},
  {kind: 'skill', id: SKILL.BERSERK, name: 'Berserk', read: /^\+\d+$/, known: []},
  // None read (src/army/forwardObserver.js builds the weapon with no MODs):
  // any bracketed value stops the pipeline.
  {kind: 'skill', id: SKILL.FORWARD_OBSERVER, name: 'Forward Observer', read: /(?!)/, known: []},
  // Antimaterial only matters against scenery.
  {kind: 'skill', id: SKILL.CC_ATTACK, name: 'CC Attack', read: /^([+-]\d+|\+\d+B|AP|Shock|Continuous Damage)$/,
    known: ['Antimaterial']},
  {kind: 'skill', id: SKILL.IMMUNITY, name: 'Immunity',
    read: new RegExp(`^(${[...MODELED_IMMUNITIES, ...STATE_IMMUNITIES].join('|')})$`), known: []},
];

// Every place a trait or weapon ref appears: profiles, loadouts, upgrades.
/**
 * @param {import('../types.js').Army} army
 * @returns {Generator<{where: string, skills?: import('../types.js').TraitRef[], equip?: import('../types.js').TraitRef[], weapons?: import('../types.js').TraitRef[]}>}
 */
function* holders(army) {
  for (const u of army.units) {
    for (const [fid, {groups}] of Object.entries(u.byFaction)) {
      for (const g of groups) {
        for (const p of g.profiles) yield {where: `${u.isc} (${fid})`, ...p};
        for (const o of g.options) yield {where: `${u.isc} (${fid}) ${o.name}`, ...o};
      }
    }
    for (const it of [...(u.upgrades?.chart ?? []), ...(u.upgrades?.ball ?? [])]) {
      /** @param {'skill' | 'equip' | 'weapon'} type */
      const of = (type) => /** @type {import('../types.js').TraitRef[]} */ (it.attrs.filter((a) => a.type === type));
      yield {where: `${u.isc} upgrade ${it.label}`, skills: of('skill'), equip: of('equip'), weapons: of('weapon')};
    }
  }
}

/** @param {import('../types.js').Army} army */
export function validateArmy(army) {
  /** @type {Set<string>} */
  const problems = new Set();
  /** @param {string} msg */
  const once = (msg) => problems.add(msg);

  // Ids the rules use still name the same skill / equipment.
  /** @type {Record<'skill' | 'equip', Map<number, string>>} */
  const seen = {skill: new Map(), equip: new Map()};
  for (const h of holders(army)) {
    for (const s of h.skills ?? []) seen.skill.set(s.id, s.name);
    for (const e of h.equip ?? []) seen.equip.set(e.id, e.name);
  }
  for (const kind of /** @type {('skill' | 'equip')[]} */ (['skill', 'equip'])) {
    for (const [id, name] of EXPECTED_NAMES[kind]) {
      if (!seen[kind].has(id)) once(`${kind} id ${id} ("${name}", src/army/ids.js) is on no trooper any more`);
      else if (seen[kind].get(id) !== name) once(`${kind} id ${id} is now "${seen[kind].get(id)}", src/army/ids.js expects "${name}"`);
    }
  }

  // Weapon rows.
  for (const [id, rows] of Object.entries(army.weapons)) {
    for (const r of rows) {
      for (const a of r.ammo ?? []) if (!KNOWN_AMMO.includes(a)) once(`ammunition "${a}" (${r.name}, weapon ${id})`);
      for (const p of r.props) if (!KNOWN_PROPS.includes(p)) once(`weapon property "${p}" (${r.name}, weapon ${id})`);
    }
  }

  for (const h of holders(army)) {
    for (const w of h.weapons ?? []) {
      // A weapon with no chart has no button: one not known to have none
      // dropped out of the calculator.
      if (!army.weapons[w.id] && !KNOWN_UNCHARTED.includes(w.id)) once(`weapon id ${w.id} has no chart in the data (${h.where})`);
      // Loadout extras on weapons that can make a BS or CC Attack must all be read.
      if (!(army.weapons[w.id] ?? []).some(isRolledWeapon)) continue;
      for (const e of unreadWeaponExtras(w.extra)) once(`weapon extra "${e}" on ${w.name} (${h.where})`);
    }
    // Hacking Devices and the Hacker skill: every program, upgrade and MOD read
    // (src/army/hacking.js).
    const hacking = [
      ...(h.equip ?? []).filter((e) => [EQUIP.HACKING_DEVICE, EQUIP.HACKING_DEVICE_PLUS, EQUIP.KILLER_HACKING_DEVICE, EQUIP.EVO_HACKING_DEVICE].includes(e.id)),
      ...(h.skills ?? []).filter((x) => x.id === SKILL.HACKER),
    ];
    for (const x of hacking) for (const e of unreadHackingExtras(x.extra)) once(`${x.name} (${e}) (${h.where})`);
    // Bracketed values of the traits the rules read.
    for (const t of TRAIT_EXTRAS) {
      for (const x of (t.kind === 'skill' ? h.skills : h.equip) ?? []) {
        if (x.id !== t.id) continue;
        for (const e of x.extra ?? []) {
          if (!t.read.test(e) && !t.known.includes(e)) once(`${t.name} (${e}) (${h.where})`);
        }
      }
    }
  }
  return [...problems];
}
