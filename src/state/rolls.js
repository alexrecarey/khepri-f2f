// Saved rolls (lists.saved): the setup to load back, plus a summary for the
// Saved rolls list, so the list shows without running the engine again.
//   {id, mode, savedAt, setup, summary: {a, r, ad, rd, setup, ap, rp, ...}, army?}
//   a / r     who rolls: "Squalos · HMG" (Matchup) or "Active" (Classic)
//   ad / rd   dice lines: "B4 SV15 PS7"
//   setup     the situation: '24-32" · Cover · Fireteam 5'
//   ap / rp   chance each side wins (or, not face to face, causes a wound)
// Matchup only, since the crest rows (rolls saved before have none of these;
// rollRow() makes do with a / r):
//   au / aw, ru / rw   unit and weapon, apart: "Squalos Mk-II", "HMG"
//   ca / cr            unit crest slugs (src/army/crests.js)
//   fa / fr            vanilla faction ids, whose crest stands in
// army: the army data version a Matchup roll was saved on, {id, date, time}
// (armyVersion.js rollArmy; rolls saved before have none). Loading the
// roll keeps the version on screen (the army-versions plan's V5 a), so its
// numbers can differ from those it was saved with; its row then names the
// version it was saved on.
import {ccAllies, usesBerserk} from '../rules/closeCombat.js';
import {supportwareInUse} from '../rules/supportware.js';
import {usesSuppressiveFire} from '../rules/suppressiveFireMode.js';
import {hackedResetMod, immADodgeMod} from '../rules/modifiers.js';
import {RANGE_BANDS, bandLabel} from '../rules/ranges.js';
import {shortIsc, weaponName} from '../army/names.js';
import {DEFAULT_PARAMS, ParamsSchema} from '../engine/params.js';
import {parseOr} from '../lib/parse.js';
import {other} from '../lib/side.js';
import {MODES} from './modes.js';
import {rollArmy} from './armyVersion.js';
import {winShown} from '../results/headline.js';
import {CLASSIC_AMMO_LABEL, classicSide, toClassic} from './classicView.js';
import {ZONES, zoneName} from '../rules/visibility.js';
import {MatchupSchema, emptyMatchup} from './schema.js';
import {tEn} from '../i18n/index.js';
import {render} from '../i18n/message.js';

/** @typedef {import('../types.js').Translator} Translator */
/** @typedef {import('../types.js').SideView} SideView */
/** @typedef {import('../types.js').MatchupView} MatchupView */
/** @typedef {import('../types.js').Side} Side */
/** A side view with a trooper in it: what a saved roll or share card is made from.
 * @typedef {SideView & {resolved: import('../types.js').ResolvedSide}} FilledSide */

/** @param {number} p */
const pct0 = (p) => `${Math.round(100 * p)}%`;
/** @param {import('../types.js').UnitRow} unit */
const shortUnit = (unit) => shortIsc(unit.isc);

// A saved setup with today's fields, read through its mode's schema: a roll
// saved before a field existed gets its default, a field that can't be read
// too, so it loads complete and matches the same setup saved now.
/**
 * @param {string} mode
 * @param {unknown} setup
 * @returns {import('../types.js').Matchup | import('../types.js').Params}
 */
export function normalizeSetup(mode, setup) {
  return mode === MODES.matchup ? parseOr(MatchupSchema, setup, emptyMatchup()) : parseOr(ParamsSchema, setup, DEFAULT_PARAMS);
}

// JSON with object keys sorted, so key order never makes two setups differ.
/**
 * @param {unknown} x
 * @returns {unknown}
 */
const canonical = (x) => (Array.isArray(x) ? x.map(canonical)
  : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canonical(/** @type {Record<string, unknown>} */ (x)[k])])) : x);

// The roll's identity: two rolls with the same setup are the same roll.
// So is a setup saved on another army data version: Save shows a roll
// loaded on another version as saved, a tap removes it, and the next saves
// it with the version on screen (rollToSave; Alex, 2026-12-27).
// Whose smoke weapon split the range (matchup.splitBy) is no part of the roll. A
// Classic roll is keyed as Classic shows it (classicView.js toClassic): one
// saved with Smoke is the same roll as its Dodge once loaded, while the
// stored roll itself stays as it was saved.
/**
 * @param {string} mode
 * @param {import('../types.js').SavedRoll['setup']} setup
 */
export const setupKey = (mode, setup) => {
  const s = normalizeSetup(mode, setup);
  const roll = 'splitBy' in s ? {...s, splitBy: null} : toClassic(s);
  return JSON.stringify(canonical([mode, roll]));
};

/** @param {import('../types.js').AppState} state */
export function currentSetup(state) {
  return state.mode === MODES.matchup ? state.matchup : state.classic;
}

// params: the engine params, for a Dodge against a Direct Template
// (results/headline.js winShown, the figure the headline shows).
/**
 * @param {import('../types.js').Summary | null | undefined} s
 * @param {Partial<import('../types.js').Params> | null | undefined} params
 */
function chances(s, params) {
  if (!s) return {ap: '', rp: ''};
  // An unopposed summary carries each attack on its own.
  if (s.unopposed) return {ap: pct0(/** @type {NonNullable<typeof s.attacks>} */ (s.attacks).active.wounded), rp: pct0(/** @type {NonNullable<typeof s.attacks>} */ (s.attacks).reactive.wounded)};
  return {ap: pct0(winShown(s, 'active', params)), rp: pct0(winShown(s, 'reactive', params))};
}

// The side's weapon as its button names it, the mode by its button's word:
// "Missile L. (Blast)", "Kobra Pistol (CC)", "MULTI HMG (EXP)" (Alex, 2026-12-18).
/**
 * @param {import('../types.js').Choice | null | undefined} w
 * @param {Translator} t
 */
const weaponShort = (w, t) => (w ? weaponName(w, t, {short: true, mode: true}) : '');

// What a side's situation says, for the saved-rolls line and the share card.
// A sapper's cover is its Foxhole, so it never says Cover as well. A hacked
// side's cover does nothing; its Firewall chip says what it has instead.
/** @param {FilledSide} x */
const inFoxhole = (x) => Boolean(x.resolved.sapper) && !x.hacked;
/** @param {FilledSide} x */
const inCover = (x) => x.sel.inCover && !x.resolved.sapper && !x.hacked;
/**
 * @param {FilledSide} x
 * @param {Translator} t
 */
const firewall = (x, t) => (x.hacked && x.resolved.firewall ? t('roll.firewall', {mod: x.resolved.firewall}) : null);
// The situation chips on the side's own roll, while its pick uses them.
/**
 * @param {FilledSide} x
 * @param {Translator} t
 */
const ownChips = (x, t) => [
  x.targetedChip && x.resolved.targeted && t('chip.targeted'),
  hackedResetMod(x.resolved) && `${t('chip.hacked')} (${hackedResetMod(x.resolved)})`,
  immADodgeMod(x.resolved) && t('chip.immA'),
  x.dodgeToggles.some((d) => d.key === 'bangbomb' && d.on) && t('chip.bangbomb'),
  x.noLofChip && x.resolved.noLof && t('chip.noLof'),
  usesSuppressiveFire(x.resolved) && t('chip.suppressiveFire'),
];
// Only while the team does something for the pick (rules/noLof.js
// fireteamNamed); the chip can show without it (on a No ARO).
/**
 * @param {FilledSide} x
 * @param {Translator} t
 */
const fireteam = (x, t) => (x.fireteamNamed ? t('ledger.fireteam', {size: x.resolved.ftSize}) : null);
/**
 * @param {FilledSide} x
 * @param {Side} role
 */
const surprise = (x, role) => role === 'A' && x.sel.surpriseAttack;
/**
 * @param {FilledSide} x
 * @param {Side} role
 */
const berserk = (x, role) => usesBerserk(x.resolved, role === 'A');
// The Supportware it rolls with, while its chip shows.
/**
 * @param {FilledSide} x
 * @param {Side} role
 * @param {Translator} t
 */
const supportwareName = (x, role, t) => {
  const id = supportwareInUse(x.resolved, role);
  return id ? t(`supportware.${id}`) : null;
};
// Allies in contact, as the CC Attack counts them (closeCombat.js ccAllies).
/**
 * @param {FilledSide} x
 * @param {FilledSide} y
 * @param {Translator} t
 */
const allies = (x, y, t) => {
  const n = x.cc ? ccAllies(x.resolved, y.resolved) : 0;
  return n ? t('roll.allies', {count: n}) : null;
};
// Team-Ops picks by their chart labels: "Team-Ops: BS+1", "TacBall: Jammer".
/** @param {FilledSide} x */
const teamOps = (x) => {
  const ops = x.teamOps;
  if (!ops) return [];
  /**
   * @param {string[]} list
   * @param {number | null} i
   */
  const at = (list, i) => (i != null ? list[i] : null);
  return [at(ops.chart, x.sel.upgrade) && `Team-Ops: ${at(ops.chart, x.sel.upgrade)}`, at(ops.ball, x.sel.ball) && `TacBall: ${at(ops.ball, x.sel.ball)}`];
};
/**
 * @param {number} cm
 * @param {Translator} t
 */
const bandAt = (cm, t) => {
  const i = RANGE_BANDS.findIndex((b) => b.to === cm);
  return i < 0 ? null : bandLabel(i, t);
};
// '24-32"', or each side's when the range is split: '24-32" / 32-40"';
// 'Close combat' when both are in CC (no range plays a part).
/**
 * @param {MatchupView} view
 * @param {Translator} t
 */
const rangeText = (view, t) => {
  if (view.rangeUnused) return t('roll.closeCombat');
  return view.rangeCmB == null ? bandAt(view.rangeCm, t) : `${bandAt(view.rangeCm, t)} / ${bandAt(view.rangeCmB, t)}`;
};
// Smoke / White Noise between them, by name.
/**
 * @param {MatchupView} view
 * @param {Translator} t
 */
const zoneNames = (view, t) => ZONES.filter((z) => view.zones?.[z]).map((z) => render(t, zoneName(z)));

// The situation chips a side's roll uses, by kind: the saved-rolls line and
// the share card each word them in their own order. `y`: the other side.
/**
 * @param {FilledSide} x
 * @param {FilledSide} y
 * @param {Side} role
 * @param {Translator} t
 */
const situationOf = (x, y, role, t) => ({
  foxhole: inFoxhole(x) ? t('skill.foxhole') : null,
  cover: inCover(x) ? t('roll.cover') : null,
  firewall: firewall(x, t),
  chips: ownChips(x, t),
  fireteam: fireteam(x, t),
  teamOps: teamOps(x),
  allies: allies(x, y, t),
  surprise: surprise(x, role) ? t('roll.surpriseAttack') : null,
  berserk: berserk(x, role) ? t('skill.berserk') : null,
  supportware: supportwareName(x, role, t),
});

// view: matchupView(); s: results/summary.js summarize(). The summary is saved as
// text, in the language it was saved in. Cover or a Foxhole is said once
// for both sides.
/**
 * @param {MatchupView} view a complete one: both sides resolved
 * @param {import('../types.js').Summary | null} s
 * @param {Translator} [t]
 * @returns {import('../types.js').RollSummary}
 */
export function matchupRollSummary(view, s, t = tEn) {
  const {A, B} = /** @type {{A: FilledSide, B: FilledSide}} */ (view);
  const a = situationOf(A, B, 'A', t);
  const b = situationOf(B, A, 'B', t);
  const bits = [
    rangeText(view, t), ...zoneNames(view, t), a.foxhole ?? b.foxhole, a.cover ?? b.cover,
    a.firewall, b.firewall, ...a.chips, ...b.chips, a.fireteam, ...a.teamOps, b.fireteam, ...b.teamOps,
    a.allies, b.allies, a.surprise, a.berserk, a.supportware, b.supportware,
  ];
  const [au, aw, ru, rw] = [shortUnit(A.resolved.unit), weaponShort(A.resolved.weapon, t), shortUnit(B.resolved.unit), weaponShort(B.resolved.weapon, t)];
  return {
    a: `${au} · ${aw}`,
    r: `${ru} · ${rw}`,
    au, aw, ru, rw,
    ca: A.crest, cr: B.crest,
    fa: A.vanilla, fr: B.vanilla,
    ad: view.ledger?.ledger.A?.dice ?? '',
    rd: view.ledger?.ledger.B?.dice ?? '',
    setup: bits.filter(Boolean).join(' · '),
    ...chances(s, view.params),
  };
}

// The share card for a complete matchup (src/share/card.js): who rolls, with
// what and how, plus the headline the sender sees. h: results/headline.js headline().
/**
 * @param {MatchupView} view a complete one: both sides resolved
 * @param {import('../types.js').Headline} h
 * @param {Translator} [t]
 * @returns {import('../share/card.js').Card}
 */
export function matchupShareCard(view, h, t = tEn) {
  /**
   * @param {Side} role
   * @param {'active' | 'reactive'} key
   */
  const side = (role, key) => {
    const x = /** @type {FilledSide} */ (view[role]);
    const s = situationOf(x, /** @type {FilledSide} */ (view[other(role)]), role, t);
    const situation = [s.foxhole, s.cover, s.firewall, ...s.chips, s.fireteam, s.allies, s.surprise, s.berserk, s.supportware, ...s.teamOps];
    return {
      n: h.text[key], ...(h.kinds[key] !== h.kind && {k: h.kinds[key]}), l: h.label[key],
      u: shortUnit(x.resolved.unit), w: weaponShort(x.resolved.weapon, t), s: situation.filter(Boolean).join(', '),
      c: x.crest ?? '',
    };
  };
  return {k: h.kind, nf: h.fallback, x: [rangeText(view, t), ...zoneNames(view, t)].filter(Boolean).join(' · '), a: side('A', 'active'), b: side('B', 'reactive')};
}

/**
 * @param {import('../types.js').Params} p
 * @param {Side} side
 * @param {Translator} t
 */
const classicDice = (p, side, t) => {
  const sd = p[`bonusBurst${side}`];
  // No PS for an ammunition with no Saving Roll: the Classic screen hides it (classicSide).
  const ps = classicSide(p, side).causesSaves ? ` ${t('abbr.PS')}${p[`damage${side}`]}` : '';
  return `${t('abbr.B')}${p[`burst${side}`]}${sd ? `+${sd}` : ''} ${t('abbr.SV')}${p[`successValue${side}`]}${ps}`;
};

/**
 * @param {import('../types.js').Params} params
 * @param {import('../types.js').Summary | null} s
 * @param {Translator} [t]
 * @returns {import('../types.js').RollSummary}
 */
export function classicRollSummary(params, s, t = tEn) {
  return {
    a: t('side.active'),
    r: t('side.reactive'),
    ad: classicDice(params, 'A', t),
    rd: classicDice(params, 'B', t),
    setup: [params.ammoA, params.ammoB].map((a) => t(CLASSIC_AMMO_LABEL[a])).join(` ${t('roll.vs')} `),
    ...chances(s, params),
  };
}

// A Matchup roll's crest row: {au, aw, ru, rw, ca, cr, fa, fr, setup}. Rolls
// saved before the crests have only "Squalos · HMG"; split that, no crests.
/**
 * @param {import('../types.js').RollSummary} summary
 * @returns {Required<import('../types.js').RollSummary>}
 */
export function rollRow(summary) {
  if (summary.au != null) return /** @type {Required<import('../types.js').RollSummary>} */ (summary);
  const [au = summary.a, aw = ''] = summary.a.split(' · ');
  const [ru = summary.r, rw = ''] = summary.r.split(' · ');
  return {...summary, au, aw, ru, rw, ca: null, cr: null, fa: null, fr: null};
}

// army: the version a Matchup roll runs on (armyVersion.js rollArmy); a
// Classic roll has none, and no key for it.
/**
 * @param {{mode: string, setup: import('../types.js').SavedRoll['setup'], summary: import('../types.js').RollSummary, army?: import('../types.js').RollArmy, now?: number}} roll
 * @returns {import('../types.js').SavedRoll}
 */
export function makeRoll({mode, setup, summary, army, now = Date.now()}) {
  return {id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, mode, savedAt: now, setup, summary, ...(army && {army})};
}

// The roll the results' Save button saves (ui/useSaveRoll.js): the setup
// on screen with its summary and, for Matchup, the army data version on
// screen (armyVersion.js rollArmy, which takes the build's list).
/**
 * @param {import('../types.js').AppState} state
 * @param {import('../types.js').RollSummary} summary
 * @param {import('./armyVersion.js').Versions} versions
 * @param {number} [now]
 */
export const rollToSave = (state, summary, versions, now) =>
  makeRoll({mode: state.mode, setup: currentSetup(state), summary, army: rollArmy(state, versions), now});
