// The states a trooper goes through as it takes wounds, mildest first: what
// the results list and bar show for each side's target.
//
// VITA or STR n: wounds 1 ... n-1, then Unconscious, then Dead. NWI and
// Dogged rename the Unconscious step (those troopers keep fighting). Remote
// Presence adds a second Unconscious before Dead. Shock against VITA 1 skips
// straight to Dead (shockApplies decides; the engine result then counts the
// failed save as one extra wound).
//
// A weapon whose failed save causes a State instead of wounds (Jammer:
// Isolated, Flash Pulse: Stunned, PARA: Immobilized-A, Monofilament: Dead):
// that one state, for one failed save or more (the engine counts each as a
// wound).
//
// A State the win itself causes (onWin: Smoke placed, Dodged, Reset,
// Forward Observer's Targeted; see rules/smoke.js winState): that one state,
// reached by winning the roll.
// There is no Saving Roll, so results/summary.js reads its chance from the
// win, and it takes nobody out of the fight.
//
// Each state: {key, label, wounds, glyph, outOfFight, shock?, state?, onWin?}. `label`
// is a message descriptor (i18n/message.js); `wounds` is how
// many wounds reach it; the last state (Dead) covers that many or more.
// outOfFight: the state takes the trooper out of the fight (the first
// Unconscious and Dead), so the results offer its chance over several orders.
import {SKILL} from '../army/ids.js';
import {hasSkill} from '../army/traits.js';
import {stateMsg} from '../army/weapons.js';
import {msg} from '../i18n/message.js';

// `state` is the State's English name (weapons.js stateCaused); its key and
// label follow from it.
/** @typedef {import('../types.js').WoundStep} WoundStep */

/**
 * @param {import('../types.js').ProfileRow | null | undefined} profile
 * @param {import('../types.js').Traits | null | undefined} [traits]
 * @param {{shock?: boolean, state?: string | null, onWin?: boolean}} [effects]
 * @returns {WoundStep[]}
 */
export function woundStates(profile, traits, {shock = false, state = null, onWin = false} = {}) {
  if (state) {
    const key = state.toLowerCase();
    /** @type {WoundStep} */
    const step = {key, label: stateMsg(state), wounds: 1, glyph: key === 'dead' ? key : null, outOfFight: !onWin, state: true};
    return [onWin ? {...step, onWin: true} : step];
  }
  if (shock) return [{key: 'dead', label: msg('state.dead'), wounds: 1, glyph: 'dead', outOfFight: true, shock: true}];
  const n = Math.max(1, profile?.w ?? 1);
  /** @type {WoundStep[]} */
  const states = [];
  for (let w = 1; w < n; w++) states.push({key: `w${w}`, label: msg('state.wounds', {count: w}), wounds: w, glyph: null, outOfFight: false});
  const nwi = hasSkill(traits, SKILL.NWI);
  const dogged = !nwi && hasSkill(traits, SKILL.DOGGED);
  const down = nwi ? {key: 'nwi', label: msg('state.nwi'), glyph: 'nwi'} : dogged ? {key: 'dogged', label: msg('state.dogged'), glyph: 'dogged'}
    : {key: 'unc', label: msg('state.unc'), glyph: 'unc'};
  states.push({...down, wounds: n, outOfFight: down.key === 'unc'});
  let next = n + 1;
  if (hasSkill(traits, SKILL.REMOTE_PRESENCE)) {
    // No glyph for the second step: its deeper shade already says it.
    states.push({key: `${down.key}2`, label: msg('state.twice', {state: down.label}), wounds: next, glyph: null, outOfFight: false});
    next += 1;
  }
  states.push({key: 'dead', label: msg('state.dead'), wounds: next, glyph: 'dead', outOfFight: true});
  return states;
}
