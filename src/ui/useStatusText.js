// What a status region (role="status") on the screen says. On a phone or a
// tablet an open overlay covers the screen (a page hides it: sheets.css), so
// a change made meanwhile (a version chosen in Settings) goes unheard, and
// once the screen is back its region already has the text, which a screen
// reader doesn't announce. So while an overlay is open there, the region
// keeps what it said, and it takes the text a moment after the overlay has
// gone: a change it announces. On wider layouts the overlays are dialogs
// over a screen that stays shown, and the region follows the text at once.
import {useEffect, useState} from 'react';
import {useAppState} from '../state/store.js';
import useLayout, {usesDialogs} from './useLayout.js';

// Long enough for the screen to be back for a screen reader, and the focus
// with it (useDialogFocus.js gives it back on the next task).
const AFTER_OVERLAY_MS = 100;

/**
 * @param {string | null} text
 * @returns {string | null}
 */
export default function useStatusText(text) {
  const layout = useLayout();
  const covered = useAppState((s) => s.ui.overlay !== null) && !usesDialogs(layout);
  // What the region said when the overlay opened, until it is announced
  // again (state adjusted while rendering, as data/useLazy.js does).
  const [held, setHeld] = useState(/** @type {{text: string | null} | null} */ (null));
  if (covered && !held) setHeld({text});
  useEffect(() => {
    if (covered || !held) return undefined;
    const id = setTimeout(() => setHeld(null), AFTER_OVERLAY_MS);
    return () => clearTimeout(id);
  }, [covered, held]);
  return held ? held.text : text;
}
