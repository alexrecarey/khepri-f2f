// Once a link's older version has loaded for a player whose own choice is
// the Latest (state/armyVersion.js warmsLatest), the Latest's names and
// trooper list in the app's language load behind it, so that "Use latest"
// works offline on a first visit by such a link: the Latest's core is
// precached. On a first visit these files are fetched before the service
// worker takes control, so it is the browser's HTTP cache that keeps them
// (public/_headers: /assets/* immutable); on a later visit the service
// worker caches them (vite.config.js LANG_CHUNKS). It costs that download
// once per device and language: 165 kB gzipped in English (names 45,
// trooper list 120), 174 kB in Spanish, and the parsed files stay in memory
// for the visit; the Latest's army isn't built.
import {useEffect} from 'react';
import {VERSIONS, warmLatestNames} from '../data/army.js';
import {warmsLatest} from '../state/armyVersion.js';
import {useAppState} from '../state/store.js';
import {warmLatestIndex} from './picker/useTrooperSearch.js';

/**
 * @param {boolean} loaded the version on screen has loaded
 * @param {string} lang the app's language
 */
export default function useWarmLatest(loaded, lang) {
  const warm = useAppState((s) => warmsLatest(s, VERSIONS));
  useEffect(() => {
    if (!warm || !loaded) return;
    warmLatestNames(lang);
    warmLatestIndex(lang);
  }, [warm, loaded, lang]);
}
