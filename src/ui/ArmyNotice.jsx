// The Matchup screen's line on the army data (state/armyVersion.js
// armyNotice; the army-versions plan's V4 a and V7 a, Alex, 2026-12-25):
// which version it shows when that isn't the Latest as chosen, or isn't
// the one chosen (a link's), or that it is loading, with a button back to
// the player's own choice; or the version's failed load, with Try again,
// and that way back too when it loads another version.
// A screen reader hears the line from a status region that is always there
// (one inserted with its text already in is skipped by some), so the line
// itself is hidden from it but for its button; on a phone or a tablet, a
// line changed from Settings is said once the screen is back
// (useStatusText.js). The way back takes the line away, button and all: the
// focus moves to the screen it was on.
import {useMemo} from 'react';
import {VERSIONS} from '../data/army.js';
import {armyNotice} from '../state/armyVersion.js';
import {dispatch, useAppState} from '../state/store.js';
import LoadFailed from './LoadFailed.jsx';
import {useT} from './i18n.jsx';
import useStatusText from './useStatusText.js';

/** @param {import('../types.js').Action} action */
const goBack = (action) => /** @param {import('react').MouseEvent<HTMLButtonElement>} e */ (e) => {
  const screen = /** @type {HTMLElement | null} */ (e.currentTarget.closest('main'));
  dispatch(action);
  screen?.focus({preventScroll: true});
};

/** @param {{error: unknown, loading: boolean, onRetry: () => void}} props the army data's load */
export default function ArmyNotice({error, loading, onRetry}) {
  const t = useT();
  const prefs = useAppState((s) => s.prefs);
  const linkArmy = useAppState((s) => s.linkArmy);
  const notice = useMemo(() => armyNotice({prefs, linkArmy}, VERSIONS, t, loading), [prefs, linkArmy, t, loading]);
  const back = useMemo(() => ({label: notice.back.label, onClick: goBack(notice.back.action)}), [notice]);
  const line = error ? null : notice.text;
  const said = useStatusText(line);
  return (
    <>
      <div className="vh" role="status">{said}</div>
      {error
        ? <LoadFailed what={notice.what} onRetry={onRetry} back={notice.leave ? back : undefined} />
        : line && (
          <div className="note">
            <span aria-hidden="true">{line}</span>{' '}
            <button type="button" className="link-btn" onClick={back.onClick}>{back.label}</button>
          </div>
        )}
    </>
  );
}
