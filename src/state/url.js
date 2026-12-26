// The shareable slices of the state document <-> the URL query string. The
// address bar always shows the current setup, so copying it is a share link.
//   Matchup:  ?mode=matchup&unitA=..&weaponA=..&range=..&headline=wpo&army=<id>  (matchup/matchupParams.js;
//             headline: the card's big number, for the link's preview (headlines.js),
//             once a trooper is picked; army: the army data version on screen, when
//             it isn't the Latest (state/armyVersion.js), its snapshot's id)
//   Classic:  ?mode=basic&burstA=4&successValueA=14&damageA=12&armB=3..  (engine/params.js; defaults left out)
// Classic links carry each number on its own (damageA, armB, btsB), whichever
// way the reader's Classic screen shows them. Links from when it only showed
// the save as one number (psA = A's weapon PS + B's ARM, psBtsA = PS + B's
// BTS) still load.
import {DEFAULT_PARAMS, PARAM_KEYS, parseParams} from '../engine/params.js';
import {decodeMatchup, encodeMatchup} from '../matchup/matchupParams.js';
import {parseOr} from '../lib/parse.js';
import {linkArmyId} from './armyVersion.js';
import {HEADLINE_PARAM, headlineChoice} from './headlines.js';
import {SIDES} from '../lib/side.js';
import {MODES} from './modes.js';
import {classicSave, toClassic} from './classicView.js';
import {ArmyIdSchema, DEFAULT_RANGE_CM, EMPTY_SIDE} from './schema.js';

/** @typedef {import('../types.js').Side} Side */
/** @typedef {import('../types.js').AppState} AppState */

// The address's key for the army data version. Its value is a snapshot's
// id (its folder under raw/ in R2): once in a link, a public name, so a
// snapshot's folder is never renamed.
export const ARMY_PARAM = 'army';

/** @param {Side} s */
const psKey = (s) => `ps${s}`;
/** @param {Side} s */
const psBtsKey = (s) => `psBts${s}`;

// The ps keys of a link applied over its params (setClassicSave's rules).
/**
 * @param {import('../types.js').Params} classic
 * @param {URLSearchParams} params
 */
function applySaves(classic, params) {
  let c = classic;
  for (const [key, which] of /** @type {[(s: Side) => string, 'arm' | 'bts'][]} */ ([[psKey, 'arm'], [psBtsKey, 'bts']])) {
    for (const s of SIDES) {
      const raw = params.get(key(s));
      const n = raw === null || raw.trim() === '' ? NaN : Number(raw);
      if (Number.isFinite(n)) c = classicSave(c, s, which, Math.round(n));
    }
  }
  return c;
}

// What a URL says about the document: {mode?, matchup?, classic?,
// linkArmy?}; only the keys the URL actually sets.
/** @typedef {{mode?: string, matchup?: import('../types.js').Matchup, classic?: import('../types.js').Params, linkArmy?: string | null}} UrlState */
/**
 * @param {string} search
 * @returns {UrlState}
 */
export function stateFromUrl(search) {
  const params = new URLSearchParams(search);
  /** @type {UrlState} */
  const out = {};
  const mode = params.get('mode');
  if (Object.values(MODES).includes(/** @type {string} */ (mode))) out.mode = /** @type {string} */ (mode);

  const m = decodeMatchup(params);
  if (m) {
    out.matchup = {
      A: {...EMPTY_SIDE, ...m.A, ftSize: m.ftSize.A},
      B: {...EMPTY_SIDE, ...m.B, ftSize: m.ftSize.B},
      rangeCm: m.rangeCm ?? DEFAULT_RANGE_CM,
      rangeCmB: m.rangeCmB,
      // A link's split is the sender's: kept when the smoke weapon is left (reduce.js unsplit).
      splitBy: null,
      ...m.zones,
    };
  }
  const hasCalc = PARAM_KEYS.some((k) => params.has(k)) || params.has('dtwVsDodge')
    || SIDES.some((s) => params.has(psKey(s)) || params.has(psBtsKey(s)));
  if (hasCalc) out.classic = toClassic(applySaves(parseParams(params), params));
  // A link without a mode opens what it carries: troopers -> Matchup, else
  // calculator values -> Classic (links from before modes were in the URL).
  if (!out.mode && m) out.mode = MODES.matchup;
  else if (!out.mode && hasCalc) out.mode = MODES.basic;
  // A Matchup link's army data version, for this visit (state/armyVersion.js):
  // its army=, else the Latest when it has troopers; Classic has none. An
  // army= too long to be an id reads as none, as the pref does (schema.js).
  const army = params.get(ARMY_PARAM);
  if (out.mode === MODES.matchup && army !== null) out.linkArmy = parseOr(ArmyIdSchema, army, null);
  else if (out.mode === MODES.matchup && m) out.linkArmy = null;
  return out;
}

// The query string ("?mode=..") for the document's current mode. `versions`:
// the build's army data versions (data/army.js VERSIONS), as state/ never
// imports data/.
/**
 * @param {AppState} state
 * @param {import('./armyVersion.js').Versions} versions
 */
export function urlFromState(state, versions) {
  const q = new URLSearchParams({mode: state.mode});
  if (state.mode === MODES.matchup) {
    const {A, B, rangeCm, rangeCmB, smoke, whiteNoise} = state.matchup;
    const enc = encodeMatchup({selA: A, selB: B, ftSize: {A: A.ftSize, B: B.ftSize}, rangeCm, rangeCmB, zones: {smoke, whiteNoise}});
    for (const [k, v] of Object.entries(enc)) q.set(k, v);
    // Only a link with troopers has a card to show it on.
    if (Object.keys(enc).length) q.set(HEADLINE_PARAM, headlineChoice(state.prefs));
    // With troopers or not, so that a reload keeps the version on screen.
    const army = linkArmyId(state, versions);
    if (army !== null) q.set(ARMY_PARAM, army);
  } else {
    const c = state.classic;
    for (const k of PARAM_KEYS) {
      if (c[k] !== DEFAULT_PARAMS[k]) q.set(k, String(c[k]));
    }
  }
  return `?${q}`;
}
