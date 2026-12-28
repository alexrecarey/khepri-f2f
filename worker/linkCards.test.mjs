// Run with: yarn test:js
// A link's card is worked out on the army data version it was made on
// (linkCards.js): the Latest's from the Worker's own copy, an older one's
// from the site's files, one older version kept at a time, read in turns;
// and preview.js's link preview with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {initSync, calculate as runEngine} from '../src/engine/wasm/khepri_engine.js';
import {VERSIONS_LIST} from '../src/army/versions.js';
import {splitNames} from '../src/army/localize.js';
import {army} from '../src/army/testArmy.mjs';
import {TEST_COPY, testCopyFiles} from '../scripts/army/testCopy.mjs';
import {TURN_MS, WAIT_MS, linkCards} from './linkCards.js';
import {cardFromSetup} from './setupCard.js';
import {decodeCard} from '../src/share/card.js';

initSync({module: readFileSync(new URL('../src/engine/wasm/khepri_engine_bg.wasm', import.meta.url))});

// A preview's test copy of the fixture: the Fusiliers' BS 3 higher.
/** @type {import('../src/types.js').Army} */
const copy = JSON.parse(testCopyFiles({'army.json': JSON.stringify(army)})['army.json']);
/** @type {import('../src/types.js').NamesFile} */
const SPANISH = JSON.parse(readFileSync(new URL('../src/army/names.es.json', import.meta.url), 'utf8'));
// The Fusiliers' Combi Rifle against a Squalos' HMG, on the Latest.
const FUSILIERS = `?mode=matchup&unitA=${TEST_COPY.unit}&factionA=101&groupA=1&optionA=1&unitB=1651&factionB=101&groupB=1&optionB=2&range=40&headline=win`;
// The Squalos' HMG against the Fennec Fusiliers' Missile Launcher, which
// the copy leaves as they are.
const FINAL = '?mode=matchup&unitA=1651&factionA=101&groupA=1&optionA=2&weaponA=2%3A'
  + '&unitB=1803&factionB=101&groupB=1&optionB=3&weaponB=58%3ABlast+Mode&coverB=1&ftB=5&range=80&headline=wpo';
const INDEX = '<!doctype html><title>Infinity the Calculator</title>';
// The page the card is for (a link-preview bot's request for /s).
const PAGE = new URL(`https://infinitythecalculator.com/s${FUSILIERS}`);

// The build's list: the Latest (`fixture`, the Worker's own copy), then
// two older versions, `copy` (of the Latest's day) and `old` (the fixture
// again), each with its files under /army/<id>/: Spanish names listed
// first, so that English is taken by name, not by place.
/** @param {string} id */
const filesOf = (id) => ({
  core: `/army/${id}/core.0000.json`,
  names: {es: `/army/${id}/names.es.0000.json`, en: `/army/${id}/names.en.0000.json`},
  search: {es: `/army/${id}/search.es.0000.json`, en: `/army/${id}/search.en.0000.json`},
});
const COPY = filesOf('copy');
const OLD = filesOf('old');
const VERSIONS = [
  {id: 'fixture', date: '2026-12-17', time: '15:56', version: '7.26351.308'},
  {id: 'copy', date: '2026-12-17', time: '18:30', version: '7.26351.308', files: COPY},
  {id: 'old', date: '2026-12-02', time: '09:00', version: '7.26341.300', files: OLD},
];
// How each older version's card names it (Card ad): the copy with its time,
// as it shares the Latest's date.
const COPY_NAME = '17 Dec 2026, 18:30 UTC';
const OLD_NAME = '2 Dec 2026';
// The card for search on the copy, as linkCards.js gives it.
/** @param {string} search */
const onCopy = (search) => ({.../** @type {import('../src/share/card.js').Card} */ (cardFromSetup(search, copy, runEngine)), ad: COPY_NAME});

// The time for the tests that need it: a pause moves it on by its length
// (whoever pauses), then lets everything else run.
function fakeClock() {
  let t = 0;
  return {now: () => t, wait: async (/** @type {number} */ ms) => {
    t += ms;
    await new Promise(setImmediate);
  }};
}

// Lets everything that can run, run, until `done()`.
/** @param {() => boolean} done */
async function until(done) {
  for (let i = 0; i < 10_000 && !done(); i++) await new Promise(setImmediate);
  assert.ok(done(), 'never happened');
}

// The site's files as a build leaves them, and the assets binding answers
// them: each file as JSON, and index.html for any other path. Each path
// asked for is logged (`log`, with what the engine is asked: the turns),
// and so is each request (`requests`); `gone` files answer index.html, and
// a `held` file answers only once it is let go. `versions`: the build's
// list, VERSIONS unless a test lists the same files otherwise.
/**
 * @param {{now?: () => number, wait?: (ms: number) => Promise<unknown>}} [clock]
 * @param {import('../src/types.js').ArmyVersion[]} [versions]
 */
function site(clock, versions = VERSIONS) {
  /** @type {Map<string, unknown>} */
  const files = new Map([[VERSIONS_LIST, versions]]);
  for (const [at, data] of /** @type {const} */ ([[COPY, copy], [OLD, army]])) {
    const {core, names} = splitNames(data);
    files.set(at.core, core).set(at.names.en, names).set(at.names.es, SPANISH);
  }
  /** @type {string[]} */
  const log = [];
  /** @type {Request[]} */
  const requests = [];
  /** @type {Set<string>} */
  const gone = new Set();
  /** @type {Map<string, (() => void)[]>} */
  const held = new Map();
  /** @param {string} path */
  const answer = (path) => (files.has(path) && !gone.has(path)
    ? new Response(JSON.stringify(files.get(path)), {headers: {'content-type': 'application/json'}})
    : new Response(INDEX, {headers: {'content-type': 'text/html; charset=utf-8'}}));
  const ASSETS = {
    fetch: async (/** @type {Request} */ request) => {
      const path = new URL(request.url).pathname;
      requests.push(request);
      log.push(path);
      const waiting = held.get(path);
      if (waiting) await new Promise((go) => waiting.push(() => go(undefined)));
      return answer(path);
    },
  };
  // The engine, logged once a card: what a card's turn ends with.
  /** @type {import('../src/types.js').RunEngine} */
  const engine = (input) => {
    if (log.at(-1) !== 'engine') log.push('engine');
    return runEngine(input);
  };
  let latestLoads = 0;
  const cards = linkCards(async () => {
    latestLoads++;
    return army;
  }, engine, clock);
  return {
    ASSETS, log, requests, gone,
    /** @param {string} search */
    card: (search) => cards(search, ASSETS, PAGE),
    /** @param {string} path */
    hold: (path) => held.set(path, []),
    /** @param {string} path */
    letGo: (path) => {
      for (const go of held.get(path) ?? []) go();
      held.delete(path);
    },
    /** @returns {string[]} the paths asked for since the last call */
    asked: () => log.splice(0).filter((p) => p !== 'engine'),
    latestLoads: () => latestLoads,
  };
}

test('a link on an older version gets the card that version\'s army gives, in English; the same setup on the Latest, the Latest\'s', async () => {
  const {card, asked} = site();
  const latest = await card(FUSILIERS);
  const older = await card(`${FUSILIERS}&army=copy`);
  assert.deepEqual(latest, cardFromSetup(FUSILIERS, army, runEngine));
  assert.deepEqual(older, onCopy(FUSILIERS));
  // BS 12 -> 15 on the copy.
  assert.deepEqual([latest?.a.n, latest?.b.n], ['72.2%', '22.5%']);
  assert.deepEqual([older?.a.n, older?.b.n, older?.a.u], ['83.4%', '13.3%', 'Fusiliers']);
  assert.deepEqual(asked(), [VERSIONS_LIST, COPY.core, COPY.names.en], 'English names, never the Spanish listed first');
  // `old` is the fixture's data under its own files: the Latest's numbers.
  assert.deepEqual(await card(`${FUSILIERS}&army=old`), {...latest, ad: OLD_NAME});
});

test('an older version\'s card names its version as a saved roll\'s row does, with its time when another listed version has its date; the Latest\'s names none, with or without its id', async () => {
  const {card} = site();
  const latest = await card(FUSILIERS);
  assert.deepEqual(Object.keys(latest ?? {}), ['k', 'nf', 'x', 'a', 'b'], 'nothing added to the Latest\'s, so its image URL stays');
  assert.deepEqual(await card(`${FUSILIERS}&army=fixture`), latest);
  assert.equal((await card(`${FUSILIERS}&army=old`))?.ad, OLD_NAME);
  assert.equal((await card(`${FUSILIERS}&army=copy`))?.ad, COPY_NAME);
  // Asked again, from the version kept: the same name.
  assert.equal((await card(`${FINAL}&army=copy`))?.ad, COPY_NAME);
});

test('two older versions of one day read apart by their times; a preview\'s test copy goes by its name, not by the live data\'s date', async () => {
  const [latest, copyOf, old] = VERSIONS;
  const {card} = site(undefined, [latest, {...copyOf, date: old.date, time: '18:00'}, old]);
  assert.equal((await card(`${FUSILIERS}&army=copy`))?.ad, '2 Dec 2026, 18:00 UTC');
  assert.equal((await card(`${FUSILIERS}&army=old`))?.ad, '2 Dec 2026, 09:00 UTC');
  const preview = site(undefined, [latest, {...copyOf, id: 'test-copy', time: latest.time, testCopy: true}, old]);
  assert.deepEqual(await preview.card(`${FUSILIERS}&army=test-copy`), {...onCopy(FUSILIERS), ad: 'Test copy (preview only)'});
  assert.equal((await preview.card(`${FUSILIERS}&army=old`))?.ad, OLD_NAME);
});

test('the site\'s files are read with a plain GET at the page\'s origin', async () => {
  const {card, requests} = site();
  await card(`${FUSILIERS}&army=copy`);
  assert.deepEqual(requests.map((r) => [r.method, r.url, [...r.headers].length]),
    [VERSIONS_LIST, COPY.core, COPY.names.en].map((path) => ['GET', `https://infinitythecalculator.com${path}`, 0]));
});

test('the Latest\'s card reads none of the site\'s files; army=<the Latest\'s id> reads the list alone, for the same card', async () => {
  const {card, asked, latestLoads} = site();
  const latest = await card(FINAL);
  assert.deepEqual(latest, cardFromSetup(FINAL, army, runEngine));
  assert.deepEqual(asked(), []);
  assert.deepEqual(await card(`${FINAL}&army=fixture`), latest);
  assert.deepEqual(asked(), [VERSIONS_LIST]);
  assert.equal(latestLoads(), 2, 'the Latest\'s army, as preview.js keeps it');
});

test('a link that can have no card reads no army, and the version kept stays', async () => {
  const {card, asked, latestLoads} = site();
  await card(`${FINAL}&army=copy`);
  asked();
  for (const q of ['?mode=matchup&army=old', `?mode=matchup&unitA=1&factionA=101&groupA=1&optionA=1&army=old`, '?mode=basic&burstA=4&army=old', '?mode=matchup', '']) {
    assert.equal(await card(q), null, q);
  }
  assert.deepEqual(asked(), []);
  assert.equal(latestLoads(), 0);
  await card(`${FUSILIERS}&army=copy`);
  assert.deepEqual(asked(), [VERSIONS_LIST], 'copy still kept');
});

test('one older version is kept: asking for another drops it, and asking again reads it again', async () => {
  const {card, asked} = site();
  await card(`${FINAL}&army=copy`);
  assert.deepEqual(asked(), [VERSIONS_LIST, COPY.core, COPY.names.en]);
  await card(`${FUSILIERS}&army=copy`);
  assert.deepEqual(asked(), [VERSIONS_LIST], 'kept');
  await card(`${FINAL}&army=old`);
  assert.deepEqual(asked(), [VERSIONS_LIST, OLD.core, OLD.names.en]);
  await card(`${FINAL}&army=copy`);
  assert.deepEqual(asked(), [VERSIONS_LIST, COPY.core, COPY.names.en], 'dropped for old');
  // The Latest's isn't one of them: copy stays.
  await card(FINAL);
  await card(`${FINAL}&army=copy`);
  assert.deepEqual(asked(), [VERSIONS_LIST]);
});

test('links on two older versions asked for at once take turns: the second one\'s files are read once the first one\'s card is out', async () => {
  const {card, log} = site();
  const [a, b, c] = await Promise.all([card(`${FUSILIERS}&army=copy`), card(`${FUSILIERS}&army=old`), card(`${FINAL}&army=copy`)]);
  assert.deepEqual([a?.a.n, b?.a.n, c], ['83.4%', '72.2%', onCopy(FINAL)]);
  assert.deepEqual(log, [VERSIONS_LIST, VERSIONS_LIST, VERSIONS_LIST,
    COPY.core, COPY.names.en, 'engine', OLD.core, OLD.names.en, 'engine', COPY.core, COPY.names.en, 'engine']);
});

test('a version the build doesn\'t list gets no card, not the Latest\'s', async () => {
  const {card, asked} = site();
  for (const id of ['20261101T000000Z', 'test-copy', '']) {
    assert.equal(await card(`${FUSILIERS}&army=${id}`), null, id);
  }
  assert.deepEqual(asked(), [VERSIONS_LIST, VERSIONS_LIST, VERSIONS_LIST]);
});

test('a file that isn\'t JSON (index.html, the assets\' answer for a missing path) fails the card, and isn\'t kept: the next request reads it again', async () => {
  const {card, gone, asked} = site();
  gone.add(COPY.names.en);
  await assert.rejects(card(`${FUSILIERS}&army=copy`), /not an army data file/);
  gone.clear();
  assert.equal((await card(`${FUSILIERS}&army=copy`))?.a.n, '83.4%');
  assert.deepEqual(asked(), [VERSIONS_LIST, COPY.core, COPY.names.en, VERSIONS_LIST, COPY.core, COPY.names.en]);
  gone.add(VERSIONS_LIST);
  await assert.rejects(card(`${FUSILIERS}&army=copy`), /not an army data file/);
  gone.clear();
  assert.equal((await card(`${FUSILIERS}&army=copy`))?.a.n, '83.4%');
});

test('a failed turn drops the version kept before it, and the next turn goes on', async () => {
  const {card, gone, asked} = site();
  await card(`${FINAL}&army=old`);
  gone.add(COPY.core);
  const [failed, next] = await Promise.allSettled([card(`${FUSILIERS}&army=copy`), card(`${FUSILIERS}&army=old`)]);
  assert.equal(failed.status, 'rejected');
  assert.deepEqual(next.status === 'fulfilled' && next.value?.a.n, '72.2%');
  assert.deepEqual(asked(), [VERSIONS_LIST, OLD.core, OLD.names.en, VERSIONS_LIST, VERSIONS_LIST, COPY.core, COPY.names.en, OLD.core, OLD.names.en]);
});

// A turn whose request ended in the middle (its client gone) never ends:
// its read is dropped with it, as a held read that is never let go is here.
test('a turn that never ends is taken for lost after TURN_MS: the request behind it reads its own version then, and keeps it', async () => {
  const clock = fakeClock();
  const {card, hold, log, asked} = site(clock);
  hold(COPY.core);
  void card(`${FUSILIERS}&army=copy`);
  await until(() => log.includes(COPY.core));
  asked();
  const old = await card(`${FUSILIERS}&army=old`);
  assert.equal(old?.a.n, '72.2%');
  assert.ok(clock.now() >= TURN_MS && clock.now() < WAIT_MS, `waited ${clock.now()} ms`);
  assert.deepEqual(asked(), [VERSIONS_LIST, OLD.core, OLD.names.en]);
  await card(`${FINAL}&army=old`);
  assert.deepEqual(asked(), [VERSIONS_LIST], 'old kept');
});

test('a request that waits WAIT_MS for its turn has no card: its version was never read', {timeout: 10_000}, async () => {
  const clock = fakeClock();
  const {card, hold, letGo, log, asked} = site(clock);
  hold(COPY.core);
  hold(OLD.core);
  void card(`${FUSILIERS}&army=copy`);
  await until(() => log.includes(COPY.core));
  asked();
  // Both wait; once the first turn is lost the first of them takes the next
  // one, which doesn't end either.
  const second = card(`${FUSILIERS}&army=old`);
  const third = card(`${FINAL}&army=copy`);
  await assert.rejects(third, /another version was still being read after 3000 ms/);
  assert.ok(clock.now() >= WAIT_MS && clock.now() < 2 * TURN_MS, `gave up after ${clock.now()} ms`);
  assert.deepEqual(asked(), [VERSIONS_LIST, VERSIONS_LIST, OLD.core, OLD.names.en]);
  letGo(OLD.core);
  assert.equal((await second)?.a.n, '72.2%');
});

test('a turn that ends after it was taken for lost gets its own card, keeps nothing, and doesn\'t end the turn after it', async () => {
  const clock = fakeClock();
  const {card, hold, letGo, log, asked} = site(clock);
  hold(COPY.core);
  hold(OLD.core);
  const late = card(`${FUSILIERS}&army=copy`);
  await until(() => log.includes(COPY.core));
  asked();
  const next = card(`${FUSILIERS}&army=old`);
  await until(() => log.includes(OLD.core));
  // The lost turn ends while the next one reads: its own numbers, the copy's.
  letGo(COPY.core);
  assert.equal((await late)?.a.n, '83.4%');
  // The turn after it still holds: a third request waits for it, then reads
  // the copy again, as nothing kept it.
  const third = card(`${FINAL}&army=copy`);
  for (let i = 0; i < 50; i++) await clock.wait(20);
  assert.ok(!log.slice(log.indexOf(OLD.core)).includes(COPY.core), 'the third waits');
  letGo(OLD.core);
  assert.equal((await next)?.a.n, '72.2%');
  assert.deepEqual(await third, onCopy(FINAL));
  assert.deepEqual(log.filter((p) => p !== 'engine').slice(-2), [COPY.core, COPY.names.en]);
  asked();
  await card(`${FUSILIERS}&army=copy`);
  assert.deepEqual(asked(), [VERSIONS_LIST], 'the copy kept by its own turn, the third\'s');
});

// preview.js as wrangler bundles it (wrangler.jsonc): a .wasm is its compiled
// module, a font its bytes. HTMLRewriter is the runtime's: here only what
// sharePage asks of it, the tags it adds to the page's <head>.
registerHooks({
  load: (url, context, next) => (/\.(wasm|ttf)$/.test(url)
    ? {format: 'module', shortCircuit: true, source: `import {readFileSync} from 'node:fs';
const bytes = readFileSync(new URL(${JSON.stringify(url)}));
export default ${url.endsWith('.wasm') ? 'new WebAssembly.Module(bytes)' : 'bytes'};`}
    : next(url, context)),
});
class HeadTags {
  head = (/** @type {{element: (el: {append: (html: string) => void}) => void} | null} */ (null));
  on(selector, handler) {
    if (selector === 'head') this.head = handler;
    return this;
  }
  transform() {
    let html = '';
    this.head?.element({append: (tags) => { html += tags; }});
    return new Response(html);
  }
}
Object.assign(globalThis, {HTMLRewriter: HeadTags});

test('preview.js asks for a link\'s card on the site\'s files at the page\'s address, and its image is the card alone', async () => {
  const {sharePage} = await import('./preview.js');
  const {ASSETS, requests} = site();
  /** @param {string} search */
  const tags = async (search) => {
    const url = new URL(`https://infinitythecalculator.com/s${search}`);
    // A bot's request, with a condition the files' reads must not carry.
    const request = new Request(url, {headers: {'user-agent': 'Discordbot', 'if-none-match': '"0"'}});
    return (await sharePage(request, /** @type {Env} */ (/** @type {unknown} */ ({ASSETS})), url)).text();
  };
  const older = await tags(`${FUSILIERS}&army=copy`);
  assert.match(older, /<meta property="og:image:alt" content="[^"]*: 83\.4% vs 13\.3%">/);
  assert.match(older, /<meta property="og:description" content="83\.4% vs 13\.3% wins face to face · 8-16&quot; · Combi Rifle vs HMG · army data 17 Dec 2026, 18:30 UTC">/);
  const image = new URL(/<meta property="og:image" content="([^"]*)">/.exec(older)?.[1].replaceAll('&amp;', '&') ?? '');
  assert.deepEqual([image.origin, [...image.searchParams.keys()]], ['https://infinitythecalculator.com', ['card']], 'the card\'s numbers and version, no army=');
  assert.equal(decodeCard(image.searchParams.get('card'))?.ad, COPY_NAME);
  // The page, then the version's files.
  assert.deepEqual(requests.slice(1).map((r) => [r.method, r.url, [...r.headers].length]),
    [VERSIONS_LIST, COPY.core, COPY.names.en].map((path) => ['GET', `https://infinitythecalculator.com${path}`, 0]));
  assert.equal(await tags(`${FUSILIERS}&army=nope`), INDEX, 'the site\'s own preview');
});
