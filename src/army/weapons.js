// Weapons as the Army data lists them: `army.weapons[id]` is one row per firing
// mode, and a loadout refers to a weapon by id with optional extras ("+1B").
// Rows are in army.json form (src/army/normalize.js): `ammo` is a list or
// null, `save` / `saveRolls` describe the Saving Roll. Weapon properties are
// the Army's strings, read only through the helpers below.
import {msg, render} from '../i18n/message.js';
import {extraNumbers} from './traits.js';

/** @typedef {import('../types.js').WeaponRow} WeaponRow */
/** @typedef {import('../types.js').WeaponMods} WeaponMods */
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */
/** @typedef {import('../types.js').Choice} Choice */
/** A weapon row, or nothing picked.
 * @typedef {WeaponRow | null | undefined} MaybeRow */

// Comms Attacks are rolled (the Jammer); the Technical Weapons among them
// (Tohaa programs) are not modelled yet. Deployables fired as a BS Attack
// (Disco Baller, Mine Dispenser, Pitcher) have no PS and no ammunition, so
// isBsAttackWeapon drops them on that.
const EXCLUDED_PROPS = new Set(['CC', 'CC Attack (+3)', 'Deployable', 'Perimeter', 'Technical Weapon']);

/** @param {MaybeRow} row */
export const isTemplate = (row) => (row?.props ?? []).some((p) => p.startsWith('Direct Template'));

// Smoke and Eclipse Ammunition (wiki): a BS Attack that puts a Zero
// Visibility Zone on the table instead of hitting anyone. Targetless and
// Non-lethal: thrown at a point, no PS, no Saving Roll; still rolled, Face to
// Face against the attacks that need LoF through it (rules/smoke.js). The
// ammunition's name as the chart writes it ('Smoke', 'Eclipse'), or null.
export const SMOKE_AMMO = ['Smoke', 'Eclipse'];
/**
 * @param {MaybeRow} row
 * @returns {string | null}
 */
export const smokeAmmo = (row) => (row?.ammo ?? []).find((a) => SMOKE_AMMO.includes(a)) ?? null;
/** @param {MaybeRow} row */
export const isSmoke = (row) => smokeAmmo(row) !== null;
// Reflective (wiki): the effect also applies to troopers with a Multispectral
// Visor or Marksmanship (Eclipse, which an MSV can't see through).
/** @param {MaybeRow} row */
export const isReflective = (row) => (row?.props ?? []).includes('Reflective');

// What a weapon entry is (types.js WeaponEntry / PseudoEntry), set once
// where it is built and switched on everywhere else (bsWeapons / ccWeapons
// here, army/hacking.js trooperPrograms, rules/trooper.js pseudoWeapons):
//   bs        a BS Attack that is rolled (Impact Templates included: they roll)
//   smoke     a BS Attack with Smoke / Eclipse Ammunition: rolled and opposed
//             like a shot, but it places a template and causes no Saving Rolls
//   template  a Direct Template: hits without a roll
//   cc        a CC Attack
//   program   a Hacking Program (a Comms Attack rolled on WIP)
//   dodge     Dodge (Bangbomb too), reset  Reset (Zero Pain too), none  No ARO
/** @type {import('../types.js').WeaponKind[]} */
export const WEAPON_KINDS = ['bs', 'smoke', 'template', 'cc', 'program', 'dodge', 'reset', 'none'];
// A choice that is not a weapon.
/**
 * @param {Choice | null | undefined} w
 * @returns {w is import('../types.js').PseudoEntry}
 */
export const isPseudo = (w) => isEvasion(w) || w?.kind === 'none';
// A Dodge or a Reset (Zero Pain too): a roll that evades and causes no
// Saving Roll. Reads a choice, or a ledger side (both have a kind).
/**
 * @template {{kind?: string} | null | undefined} T
 * @param {T} w
 * @returns {w is T & {kind: 'dodge' | 'reset'}}
 */
export const isEvasion = (w) => w?.kind === 'dodge' || w?.kind === 'reset';

// Name of a choice that is not a weapon: "Dodge", "Reset", "Zero Pain", "No
// ARO" (a message descriptor, i18n/message.js).
/** @param {import('../types.js').PseudoEntry} w */
export const pseudoName = (w) => msg(`pseudo.${w.zeroPain ? 'zeroPain' : w.kind}`);
// A rolled BS Attack: a shot or a Smoke throw. What is a BS Attack's (the
// Fireteam's +1 SD and +1 BS, range bands) is theirs; what needs a target
// (Targeted's +3) is the shot's alone.
/**
 * @param {Choice | null | undefined} w
 * @returns {w is WeaponEntry & {kind: 'bs' | 'smoke'}}
 */
export const rolledBsAttack = (w) => w?.kind === 'bs' || w?.kind === 'smoke';
// A choice that rolls dice: anything but a Direct Template or No ARO.
/**
 * @param {Choice | null | undefined} w
 * @returns {w is WeaponEntry | (import('../types.js').PseudoEntry & {kind: 'dodge' | 'reset'})}
 */
export const rolls = (w) => rolledBsAttack(w) || w?.kind === 'cc' || w?.kind === 'program' || isEvasion(w);

// Blast Mode weapons. The only Impact Template in the Army data is (Circular);
// the pipeline stops if another shape appears (scripts/army-validate.mjs).
/** @param {MaybeRow} row */
export const isImpactTemplate = (row) => (row?.props ?? []).some((p) => p.startsWith('Impact Template'));
// A Template Weapon, Direct or Impact.
/** @param {MaybeRow} row */
export const isTemplateWeapon = (row) => isTemplate(row) || isImpactTemplate(row);

// Silent (X) (wiki, Traits): X on the target's Face to Face Dodge against
// the weapon's attack from inside its ZoC and outside its LoF; 0 without it.
const SILENT = /^Silent \((-\d+)\)$/;
/** @param {MaybeRow} row */
export const silentMod = (row) => extraNumbers(row?.props ?? [], SILENT)[0] ?? 0;

// Suppressive Fire (wiki, Traits): a BS Attack with it can be fired in SF
// Mode (rules/suppressiveFireMode.js); its entry is marked `suppressive`.
/** @param {MaybeRow} row */
const hasSuppressiveFire = (row) => (row?.props ?? []).includes('Suppressive Fire');

// Close combat weapons: the CC Trait, or a Chest Mine's CC Mode ("CC Attack
// (+3)"). They need a Saving Roll to cause anything: ARM / BTS, or PH for
// PARA (no PS; save.mod is the MOD to the PH roll).
/** @param {MaybeRow} row */
export const isCcWeapon = (row) => (row?.props ?? []).some((p) => p === 'CC' || p.startsWith('CC Attack ('))
  // With a CC property there is a row.
  && (/** @type {WeaponRow} */ (row).save?.attr === 'ARM' || /** @type {WeaponRow} */ (row).save?.attr === 'BTS' || /** @type {WeaponRow} */ (row).save?.attr === 'PH');

// Comms Attack (wiki, Labels): evaded with Reset, not Dodge; Partial Cover
// has no effect on it.
/** @param {MaybeRow} row */
export const isCommsAttack = (row) => (row?.props ?? []).includes('Comms. Attack');

// Weapons that need no LoF (Jammer): Mimetism, Albedo, Smoke and White Noise
// don't touch them.
/** @param {MaybeRow} row */
export const needsLof = (row) => !(row?.props ?? []).includes('No LoF');

// Weapons that reach the user's Zone of Control (8") instead of range bands.
/** @param {MaybeRow} row */
export const inZoneOfControl = (row) => (row?.props ?? []).includes('Zone of Control');

// A weapon the calculator rolls as a BS Attack: one with a Saving Roll and
// range bands, a Direct Template or a Zone of Control reach; or Smoke /
// Eclipse, which hits nobody but has range bands. The save is PS + ARM / BTS,
// or PH for PARA (Adhesive Launcher Rifle, Riotstoppers), which has no PS:
// the target rolls PH-6 instead.
/** @param {MaybeRow} row */
export function isBsAttackWeapon(row) {
  if (!row || (row.props ?? []).some((p) => EXCLUDED_PROPS.has(p))) return false;
  if (isSmoke(row)) return Boolean(row.ranges);
  const attr = saveAttribute(row);
  const saves = attr === 'PH' || (typeof row.dmg === 'number' && row.save?.attr === attr);
  if (!saves) return false;
  return Boolean(row.ranges) || isTemplate(row) || inZoneOfControl(row);
}

// Weapons with the BS Weapon (PH) / (WIP) trait roll against that attribute
// instead of BS (e.g. Grenades, Flash Pulse). Hacking Programs roll WIP.
// CC weapons roll against CC.
/**
 * @param {MaybeRow} row
 * @returns {'cc' | 'ph' | 'wip' | 'bs'}
 */
export function attackAttribute(row) {
  const props = row?.props ?? [];
  if (isCcWeapon(row)) return 'cc';
  if (props.includes('BS Weapon (PH)')) return 'ph';
  if (props.includes('BS Weapon (WIP)') || props.includes('Hacking Program')) return 'wip';
  return 'bs';
}

// Viral etc. are listed as one BTS save plus a "Bioweapon (DA+SHOCK)" property.
/**
 * @param {MaybeRow} row
 * @returns {'EXP' | 'DA' | null}
 */
export const bioweaponAmmo = (row) => {
  const prop = bioweaponProp(row);
  if (!prop) return null;
  if (/\bEXP\b/i.test(prop)) return 'EXP';
  if (/\bDA\b/i.test(prop)) return 'DA';
  return null;
};

// A Bioweapon's ammo as its brackets list it: "Bioweapon (DA+SHOCK)" ->
// ['DA', 'SHOCK']; [] for any other weapon.
/**
 * @param {MaybeRow} row
 * @returns {string[]}
 */
export const bioweaponParts = (row) => bioweaponProp(row)?.match(/\(([^)]+)\)/)?.[1].split('+') ?? [];

// Ammunition as players write it: DA, EXP, AP, T2, but Shock, Stun, Plasma
// (src/i18n: ammo.*). Any other is shown as the data has it. ammoMsg is the
// descriptor (i18n/message.js), ammoName its text in t's language.
/**
 * @param {string} a
 * @returns {import('../types.js').MessageKey}
 */
export const ammoMsg = (a) => ({...msg(`ammo.${a.toUpperCase()}`), fallback: a});
/**
 * @param {string} a
 * @param {import('../types.js').Translator} t
 */
export const ammoName = (a, t) => render(t, ammoMsg(a));

/**
 * @param {MaybeRow} row
 * @param {string} name
 */
export const hasAmmo = (row, name) => (row?.ammo ?? []).some((a) => a.toUpperCase() === name.toUpperCase());

/** @param {MaybeRow} row */
export const hasShockAmmo = (row) =>
  hasAmmo(row, 'Shock') || (row?.props ?? []).some((p) => p.startsWith('Bioweapon (') && /\bshock\b/i.test(p));

// Plasma: one ARM and one BTS Saving Roll per hit.
/** @param {MaybeRow} row */
export const isPlasma = (row) => Boolean(row?.save?.alsoBts);

// The Attribute of the Saving Roll. Plasma's combined save counts as ARM: its
// BTS half is a plain Saving Roll, with nothing for an Immunity to ignore.
// PARA saves with PH, which no Immunity covers.
/**
 * @param {MaybeRow} row
 * @returns {'ARM' | 'BTS' | 'PH'}
 */
export const saveAttribute = (row) => (row?.save?.attr === 'BTS' || row?.save?.attr === 'PH' ? row.save.attr : 'ARM');

/**
 * @param {MaybeRow} row
 * @param {Pick<WeaponMods, 'cont'> | null | undefined} mods
 */
export const hasContinuousDamage = (row, mods) => Boolean(mods?.cont) || (row?.props ?? []).includes('Continuous Damage');

// Non-Lethal weapons, and ones without Ammunition (Sepsitor), cause States
// instead of Wounds.
/** @param {WeaponRow} row */
export const causesWounds = (row) => row.ammo != null && !isNonLethal(row);

/** @param {MaybeRow} row */
export const isNonLethal = (row) => (row?.props ?? []).includes('Non-lethal');

// A failed save leaves the target Isolated instead of wounded (Jammer).
/** @param {MaybeRow} row */
export const isolates = (row) => isNonLethal(row) && (row?.props ?? []).includes('State: Isolated');

/** @param {MaybeRow} row */
export const causesStunned = (row) => (row?.props ?? []).some((p) => p.startsWith('State: Stunned'));

// The State: Dead Trait (Monofilament and Vorpal CC Weapons). Not in
// STATE_CAUSED: it depends on the target's Immunity (rules/saves.js killsOutright).
/** @param {MaybeRow} row */
export const causesDead = (row) => (row?.props ?? []).includes('State: Dead');

// A failed save leaves the target Stunned instead of wounded (Flash Pulse,
// Stun Pistol): how many saves fail doesn't matter.
/** @param {MaybeRow} row */
export const stuns = (row) => isNonLethal(row) && causesStunned(row);

// PARA Ammunition: a failed PH-6 save leaves the target Immobilized-A (wiki,
// Paralysis (PARA) Ammunition), whether or not the row says "State: IMM-A".
/** @param {MaybeRow} row */
export const paralyses = (row) => hasAmmo(row, 'PARA');

// Leaves the target in Targeted State (Forward Observer, army/forwardObserver.js).
/** @param {MaybeRow} row */
const marksTargeted = (row) => isNonLethal(row) && (row?.props ?? []).includes('State: Targeted');

// Weapons that cause a State in place of wounds, and that State.
/** @type {Array<[(row: MaybeRow) => boolean, string]>} */
const STATE_CAUSED = [[isolates, 'Isolated'], [stuns, 'Stunned'], [paralyses, 'Immobilized-A'], [marksTargeted, 'Targeted']];

// The State a failed save causes in place of wounds, or null. A Hacking
// Program names its own (army/hacking.js): Immobilized-B, Targeted, Possessed.
// Smoke / Eclipse: winning places the template ('Smoke', 'Eclipse'), which
// the results show the way they show a State; Forward Observer's hit is
// Targeted with no save at all (noSavingRoll, rules/smoke.js winState).
/**
 * @param {MaybeRow} row
 * @returns {string | null}
 */
export const stateCaused = (row) => (row?.hack ? row.hack.state : STATE_CAUSED.find(([causes]) => causes(row))?.[1] ?? smokeAmmo(row));

// The State's name as the results show it ("Targeted", "Smoke placed").
/** @param {string} state stateCaused's English name */
export const stateMsg = (state) => msg(`state.${state.toLowerCase()}`);

// A success that asks for no Saving Roll: a State and no save, so the win
// itself is the State. Smoke / Eclipse (it hits nobody) and Forward Observer
// (the hit is Targeted).
/** @param {MaybeRow} row */
export const noSavingRoll = (row) => !row?.save && stateCaused(row) !== null;

// "Bioweapon (DA+SHOCK)" or null.
/**
 * @param {MaybeRow} row
 * @returns {string | null}
 */
export const bioweaponProp = (row) => (row?.props ?? []).find((p) => p.startsWith('Bioweapon (')) ?? null;

// Ammo extras that swap the weapon's Ammunition (see withAmmoExtra). "AP" is
// handled apart, as forceAP.
const AMMO_EXTRAS = ['T2', 'Shock', 'Viral'];

// Adds one loadout-level weapon extra to mods; false if it isn't one.
/**
 * @param {WeaponMods} mods
 * @param {string} e
 */
function addWeaponMod(mods, e) {
  let m;
  if ((m = /^\+(\d+)B$/.exec(e))) mods.burst += Number(m[1]);
  else if ((m = /^\+(\d+)SD$/.exec(e))) mods.sd += Number(m[1]);
  else if ((m = /^PS=(\d+)$/.exec(e))) mods.ps = Number(m[1]);
  else if (e === 'AP') mods.forceAP = true;
  else if (AMMO_EXTRAS.includes(e)) mods.ammo = e;
  else if (e === 'Continuous Damage') mods.cont = true;
  // BS MOD for this weapon: "+3" (Flash Pulse), "+3 BS" (Tactical Bow).
  else if ((m = /^([+-]\d+)(?: BS)?$/.exec(e))) mods.sv += Number(m[1]);
  else return false;
  return true;
}

/**
 * Loadout-level weapon extras such as "+1B", "+1SD", "PS=6", "AP", "T2".
 * @param {string[] | null} [extra]
 * @returns {WeaponMods}
 */
export function parseWeaponMods(extra = []) {
  // psMod: MOD to the target's Saving Rolls, as a change to PS (BS Attack (SR-1)).
  /** @type {WeaponMods} */
  const mods = {burst: 0, sd: 0, ps: null, psMod: 0, forceAP: false, cont: false, sv: 0, ammo: null};
  for (const e of extra ?? []) addWeaponMod(mods, e);
  return mods;
}

// The extras parseWeaponMods doesn't read, for the pipeline's check.
/** @param {string[] | null} [extra] */
export const unreadWeaponExtras = (extra = []) =>
  (extra ?? []).filter((e) => !addWeaponMod(parseWeaponMods(), e));

// Ammunition types other than N, loadout "AP" included.
/**
 * @param {WeaponRow} row
 * @param {Pick<WeaponMods, 'forceAP'> | null} [mods]
 */
export function ammoTypes(row, mods) {
  const ammo = (row.ammo ?? ['N']).filter((a) => a !== 'N');
  if (mods?.forceAP && !ammo.includes('AP')) ammo.unshift('AP');
  return ammo;
}

// Viral Ammunition as the chart writes it (Viral Combi Rifle): N ammo on a
// BTS save, with Bioweapon (DA+SHOCK).
const VIRAL_PROP = 'Bioweapon (DA+SHOCK)';
/** @param {WeaponRow} row */
const isViral = (row) => saveAttribute(row) === 'BTS' && bioweaponProp(row) === VIRAL_PROP;

/**
 * @param {WeaponRow} row
 * @param {NonNullable<WeaponRow['loadoutAmmo']>} ammo
 */
const firesAmmo = (row, ammo) => (ammo === 'Viral' ? isViral(row) : hasAmmo(row, ammo));

// The loadout's ammo extra, or null when the weapon fires it already in
// every mode (an AP Rifle with "AP"): one value for all the weapon's rows,
// so its modes keep one name (a MULTI Rifle with "AP" is "AP MULTI Rifle"
// in its AP Mode too; Alex, 2026-12-18). A loadout weapon has one at most
// (army/weapons.test.mjs sweeps the army).
/**
 * @param {WeaponRow[]} rows the weapon's rows, one per mode
 * @param {WeaponMods} mods
 * @returns {WeaponRow['loadoutAmmo'] | null}
 */
function loadoutAmmo(rows, mods) {
  const extra = /** @type {WeaponRow['loadoutAmmo'] | null} */ (mods.ammo ?? (mods.forceAP ? 'AP' : null));
  return extra && !rows.every((row) => firesAmmo(row, extra)) ? extra : null;
}

// The weapon row as fired with the loadout's ammo extra, so the ammo, Shock,
// Vulnerability and default-weapon rules read it like any other row. Its
// name stays the chart's: `loadoutAmmo` says which extra it fires, and
// army/names.js weaponName puts it in the name ("AP Combi Rifle").
// "AP" (forceAP) is fired through ammoTypes. "T2" and "Shock" replace N ammo
// (Combi Rifle (T2), Mk12 (T2)). "Viral" makes the chart's Viral Combi
// Rifle: N ammo, BTS save, Bioweapon (DA+SHOCK). A mode that fires the ammo
// already is only tagged.
/**
 * @param {WeaponRow} row
 * @param {WeaponRow['loadoutAmmo'] | null} ammo loadoutAmmo's
 * @returns {WeaponRow}
 */
function withAmmoExtra(row, ammo) {
  if (!ammo) return row;
  const tagged = {...row, loadoutAmmo: ammo};
  if (ammo === 'AP' || firesAmmo(row, ammo)) return tagged;
  if (ammo === 'Viral') {
    const props = (row.props ?? []).filter((p) => !p.startsWith('Bioweapon ('));
    return {...tagged, save: {attr: 'BTS'}, props: [VIRAL_PROP, ...props]};
  }
  return {...tagged, ammo: [...ammoTypes(row), ammo]};
}

// The PS the target saves against: the loadout's "PS=6" or the chart's, with
// any Saving Roll MOD (BS Attack (SR-1)).
// PARA has no PS: 0, its save is the target's PH roll (rules/matchup.js).
/**
 * @param {WeaponRow} row
 * @param {Pick<WeaponMods, 'ps' | 'psMod'> | null | undefined} mods
 */
export const weaponPS = (row, mods) => (mods?.ps ?? row.dmg ?? 0) + (mods?.psMod ?? 0);

// Weapon menu order: single-mode first, then "Hit Mode", then other modes.
/** @param {WeaponRow} row */
const modeRank = (row) => (!row.mode ? 0 : /^hit/i.test(row.mode) ? 1 : 2);

// A CC weapon's bracketed negative MOD ("PARA CC Weapon (-6)",
// "Monofilament CC Weapon (-3)") is not the user's: like every negative MOD
// on a profile it goes on the opponent's Face to Face Roll (wiki, Modifiers).
/**
 * @param {WeaponMods} mods
 * @returns {WeaponMods}
 */
function ccMods(mods) {
  return mods.sv < 0 ? {...mods, sv: 0, opponent: mods.sv} : {...mods, opponent: 0};
}

// The loadout's weapons that pass `keep`, one entry per firing mode.
/**
 * @param {import('../types.js').OptionRow | null | undefined} option
 * @param {Record<string, WeaponRow[]> | null | undefined} weapons the army's weapon rows by id
 * @param {(row: WeaponRow) => boolean} keep
 * @param {boolean} cc
 * @returns {WeaponEntry[]}
 */
function loadoutWeapons(option, weapons, keep, cc) {
  /** @type {WeaponEntry[]} */
  const out = [];
  for (const w of option?.weapons ?? []) {
    const parsed = parseWeaponMods(w.extra);
    const mods = cc ? ccMods(parsed) : parsed;
    const rows = [...(weapons?.[w.id] ?? [])].sort((a, b) => modeRank(a) - modeRank(b));
    const ammo = loadoutAmmo(rows, mods);
    for (const base of rows) {
      if (!keep(base)) continue;
      const row = withAmmoExtra(base, ammo);
      const key = `${w.id}:${row.mode ?? ''}`;
      if (out.some((x) => x.key === key)) continue;
      /** @type {WeaponEntry['kind']} */
      const kind = cc ? 'cc' : isTemplate(row) ? 'template' : isSmoke(row) ? 'smoke' : 'bs';
      out.push({key, kind, id: w.id, mode: row.mode, row, mods,
        ...(inZoneOfControl(row) && {zoc: true}), ...(kind === 'bs' && hasSuppressiveFire(row) && {suppressive: true})});
    }
  }
  return out;
}

/**
 * BS-attack capable weapons of a loadout, one entry per firing mode.
 * @param {import('../types.js').OptionRow | null | undefined} option
 * @param {Record<string, WeaponRow[]> | null | undefined} weapons
 * @returns {WeaponEntry[]}
 */
export const bsWeapons = (option, weapons) => loadoutWeapons(option, weapons, isBsAttackWeapon, false);

// A loadout weapon in its first mode, whether the calculator rolls it or
// not: to name one it can't roll (a Team-Ops upgrade's mine) the way every
// weapon is named (army/names.js weaponName), its ammo extra included.
/**
 * @param {import('../types.js').TraitRef} ref the loadout's weapon
 * @param {Record<string, WeaponRow[]> | null | undefined} weapons
 * @returns {WeaponEntry | null}
 */
export const firstMode = (ref, weapons) =>
  loadoutWeapons(/** @type {import('../types.js').OptionRow} */ ({weapons: [ref]}), weapons, () => true, false)[0] ?? null;

/**
 * CC weapons of a loadout (CC Mode of a weapon with several), kind 'cc'.
 * @param {import('../types.js').OptionRow | null | undefined} option
 * @param {Record<string, WeaponRow[]> | null | undefined} weapons
 * @returns {WeaponEntry[]}
 */
export const ccWeapons = (option, weapons) => loadoutWeapons(option, weapons, isCcWeapon, true);

// A weapon row the calculator rolls: one bsWeapons or ccWeapons above keeps,
// so a loadout with it has a weapon button for it.
/** @param {WeaponRow} row */
export const isRolledWeapon = (row) => isBsAttackWeapon(row) || isCcWeapon(row);
