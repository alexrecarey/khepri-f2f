// The Matchup screen's line on the army data (state/armyVersion.js
// armyNotice; the army-versions plan's V7 a, Alex, 2026-12-25): which
// version it shows when that isn't the Latest as chosen, or that it is
// loading, with a button back to the Latest; or the version's failed load,
// with Try again, and the Latest too for an older version.
// A screen reader hears the line from a status region that is always there
// (one inserted with its text already in is skipped by some), so the line
// itself is hidden from it but for its button. "Use latest" takes the line
// away, button and all: the focus moves to the screen it was on.
import {useMemo} from 'react';
import {VERSIONS} from '../data/army.js';
import {LATEST, armyNotice, chooseArmy} from '../state/armyVersion.js';
import {dispatch, useAppState} from '../state/store.js';
import LoadFailed from './LoadFailed.jsx';
import {useT} from './i18n.jsx';

/** @param {import('react').MouseEvent<HTMLButtonElement>} e */
const toLatest = (e) => {
  const screen = /** @type {HTMLElement | null} */ (e.currentTarget.closest('main'));
  dispatch(chooseArmy(LATEST));
  screen?.focus({preventScroll: true});
};

/** @param {{error: unknown, loading: boolean, onRetry: () => void}} props the army data's load */
export default function ArmyNotice({error, loading, onRetry}) {
  const t = useT();
  const prefs = useAppState((s) => s.prefs);
  const notice = useMemo(() => armyNotice({prefs}, VERSIONS, t, loading), [prefs, t, loading]);
  const line = error ? null : notice.text;
  return (
    <>
      <div className="vh" role="status">{line}</div>
      {error
        ? <LoadFailed what={notice.what} onRetry={onRetry} onLatest={notice.older ? toLatest : undefined} />
        : line && (
          <div className="note">
            <span aria-hidden="true">{line}</span>{' '}
            <button type="button" className="link-btn" onClick={toLatest}>{t('army.useLatest')}</button>
          </div>
        )}
    </>
  );
}
