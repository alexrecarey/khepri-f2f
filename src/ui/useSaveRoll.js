// The results sheet's Save button: saves the current setup with a summary
// and, for Matchup, the army data version on screen (state/rolls.js
// rollToSave), or removes it when it is already saved.
import {useMemo} from 'react';
import {VERSIONS} from '../data/army.js';
import {currentSetup, rollToSave, setupKey} from '../state/rolls.js';
import {dispatch, getState, useAppState} from '../state/store.js';
import {useT} from './i18n.jsx';

// summary: rolls.js matchupRollSummary / classicRollSummary, null = nothing to save yet.
// pending: a calculation is on its way, so the numbers on screen belong to the
// previous setup; the button stays (disabled, so nothing jumps) but saves
// nothing until it lands.
/**
 * @param {import('../types.js').RollSummary | null} summary
 * @param {boolean} [pending]
 * @returns {import('../types.js').SaveControl | null}
 */
export default function useSaveRoll(summary, pending = false) {
  const t = useT();
  const mode = useAppState((s) => s.mode);
  const setup = useAppState(currentSetup);
  const saved = useAppState((s) => s.lists.saved);
  return useMemo(() => {
    if (!summary) return null;
    const key = setupKey(mode, setup);
    const existing = saved.find((r) => setupKey(r.mode, r.setup) === key);
    return {
      saved: Boolean(existing),
      pending,
      toggle: () => {
        if (pending) return;
        if (existing) {
          dispatch({type: 'deleteRoll', id: existing.id});
          dispatch({type: 'toast', text: t('saved.removed')});
        } else {
          dispatch({type: 'saveRoll', roll: rollToSave(getState(), summary, VERSIONS)});
          dispatch({type: 'toast', text: t('saved.saved')});
        }
      },
    };
  }, [summary, pending, mode, setup, saved, t]);
}
