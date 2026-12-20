// Weapons with several fire modes (MULTI weapons, Missile Launcher, Feuerbach...):
// which mode comes first for each role, and what each mode's button says.
//
// Alex's rules (2026-10-08), written out per weapon below:
//   - burst matters more than ammo; active only weighs the higher-burst modes,
//     reactive (an ARO is one die anyway) goes by ammo after burst;
//   - an Impact Template ("Blast") mode comes before Hit;
//   - DA wins over AP, AP over Shock;
//   - Boarding Pistol always defaults to its Direct Template.
// A weapon not listed falls back to the default-weapon keys (defaultWeapon.js).
import {ammoMsg, isImpactTemplate} from '../army/weapons.js';
import {list, msg, term} from '../i18n/message.js';

// 'Anti-materiel Mode', 'Anti-Material Mode', 'Antimaterial Mode' -> 'am';
// otherwise the mode's first word: 'ap', 'shock', 'blast', 'hit', 'burst'...
/** @typedef {import('../types.js').WeaponEntry} WeaponEntry */
/** @typedef {'active' | 'reactive'} Role */

/** @param {string | null | undefined} mode */
export const modeKey = (mode) => (/^anti-?mat/i.test(mode ?? '') ? 'am' : (mode ?? '').split(' ')[0].toLowerCase());

// Low-burst anti-materiel mode: reactive's first choice, active's last.
const MULTI = {active: ['ap', 'shock', 'am'], reactive: ['am', 'ap', 'shock']};
const BLAST_FIRST = {active: ['blast', 'hit'], reactive: ['blast', 'hit']};

// Army weapon id -> mode order per role, best first.
/** @type {Record<string, Record<Role, string[]>>} */
export const MODE_ORDER = {
  4: MULTI,                                        // MULTI Heavy Machine Gun (AM is EXP B1, AP / Shock B4)
  15: MULTI,                                       // Hyper-Rapid Magnetic Cannon
  30: {active: ['burst', 'explosive'], reactive: ['explosive', 'burst']}, // Feuerbach: AP+DA B2 / EXP B1
  36: {active: ['am', 'ap', 'shock'], reactive: ['am', 'ap', 'shock']},   // MULTI Sniper Rifle: all B2, DA first
  40: BLAST_FIRST,                                 // Plasma Rifle
  41: MULTI,                                       // MULTI Rifle
  58: BLAST_FIRST,                                 // Missile Launcher
  75: BLAST_FIRST,                                 // Uragan MRL
  82: BLAST_FIRST,                                 // Flammenspeer (Blast N before Hit AP: the template wins)
  88: BLAST_FIRST,                                 // Light Rocket Launcher
  89: BLAST_FIRST,                                 // Heavy Rocket Launcher
  111: BLAST_FIRST,                                // Plasma Carbine
  113: BLAST_FIRST,                                // Plasma Sniper Rifle
  169: MULTI,                                      // MULTI Marksman Rifle
  189: MULTI,                                      // MULTI Pistol
  210: MULTI,                                      // MULTI Red Fury
  212: BLAST_FIRST,                                // Boarding Pistol: Direct Template first, always
  217: MULTI,                                      // Spitfire MULTI
};

// One weapon's modes (bsWeapons entries sharing an id), best first for role;
// `fallback` sorts a weapon that isn't in the table.
/**
 * @param {WeaponEntry[]} modes
 * @param {Role} role
 * @param {(modes: WeaponEntry[], role: Role) => WeaponEntry[]} [fallback]
 */
export function orderModes(modes, role, fallback) {
  const order = MODE_ORDER[modes[0]?.id]?.[role];
  if (!order) return fallback ? fallback(modes, role) : modes;
  /** @param {WeaponEntry} w */
  const rank = (w) => {
    const i = order.indexOf(modeKey(w.mode));
    return i === -1 ? order.length : i;
  };
  return [...modes].sort((a, b) => rank(a) - rank(b));
}

// The mode's ammo as the chart writes it: 'AP+DA'. Told apart in English:
// two modes whose ammo reads the same read the same in any language.
/** @param {WeaponEntry} w */
const ammoKey = (w) => (w.row.ammo ?? ['N']).map((a) => a.toUpperCase()).join('+');
/** @param {WeaponEntry} w */
const ammoLabel = (w) => list((w.row.ammo ?? ['N']).map(ammoMsg), '+');

// "Hit Mode" -> "Hit", "Modo Impacto" -> "Impacto": the mode in the player's
// language, without the word for mode.
const MODE_WORD = / Mode$|^Modo /i;
// A CC Mode is "CC" in every language (Alex, 2026-12-20), as its kind says,
// whatever the Army calls it: Spanish D-Charges' "Arma CC" reads "CC", like
// "Modo CC" on the Kobra Pistol.
/**
 * @param {WeaponEntry} w
 * @returns {import('../types.js').Message}
 */
const modeMsg = (w) => (w.kind === 'cc' ? msg('abbr.CC') : {...term('modes', w.mode ?? '', w.id), strip: MODE_WORD});

// What each mode's button says: its ammo (DA, EXP, AP, Shock, AP+DA), so a
// MULTI weapon reads [MULTI Rifle | AP | Shock | DA]. Where a mode is a
// template the ammo doesn't tell them apart, so Hit / Blast stays; so does
// the mode name if two modes would read the same, or one is a CC Mode.
// Each label is a message descriptor (i18n/message.js).
/**
 * @param {WeaponEntry[]} modes
 * @returns {Map<string, import('../types.js').Message>}
 */
export function modeLabels(modes) {
  // A CC Mode next to a BS one (Vorpal, Kobra Pistol): "BS" / "CC" says
  // more than the ammo.
  const template = modes.some((w) => w.kind === 'template' || isImpactTemplate(w.row) || w.kind === 'cc');
  const keys = modes.map(ammoKey);
  const clash = new Set(keys).size < keys.length;
  return new Map(modes.map((w) => [w.key, template || clash ? modeMsg(w) : ammoLabel(w)]));
}

// The loadout's BS and CC lists, each mode of a weapon with several carrying
// its button's label (`modeLabel`, modeLabels above): the one word for a
// mode, which its button and every name with the mode (army/names.js
// weaponName) say. Labelled over both lists, as a CC Mode joins its
// weapon's BS Mode (Kobra Pistol: "BS" / "CC"), and before the trooper's
// skills (rules/trooper.js loadoutModes): a skill's ammo is not part of the
// word (Alex, 2026-12-20).
/**
 * @template {WeaponEntry[][]} L
 * @param {L} lists
 * @returns {L}
 */
export function withModeLabels(lists) {
  /** @type {Map<WeaponEntry['id'], WeaponEntry[]>} */
  const byId = new Map();
  for (const w of lists.flat()) if (w.mode) byId.set(w.id, [...(byId.get(w.id) ?? []), w]);
  const labels = new Map([...byId.values()].flatMap((modes) => [...modeLabels(modes)]));
  return /** @type {L} */ (lists.map((l) => l.map((w) => {
    const modeLabel = labels.get(w.key);
    return modeLabel ? {...w, modeLabel} : w;
  })));
}
