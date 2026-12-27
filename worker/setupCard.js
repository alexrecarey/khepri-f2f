// The share card for an app address (/?mode=matchup&unitA=..), worked out
// from the setup alone: the same view, engine and headline the app runs, on
// the army data version the app opens the link on (cardSetup), so a
// pasted link unfurls with the numbers its sender saw (the engine is
// exact). Only link-preview bots get here: a rewrite rule on the zone sends
// their / requests to /s (scripts/cloudflare/), people never wait on it.
// Pure: linkCards.js hands in that version's army data, and preview.js the
// WASM engine.
import {calculate} from '../src/engine/calculate.js';
import {MODES} from '../src/state/modes.js';
import {matchupView} from '../src/state/matchupView.js';
import {matchupShareCard} from '../src/state/rolls.js';
import {NO_ZONES} from '../src/state/schema.js';
import {stateFromUrl} from '../src/state/url.js';
import {HEADLINES, headline} from '../src/results/headline.js';
import {LINK_HEADLINE} from '../src/share/card.js';
import {HEADLINE_PARAM} from '../src/state/headlines.js';
import {summarize} from '../src/results/summary.js';
import {SIDES} from '../src/lib/side.js';

/**
 * What a link's card is worked out from, read before any army data is: its
 * matchup, and the army data version the app opens the link on
 * (state/url.js, state/armyVersion.js), the id its army= names or null for
 * the Latest (a link on it has none). Null when it can have no card: not a
 * Matchup link, or a side without its trooper.
 * @param {string} search
 * @returns {{matchup: import('../src/types.js').Matchup, version: string | null} | null}
 */
export function cardSetup(search) {
  const {mode, matchup, linkArmy} = stateFromUrl(search);
  return mode === MODES.matchup && matchup && SIDES.every((s) => matchup[s].unitId) ? {matchup, version: linkArmy ?? null} : null;
}

// The card for search ("?mode=..") given its version's army data
// (cardSetup) and the engine's calculate, or null when it isn't a
// complete matchup.
/**
 * @param {string} search
 * @param {import('../src/types.js').Army} army
 * @param {import('../src/types.js').RunEngine} engine
 * @returns {import('../src/share/card.js').Card | null}
 */
export function cardFromSetup(search, army, engine) {
  const setup = cardSetup(search);
  if (!setup) return null;
  const view = matchupView(army, {...NO_ZONES, ...setup.matchup});
  if (!view.complete) return null;
  // A complete matchup has its params.
  const params = /** @type {import('../src/types.js').Params} */ (view.params);
  const s = summarize(calculate(params, engine), view.targets, params);
  // The headline the sender saw (the address carries it), else the default.
  // A null or unknown value isn't a choice.
  const asked = /** @type {import('../src/types.js').HeadlineChoice} */ (new URLSearchParams(search).get(HEADLINE_PARAM));
  const choice = HEADLINES.includes(asked) ? asked : LINK_HEADLINE;
  return s && matchupShareCard(view, headline(s, choice, view.params, view.ledger?.ledger));
}

