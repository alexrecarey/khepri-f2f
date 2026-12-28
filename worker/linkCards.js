// The card for an app address (setupCard.js), on the army data of the
// version the link was made on, as the app opens it: its army=, else the
// Latest (setupCard.js cardSetup). A link that can have no card (no
// trooper on a side) reads no army at all. The Latest's army is the
// Worker's own copy (preview.js, a Text module), as before: a link on it
// reads nothing else. An older version's, a preview's test copy included,
// comes from the site's files, where the build wrote it: the build's list
// of its versions (army/versions.js VERSIONS_LIST) gives the files, and its
// core and English names make the army (army/localize.js withNames), as
// the app's do (data/army.js), each read as the app reads it
// (data/fetchJson.js: an answer that isn't the file fails). A link with
// army=<the Latest's id> gets the Latest's card, as the app opens it on the
// Latest (Alex, 2026-12-27). An older version's card names its version
// (Card ad), as a saved roll's row does (state/armyVersion.js
// versionDateName), so two cards of one matchup on two versions don't
// differ in their numbers alone; the Latest's doesn't, and stays as it was
// (Alex, 2026-12-27).
// No card, so the site's own preview, never another version's numbers: for
// a version the list lacks (null), and for files that can't be had or a
// turn waited for too long (a rejection, which preview.js turns into the
// site's preview). Nothing is kept of a failure: the next request reads
// them again.
//
// A parsed older version takes about 16 MB of the isolate's 128 MB, and
// the Latest's (about 25 MB with its text) stays for the isolate's life. So
// one older version at most is kept, the last one read; reading another
// drops it first. Older versions take turns: one is read at a time, and a
// request that finds another being read waits for its turn. Only `kept` is
// held to one: a turn taken for lost that is in fact still reading holds
// its own army until its card is made.
import {VERSIONS_LIST} from '../src/army/versions.js';
import {withNames} from '../src/army/localize.js';
import {fetchJson} from '../src/data/fetchJson.js';
import {versionDateName} from '../src/state/armyVersion.js';
import {cardFromSetup, cardSetup} from './setupCard.js';

/** @typedef {import('../src/types.js').Army} Army */
/** @typedef {import('../src/types.js').ArmyVersion} ArmyVersion */
/** @typedef {import('../src/share/card.js').Card} Card */
/** @typedef {import('../src/data/fetchJson.js').FetchPath} FetchPath */

// A turn (reading one older version: about 0.1 s) is taken for lost after
// TURN_MS, as its request may have ended in the middle (its client gone)
// and will never say it is over. A request waits WAIT_MS for its turn,
// looking every LOOK_MS, then has no card. WAIT_MS is the longer, so the
// next request behind a lost turn still gets its card; those further back,
// or in a burst on several older versions, can run out of time and get the
// site's preview.
export const TURN_MS = 2000;
export const WAIT_MS = 3000;
const LOOK_MS = 20;

/**
 * The cards, on one isolate's armies.
 * @param {() => Promise<Army>} latest the Latest's army, loaded once (preview.js)
 * @param {import('../src/types.js').RunEngine} engine
 * @param {{now?: () => number, wait?: (ms: number) => Promise<unknown>}} [clock] the time in ms,
 *   and a pause of `ms` (for the tests)
 * @returns {(search: string, assets: Env['ASSETS'], page: URL) => Promise<Card | null>} the
 *   card for search ("?mode=.."), reading an older version from `assets`
 *   (the site's files: env.ASSETS) for the request for `page`; null when
 *   it has none (cardFromSetup) or its version isn't listed
 */
export function linkCards(latest, engine, {now = Date.now, wait = (ms) => new Promise((done) => setTimeout(done, ms))} = {}) {
  /** @type {{id: string, army: Army} | null} */
  let kept = null;
  // The turn being read: its number (each turn takes the next), and until
  // when it holds, 0 when none does. A time, never a promise: no request
  // awaits a promise another request made. Workers ties each promise to the
  // request that made it, and one that request leaves unsettled when it
  // ends (its client gone) hangs whoever awaits it for good, or fails with
  // "Cannot perform I/O on behalf of a different request" (workerd of
  // 2026-10-06, PR #161's review). A request that waits looks again on its
  // own timer.
  let turn = 0;
  let readingUntil = 0;

  /**
   * The card on the older version `id`, in its turn.
   * @param {string} search
   * @param {string} id
   * @param {import('../src/types.js').ArmyVersionFiles} files its files
   * @param {FetchPath} read the site's files
   */
  const olderCard = async (search, id, files, read) => {
    const giveUp = now() + WAIT_MS;
    while (kept?.id !== id && now() < readingUntil) {
      if (now() >= giveUp) throw new Error(`army data ${id}: another version was still being read after ${WAIT_MS} ms`);
      await wait(LOOK_MS);
    }
    if (kept?.id === id) return cardFromSetup(search, kept.army, engine);
    const mine = ++turn;
    readingUntil = now() + TURN_MS;
    // Dropped before the next one is read.
    kept = null;
    try {
      const [core, names] = await Promise.all([fetchJson(files.core, read), fetchJson(files.names.en, read)]);
      const army = withNames(core, names);
      // A turn taken for lost that another has followed keeps nothing: that
      // one is reading its own version, or has kept it.
      if (turn === mine) kept = {id, army};
      return cardFromSetup(search, army, engine);
    } finally {
      if (turn === mine) readingUntil = 0;
    }
  };

  return async (search, assets, page) => {
    const setup = cardSetup(search);
    if (!setup) return null;
    if (setup.version === null) return cardFromSetup(search, await latest(), engine);
    // A plain GET: none of the request's own headers (a condition would get
    // a 304, with no file).
    /** @type {FetchPath} */
    const read = (path) => assets.fetch(new Request(new URL(path, page)));
    /** @type {ArmyVersion[]} */
    const versions = await fetchJson(VERSIONS_LIST, read);
    const version = versions.find((v) => v.id === setup.version);
    if (!version) return null;
    if (!version.files) return cardFromSetup(search, await latest(), engine);
    const card = await olderCard(search, version.id, version.files, read);
    return card && {...card, ad: versionDateName(version, versions)};
  };
}
