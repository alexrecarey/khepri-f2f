// How a weapon is named on each screen that names it: the saved roll, the
// share card, the ledger's weapon, its Burst line and the notes, in English
// and Spanish. One formatter names it everywhere (army/names.js weaponName):
// the loadout's ammo in the language's order ("AP Combi Rifle", "Fusil Combi
// AP"), the fire mode wherever the screen names a weapon in short.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {splitNames, withNames} from '../army/localize.js';
import {modeName, weaponName} from '../army/names.js';
import {army} from '../army/testArmy.mjs';
import {translator, tEn} from '../i18n/index.js';
import esMessages from '../i18n/es.js';
import {matchupView} from './matchupView.js';
import {matchupRollSummary, matchupShareCard} from './rolls.js';
import {EMPTY_SIDE} from './schema.js';

const es = withNames(splitNames(army).core, JSON.parse(readFileSync(new URL('../army/names.es.json', import.meta.url), 'utf8')), 'es');
const tEs = translator(esMessages, 'es', es.terms);

// Loadouts with an ammo extra or a weapon with fire modes.
const acmon = {...EMPTY_SIDE, unitId: 744, factionId: 702, groupId: 1, optionId: 1};       // Combi Rifle (AP)
const treitak = {...EMPTY_SIDE, unitId: 1933, factionId: 602, groupId: 1, optionId: 4};    // Combi Rifle (T2)
const corax = {...EMPTY_SIDE, unitId: 1934, factionId: 603, groupId: 1, optionId: 4};      // Combi Rifle (Viral), Flash Pulse
const bayara = {...EMPTY_SIDE, unitId: 1866, factionId: 202, groupId: 1, optionId: 1};     // Kobra Pistol: BS Mode, CC Mode
const e112 = {...EMPTY_SIDE, unitId: 255, factionId: 301, groupId: 1, optionId: 1};        // Boarding Pistol: Blast, Hit
const boyg = {...EMPTY_SIDE, unitId: 1507, factionId: 106, groupId: 1, optionId: 1};       // Missile Launcher: Blast, Hit
const gator = {...EMPTY_SIDE, unitId: 1580, factionId: 501, groupId: 1, optionId: 1};      // MULTI HMG: AP, Shock, Anti-materiel

const headline = /** @type {import('../types.js').Headline} */ ({kind: 'win', kinds: {active: 'win', reactive: 'win'}, fallback: false,
  text: {active: '1', reactive: '2'}, label: {active: 'a', reactive: 'r'}});

// The active side's weapon as each screen names it: [saved roll, share card,
// ledger weapon, ledger Burst line].
/**
 * @param {typeof acmon} side
 * @param {string} weaponKey
 * @param {'en' | 'es'} lang
 */
function names(side, weaponKey, lang) {
  const [data, t] = lang === 'en' ? [army, tEn] : [es, tEs];
  const v = matchupView(data, {A: {...side, weaponKey}, B: e112, rangeCm: 40}, t);
  assert.ok(v.complete && v.ledger);
  return [matchupRollSummary(v, null, t).aw, matchupShareCard(v, headline, t).a.w, v.ledger.weapons.A, v.ledger.ledger.A?.burst?.lines[0].label];
}

test('a loadout\'s ammo extra is in the weapon\'s name on every screen', () => {
  assert.deepEqual(names(acmon, '33:', 'en'), Array(4).fill('AP Combi Rifle'));
  // The Spanish Army writes the ammo after the name.
  assert.deepEqual(names(acmon, '33:', 'es'), Array(4).fill('Fusil Combi AP'));
  assert.deepEqual(names(treitak, '33:', 'en'), Array(4).fill('T2 Combi Rifle'));
  assert.deepEqual(names(treitak, '33:', 'es'), Array(4).fill('Fusil Combi T2'));
  assert.deepEqual(names(corax, '33:', 'en'), Array(4).fill('Viral Combi Rifle'));
  assert.deepEqual(names(corax, '33:', 'es'), Array(4).fill('Fusil Combi Viral'));
  // No extra: the chart's name.
  assert.deepEqual(names(corax, '72:', 'en'), Array(4).fill('Flash Pulse'));
  assert.deepEqual(names(corax, '72:', 'es'), Array(4).fill('Pulso Flash'));
});

test('a weapon with fire modes: the saved roll, the card and the ledger name the mode (Alex, 2026-12-18)', () => {
  // The Burst line is the rules' (the full name); the rest name it in short, as its button does.
  assert.deepEqual(names(boyg, '58:Hit Mode', 'en'), ['Missile L. (Hit)', 'Missile L. (Hit)', 'Missile L. (Hit)', 'Missile Launcher']);
  assert.deepEqual(names(boyg, '58:Blast Mode', 'en'), ['Missile L. (Blast)', 'Missile L. (Blast)', 'Missile L. (Blast)', 'Missile Launcher']);
  assert.deepEqual(names(boyg, '58:Blast Mode', 'es'), ['Lanzamisiles (Expansivo)', 'Lanzamisiles (Expansivo)', 'Lanzamisiles (Expansivo)', 'Lanzamisiles']);
  assert.deepEqual(names(e112, '212:Hit Mode', 'en'), ['Boarding Pistol (Hit)', 'Boarding Pistol (Hit)', 'Boarding Pistol (Hit)', 'Boarding Pistol']);
  assert.deepEqual(names(e112, '212:Blast Mode', 'es'), ['Pistola de Abordaje (Expansivo)', 'Pistola de Abordaje (Expansivo)', 'Pistola de Abordaje (Expansivo)', 'Pistola de Abordaje']);
  assert.deepEqual(names(bayara, '221:BS Mode', 'en'), ['Kobra Pistol (BS)', 'Kobra Pistol (BS)', 'Kobra Pistol (BS)', 'Kobra Pistol']);
  assert.deepEqual(names(bayara, '221:CC Mode', 'en'), ['Kobra Pistol (CC)', 'Kobra Pistol (CC)', 'Kobra Pistol (CC)', 'Kobra Pistol']);
  assert.deepEqual(names(bayara, '221:CC Mode', 'es'), ['Pistola Kobra (CC)', 'Pistola Kobra (CC)', 'Pistola Kobra (CC)', 'Pistola Kobra']);
});

test('a CC Mode is "CC" in every language, D-Charges\' "Arma CC" too (Alex, 2026-12-20)', () => {
  // The Spanish Army calls D-Charges' CC Mode "Arma CC" (Kobra Pistol: "Modo CC").
  assert.deepEqual(names(acmon, '17:CC Mode', 'es').slice(0, 3), Array(3).fill('Cargas-D (CC)'));
  assert.deepEqual(names(acmon, '17:CC Mode', 'en').slice(0, 3), Array(3).fill('D-Charges (CC)'));
  // Its button (one mode is offered: a button of its own, ui/WeaponButtons.jsx) says the same.
  for (const [data, t, button] of /** @type {const} */ ([[army, tEn, 'D-Charges (CC)'], [es, tEs, 'Cargas-D (CC)']])) {
    const g = matchupView(data, {A: acmon, B: e112, rangeCm: 40}, t).A.groups.find((x) => x.id === 17);
    assert.ok(g && !g.modes, t.lang);
    assert.equal(weaponName(g.w, t, {short: true, mode: true}), button);
  }
});

test('the mode is named as its button says it: a MULTI HMG\'s anti-materiel mode is "EXP" (Alex, 2026-12-18)', () => {
  // The Army calls it "Anti-materiel Mode" ("Modo Antimaterial"); its button says its ammo.
  assert.deepEqual(names(gator, '4:Anti-materiel Mode', 'en'), ['MULTI HMG (EXP)', 'MULTI HMG (EXP)', 'MULTI HMG (EXP)', 'MULTI Heavy Machine Gun']);
  assert.deepEqual(names(gator, '4:Anti-materiel Mode', 'es').slice(0, 3), Array(3).fill('Ametralladora MULTI (EXP)'));
  assert.deepEqual(names(gator, '4:AP Mode', 'en').slice(0, 3), Array(3).fill('MULTI HMG (AP)'));
  // Each mode button says the word every name gives the mode.
  for (const [data, t] of /** @type {const} */ ([[army, tEn], [es, tEs]])) {
    const g = matchupView(data, {A: gator, B: e112, rangeCm: 40}, t).A.groups.find((x) => x.id === 4);
    for (const w of g?.modes ?? []) assert.ok(weaponName(w, t, {short: true, mode: true}).endsWith(`(${modeName(w, t)})`), w.key);
  }
});

test('a weapon\'s fire modes are one group of buttons', () => {
  const groups = (side) => matchupView(army, {A: side, B: e112, rangeCm: 40}).A.groups.filter((g) => g.modes).map((g) => g.modes?.map((w) => w.key));
  assert.deepEqual(groups(bayara), [['221:BS Mode', '221:CC Mode']]);
  assert.deepEqual(groups(boyg), [['58:Blast Mode', '58:Hit Mode']]);
});

test('a note names the weapon as the chart does', () => {
  // Flash Pulse against 112: a failed save leaves it Stunned.
  const notes = (lang) => {
    const [data, t] = lang === 'en' ? [army, tEn] : [es, tEs];
    return matchupView(data, {A: {...corax, weaponKey: '72:'}, B: e112, rangeCm: 40}, t).ledger?.notes.filter((n) => /Flash/.test(n));
  };
  assert.deepEqual(notes('en'), ['Active: Flash Pulse; a failed save leaves the target Stunned, not wounded']);
  assert.deepEqual(notes('es'), ['Activo: Pulso Flash; una salvación fallada deja al objetivo Aturdido, no herido']);
});
