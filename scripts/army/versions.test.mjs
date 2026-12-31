// Run with: yarn test:js
// An older version of the army data as a build ships it (versions.mjs): its
// files, made from the tests' fixture, and the order versions are built in.
// Which snapshots are older versions: source.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {splitNames, withNames} from '../../src/army/localize.js';
import {army} from '../../src/army/testArmy.mjs';
import {searchIndex} from '../../src/search/indexes.js';
import {VERSIONS_DIR, VERSIONS_LIST} from '../../src/army/versions.js';
import {r2Store} from './r2.mjs';
import {VERSION_CAP, VERSION_TRIES} from './source.mjs';
import {TEST_COPY, TEST_COPY_ID, testCopy} from './testCopy.mjs';
import {VERSIONS_CACHE, buildVersions, devVersions, missingFiles, releaseOf, serveTag, shortRange, versionFiles, versionsListFile, versionsModule} from './versions.mjs';

/** @type {import('../../src/types.js').NamesFile} */
const namesEs = JSON.parse(readFileSync(new URL('../../src/army/names.es.json', import.meta.url), 'utf8'));
// The fixture as vite.config.js loadArmyData reads a version.
/** @param {Record<string, import('../../src/types.js').NamesFile>} [names] */
const armyData = (names = {es: namesEs}) => ({army, names, split: splitNames(army), searchIndex});
const ID = '20261214T090000Z';
// What names the fixture besides its date, as a version built from it has it.
const RELEASE = {time: '15:56', version: '7.26351.308–309'};
// The live version, as vite.config.js armyData builds it: the fixture.
const builtLive = async () => armyData();

test('a version is named from its built army: Corvus Belli\'s version (the lowest and highest of its armies\') and the time it was fetched, in UTC', () => {
  assert.equal(army.generatedAt, '2026-12-17T15:56:16.834Z');
  assert.deepEqual(releaseOf(army), RELEASE);
  assert.deepEqual(versionFiles(ID, armyData()).release, RELEASE);
  // A fetch written with another offset is the same time in UTC.
  assert.equal(releaseOf({...army, generatedAt: '2026-12-17T16:56:16+01:00'}).time, '15:56');
});

// A phone's select shows the whole name (the army-versions review, finding 7).
test('a range of Corvus Belli\'s versions writes the start its ends share once', () => {
  assert.equal(shortRange(['7.26351.308', '7.26351.309']), '7.26351.308–309');
  assert.equal(shortRange(['7.26351.308', '7.26352.1']), '7.26351.308–26352.1');
  assert.equal(shortRange(['7.26351.308', '8.0.0']), '7.26351.308–8.0.0');
  assert.equal(shortRange(['7.26351.308', '7.26351.308']), '7.26351.308');
});

// What follows the dash stands for as many parts at the end: with ends of
// different depth, a shortened name would read as another version.
test('a range whose ends have a different number of parts writes both in full', () => {
  assert.equal(shortRange(['7.26351', '7.26351.1']), '7.26351–7.26351.1'); // not 7.26351–1, which reads as 7.1
  assert.equal(shortRange(['7.26351.308', '7.26352']), '7.26351.308–7.26352'); // not 7.26351.308–26352
  assert.equal(shortRange(['7.26351.308', '7.26351.308.1']), '7.26351.308–7.26351.308.1');
});

test('the app\'s module: the list, and how many older snapshots the build left out, not counting the test copy', async () => {
  const listed = [{id: 'fixture', date: '2026-12-17', ...RELEASE}];
  const code = versionsModule(listed, [{id: 'a', error: 'x'}, {id: 'b', error: 'y'}, {id: TEST_COPY_ID, error: 'z', testCopy: true}]);
  const module = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  assert.deepEqual(module.default, listed);
  assert.equal(module.dropped, 2);
  assert.equal((await import(`data:text/javascript,${encodeURIComponent(versionsModule(listed))}`)).dropped, 0);
});

test('the list as a file: at VERSIONS_LIST, the list the module exports', () => {
  const listed = [{id: 'fixture', date: '2026-12-17', ...RELEASE}, {id: ID, date: '2026-12-14', ...RELEASE, files: versionFiles(ID, armyData()).files}];
  const {fileName, text} = versionsListFile(listed);
  assert.equal(`/${fileName}`, VERSIONS_LIST);
  assert.deepEqual(JSON.parse(text), listed);
});

/** @param {Pick<ReturnType<typeof versionFiles>, 'assets'>} built */
const texts = ({assets}) => new Map(assets.map(({fileName, text}) => [fileName, text]));

test('an older version\'s files hold what the live modules do: the core with each language\'s names is army.json in it, and each search index is its language\'s', () => {
  const built = versionFiles(ID, armyData());
  const files = texts(built);
  const read = (/** @type {string} */ path) => JSON.parse(/** @type {string} */ (files.get(path.slice(1))));
  const core = read(built.files.core);
  const {lang, terms, ...english} = withNames(core, read(built.files.names.en), 'en');
  assert.deepEqual(english, army);
  assert.deepEqual(withNames(core, read(built.files.names.es), 'es'), withNames(splitNames(army).core, namesEs, 'es'));
  assert.deepEqual(read(built.files.search.en), searchIndex(army, 'en'));
  assert.deepEqual(read(built.files.search.es), searchIndex(army, 'es', namesEs));
  // Each is under /army/<id>/, named by what it is and its hash, minified.
  assert.deepEqual(Object.keys(built.files.names), ['en', 'es']);
  for (const path of [built.files.core, ...Object.values(built.files.names), ...Object.values(built.files.search)]) {
    assert.match(path, /^\/army\/20261214T090000Z\/(core|names\.(en|es)|search\.(en|es))\.[A-Za-z0-9_-]{8}\.json$/);
  }
  assert.equal(built.assets.length, 5);
  assert.ok(built.assets.every(({text}) => !text.includes('\n')), 'minified');
});

test('a file\'s name changes with its content, and only then', () => {
  const before = versionFiles(ID, armyData());
  assert.deepEqual(versionFiles(ID, armyData()), before, 'the same data, the same names');
  // One Spanish unit renamed: its names file and its index change, nothing else.
  const [unit] = Object.keys(namesEs.units ?? {});
  const renamed = {...namesEs, units: {...namesEs.units, [unit]: {...namesEs.units?.[unit], name: 'Otro nombre'}}};
  const after = versionFiles(ID, armyData({es: /** @type {import('../../src/types.js').NamesFile} */ (renamed)}));
  const name = (/** @type {string} */ path) => path.replace(/\.[^.]+\.json$/, '');
  const pairs = before.assets.map((b, i) => [b, after.assets[i]]);
  assert.deepEqual(pairs.filter(([b, a]) => b.fileName !== a.fileName).map(([b]) => name(b.fileName)), ['army/20261214T090000Z/names.es', 'army/20261214T090000Z/search.es']);
  for (const [b, a] of pairs) assert.equal(b.fileName === a.fileName, b.text === a.text, b.fileName);
});

test('the service worker keeps a version\'s file, and only that: a 200 that is JSON, under VERSIONS_DIR', async () => {
  // Each function as the service worker has it: its text, made again where
  // nothing of this module is in scope.
  const inServiceWorker = (/** @type {Function} */ f) => new Function(`return ${f}`)();
  const urlPattern = inServiceWorker(VERSIONS_CACHE.urlPattern);
  const at = (/** @type {string} */ path) => ({url: new URL(`https://example.com${path}`)});
  const {files} = versionFiles(ID, armyData());
  for (const path of [files.core, ...Object.values(files.names), ...Object.values(files.search)]) assert.ok(urlPattern(at(path)), path);
  assert.ok(urlPattern(at(`/${VERSIONS_DIR}/x`)));
  assert.ok(!urlPattern(at('/assets/army-core-AbCd1234.js')));
  // The list changes under its name: a copy kept would be the first build's.
  assert.ok(!urlPattern(at(VERSIONS_LIST)));
  const cacheWillUpdate = inServiceWorker(VERSIONS_CACHE.options.plugins[0].cacheWillUpdate);
  const json = new Response('{}', {headers: {'content-type': 'application/json'}});
  assert.equal(await cacheWillUpdate({response: json}), json);
  const charset = new Response('{}', {headers: {'content-type': 'application/json; charset=utf-8'}});
  assert.equal(await cacheWillUpdate({response: charset}), charset);
  // index.html, the site's answer for any other path it has no file for, and a 404.
  assert.equal(await cacheWillUpdate({response: new Response('<!doctype html>', {headers: {'content-type': 'text/html; charset=utf-8'}})}), null);
  assert.equal(await cacheWillUpdate({response: new Response('Not found', {status: 404, headers: {'content-type': 'application/json'}})}), null);
});

// A source as source.mjs opens it, with its older versions given here.
/**
 * @param {import('./source.mjs').OpenVersion[]} older
 * @param {{broken?: string[], cap?: number, taken?: string[], testCopy?: import('./source.mjs').OpenVersion | null}} [how] broken: ids whose
 *   manifest can't be read, before the others; cap: the build's (VERSION_CAP);
 *   taken: each id the build takes, as it takes it; testCopy: a preview's
 * @returns {import('./source.mjs').OpenSource}
 */
const sourceOf = (older, {broken = [], cap = VERSION_CAP.build, taken = [], testCopy = null} = {}) => ({
  id: '20261221T111622Z',
  date: '2026-12-21',
  label: 'snapshot 20261221T111622Z (R2 khepri-army)',
  builtFrom: {data: 'r2', snapshot: '20261221T111622Z'},
  files: async () => ({}),
  cap,
  languages: ['en', 'es'],
  older: async function* (onBroken) {
    taken.push('list');
    for (const id of broken) onBroken(id, new Error(`raw/${id}/manifest.json: fetchedAt: Invalid type`));
    for (const version of older) {
      taken.push(version.id);
      yield version;
    }
  },
  testCopy,
});
/** @param {string} id @param {string} date */
const older = (id, date) => ({id, date, files: async () => ({})});

test('buildVersions: the live one, then each older one built in turn; one that doesn\'t build, or whose manifest can\'t be read, is left out and recorded', async () => {
  /** @type {string[]} */
  const log = [];
  let clock = 0;
  const {versions, assets, builtFrom} = await buildVersions(sourceOf([older(ID, '2026-12-14'), older('20261207T090000Z', '2026-12-07')], {broken: ['20261130T090000Z']}), {
    live: async () => { log.push('live'); return armyData(); },
    build: async (version) => {
      log.push(`build ${version.id}`);
      if (version.id !== ID) throw new Error(`Army snapshot ${version.id} doesn't build:\n1 problem(s)`);
      clock += 9500;
      return versionFiles(version.id, armyData());
    },
    log: (line) => log.push(line),
    warn: (line) => log.push(`warn ${line}`),
    now: () => clock,
  });
  assert.deepEqual(versions.map(({id, date, time, version, files}) => [id, date, time, version, Boolean(files)]), [
    ['20261221T111622Z', '2026-12-21', RELEASE.time, RELEASE.version, false], [ID, '2026-12-14', RELEASE.time, RELEASE.version, true]]);
  assert.equal(assets.length, 5);
  assert.deepEqual(builtFrom, {data: 'r2', snapshot: '20261221T111622Z', older: [ID], dropped: [
    {id: '20261130T090000Z', error: 'raw/20261130T090000Z/manifest.json: fetchedAt: Invalid type'},
    {id: '20261207T090000Z', error: 'Army snapshot 20261207T090000Z doesn\'t build:\n1 problem(s)'},
  ], testCopy: false});
  // The live one is built first, to name it.
  assert.deepEqual(log, [
    'live',
    'warn Army data: older version 20261130T090000Z left out: raw/20261130T090000Z/manifest.json: fetchedAt: Invalid type',
    `build ${ID}`, `Army data: older version ${ID} (2026-12-14) built in 9.5 s`,
    'build 20261207T090000Z', 'warn Army data: older version 20261207T090000Z left out: Army snapshot 20261207T090000Z doesn\'t build:\n1 problem(s)',
  ]);
});

test('buildVersions: a live one that doesn\'t build stops it before any older one is built', async () => {
  /** @type {string[]} */
  const built = [];
  await assert.rejects(buildVersions(sourceOf([older(ID, '2026-12-14')]), {
    live: async () => { throw new Error('Army snapshot 20261221T111622Z doesn\'t build:\n2 problem(s)'); },
    build: async (version) => { built.push(version.id); return versionFiles(version.id, armyData()); },
  }), /^Error: Army snapshot 20261221T111622Z doesn't build/);
  assert.deepEqual(built, []);
});

test('buildVersions with no older version builds no other: the list is the live one, named from its army', async () => {
  let asked = 0;
  const {versions, assets, builtFrom} = await buildVersions(sourceOf([]), {
    live: async () => { asked++; return armyData(); },
    build: async () => { throw new Error('not asked'); },
  });
  assert.deepEqual(versions, [{id: '20261221T111622Z', date: '2026-12-21', ...RELEASE}]);
  assert.deepEqual(assets, []);
  assert.deepEqual(builtFrom, {data: 'r2', snapshot: '20261221T111622Z', older: [], dropped: [], testCopy: false});
  // The modules that need the live data share this build (vite.config.js armyData).
  assert.equal(asked, 1);
});

// Older versions with a day's ids, newest first, from the 20th down; those
// named in `failing` don't build.
const days = (/** @type {number} */ n) => Array.from({length: n}, (_, i) => older(`202612${String(20 - i).padStart(2, '0')}T090000Z`, `2026-12-${String(20 - i).padStart(2, '0')}`));
/** @param {Set<string>} failing */
const buildingBut = (failing) => async (/** @type {import('./source.mjs').OpenVersion} */ version) => {
  if (failing.has(version.id)) throw new Error(`Army snapshot ${version.id} doesn't build:\n1 problem(s)`);
  return {files: {core: `/army/${version.id}/core.json`, names: {}, search: {}}, assets: [], release: RELEASE};
};

test('buildVersions ships the cap in versions that build: one left out is made up for with the next older one, and no more is read', async () => {
  const [a, b, c, d, e] = days(5);
  /** @type {string[]} */
  const taken = [];
  const {versions, builtFrom} = await buildVersions(sourceOf([a, b, c, d, e], {cap: 4, taken}), {live: builtLive, build: buildingBut(new Set([b.id]))});
  assert.deepEqual(versions.map(({id}) => id), ['20261221T111622Z', a.id, c.id, d.id]);
  assert.deepEqual(builtFrom.dropped.map(({id}) => id), [b.id]);
  assert.deepEqual(taken, ['list', a.id, b.id, c.id, d.id], 'e not taken: its manifest isn\'t read');
});

test('buildVersions builds VERSION_TRIES times the cap at most, the live one and those that fail included: a run of broken snapshots ends it', async () => {
  assert.equal(VERSION_TRIES, 2);
  const cap = VERSION_CAP.preview;
  const [a, b, c, d] = days(4);
  // The live one and three that don't build: four builds, so d isn't built,
  // nor its manifest read.
  /** @type {string[]} */
  const taken = [];
  const run = await buildVersions(sourceOf([a, b, c, d], {cap, taken}), {live: builtLive, build: buildingBut(new Set([a.id, b.id, c.id]))});
  assert.deepEqual(run.versions.map(({id}) => id), ['20261221T111622Z']);
  assert.deepEqual(run.builtFrom.dropped.map(({id}) => id), [a.id, b.id, c.id]);
  assert.deepEqual(taken, ['list', a.id, b.id, c.id]);
});

test('buildVersions: a manifest that can\'t be read costs no build, so a run of them doesn\'t keep a good older one out', async () => {
  // The review of PR #151's case: a preview, the live one, six folders whose
  // manifest is {}, then one that builds. All six are read before it anyway.
  const broken = days(6).map(({id}) => id);
  const a = older(ID, '2026-12-14');
  /** @type {string[]} */
  const built = [];
  const run = await buildVersions(sourceOf([a], {cap: VERSION_CAP.preview, broken}), {
    live: builtLive,
    build: async (version) => { built.push(version.id); return buildingBut(new Set())(version); },
  });
  assert.deepEqual(run.versions.map(({id}) => id), ['20261221T111622Z', a.id]);
  assert.deepEqual(run.builtFrom.dropped.map(({id}) => id), broken);
  assert.deepEqual(built, [a.id]);
});

test('buildVersions with a cap of 1 (the dev server) doesn\'t list the older ones', async () => {
  /** @type {string[]} */
  const taken = [];
  const {versions} = await buildVersions(sourceOf(days(2), {cap: VERSION_CAP.serve, taken}), {live: builtLive, build: buildingBut(new Set())});
  assert.deepEqual(versions.map(({id}) => id), ['20261221T111622Z']);
  assert.deepEqual(taken, []);
});

// A preview's source: the test copy, its files made from army.json (the
// fixture's, as the live one).
const copy = testCopy({date: '2026-12-21'}, async () => ({'army.json': JSON.stringify(army), 'names.es.json': JSON.stringify(namesEs)}));

test('buildVersions builds the test copy last, as an older one, past the cap, and lists it flagged as the test copy', async () => {
  const [a, b] = days(2);
  /** @type {string[]} */
  const log = [];
  const {versions, assets, builtFrom} = await buildVersions(sourceOf([a, b], {cap: VERSION_CAP.preview, testCopy: copy}), {
    live: async () => { log.push('live'); return armyData(); },
    build: async (version) => {
      log.push(`build ${version.id}`);
      const files = await version.files();
      const built = JSON.parse(files['army.json'] ?? JSON.stringify(army));
      return versionFiles(version.id, {army: built, names: {es: namesEs}, split: splitNames(built), searchIndex});
    },
    log: (line) => log.push(line.replace(/[\d.]+ s$/, '<time>')),
  });
  assert.deepEqual(versions.map(({id, testCopy}) => [id, testCopy]), [['20261221T111622Z', undefined], [a.id, undefined], [TEST_COPY_ID, true]]);
  assert.deepEqual(log, ['live', `build ${a.id}`, `Army data: older version ${a.id} (${a.date}) built in <time>`, `build ${TEST_COPY_ID}`, 'Army data: the test copy (2026-12-21) built in <time>']);
  // Its files are an older version's, under /army/test-copy/: the copy's army.
  const files = /** @type {import('../../src/types.js').ArmyVersionFiles} */ (versions[2].files);
  const core = JSON.parse(/** @type {string} */ (texts({assets}).get(files.core.slice(1))));
  assert.equal(core.factions[TEST_COPY.sectorial], undefined);
  assert.equal(Object.keys(core.factions).length, Object.keys(army.factions).length - 1);
  assert.deepEqual(builtFrom, {data: 'r2', snapshot: '20261221T111622Z', older: [a.id], dropped: [], testCopy: true});
});

test('buildVersions leaves out a test copy that can\'t be made, as an older version, and says so', async () => {
  /** @type {string[]} */
  const warnings = [];
  const broken = testCopy({date: '2026-12-21'}, async () => ({'army.json': JSON.stringify({...army, units: []})}));
  const {versions, builtFrom} = await buildVersions(sourceOf([], {testCopy: broken}), {
    live: builtLive,
    build: async (version) => { await version.files(); throw new Error('not reached'); },
    warn: (line) => warnings.push(line),
  });
  assert.deepEqual(versions.map(({id}) => id), ['20261221T111622Z']);
  assert.equal(builtFrom.testCopy, false);
  assert.deepEqual(builtFrom.dropped.map(({id, testCopy}) => [id, testCopy]), [[TEST_COPY_ID, true]]);
  assert.match(warnings[0], /^Army data: the test copy left out: The test copy has no faction 102 to leave out, or no unit 1 outside it/);
});

test('the dev server lists the test copy without building it, its files named by the server\'s tag, in the live one\'s languages: as versionFiles names them with that tag; both named from the live army', () => {
  let asked = 0;
  const unbuilt = testCopy({date: '2026-12-21'}, async () => { asked++; return {}; });
  const listed = devVersions(/** @type {import('./versions.mjs').DevSource} */ (sourceOf([], {cap: VERSION_CAP.serve, testCopy: unbuilt})), 'AbCd1234', army);
  assert.equal(asked, 0);
  assert.deepEqual(listed.map(({id, date, time, version, testCopy}) => [id, date, time, version, testCopy]), [
    ['20261221T111622Z', '2026-12-21', RELEASE.time, RELEASE.version, undefined], [TEST_COPY_ID, '2026-12-21', RELEASE.time, RELEASE.version, true]]);
  const built = versionFiles(TEST_COPY_ID, armyData(), () => 'AbCd1234');
  assert.deepEqual(listed[1].files, built.files);
  assert.equal(built.files.core, '/army/test-copy/core.AbCd1234.json');
});

// A start's files are new names: the dev server's service worker keeps a
// file by its name (VERSIONS_CACHE, CacheFirst), and a restart may build
// other files.
test('the dev server\'s tag is new at each start, from the clock, and has a hash\'s form', () => {
  const at = (/** @type {number} */ ms) => serveTag(() => ms);
  assert.match(at(1767000000000), /^[A-Za-z0-9_-]{8}$/);
  assert.equal(at(1767000000000), at(1767000000000));
  assert.notEqual(at(1767000000000), at(1767000000001));
});

// R2's errors as r2Store throws them, after its retries.
/** @param {() => Response} answer */
const r2Error = (answer) => r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'},
  {fetch: /** @type {typeof fetch} */ (async () => answer()), wait: async () => {}}).get('raw/20261219T090000Z/units/es/104.json').then(() => assert.fail('no error'), (e) => e);
const refused = () => new Response('<Error><Code>AccessDenied</Code></Error>', {status: 403, statusText: 'Forbidden'});
const unavailable = () => new Response('<Error><Code>InternalError</Code></Error>', {status: 500, statusText: 'Internal Server Error'});
const down = () => { throw new TypeError('fetch failed', {cause: new Error('getaddrinfo ENOTFOUND')}); };
const missing = () => new Response('<Error><Code>NoSuchKey</Code></Error>', {status: 404});

test('buildVersions stops on R2 failing while it copies an older version (refused, failing, out of reach); a file missing from R2 leaves that version out', async () => {
  const [a, b] = days(2);
  for (const answer of [refused, unavailable, down]) {
    const error = await r2Error(answer);
    await assert.rejects(buildVersions(sourceOf([a, b]), {live: builtLive, build: async () => { throw error; }}), (e) => e === error, error.message);
  }
  const notThere = await r2Error(missing);
  /** @type {string[]} */
  const built = [];
  const {versions, builtFrom} = await buildVersions(sourceOf([a, b]), {
    live: builtLive,
    build: async (version) => {
      built.push(version.id);
      if (version.id === a.id) throw notThere;
      return buildingBut(new Set())(version);
    },
  });
  assert.deepEqual(versions.map(({id}) => id), ['20261221T111622Z', b.id]);
  assert.deepEqual(builtFrom.dropped, [{id: a.id, error: 'raw/20261219T090000Z/units/es/104.json is not in R2 khepri-army'}]);
});

test('missingFiles: the files the list names that the build didn\'t write', () => {
  const built = versionFiles(ID, armyData());
  const versions = [{id: '20261221T111622Z', date: '2026-12-21', ...RELEASE}, {id: ID, date: '2026-12-14', ...RELEASE, files: built.files}];
  const written = built.assets.map(({fileName}) => fileName);
  assert.deepEqual(missingFiles(versions, [...written, 'index.html']), []);
  assert.deepEqual(missingFiles(versions, written.filter((name) => !name.includes('/search.es.'))), [built.files.search.es]);
  assert.deepEqual(missingFiles(versions, []).length, 5);
});
