// The shareable slices of the state document <-> the URL query string. The
// address bar always shows the current setup, so copying it is a share link.
//   Matchup:  ?mode=matchup&unitA=..&weaponA=..&range=..&headline=wpo  (matchup/matchupParams.js;
//             headline: the card's big number, for the link's preview (headlines.js),
//             once a trooper is picked)
//   Classic:  ?mode=basic&burstA=4&successValueA=14&damageA=12&armB=3..  (engine/params.js; defaults left out)
// Classic links carry each number on its own (damageA, armB, btsB), whichever
// way the reader's Classic screen shows them. Links from when it only showed
// the save as one number (psA = A's weapon PS + B's ARM, psBtsA = PS + B's
// BTS) still load.
import {DEFAULT_PARAMS, PARAM_KEYS, parseParams} from '../engine/params.js';
import {decodeMatchup, encodeMatchup} from '../matchup/matchupParams.js';
import {HEADLINE_PARAM, headlineChoice} from './headlines.js';
import {SIDES} from '../lib/side.js';
import {MODES} from './modes.js';
import {classicSave, toClassic} from './classicView.js';
import {DEFAULT_RANGE_CM, EMPTY_SIDE} from './schema.js';

/** @typedef {import('../types.js').Side} Side */
/** @typedef {import('../types.js').AppState} AppState */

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

// What a URL says about the document: {mode?, matchup?, classic?}; only the
// keys the URL actually sets.
/**
 * @param {string} search
 * @returns {{mode?: string, matchup?: import('../types.js').Matchup, classic?: import('../types.js').Params}}
 */
export function stateFromUrl(search) {
  const params = new URLSearchParams(search);
  /** @type {{mode?: string, matchup?: import('../types.js').Matchup, classic?: import('../types.js').Params}} */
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
  return out;
}

// The query string ("?mode=..") for the document's current mode.
/** @param {AppState} state */
export function urlFromState(state) {
  const q = new URLSearchParams({mode: state.mode});
  if (state.mode === MODES.matchup) {
    const {A, B, rangeCm, rangeCmB, smoke, whiteNoise} = state.matchup;
    const enc = encodeMatchup({selA: A, selB: B, ftSize: {A: A.ftSize, B: B.ftSize}, rangeCm, rangeCmB, zones: {smoke, whiteNoise}});
    for (const [k, v] of Object.entries(enc)) q.set(k, v);
    // Only a link with troopers has a card to show it on.
    if (Object.keys(enc).length) q.set(HEADLINE_PARAM, headlineChoice(state.prefs));
  } else {
    const c = state.classic;
    for (const k of PARAM_KEYS) {
      if (c[k] !== DEFAULT_PARAMS[k]) q.set(k, String(c[k]));
    }
  }
  return `?${q}`;
}
