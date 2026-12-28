// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {FOOTER_CHARS, decodeCard, encodeCard, footerLines, leadingSide, numbersLine, previewDescription, previewTitle} from './card.js';

const side = (n, u, w, s, c) => ({n, l: 'wounds / order', u, w, s, c});
/** @type {import('./card.js').Card} */
const card = {k: 'wpo', nf: false, x: '16-24"', a: side('0.81', 'Squalos Mk-II', 'HMG', 'Surprise attack', 'squalos-mk-ii-1-1'),
  b: side('0.46', 'Zhanshi Gongchéng', 'Missile L.', 'Cover, Fireteam 5', 'zhanshi-1-1')};

test('a card survives the link, accents and all', () => {
  assert.deepEqual(decodeCard(encodeCard(card)), card);
  assert.match(encodeCard(card), /^[A-Za-z0-9_-]+$/);
});

test('hand-written cards: junk is refused, long text cut, odd crest names dropped', () => {
  // Deliberately malformed cards, as a hand-written link could carry.
  const junk = (/** @type {unknown} */ x) => encodeCard(/** @type {import('./card.js').Card} */ (x));
  for (const bad of [null, '', 'not base64!', junk({k: 'odds', a: card.a, b: card.b}), junk({k: 'wpo', a: card.a})]) {
    assert.equal(decodeCard(bad), null);
  }
  const odd = decodeCard(encodeCard({...card, a: {...card.a, u: 'x'.repeat(500), c: '../secret'}}));
  assert.ok(odd);
  assert.equal(odd.a.u.length, 60);
  assert.equal(odd.a.c, '');
});

// The card's ?card= as the code before the army data version wrote it: every
// card URL already shared, and the Latest's still.
const SHARED = 'eyJrIjoid3BvIiwibmYiOmZhbHNlLCJ4IjoiMTYtMjRcIiIsImEiOnsibiI6IjAuODEiLCJsIjoid291bmRzIC8gb3JkZXIiLCJ1IjoiU3F1YWxvcyBNay1JSSIsInciOiJITUciLCJzIjoiU3VycHJpc2UgYXR0YWNrIiwiYyI6InNxdWFsb3MtbWstaWktMS0xIn0sImIiOnsibiI6IjAuNDYiLCJsIjoid291bmRzIC8gb3JkZXIiLCJ1IjoiWmhhbnNoaSBHb25nY2jDqW5nIiwidyI6Ik1pc3NpbGUgTC4iLCJzIjoiQ292ZXIsIEZpcmV0ZWFtIDUiLCJjIjoiemhhbnNoaS0xLTEifX0';

test('a card without an army data version (the Latest\'s, and every one shared before) reads, encodes and says the same as before', () => {
  assert.equal(encodeCard(card), SHARED);
  const read = decodeCard(SHARED);
  assert.deepEqual(read, card);
  assert.ok(read && !('ad' in read), 'no version added');
  assert.equal(encodeCard(/** @type {import('./card.js').Card} */ (read)), SHARED);
  assert.deepEqual(footerLines(card, FOOTER_CHARS), ['16-24"']);
});

test('hand-written army data versions: one is kept and cut to 60 characters; a bad one reads as none, and the rest of the card stays', () => {
  const older = {...card, ad: '17 Dec 2026'};
  assert.deepEqual(decodeCard(encodeCard(older)), older);
  assert.equal(decodeCard(encodeCard({...card, ad: 'x'.repeat(500)}))?.ad, 'x'.repeat(60));
  // Deliberately malformed, as a hand-written link could carry.
  for (const ad of ['', 7, null, true, ['17 Dec 2026'], {d: '17 Dec 2026'}]) {
    const read = decodeCard(encodeCard(/** @type {import('./card.js').Card} */ (/** @type {unknown} */ ({...card, ad}))));
    assert.ok(read, JSON.stringify(ad));
    const {ad: none, ...rest} = read;
    assert.equal(none, undefined, JSON.stringify(ad));
    assert.deepEqual(rest, card, JSON.stringify(ad));
  }
  // An empty one says nothing.
  assert.deepEqual(footerLines({...card, ad: ''}, FOOTER_CHARS), ['16-24"']);
  assert.equal(previewDescription({...card, ad: ''}), previewDescription(card));
});

test('an older version\'s card says its army data last on the bottom line, and last in the description', () => {
  const older = {...card, ad: '17 Dec 2026'};
  assert.deepEqual(footerLines(older, FOOTER_CHARS), ['16-24" · army data 17 Dec 2026']);
  assert.deepEqual(footerLines({...older, nf: true}, FOOTER_CHARS), ['16-24" · Not face to face · army data 17 Dec 2026']);
  assert.equal(previewDescription(older),
    '0.81 vs 0.46 wounds / order · 16-24" · HMG, Surprise attack vs Missile L., Cover, Fireteam 5 · army data 17 Dec 2026');
  assert.equal(previewDescription({...older, nf: true}),
    '0.81 vs 0.46 wounds / order · 16-24" · Not face to face · HMG, Surprise attack vs Missile L., Cover, Fireteam 5 · army data 17 Dec 2026');
});

test('a bottom line longer than fits puts the army data version whole on a line of its own; one without a version never splits', () => {
  // The longest a link can make: two Dodges at a split range in both zones.
  const longest = {...card, nf: true, x: '40-48" / 48-96" · Smoke · White Noise', ad: '2 Dec 2026, 18:00 UTC'};
  assert.deepEqual(footerLines(longest, FOOTER_CHARS), ['40-48" / 48-96" · Smoke · White Noise · Not face to face', 'army data 2 Dec 2026, 18:00 UTC']);
  // As many characters as fit stay on one line, one more doesn't.
  const at = (/** @type {number} */ n) => footerLines({...card, x: 'x'.repeat(n - '· army data 17 Dec 2026'.length - 1), ad: '17 Dec 2026'}, FOOTER_CHARS).length;
  assert.deepEqual([at(FOOTER_CHARS), at(FOOTER_CHARS + 1)], [1, 2]);
  const {ad, ...latest} = longest;
  assert.deepEqual(footerLines(latest, 10), ['40-48" / 48-96" · Smoke · White Noise · Not face to face']);
  // A version alone (a hand-written card without a range) is one line.
  assert.deepEqual(footerLines({...card, x: '', ad: 'x'.repeat(60)}, FOOTER_CHARS), [`army data ${'x'.repeat(60)}`]);
});

test('the preview words (T1): names in the title, the numbers first', () => {
  assert.equal(previewTitle(card), 'Squalos Mk-II vs Zhanshi Gongchéng');
  assert.equal(previewDescription(card),
    '0.81 vs 0.46 wounds / order · 16-24" · HMG, Surprise attack vs Missile L., Cover, Fireteam 5');
});

test('each number keeps its own label when the sides differ (one is dodging)', () => {
  const a = {n: '61%', l: 'wins face to face'}, b = {n: '22%', l: 'dodges'};
  assert.equal(numbersLine({a, b}), '61% wins face to face vs 22% dodges');
});

test('a headline that fell back says so after the range', () => {
  assert.match(previewDescription({...card, nf: true}), /16-24" · Not face to face/);
});

test('hand-written cards, field by field: a side needs its number and unit, the kind must be known', () => {
  const junk = (/** @type {unknown} */ x) => decodeCard(encodeCard(/** @type {import('./card.js').Card} */ (x)));
  // Wrong types fall back to '', an unknown nf to false; what remains is a card.
  assert.deepEqual(junk({k: 'win', nf: 'yes', x: 7, a: {...card.a, l: 3, w: null, s: ['x'], c: 9}, b: card.b, extra: 1}),
    {k: 'win', nf: false, x: '', a: {...card.a, l: '', w: '', s: '', c: ''}, b: card.b});
  // No number or no unit: no card.
  assert.equal(junk({...card, a: {...card.a, n: ''}}), null);
  assert.equal(junk({...card, b: {...card.b, u: 7}}), null);
  assert.equal(junk({...card, a: 'side'}), null);
  assert.equal(junk({...card, k: 'WPO'}), null);
  assert.equal(junk([card]), null);
  assert.equal(decodeCard('x'.repeat(2001)), null);
});

test('a side may say its number is another kind; an unknown one is dropped', () => {
  const dodging = {...card, b: {...card.b, n: '35.6%', k: /** @type {const} */ ('win'), l: 'dodges'}};
  assert.deepEqual(decodeCard(encodeCard(dodging)), dodging);
  assert.equal(decodeCard(encodeCard(/** @type {import('./card.js').Card} */ (/** @type {unknown} */ ({...card, a: {...card.a, k: 'odds'}}))))?.a.k, undefined);
});

test('the leading side: the bigger number of the same kind, ties to a', () => {
  assert.equal(leadingSide(card), 'a');
  assert.equal(leadingSide({...card, b: {...card.b, n: '0.90'}}), 'b');
  assert.equal(leadingSide({...card, b: {...card.b, n: '0.81'}}), 'a');
  // A Dodger's 35.6% against 0.81 wounds per order: no comparison, a tie.
  assert.equal(leadingSide({...card, b: {...card.b, n: '35.6%', k: 'win'}}), 'a');
  assert.equal(leadingSide({...card, a: {...card.a, n: '35.6%', k: 'win'}, b: {...card.b, n: '0.46'}}), 'a');
});
