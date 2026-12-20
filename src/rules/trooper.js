// One side of a matchup: the picker's selection (ids) resolved against the
// Army data into the trooper that rolls.
import {trooperForwardObserver} from '../army/forwardObserver.js';
import {hasZeroPain, trooperPrograms} from '../army/hacking.js';
import {SKILL} from '../army/ids.js';
import {applyStatOverrides, applyUpgrades, pickedUpgrades} from '../army/loadouts.js';
import {unitById} from '../army/lookup.js';
import {loadoutWeaponNameMsg} from '../army/names.js';
import {effectiveTraits, extraNumbers, hasSkill, skillExtras} from '../army/traits.js';
import {ammoTypes, bsWeapons, ccWeapons, hasAmmo, hasShockAmmo, isRolledWeapon} from '../army/weapons.js';
import {ccAttackSkill} from './closeCombat.js';
import {smokeBand} from './smoke.js';
import {withModeLabels} from './weaponModes.js';
import {fireteamMax, fireteamSize, firewallMod} from './modifiers.js';
import {assistedFireTraits, supportwareTarget} from './supportware.js';

/** @typedef {import('../types.js').Traits | null | undefined} MaybeTraits */
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */
/** @typedef {import('../types.js').PseudoEntry} PseudoEntry */
/** @typedef {import('../types.js').Choice} Choice */

// What the trooper's BS Attack skill (profile, loadout or upgrade) does to
// every weapon it makes a BS Attack with, templates and grenades included:
//   AP                  AP Ammunition: the target's ARM or BTS is halved
//   T2                  T2 Ammunition added: 2 wounds per failed save
//   SR-1, SR-2          -1 / -2 to the target's Saving Rolls (the PS drops)
//   Continuous Damage   the Continuous Damage Trait
// (+1B / +1SD are roll bonuses, see rules/modifiers.js attackBonuses.)
export const BS_ATTACK_WEAPON_EXTRAS = /^(AP|T2|SR-\d+|Continuous Damage)$/;

/** @param {MaybeTraits} traits */
export function bsAttackWeaponMods(traits) {
  const extras = skillExtras(traits, SKILL.BS_ATTACK);
  const sr = extraNumbers(extras, /^SR-(\d+)$/);
  return {
    ap: extras.includes('AP'),
    t2: extras.includes('T2'),
    cont: extras.includes('Continuous Damage'),
    // No trooper lists two SR values; the larger one applies.
    sr: sr.length > 0 ? Math.max(...sr) : 0,
  };
}

// The loadout's BS and CC weapons (army/weapons.js bsWeapons, ccWeapons),
// each mode of a weapon with several carrying its button's word
// (`modeLabel`, rules/weaponModes.js withModeLabels). Labelled from the
// loadout's rows, before any skill: ammo a skill adds is not part of the
// mode word or the name (Alex, 2026-12-20), so a MULTI Rifle with BS Attack
// (T2) reads "AP | Shock | DA" and the T2 shows on the ledger's ammo line.
// Labelled over both lists, as a CC Mode joins its weapon's BS Mode (Kobra
// Pistol: "BS" / "CC"); resolveSelection builds them once for both.
/**
 * @param {import('../types.js').OptionRow} option
 * @param {Record<string, import('../types.js').WeaponRow[]>} weapons
 */
const loadoutModes = (option, weapons) => withModeLabels([bsWeapons(option, weapons), ccWeapons(option, weapons)]);

// The weapons a trooper can make a BS Attack with (loadoutModes above),
// with its BS Attack skill applied, then its Forward Observer skill
// (army/forwardObserver.js): no ammunition or PS for the skill to change.
// `traits` are effectiveTraits().
/**
 * @param {import('../types.js').OptionRow} option
 * @param {Record<string, import('../types.js').WeaponRow[]>} weapons
 * @param {MaybeTraits} traits
 * @returns {WeaponEntry[]}
 */
export const trooperWeapons = (option, weapons, traits) => withBsAttack(loadoutModes(option, weapons)[0], traits);

// trooperWeapons from the loadout's labelled BS weapons.
/**
 * @param {WeaponEntry[]} modes
 * @param {MaybeTraits} traits
 * @returns {WeaponEntry[]}
 */
function withBsAttack(modes, traits) {
  const bs = bsAttackWeaponMods(traits);
  // A smoke weapon carries its `smokeBand` (rules/smoke.js), for the
  // pick to move its side's range there.
  const list = withSkill(modes, {ap: bs.ap, cont: bs.cont, sr: bs.sr, ammo: bs.t2 ? 'T2' : null, hasAmmo: (row) => hasAmmo(row, 'T2')});
  const shots = list.map((w) => {
    const band = smokeBand(w);
    return band === null ? w : {...w, smokeBand: band};
  });
  return [...shots, ...trooperForwardObserver(traits)];
}

// `list` with what a BS Attack or CC Attack skill adds to every weapon: AP
// and Continuous Damage as MODs, SR-X off the PS, and an ammunition (T2,
// Shock) joined to the row's unless `hasAmmo` says it already fires it.
/**
 * @param {WeaponEntry[]} list
 * @param {{ap: boolean, cont: boolean, sr?: number, ammo: string | null, hasAmmo: (row: import('../types.js').WeaponRow) => boolean}} skill
 * @returns {WeaponEntry[]}
 */
function withSkill(list, {ap, cont, sr = 0, ammo, hasAmmo}) {
  if (!ap && !cont && !sr && !ammo) return list;
  return list.map((w) => {
    const mods = {...w.mods, ...(ap && {forceAP: true}), ...(cont && {cont: true}), ...(sr && {psMod: w.mods.psMod - sr})};
    const row = ammo && !hasAmmo(w.row) ? {...w.row, ammo: [...ammoTypes(w.row), ammo]} : w.row;
    return {...w, row, mods};
  });
}

// The trooper's CC weapons (loadoutModes above), with its CC Attack
// skill applied: AP, Shock and Continuous Damage go on every one of them.
/**
 * @param {import('../types.js').OptionRow} option
 * @param {Record<string, import('../types.js').WeaponRow[]>} weapons
 * @param {MaybeTraits} traits
 * @returns {WeaponEntry[]}
 */
export const trooperCcWeapons = (option, weapons, traits) => withCcAttack(loadoutModes(option, weapons)[1], traits);

// trooperCcWeapons from the loadout's labelled CC weapons.
/**
 * @param {WeaponEntry[]} modes
 * @param {MaybeTraits} traits
 * @returns {WeaponEntry[]}
 */
function withCcAttack(modes, traits) {
  const cc = ccAttackSkill(traits);
  return withSkill(modes, {ap: cc.ap, cont: cc.cont, ammo: cc.shock ? 'Shock' : null, hasAmmo: hasShockAmmo});
}

// Choices that are not weapons.
// Dodge is valid for both sides; "No ARO" only makes sense for the reactive one.
// Bangbomb is a toggle on the Dodge (modifiers.js bangbombMod), not a choice.
// Reset: every trooper has it; the card shows it only against a Comms Attack
// (state/matchupView.js). Zero Pain is a better Reset, for hackers that run it
// (army/hacking.js): shown the same way.
/**
 * @param {MaybeTraits} traits
 * @returns {PseudoEntry[]}
 */
function allPseudoWeapons(traits) {
  /** @type {PseudoEntry[]} */
  const list = [{key: 'dodge', kind: 'dodge'}];
  list.push({key: 'reset', kind: 'reset'});
  if (hasZeroPain(traits)) list.push({key: 'zeroPain', kind: 'reset', zeroPain: true});
  list.push({key: 'none', kind: 'none'});
  return list;
}
/**
 * @param {PseudoEntry[]} list
 * @param {import('../types.js').Side} side
 */
const forRole = (list, side) => (side === 'B' ? list : list.filter((w) => w.kind !== 'none'));
/**
 * @param {MaybeTraits} traits
 * @param {import('../types.js').Side} [side]
 * @returns {PseudoEntry[]}
 */
export const pseudoWeapons = (traits, side = 'B') => forRole(allPseudoWeapons(traits), side);

// The entry `key` names in any of the lists, or null.
/**
 * @param {Choice[][]} lists
 * @param {string} key
 * @returns {Choice | null}
 */
const byKey = (lists, key) => lists.flatMap((l) => l).find((w) => w.key === key) ?? null;

/**
 * The same resolution rolling `key` instead (a weapon in its lists).
 * @param {import('../types.js').ResolvedSide} r
 * @param {string} key
 * @returns {import('../types.js').ResolvedSide}
 */
export const withWeapon = (r, key) => ({...r, weapon: byKey([r.weapons, r.ccWeapons, r.programs, r.pseudo], key)});

// The Firewall chip's values (the MOD to the Comms Attack). The chip starts
// on the trooper's own Firewall, off without one (Alex, 2026-10-22): `sel.firewall`
// null is that default, 0 the player's "none", -3 / -6 the player's pick.
// A Firewall of its own can't be switched off: "none" keeps it.
export const FIREWALL_CHIPS = [-3, -6];
/**
 * @param {number | null | undefined} v
 * @param {MaybeTraits} traits
 */
function firewallChip(v, traits) {
  const own = firewallMod(traits);
  // A chip value is a number; null (the default) isn't one.
  return FIREWALL_CHIPS.includes(/** @type {number} */ (v)) ? /** @type {number} */ (v) : own;
}

/**
 * Resolves a picker selection (ids) against the army data. The returned
 * profile has the loadout's stat overrides and any Team-Ops upgrades applied;
 * the returned option includes upgrade weapons. `side`: whose role the
 * choices are for ('A' active, 'B' reactive): its pseudo-weapon list.
 * @param {import('../types.js').Army | null | undefined} army
 * @param {Partial<import('../types.js').Selection> | null | undefined} sel a field left out is its default (a share link's, a test's)
 * @param {import('../types.js').Side} [side]
 * @returns {import('../types.js').ResolvedSide | null}
 */
export function resolveSelection(army, sel, side = 'B') {
  if (!army || !sel?.unitId) return null;
  const unit = unitById(army, sel.unitId);
  if (!unit) return null;
  const factionId = sel.factionId ?? (unit.inFactions.length === 1 ? unit.inFactions[0] : null);
  const groups = factionId ? unit.byFaction[factionId]?.groups ?? null : null;
  const group = groups?.find((g) => g.id === sel.groupId) ?? (groups?.length === 1 ? groups[0] : null);
  const baseProfile = group?.profiles.find((p) => p.id === sel.profileId) ?? (group?.profiles.length === 1 ? group.profiles[0] : null);
  const baseOption = group?.options.find((o) => o.id === sel.optionId) ?? null;
  let profile = baseProfile ? applyStatOverrides(baseProfile, baseOption) : null;
  let option = baseOption;
  const teamOps = Boolean(profile) && hasSkill(effectiveTraits(profile, baseOption), SKILL.TEAM_OPS);
  const upgrades = teamOps ? pickedUpgrades(unit, sel) : [];
  // Upgrades come with a profile (teamOps).
  if (upgrades.length > 0) ({profile, option} = applyUpgrades(/** @type {import('../types.js').ProfileRow} */ (profile), baseOption, upgrades));
  // Upgrade weapons the calculator can't roll (e.g. mines), for a warning:
  // the ones with no BS or CC weapon button (isRolledWeapon),
  // named as the picker names a loadout's weapon (loadoutWeaponNameMsg):
  // "Shock Mine", "Mina Shock".
  const unsupportedUpgradeWeapons = upgrades
    .flatMap((u) => u.attrs.flatMap((x) => (x.type === 'weapon' ? [{id: x.id, name: x.name, ...(x.extra && {extra: x.extra})}] : [])))
    .filter((ref) => !(army.weapons[ref.id] ?? []).some(isRolledWeapon))
    .map((ref) => loadoutWeaponNameMsg(ref, army.weapons));
  const baseTraits = profile ? effectiveTraits(profile, option) : null;
  // Sapper: the trooper may sit in a Foxhole (player's chip), which gives it
  // Partial Cover and Mimetism (-3) (wiki, Foxhole State). Cover doesn't
  // stack: the Foxhole is its cover.
  const canSapper = hasSkill(baseTraits, SKILL.SAPPER);
  const sapper = canSapper && Boolean(sel.sapper);
  // Sapper needs traits, so a Foxhole has them.
  const ownTraits = sapper ? foxholeTraits(/** @type {import('../types.js').Traits} */ (baseTraits)) : baseTraits;
  // Supportware from an EVO hacker of its army (rules/supportware.js): only a
  // REM can take it, so a choice left on for another trooper is none.
  const canSupportware = supportwareTarget(army, unit, factionId, profile);
  const supportware = canSupportware ? sel.supportware ?? null : null;
  // A REM has a profile, so traits.
  const traits = supportware === 'assistedFire' ? assistedFireTraits(/** @type {import('../types.js').Traits} */ (ownTraits)) : ownTraits;
  // What the trooper can roll with, built once: the side card shows these
  // lists and the weapon key is looked up in them. BS and CC weapons and
  // programs need a loadout; Dodge and Reset only a profile. The loadout's
  // modes are labelled once, for both lists (loadoutModes).
  const modes = option ? loadoutModes(option, army.weapons) : null;
  const weapons = modes ? withBsAttack(modes[0], traits) : [];
  const ccWeapons = modes ? withCcAttack(modes[1], traits) : [];
  const programs = option ? trooperPrograms(traits, army.lang) : [];
  // No ARO is looked up whichever the side (a share link may carry it), but
  // only the reactive side is offered it.
  const allPseudo = profile ? allPseudoWeapons(traits) : [];
  const weapon = option && profile && sel.weaponKey ? byKey([weapons, ccWeapons, programs, allPseudo], sel.weaponKey) : null;
  const ftMax = fireteamMax(unit, baseOption, teamOps);
  return {
    unit, factionId, groups, group, profile, option, traits, weapon,
    weapons, ccWeapons, programs, pseudo: forRole(allPseudo, side),
    // Team-Ops trooper: it may pick from unit.upgrades (chart and TacBall).
    teamOps: teamOps && Boolean(unit.upgrades),
    upgrades, unsupportedUpgradeWeapons,
    inCover: Boolean(sel.inCover) || sapper,
    // Situation chips on its own roll (modifiers.js targetedMod, hackedResetMod,
    // immADodgeMod, noLofDodgeMods, bangbombMod): read only while the weapon they need is picked.
    targeted: Boolean(sel.targeted),
    hackedReset: sel.hackedReset ?? 0,
    immA: Boolean(sel.immA),
    noLof: Boolean(sel.noLof),
    // In Suppressive Fire State (the chip; rules/suppressiveFire.js): read on the reactive side only.
    suppressiveFire: Boolean(sel.suppressiveFire),
    bangbomb: Boolean(sel.bangbomb),
    // Its Firewall against a Comms Attack (the chip): -3, -6 or 0.
    firewall: firewallChip(sel.firewall, traits),
    canSapper,
    sapper,
    // The player chose to use Surprise Attack (active side only).
    surpriseAttack: Boolean(sel.surpriseAttack),
    // The player declared Berserk (active side, units with the skill).
    berserk: Boolean(sel.berserk),
    // A REM of an army with an EVO hacker, and the Supportware it runs.
    canSupportware,
    supportware,
    // Fireteam: the largest this trooper can join, and the size in use
    // (a stored size above the max, e.g. from a share link, drops to it).
    ftMax,
    ftSize: fireteamSize(sel.ftSize, ftMax),
    // Allies in contact with the target (a CC Attack's +1 B each); what fits
    // against the actual target is closeCombat.js ccAllies.
    ccAllies: sel.ccAllies ?? 0,
  };
}

// In a Foxhole, Mimetism (-3) joins the trooper's skills unless it already has
// Mimetism (no stacking: a -6 stays -6). Marked so the ledger can say why.
/**
 * @param {import('../types.js').Traits} traits
 * @returns {import('../types.js').Traits}
 */
function foxholeTraits(traits) {
  if (hasSkill(traits, SKILL.MIMETISM)) return traits;
  return {...traits, skills: [...traits.skills, {id: SKILL.MIMETISM, name: 'Mimetism', extra: ['-3'], foxhole: true}]};
}

// Spec-Ops trooper? Only the Initial profile lists the skill, so check the group.
/** @param {import('../types.js').ResolvedSide | null | undefined} side */
export const isSpecOps = (side) =>
  (side?.group?.profiles ?? []).some((p) => (p.skills ?? []).some((sk) => sk.id === SKILL.SPEC_OPS));
