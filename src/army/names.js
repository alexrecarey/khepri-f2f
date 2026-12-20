// Display names shared by the search index, the picker, the side cards and
// saved rolls; and the one way a weapon is named (weaponName, below), the
// picker's list included (loadoutWeaponName).
import {msg, render} from '../i18n/message.js';
import {words} from '../search/text.js';
import {sharedLoadoutName} from './shortNames.js';
import {ammoMsg, firstMode, isPseudo, pseudoName} from './weapons.js';

/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */
/** @typedef {import('../types.js').Choice} Choice */
/** @typedef {import('../types.js').Translator} Translator */

// "Hexas, Strategic Security Division" -> "Hexas": what players call it.
/** @param {string | null | undefined} isc */
export const shortIsc = (isc) => (isc ?? '').split(',')[0].trim();

// The trooper's name for narrow columns (the ledger's source), in any
// language: the chosen loadout's name, which says who is rolling, even inside
// one unit (Überfallkommando: the Chimera or a Pupnik). Role tags (FTO, Lt)
// are dropped: "Hac Tao", "Fennec", "Caballero Teutón", "Chandra-1".
/**
 * @param {import('../types.js').UnitRow | null | undefined} unit
 * @param {import('../types.js').OptionRow | null | undefined} option
 */
export const unitTag = (unit, option) => sharedLoadoutName([option?.name ?? '']) ?? shortIsc(unit?.isc);

// "INTEL-1 SPEC-OPS" -> "Intel-1 Spec-Ops": the Army's capitalised profile
// names, cased like its unit names.
/** @param {string} name */
export const titleCase = (name) => name.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep, c) => sep + c.toUpperCase());

// The loadout's own name when it says something the unit name doesn't
// ("BIPANDRA", "Hacker"), else null. Army names most loadouts after the unit
// in capitals ("FENNEC" for Fennec Fusiliers, "FUSILIER" for Fusiliers), which
// is just noise next to the unit name.
/**
 * @param {string | null | undefined} loadout
 * @param {string} unitName
 * @returns {string | null}
 */
export function extraLoadoutName(loadout, unitName) {
  if (!loadout) return null;
  const unitWords = words(unitName);
  const same = words(loadout).every((w) => unitWords.some((u) => u.startsWith(w) || w.startsWith(u)));
  return same ? null : loadout;
}

// Short weapon names for buttons, the way players say them ("HMG",
// "Missile L."), so a card's weapons fit on fewer rows. The full name stays
// in the button's title and in the notes. Per language, for the names in
// that language's names file, and for the chart's name alone: the Spanish
// ones are anchored at its start, before weaponName adds any ammo. Spanish
// follows the Army's own short forms ("F. Precisión" in its extras); its
// launchers are one word already ("Lanzamisiles").
/** @type {Record<string, [RegExp, string][]>} */
const SHORT_WEAPON = {
  en: [
    [/Heavy Machine Gun/, 'HMG'],
    [/Submachine Gun/, 'SMG'],
    [/Hyper-Rapid Magnetic Cannon/, 'HMC'],
    [/Portable Autocannon/, 'Autocannon'],
    [/(Missile|Grenade|Rocket) Launcher/, '$1 L.'],
    [/MULTI (Sniper|Marksman) Rifle/, 'MULTI $1'],
  ],
  es: [
    [/^Fusil de (Francotirador|Precisión)/, 'F. $1'],
    [/^Cañ[oó]n Magnético Hiperrápido/, 'CMH'],
    [/^Cañ[oó]n Portátil Automático/, 'Autocañón'],
  ],
};

/**
 * @param {string} name
 * @param {string} lang
 */
const shortWeaponName = (name, lang) => (SHORT_WEAPON[lang] ?? SHORT_WEAPON.en).reduce((n, [re, to]) => n.replace(re, to), name);

// Weapon names, put together in one way across the app (Alex, 2026-12-18).
// A weapon's name has three parts (weaponNameParts):
//   ammo    the loadout's ammo extra (row.loadoutAmmo, army/weapons.js
//           withAmmoExtra): "AP" on Acmon's Combi Rifle. Ammo a skill adds
//           (BS Attack (AP)) is not part of the name (Alex, 2026-12-18),
//           nor of its mode word (Alex, 2026-12-20).
//   weapon  the chart's name, in the army's language
//   mode    the fire mode, on a weapon with several: the word its mode
//           button says (`modeLabel`, rules/weaponModes.js withModeLabels,
//           from the loadout's rows before any skill), "DA", "Blast", "CC";
//           one rule for the button and the name
// weaponName puts them together for every screen: the weapon buttons, the
// range footer, the ledger, saved rolls, the share card and the Worker's
// card. weaponNameMsg is the same name as a message (i18n/message.js), for
// the rules' notes and ledger lines. The language sets the word order
// ('weapon.withAmmo': "AP Combi Rifle", "Fusil Combi AP", as each Army
// writes its own).

/** @typedef {{ammo: string | null, weapon: string, mode: import('../types.js').Message | null}} WeaponNameParts */

/**
 * @param {WeaponEntry} w
 * @returns {WeaponNameParts}
 */
export const weaponNameParts = (w) => ({ammo: w.row.loadoutAmmo ?? null, weapon: w.row.name, mode: w.modeLabel ?? null});

// The one assembly: [ammo + chart name in the language's order] (mode).
// A choice that is not a weapon is named as itself ("Dodge").
/**
 * @param {Choice} w
 * @param {{short: boolean, mode: boolean}} opts
 * @param {string} lang the language a short name is shortened in
 * @returns {import('../types.js').Message}
 */
function nameMsg(w, {short, mode}, lang) {
  if (isPseudo(w)) return pseudoName(w);
  const parts = weaponNameParts(w);
  const weapon = short ? shortWeaponName(parts.weapon, lang) : parts.weapon;
  const name = parts.ammo ? msg('weapon.withAmmo', {ammo: ammoMsg(parts.ammo), name: weapon}) : weapon;
  return mode && parts.mode ? msg('weapon.withMode', {name, mode: parts.mode}) : name;
}

// The weapon's name as every screen shows it: "AP Combi Rifle", short
// "Missile L." for buttons and narrow columns, with its mode "Missile L. (Blast)".
/**
 * @param {Choice} w
 * @param {Translator} t
 * @param {{short?: boolean, mode?: boolean}} [opts]
 * @returns {string}
 */
export const weaponName = (w, t, {short = false, mode = false} = {}) => render(t, nameMsg(w, {short, mode}, t.lang));

// A loadout's weapon before a side fires it, as the picker lists it and the
// side card warns it isn't rolled: its first mode by weaponNameMsg, no mode
// ("AP Combi Rifle", "Fusil Combi AP"). An item the army has no chart for
// (an Armed Turret, a SymbioBomb) goes by the loadout's own name for it.
/**
 * @param {import('../types.js').TraitRef} ref the loadout's weapon
 * @param {Record<string, import('../types.js').WeaponRow[]>} weapons the army's
 * @returns {import('../types.js').Message}
 */
export function loadoutWeaponNameMsg(ref, weapons) {
  const entry = firstMode(ref, weapons);
  return entry ? weaponNameMsg(entry) : ref.name;
}

// The same, rendered: the picker's name for it.
/**
 * @param {import('../types.js').TraitRef} ref
 * @param {Record<string, import('../types.js').WeaponRow[]>} weapons the army's, in t's language
 * @param {Translator} t
 */
export const loadoutWeaponName = (ref, weapons, t) => render(t, loadoutWeaponNameMsg(ref, weapons));

// The mode as its button says it: "DA", "Blast", "Impacto".
/**
 * @param {WeaponEntry} w a mode of a weapon with several, its side resolved
 * @param {Translator} t
 */
export const modeName = (w, t) => render(t, /** @type {import('../types.js').Message} */ (w.modeLabel));

// The full name as a message, for the rules, which never translate (a short
// name depends on the language, so a message is never short).
/**
 * @param {Choice} w
 * @param {{mode?: boolean}} [opts]
 * @returns {import('../types.js').Message}
 */
export const weaponNameMsg = (w, {mode = false} = {}) => nameMsg(w, {short: false, mode}, 'en');
