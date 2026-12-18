// MODs and bonuses to the roll: cover, Nanoscreen, Mimetism, Albedo, Fireteams,
// BS Attack, ARO burst and Dodge.
import {weaponNameMsg} from '../army/names.js';
import {LIMITS} from '../engine/params.js';
import {clamp} from '../lib/clamp.js';
import {EQUIP, SKILL} from '../army/ids.js';
import {TEAM_SIZE} from '../army/fireteams.js';
import {equipExtra, extraNumbers, hasEquip, hasMsv, hasSkill, skillExtra, skillExtras} from '../army/traits.js';
import {ZERO_PAIN, canTarget} from '../army/hacking.js';
import {attackAttribute, isCommsAttack, isEvasion, isPseudo, isTemplateWeapon, parseWeaponMods, rolledBsAttack, rolls} from '../army/weapons.js';
import {ccOpposingMods, isCcAttack, naturalBornWarrior} from './closeCombat.js';
import {notOpposed} from './opposed.js';
import {suppressiveFireMod, usesSuppressiveFire} from './suppressiveFireMode.js';
import {msg} from '../i18n/message.js';

/** @typedef {import('../types.js').Traits | null | undefined} MaybeTraits */
/** @typedef {import('../types.js').ResolvedSide} ResolvedSide */
/** @typedef {import('../types.js').WeaponRow | null | undefined} MaybeRow */

// A Success Value below 1 is an automatic failure (no roll can pass or crit):
// it is clamped to 0, which the engine treats exactly that way. The same
// value stands for an attack out of range.
export {LIMITS};

// "The sum total of the Modifiers applied to a Roll can never exceed +12 or
// -12." Fireteam +1 BS is a MOD and counts; Dodge (PH=14) replaces the
// Attribute and doesn't.
/** @type {readonly [number, number]} */
export const MOD_CAP = [-12, 12];
/** @param {number} sum */
export const capMods = (sum) => clamp(MOD_CAP, sum);

// Direct and Impact (Blast mode) templates ignore cover's +3 to the Saving
// Roll. The -3 BS MOD still applies to the attack roll.
/** @param {MaybeRow} row */
export const ignoresCoverOnSaves = isTemplateWeapon;

// Units with the No Cover skill (TAGs, bikes, Redeye...) get nothing from cover,
// so they get no Cover chip either.
/** @param {{traits?: MaybeTraits} | null | undefined} side */
export const hasNoCover = (side) => hasSkill(side?.traits, SKILL.NO_COVER);
/** @param {ResolvedSide | null | undefined} side */
export const benefitsFromCover = (side) => Boolean(side?.inCover) && !hasNoCover(side);

// Nanoscreen (wiki): -3 BS MOD on BS Attack Rolls against the user and +3 to
// the user's Saving Rolls against BS Attacks, templates included. Treated as
// the same MOD as cover, so the two do not stack.
/** @param {ResolvedSide | null | undefined} side */
export const hasNanoscreen = (side) => hasEquip(side?.traits, EQUIP.NANOSCREEN);

// The BS MOD a target's cover or Nanoscreen imposes on this attacker (they
// don't stack):
// - Limited Cover: the trooper keeps cover's +3 to its saves, not the -3 BS.
// - No Cover: neither (benefitsFromCover). Nanoscreen still works.
// - Marksmanship (attacker): ignores the -3 from cover and from Nanoscreen,
//   not the target's +3 to its saves.
// - A Comms Attack (`row`): neither cover nor Nanoscreen does anything
//   (Firewall is its cover).
export const COVER_BS_MOD = -3;
// Cover's (or Nanoscreen's) MOD to the target's Saving Rolls.
export const COVER_SAVE_MOD = 3;
/**
 * @param {ResolvedSide | null | undefined} target
 * @param {MaybeTraits} attackerTraits
 * @param {MaybeRow} [row]
 */
export function coverBsMod(target, attackerTraits, row = null) {
  if (hasSkill(attackerTraits, SKILL.MARKSMANSHIP) || isCommsAttack(row)) return 0;
  const cover = benefitsFromCover(target) && !hasSkill(target?.traits, SKILL.LIMITED_COVER);
  return cover || hasNanoscreen(target) ? COVER_BS_MOD : 0;
}

// Firewall (wiki): a Comms Attack against the trooper takes the bracketed
// MOD (-3 / -6), and the trooper gets +3 to its Saving Rolls against it, like
// cover against a BS Attack. It comes from a Hacking Device's upgrade
// ("UPGRADE: Firewall (-3)", "Firewall -6") or a TinBot: Firewall (-3). Only
// one applies: the player takes the best. 0 without one.
export const FIREWALL_SAVE_MOD = 3;
const FIREWALL_EXTRA = /\bFirewall \(?(-\d+)\)?/;
/** @param {MaybeTraits} traits */
export function firewallMod(traits) {
  const mods = [...(traits?.skills ?? []), ...(traits?.equip ?? [])].flatMap((t) => {
    if (t.id === EQUIP.TINBOT_FIREWALL) return (t.extra ?? []).map(Number).filter((n) => n < 0);
    return extraNumbers(t.extra ?? [], FIREWALL_EXTRA);
  });
  return mods.length > 0 ? Math.min(...mods) : 0;
}

// The Firewall a side benefits from: the Firewall chip (rules/trooper.js,
// which starts on its own), else its own (firewallMod).
/** @param {ResolvedSide | null | undefined} side */
export const firewallOf = (side) => side?.firewall ?? firewallMod(side?.traits);

// ECM: Hacker (-X): an enemy Hacking Program against the trooper takes -X.
/** @param {MaybeTraits} traits */
export function ecmHackerMod(traits) {
  const mod = Number(equipExtra(traits, EQUIP.ECM_HACKER));
  return Number.isFinite(mod) && mod < 0 ? mod : 0;
}

// The MODs on x's Hacking Program roll that no other attack has, one line
// each ({value, label, target}): the program's Attack MOD (Trinity +3) and
// the target's ECM: Hacker (`target`: the target's). Firewall is every Comms
// Attack's (firewallOf).
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {ResolvedSide | null | undefined} y
 * @returns {(import('../types.js').Mod & {target: boolean})[]}
 */
export function programSvMods(x, y) {
  if (x?.weapon?.kind !== 'program') return [];
  const {row} = x.weapon;
  /** @type {(import('../types.js').Mod & {target: boolean})[]} */
  const out = [];
  // A program's row carries `hack` (army/hacking.js programRow).
  if (/** @type {NonNullable<typeof row.hack>} */ (row.hack).attack) out.push({value: /** @type {NonNullable<typeof row.hack>} */ (row.hack).attack, label: weaponNameMsg(x.weapon), target: false});
  const ecm = y ? ecmHackerMod(y.traits) : 0;
  if (ecm) out.push({value: ecm, label: msg('equip.ecmHacker', {mod: ecm}), target: true});
  return out;
}

// Does x's attack reach y? A Hacking Program only hits its Target types
// (army/hacking.js canTarget); anything else does.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {ResolvedSide | null | undefined} y
 */
export const reaches = (x, y) => x?.weapon?.kind !== 'program' || canTarget(x.weapon.row, y);

// A bracketed negative MOD (Mimetism (-6), Albedo (-3)); -3 when the data
// gives none.
/** @param {string | null} extra */
const bracketMod = (extra) => {
  const mod = Number(extra);
  return Number.isFinite(mod) && mod < 0 ? mod : -3;
};
// The printed MOD of a target's Mimetism / Albedo, 0 without it.
/** @param {MaybeTraits} traits */
export const mimetismValue = (traits) => (hasSkill(traits, SKILL.MIMETISM) ? bracketMod(skillExtra(traits, SKILL.MIMETISM)) : 0);
/** @param {MaybeTraits} traits */
export const albedoValue = (traits) => (hasEquip(traits, EQUIP.ALBEDO) ? bracketMod(equipExtra(traits, EQUIP.ALBEDO)) : 0);

// Albedo (wiki): an enemy with a Multispectral Visor or Marksmanship who
// declares a BS Attack requiring LoF against the bearer applies the bracketed
// MOD (-3 / -6). Not applied to CC. Other attackers are unaffected.
/**
 * @param {MaybeTraits} targetTraits
 * @param {MaybeTraits} attackerTraits
 */
export function albedoMod(targetTraits, attackerTraits) {
  if (!hasMsv(attackerTraits) && !hasSkill(attackerTraits, SKILL.MARKSMANSHIP)) return 0;
  return albedoValue(targetTraits);
}

// Mimetism (-3) / (-6) against the attacker's Multispectral Visor:
// MSV1 cancels 3 of it (-3 -> 0, -6 -> -3); MSV2 and MSV3 cancel it all.
/**
 * @param {MaybeTraits} targetTraits
 * @param {MaybeTraits} attackerTraits
 */
export function mimetismMod(targetTraits, attackerTraits) {
  const value = mimetismValue(targetTraits);
  if (!value) return 0;
  if (hasEquip(attackerTraits, EQUIP.MSV2) || hasEquip(attackerTraits, EQUIP.MSV3)) return 0;
  if (hasEquip(attackerTraits, EQUIP.MSV1)) return Math.min(0, value + 3);
  return value;
}

// Fireteam bonuses by member count (N5, cumulative, assuming all members are
// the same Unit): 2 = BS Attack +1 SD, 3 = +3 Discover and +1 Dodge MOD,
// 4 = +1 BS, 5 = Sixth Sense. 0 means not in a Fireteam.
export const FIRETEAM_MIN = 2;
export const FIRETEAM_MAX = 5;
// The largest fireteam a trooper can be in: army.json's unit.fireteam, the
// most generous team it reaches in any army's chart (src/army/fireteams.js).
// FTO loadouts may go further than the unit's other loadouts. A Team-Ops
// trooper is in no chart but may form a Haris with its unit's other
// troopers (ITS Season 18), so up to TEAM_OPS_FIRETEAM. 1 = none.
export const TEAM_OPS_FIRETEAM = TEAM_SIZE.HARIS;
/**
 * @param {import('../types.js').UnitRow | null | undefined} unit
 * @param {import('../types.js').OptionRow | null | undefined} option
 * @param {boolean} [teamOps] the trooper has Infinity Team-Ops
 */
export function fireteamMax(unit, option, teamOps = false) {
  const ft = unit?.fireteam;
  const n = Math.max(ft ? (option?.fto ? ft.fto : ft.all) : 0, teamOps ? TEAM_OPS_FIRETEAM : 0);
  return n >= FIRETEAM_MIN ? n : 1;
}

// A size the trooper can actually have: above its max it drops to the max.
/**
 * @param {number | null | undefined} size
 * @param {number} max
 */
export const fireteamSize = (size, max) => (max >= FIRETEAM_MIN ? Math.min(size ?? 1, max) : 1);

// Sixth Sense, from the skill or a Fireteam of 5. In N5 it doesn't touch
// Surprise Attack (that moved to Combat Instinct); what matters here is that a
// trooper with it who Dodges takes no negative MODs (wiki, Sixth Sense; the
// Immobilized / Isolated exceptions are States the calculator doesn't model).
/** @param {ResolvedSide | null | undefined} side */
export const hasSixthSense = (side) => hasSkill(side?.traits, SKILL.SIXTH_SENSE) || fireteamBonuses(side?.ftSize).sixthSense;

// Does the side's pick get anything from its Fireteam? Its bonuses are for a
// BS Attack that is rolled (+1 SD, +1 BS; Sixth Sense against Poor
// Visibility), a Smoke throw included, and a Dodge (+1, Sixth Sense). Not a
// Hacking Program or Reset (WIP rolls, Alex 2026-10-22), a CC Attack, a
// Direct Template or No ARO.
/** @param {ResolvedSide | null | undefined} x */
export function fireteamHelps(x) {
  const w = x?.weapon;
  return rolledBsAttack(w) || w?.kind === 'dodge';
}

/** @param {number} [size] */
export function fireteamBonuses(size = 0) {
  return {
    sd: size >= 2 ? 1 : 0,
    dodge: size >= 3 ? 1 : 0,
    bs: size >= 4 ? 1 : 0,
    sixthSense: size >= 5,
  };
}

// The bracketed values of a trooper's Dodge skill(s); a trooper can list
// several (Dodge (+3), Dodge (+1")):
//   PH=14    replaces PH for the Dodge Roll
//   +3, +6   a MOD to the user's Dodge Roll
//   -3, -6   a MOD the opponents suffer in Face to Face Rolls while the user
//            Dodges (wiki, Dodge)
//   +1SD     Special Dice on the Dodge Roll
//   ARM +3   +3 ARM while Dodging
//   +1" ...  extra movement: nothing to roll
/** @param {MaybeTraits} traits */
export function dodgeExtras(traits) {
  /** @type {{ph: number | null, mod: number, opponentMod: number, sd: number, arm: number}} */
  const out = {ph: null, mod: 0, opponentMod: 0, sd: 0, arm: 0};
  for (const e of skillExtras(traits, SKILL.DODGE)) {
    let m;
    if ((m = /^PH=(\d+)$/.exec(e))) out.ph = Number(m[1]);
    else if ((m = /^\+(\d+)SD$/.exec(e))) out.sd += Number(m[1]);
    else if ((m = /^ARM \+(\d+)$/.exec(e))) out.arm += Number(m[1]);
    else if ((m = /^\+(\d+)$/.exec(e))) out.mod += Number(m[1]);
    else if ((m = /^-(\d+)$/.exec(e))) out.opponentMod = Math.min(out.opponentMod, -Number(m[1]));
  }
  return out;
}

// Situation chips on a side (Alex, 2026-10-22):
// - Targeted: the side is in Targeted State (Spotlight, a Forward Observer...).
//   A BS Attack or Comms Attack against it gets +3 (not a CC Attack, nor a
//   Direct Template: no roll), and its own Reset -3 (wiki, Targeted State).
// - Hacked: -3 to -12 to the side's Reset, from the States earlier programs
//   left it in (Isolated -9, Immobilized-B -3: -12 both): one chip, not one
//   per State. Targeted's -3 is the Targeted chip.
// - IMM-A: Immobilized-A, -6 to the side's Dodge.
export const TARGETED_MOD = 3;
export const TARGETED_RESET_MOD = -3;
export const HACKED_RESET_MODS = [-3, -6, -9, -12];
export const IMM_A_DODGE_MOD = -6;
// Does x's pick gain from its target being Targeted? A rolled BS Attack or
// Comms Attack (a Hacking Program, the Jammer). Not Smoke: Targetless, it is
// an attack against nobody.
/** @param {ResolvedSide | null | undefined} x */
export const targetedHelps = (x) => x?.weapon?.kind === 'bs' || x?.weapon?.kind === 'program';
// x attacking y: +3 when y is Targeted.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {ResolvedSide | null | undefined} y
 */
export const targetedMod = (x, y) => (y?.targeted && targetedHelps(x) ? TARGETED_MOD : 0);
// The chips on a side's own roll: a `...Helps` says whether the chip can
// change x's pick (it shows only then) and the MOD reads it, so the two can't
// disagree.
// Targeted on x's own Reset (Zero Pain is a program, not a Reset roll).
/** @param {ResolvedSide | null | undefined} x */
export const targetedResetHelps = (x) => x?.weapon?.kind === 'reset' && !x.weapon.zeroPain;
/** @param {ResolvedSide | null | undefined} x */
export const targetedResetMod = (x) => (x?.targeted && targetedResetHelps(x) ? TARGETED_RESET_MOD : 0);
// Hacked: a MOD to a Reset.
/** @param {ResolvedSide | null | undefined} x */
export const hackedHelps = (x) => x?.weapon?.kind === 'reset';
/** @param {ResolvedSide | null | undefined} x */
export const hackedResetMod = (x) => (x && hackedHelps(x) && HACKED_RESET_MODS.includes(x.hackedReset) ? x.hackedReset : 0);
// IMM-A: a MOD to a Dodge.
/** @param {ResolvedSide | null | undefined} x */
export const immAHelps = (x) => x?.weapon?.kind === 'dodge';
/** @param {ResolvedSide | null | undefined} x */
export const immADodgeMod = (x) => (x?.immA && immAHelps(x) ? IMM_A_DODGE_MOD : 0);

// Bangbomb (+X): the X, 0 without the equipment.
/** @param {MaybeTraits} traits */
export function bangbombValue(traits) {
  const m = /^\+(\d+)$/.exec(equipExtra(traits, EQUIP.BANGBOMB) ?? '');
  return m ? Number(m[1]) : 0;
}

// Bangbomb (+X): a toggle on the Dodge of a trooper with it (Alex,
// 2026-11-03), +X to its Dodge against `incoming` (the attacker's weapon;
// nothing when it isn't attacking). Struck against a Template Weapon (Direct
// or Impact). It needs the attacker in the user's LoF or ZoC: with No LoF a
// reactive Dodges only inside its ZoC (rules/noLof.js), and a shot in the
// back in the Active Turn the calculator can't see: the player leaves it off.
/** @param {ResolvedSide | null | undefined} x */
export const bangbombHelps = (x) => x?.weapon?.kind === 'dodge' && bangbombValue(x.traits) > 0;
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {import('../types.js').Choice | null | undefined} incoming
 * @returns {{value: number, struckBy: 'template' | null} | null} null: off, or nothing to Dodge
 */
export function bangbombMod(x, incoming) {
  if (!x?.bangbomb || !bangbombHelps(x) || !incoming?.row) return null;
  return {value: bangbombValue(x.traits), struckBy: isTemplateWeapon(incoming.row) ? 'template' : null};
}

// BS Attack (-X): while the trooper makes a BS Attack that is rolled, the
// opponent takes -X on its Face to Face Roll, whatever it does (shoot or
// Dodge). Nothing when the trooper Dodges, uses a Direct Template (no roll, so
// the opponent's Dodge is a Normal Roll) or can't affect the target (a Normal
// Roll too). Still applies out of range: the attack is declared and fails.
// Warhorse ignores BS Attack (-X), however it is gained.
// Surprise Attack (-X): the -X MOD, 0 without the skill. Whether it is used is
// the player's call (rules/matchup.js opposingMod).
// Both are the skill's bracketed (-X), the largest when it lists several.
/**
 * @param {MaybeTraits} traits
 * @param {number} skill
 */
function opponentMod(traits, skill) {
  const mods = extraNumbers(skillExtras(traits, skill), /^-(\d+)$/);
  return mods.length > 0 ? -Math.max(...mods) : 0;
}
/** @param {MaybeTraits} traits */
export const surpriseAttackMod = (traits) => opponentMod(traits, SKILL.SURPRISE_ATTACK);
// The Surprise Attack MOD x may use: on the active side only (the chip shows
// while it isn't 0).
/**
 * @param {{traits?: MaybeTraits} | null | undefined} x
 * @param {boolean} active
 */
export const surpriseAttackOffered = (x, active) => (active ? surpriseAttackMod(x?.traits) : 0);
/** @param {MaybeTraits} traits */
export const bsAttackMod = (traits) => opponentMod(traits, SKILL.BS_ATTACK);


// The Attribute a weapon rolls against: BS, or PH / WIP for BS Weapon (PH) /
// (WIP) (e.g. Grenades, Flash Pulse). BS MODs still apply.
/**
 * @param {import('../types.js').ProfileRow | null | undefined} profile
 * @param {MaybeRow} row
 */
export function attackStat(profile, row) {
  return profile?.[attackAttribute(row)] ?? 0;
}

// Does this side roll? A Dodge, a Reset, a CC Attack, or a BS Attack that isn't
// a Direct Template (even one its target is immune to: the rolls are still
// opposed), as long as it has the Attribute to roll.
/**
 * @param {ResolvedSide | null | undefined} x
 * @returns {x is ResolvedSide & {weapon: import('../types.js').Choice}}
 */
export function rollsDice(x) {
  const w = x?.weapon;
  if (!rolls(w)) return false;
  // `w` is x's weapon: x is there.
  return isPseudo(w) || attackStat(/** @type {ResolvedSide} */ (x).profile, w.row) > 0;
}

// Is x's Dodge or Reset rolled against the attack `incoming` (the other
// side's weapon)? Dodge evades anything but a Comms Attack; Reset only Comms
// Attacks (wiki, Reset). Against Smoke either one is rolled: a trooper under
// the template Dodges or Resets with a Normal Roll, not opposed to it (wiki,
// Smoke Ammunition; rules/opposed.js). Against no attack either one just
// rolls. An attack evades nothing: it is opposed when both attack.
/**
 * @param {ResolvedSide | null | undefined} x
 * @param {import('../types.js').Choice | null | undefined} incoming
 */
export function evades(x, incoming) {
  const w = x?.weapon;
  if (!isEvasion(w)) return false;
  if (!incoming || isPseudo(incoming) || incoming.kind === 'smoke') return true;
  return (w.kind === 'reset') === isCommsAttack(incoming.row);
}

// The MODs x's skills put on y's Face to Face Roll, one entry each:
// {value, label, ignoredBy} (ignoredBy: what of y's cancels it, else null).
// Negative MODs from x's skills apply to the opponent, and only in opposed
// rolls: both roll against each other (a Direct Template hits automatically,
// so nothing is opposed).
// - x Dodges with Dodge (-X) and y attacks: y takes -X (wiki, Dodge).
// - x makes a BS Attack with BS Attack (-X): y takes -X attacking or Dodging,
//   unless y has Warhorse (bsAttackMod).
// - x makes a CC Attack: Martial Arts, CC Attack (-X) and the weapon's (-X)
//   go on y's roll, whatever y does (closeCombat.js ccOpposingMods).
// - x is the active trooper, attacks (BS or CC), and uses Surprise Attack
//   (-X) (a player toggle): y takes -X attacking or Dodging, unless y has
//   Combat Instinct, or a Multispectral Visor L3 against a CC Attack. Against
//   a BS Attack or a Hacking Program MSV3 only ignores it on table conditions
//   the calculator can't see, so the player decides by leaving the chip on.
// - x shoots in Suppressive Fire State and y is within 24" of it (`xRangeCm`,
//   x's own distance, the one its shot is rolled at): y takes -3
//   (rules/suppressiveFireMode.js; Alex, 2026-12-10).
// - y Dodges with Sixth Sense (the skill or a Fireteam of 5): none of these
//   negative MODs apply to its Dodge.
// - y answers x's CC Attack with its own and has Natural Born Warrior: none
//   of x's negative MODs apply either.
/**
 * @param {ResolvedSide | null} x
 * @param {ResolvedSide | null} y
 * @param {boolean} xActive
 * @param {number} xRangeCm x's own distance (rules/ranges.js rangeOf)
 * @returns {import('../types.js').OpposingMod[]}
 */
export function opposingMods(x, y, xActive, xRangeCm) {
  if (!rollsDice(x) || !rollsDice(y)) return [];
  // A program that can't target the other trooper isn't rolled.
  if (!reaches(x, y) || !reaches(y, x)) return [];
  // A Dodge or Reset that can't evade this attack isn't rolled against it.
  if (isPseudo(x.weapon) && !evades(x, y.weapon)) return [];
  if (isPseudo(y.weapon) && !evades(y, x.weapon)) return [];
  // Two rolls that don't oppose each other (opposed.js): nothing opposed.
  if (notOpposed(x, y)) return [];
  // Zero Pain: -3 to the Comms Attack it evades.
  if (x.weapon.kind === 'reset') {
    return x.weapon.zeroPain ? [{value: ZERO_PAIN.opponent, label: msg('pseudo.zeroPainMod', {mod: ZERO_PAIN.opponent}), ignoredBy: null}] : [];
  }
  if (x.weapon.kind === 'dodge') {
    const mod = isPseudo(y.weapon) ? 0 : dodgeExtras(x.traits).opponentMod;
    return mod ? [{value: mod, label: msg('skill.dodgeMod', {mod}), ignoredBy: null}] : [];
  }
  const sixth = y.weapon.kind === 'dodge' && hasSixthSense(y) ? msg('skill.sixthSenseDodge') : null;
  const nbw = naturalBornWarrior(x, y) ? msg('skill.naturalBornWarrior') : null;
  /** @type {import('../types.js').OpposingMod[]} */
  const out = [];
  if (isCcAttack(x)) {
    for (const m of ccOpposingMods(x)) out.push({...m, ignoredBy: nbw ?? sixth});
  } else if (x.weapon.kind === 'program') {
    // A program's (or its upgrade's) Opp. MOD, Trinity (-3). BS Attack (-X) is for shots.
    const opp = x.weapon.mods.opponent ?? 0;
    if (opp) out.push({value: opp, label: msg('ledger.programMod', {program: weaponNameMsg(x.weapon), mod: opp}), ignoredBy: sixth});
  } else {
    const bs = bsAttackMod(x.traits);
    if (bs) out.push({value: bs, label: msg('skill.bsAttackMod', {mod: bs}), ignoredBy: hasSkill(y.traits, SKILL.WARHORSE) ? msg('skill.warhorse') : sixth});
    const sf = suppressiveFireMod(x, xRangeCm);
    if (sf) out.push({value: sf, label: msg('chip.suppressiveFire'), ignoredBy: sixth});
  }
  const surprise = x.surpriseAttack ? surpriseAttackOffered(x, xActive) : 0;
  if (surprise) {
    const ignoredBy = nbw ?? (hasSkill(y.traits, SKILL.COMBAT_INSTINCT) ? msg('skill.combatInstinct')
      : isCcAttack(x) && hasEquip(y.traits, EQUIP.MSV3) ? msg('equip.msv', {level: 3}) : sixth);
    out.push({value: surprise, label: msg('skill.surpriseAttackMod', {mod: surprise}), ignoredBy});
  }
  return out;
}

// Only Total Reaction / Neurocinetics keep their full burst in ARO, and only
// for a BS Attack: a Hacking Program is B 1 in ARO. SF Mode keeps its B 3
// (rules/suppressiveFireMode.js).
/** @param {ResolvedSide} x */
export const keepsAroBurst = (x) => x.weapon?.kind !== 'program'
  && (hasSkill(x.traits, SKILL.TOTAL_REACTION) || hasSkill(x.traits, SKILL.NEUROCINETICS) || usesSuppressiveFire(x));

// Neurocinetics (+1B): the extra Burst counts in the Reactive Turn only (the
// Active Turn is B 1 regardless). Yan Huo, Sunduqbut.
/** @param {MaybeTraits} traits */
export const neurocineticsAroBurst = (traits) =>
  extraNumbers(skillExtras(traits, SKILL.NEUROCINETICS), /^\+(\d+)B$/).reduce((n, b) => n + b, 0);

// A shot's Burst before the ARO rule (one die, or Enhanced Reaction's two):
// the weapon's B, its +B (attackBonuses) and, in ARO, Neurocinetics' +B (a
// program keeps its own Burst). SF Mode is B 3 with no Burst MOD on top
// (rules/suppressiveFireMode.js). attack.js burstLines shows each as a line;
// supportware.js reads their total.
/**
 * @param {ResolvedSide & {weapon: import('../types.js').WeaponEntry}} x
 * @param {import('../types.js').Side} side
 */
export function shotBurst(x, side) {
  const weapon = x.weapon.row.burst ?? 1;
  if (usesSuppressiveFire(x)) return {weapon, bonus: 0, neuro: 0};
  const neuro = side === 'B' && x.weapon.kind !== 'program' ? neurocineticsAroBurst(x.traits) : 0;
  return {weapon, bonus: attackBonuses(x).burst, neuro};
}

// Burst, SD and BS bonuses on a BS Attack, summed over the weapon's loadout
// extras, the profile's BS Attack (+1SD / +1B) skill and the Fireteam
// (ftSd: the Fireteam's part of sd, which the ledger shows on its own).
// Templates keep their burst bonuses but don't roll, so get no SD or BS.
// A Hacking Program is no BS Attack: only its own upgrades (+1B, +1SD), no
// BS Attack skill or Fireteam bonus (Alex, 2026-10-22).
/** @param {ResolvedSide} x */
export function attackBonuses(x) {
  const kind = x.weapon?.kind;
  if (!x.weapon?.row) return {burst: 0, sd: 0, ftSd: 0, bs: 0, skillBurst: 0};
  if (kind === 'program') return {burst: x.weapon.mods.burst, sd: x.weapon.mods.sd, ftSd: 0, bs: 0, skillBurst: 0};
  const skillMods = parseWeaponMods(
    skillExtras(x.traits, SKILL.BS_ATTACK).filter((e) => /^\+\d+(B|SD)$/.test(e)),
  );
  const burst = x.weapon.mods.burst + skillMods.burst;
  if (kind === 'template') return {burst, sd: 0, ftSd: 0, bs: 0, skillBurst: skillMods.burst};
  const ft = fireteamBonuses(x.ftSize);
  return {
    burst,
    sd: x.weapon.mods.sd + skillMods.sd + ft.sd,
    ftSd: ft.sd,
    bs: ft.bs,
    skillBurst: skillMods.burst,
  };
}
