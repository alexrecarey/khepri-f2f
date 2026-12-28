// The share card: what a Matchup link unfurls into on Discord and WhatsApp
// (design: canvas Final, "Share card"). The Worker works it out from the
// app's address (state/rolls.js matchupShareCard, via worker/setupCard.js)
// and puts it in the card image's URL (?card=, base64url JSON), so the image
// is drawn from these strings alone. Older Share links went to /s with their
// card too (/s?<setup>&card=..); those still unfurl the same way, and the
// app's first URL sync turns the address into /?<setup> (state/sync.js).
// Anyone can hand-write a card; it only ever changes a preview.
//
//   {k: 'wpo' | 'win' | 'wound',  which headline it shows
//    nf: true,                    not face to face (headline fell back)
//    x: '16-24"',                 range band
//    ad: '17 Dec 2026',           the army data version, on an older
//                                 version's card only (worker/linkCards.js);
//                                 missing on the Latest's, and on cards
//                                 from before it
//    a / b: {n: '0.81',           headline number
//            k: 'win',            what that number is, when not k (a Dodger's
//                                 chance to dodge); missing on older cards
//            l: 'wounds / order', its label
//            u: 'Squalos Mk-II',  unit
//            w: 'HMG',            weapon
//            s: 'Cover, Fireteam 5', the side's situation ('' for none)
//            c: 'squalos-mk-ii-1-1'}}  unit crest slug (src/army/crests.js) or ''

import * as v from 'valibot';
import {parseOr} from '../lib/parse.js';
import {CREST_SLUG} from '../army/crests.js';
import {HEADLINES} from '../results/headline.js';

/**
 * The share card, as CardSchema below reads it: the headline kind, whether
 * it fell back (not face to face), the range band, an older version's army
 * data and both sides.
 * @typedef {import('valibot').InferOutput<typeof CardSchema>} Card
 */
/**
 * One side of the share card: the strings the image is drawn from.
 * @typedef {Card['a']} CardSide
 */

export const CARD_PARAM = 'card';
// The headline for a link from before the address carried one
// (state/headlines.js HEADLINE_PARAM).
export const LINK_HEADLINE = 'wound';
export const SHARE_PATH = '/s';
const MAX_TEXT = 60;
// How many characters of the image's bottom line go on one line
// (footerLines). In IBM Plex Sans at 32 px (worker/card.js), any real line
// (ranges, zones, Not face to face, a version's date and time) of up to 70
// characters fits the 1072 px between the card's paddings, measured with
// the font (2026-12-27); at 66 the widest is 983 px.
export const FOOTER_CHARS = 66;

// Hand-written links get the same treatment as real ones: anything missing,
// too long or the wrong type is dropped, never trusted.
const cut = v.pipe(v.string(), v.transform((s) => s.slice(0, MAX_TEXT)));
const text = v.fallback(cut, '');
const slug = v.fallback(v.pipe(v.string(), v.regex(CREST_SLUG)), '');
// A side needs its number and its unit; the rest may be empty.
const CardSideSchema = v.pipe(
  v.object({
    n: text,     // headline number
    k: v.fallback(v.optional(v.picklist(HEADLINES)), undefined), // what n is, when not the card's k
    l: text,     // its label
    u: text,     // unit
    w: text,     // weapon
    s: text,     // the side's situation ('' for none)
    c: slug,     // unit crest slug (src/army/crests.js) or ''
  }),
  v.check((side) => side.n !== '' && side.u !== ''),
);
const CardSchema = v.object({
  k: v.picklist(HEADLINES),              // which headline it shows
  nf: v.fallback(v.boolean(), false),    // not face to face (headline fell back)
  x: text,                               // range band
  // The army data version: none on the Latest's card, so its JSON, and so
  // its image URL, stay as they were. An empty one is none.
  ad: v.fallback(v.optional(v.pipe(cut, v.transform((s) => s || undefined))), undefined),
  a: CardSideSchema,
  b: CardSideSchema,
});

/** @param {Uint8Array} bytes */
const toB64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** @param {string} s */
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** @param {Card} card */
export function encodeCard(card) {
  return toB64url(new TextEncoder().encode(JSON.stringify(card)));
}

// The card in a link's ?card= value, or null.
/**
 * @param {string | null | undefined} value
 * @returns {Card | null}
 */
export function decodeCard(value) {
  if (!value || value.length > 2000) return null;
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(new TextDecoder().decode(fromB64url(value)));
  } catch {
    return null;
  }
  return parseOr(CardSchema, raw, null);
}

// One side's second line on the card ("Missile L. · Cover, Fireteam 5"), or
// in the preview's description, ", " between all of it.
/**
 * @param {CardSide} x
 * @param {string} [sep]
 */
export const detailLine = (x, sep = ' · ') => [x.w, x.s].filter(Boolean).join(sep);

// "0.81 vs 0.46 wounds / order", or each label after its number when the
// sides' labels differ (one side dodging: "65% wins face to face vs 20% dodges").
/** @param {{a: Pick<CardSide, 'n' | 'l'>, b: Pick<CardSide, 'n' | 'l'>}} card each side's number and label */
export function numbersLine({a, b}) {
  return a.l === b.l ? `${a.n} vs ${b.n} ${a.l}` : `${a.n} ${a.l} vs ${b.n} ${b.l}`;
}

// The range, and why the headline is not the one the player chose.
/** @param {Card} card */
const rangeNotes = (card) => [card.x, card.nf && 'Not face to face'];
// The army data version of an older version's card: "army data 17 Dec 2026"
// (Alex, 2026-12-27). Cards are in English, as their other words.
/** @param {Card} card */
const versionNote = (card) => card.ad && `army data ${card.ad}`;

// Under the two numbers on the image: the range, why the headline is not
// the one the player chose, and an older version's army data, on one line
// (Alex, 2026-12-27). When the version would make it longer than `chars`
// (what fits: FOOTER_CHARS), the version goes whole on a line of its own,
// under the rest, rather than wrap inside its date (Alex, 2026-12-28).
// A card without a version keeps its one line.
/**
 * @param {Card} card
 * @param {number} chars
 * @returns {string[]}
 */
export function footerLines(card, chars) {
  const range = rangeNotes(card).filter(Boolean).join(' · ');
  const version = versionNote(card);
  const line = [range, version].filter(Boolean).join(' · ');
  return version && range && line.length > chars ? [range, version] : [line];
}

// The preview's words (canvas ShareText, T1): names in the title, the numbers
// first in the description, then range and both sides' weapons and
// situations, then the army data version (Alex, 2026-12-28).
/** @param {Card} card */
export const previewTitle = (card) => `${card.a.u} vs ${card.b.u}`;
/** @param {Card} card */
export const previewDescription = (card) =>
  [numbersLine(card), ...rangeNotes(card), `${detailLine(card.a, ', ')} vs ${detailLine(card.b, ', ')}`, versionNote(card)].filter(Boolean).join(' · ');

// The side that does better: the bigger headline number, ties to a. One side's
// chance to dodge against the other's wounds per order don't compare (each
// side's k), so they count as a tie.
/**
 * @param {Card} card
 * @returns {'a' | 'b'}
 */
export const leadingSide = (card) => ((card.a.k ?? card.k) === (card.b.k ?? card.k) && parseFloat(card.b.n) > parseFloat(card.a.n) ? 'b' : 'a');
