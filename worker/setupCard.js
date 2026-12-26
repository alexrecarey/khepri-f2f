// The share card for an app address (/?mode=matchup&unitA=..), worked out
// from the setup alone: the same view, engine and headline the app runs, so
// a pasted link unfurls with the numbers its sender saw (the engine is
// exact). Only link-preview bots get here: a rewrite rule on the zone sends
// their / requests to /s (scripts/cloudflare/), people never wait on it.
// Pure: preview.js hands in the army data and the WASM engine.
// The army data is the Latest's, the one version the Worker has: a link made
// on another carries its army= (state/url.js) and gets no card, so it
// unfurls as the site does, never with the Latest's numbers.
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

// The card for search ("?mode=..") given the Latest's army data and the
// engine's calculate, or null when it isn't a complete matchup, or is on
// another version.
/**
 * @param {string} search
 * @param {import('../src/types.js').Army} army
 * @param {import('../src/types.js').RunEngine} engine
 * @returns {import('../src/share/card.js').Card | null}
 */
export function cardFromSetup(search, army, engine) {
  const {mode, matchup, linkArmy} = stateFromUrl(search);
  if (mode !== MODES.matchup || !matchup || linkArmy != null) return null;
  const view = matchupView(army, {...NO_ZONES, ...matchup});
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

