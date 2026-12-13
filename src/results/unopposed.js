// The not-opposed sheet's four tiles (ui/Unopposed.jsx): the ways an order
// ends when each side rolls on its own, worded. Pure, so the wording is
// decided here from the summary, not by the component.
import {shows} from './summary.js';

/** @typedef {'active' | 'reactive'} Role */
/** An unopposed summary: each attack on its own and the four joint outcomes.
 * @typedef {import('../types.js').Summary & Pick<Required<import('../types.js').Summary>, 'attacks' | 'joint'>} UnopposedSummary */
/** @typedef {{k: string, p: number, text: string, cls: string}} Tile */

// The tiles with a chance worth showing. names: each trooper's name (A, B);
// t: the language (src/i18n). The states are rendered by then
// (state/matchupView.js renderMatchup).
/**
 * @param {UnopposedSummary} s
 * @param {{A: string, B: string}} names
 * @param {import('../types.js').Translator} t
 * @returns {Tile[]}
 */
export function unopposedTiles(s, names, t) {
  const {attacks, joint} = s;
  // A side whose hit is a State (Smoke placed) says that, not "wounded"; the
  // trooper's name too when both sides cause the same State (two Dodges).
  const sameState = attacks.active.stateKey != null && attacks.active.stateKey === attacks.reactive.stateKey;
  /**
   * @param {Role} side
   * @param {string} target
   */
  const only = (side, target) => {
    const state = /** @type {string | null} */ (attacks[side].state);
    if (!state) return t('unopposed.only', {name: target});
    return sameState ? t('unopposed.onlyStateBy', {state, name: side === 'active' ? names.A : names.B}) : t('unopposed.onlyState', {state});
  };
  const anyState = Boolean(attacks.active.state || attacks.reactive.state);
  return [
    {k: 'both', p: joint.both, text: anyState ? t('unopposed.bothHappen') : t('unopposed.both'), cls: 'c-both'},
    {k: 'a', p: joint.onlyActive, text: only('active', names.B), cls: 'c-active'},
    {k: 'r', p: joint.onlyReactive, text: only('reactive', names.A), cls: 'c-reactive'},
    {k: 'n', p: joint.neither, text: anyState ? t('unopposed.neither') : t('unopposed.nobody'), cls: 'c-none'},
  ].filter((x) => shows(x.p));
}
