// The army data and the search indexes the build gives the app (vite.config.js
// armyModules), built from the tests' fixture: the versions it ships (a
// preview's and the dev server's with the test copy), and what data/army.js
// and the picker's useTrooperSearch.js load, for each language.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {splitNames, withNames} from '../army/localize.js';
import {army} from '../army/testArmy.mjs';
import {searchIndex} from '../search/indexes.js';
import {testCopyFiles} from '../../scripts/army/testCopy.mjs';
import {VERSIONS_LIST} from '../army/versions.js';

/** @type {import('../types.js').NamesFile} */
const namesEs = JSON.parse(readFileSync(new URL('../army/names.es.json', import.meta.url), 'utf8'));

// The config's own plugin, as a build runs it: told it is a build, on the
// fixture (scripts/army/source.mjs). Only resolveId, load and
// generateBundle (a check) are called, so nothing is written (the build's
// record, dist-worker/).
process.env.ARMY_DATA = 'fixture';
const {default: config, armyModules} = await import('../../vite.config.js');
const {openArmySource} = await import('../../scripts/army/source.mjs');
/** @type {any[]} */
const plugins = config.plugins ?? [];
const plugin = plugins.flat(Infinity).find((p) => p?.name === 'army-modules');
await plugin.config({}, {command: 'build'});

// The files the plugin writes as the build's (emitFile), by name.
/** @type {Map<string, string>} */
const written = new Map();
const build = {emitFile: (/** @type {{fileName: string, source: string}} */ file) => written.set(file.fileName, file.source)};

// A module as the app gets it: a .json id is JSON (Vite's JSON plugin compiles
// it, as for any .json import), any other is its code's default export.
/** @param {string} id */
async function moduleValue(id) {
  const resolved = plugin.resolveId(id);
  const code = await plugin.load.call(build, resolved);
  return resolved.endsWith('.json') ? JSON.parse(code) : (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
}
const core = await moduleValue('virtual:army-core');

test('the build ships one version of the army data, the Latest: the fixture, dated and named by army.json, and leaves none out', async () => {
  const listed = [{id: 'fixture', date: army.generatedAt.slice(0, 10), time: '15:56', version: '7.26351.308–309'}];
  assert.deepEqual(await moduleValue('virtual:army-versions'), listed);
  const code = await plugin.load.call(build, plugin.resolveId('virtual:army-versions'));
  assert.equal((await import(`data:text/javascript,${encodeURIComponent(code)}`)).dropped, 0);
  // Written as a file too, which nothing fetches while the Latest is chosen.
  assert.deepEqual(JSON.parse(/** @type {string} */ (written.get(VERSIONS_LIST.slice(1)))), listed);
});

test('the core with the English names is army.json', async () => {
  const {lang, terms, ...back} = withNames(core, await moduleValue('virtual:army-names-en'), 'en');
  assert.deepEqual(back, army);
  assert.equal(lang, 'en');
  assert.equal(terms, null);
});

test('the core with the Spanish names is army.json in Spanish, from names.es.json', async () => {
  assert.deepEqual(withNames(core, await moduleValue('virtual:army-names-es'), 'es'), withNames(splitNames(army).core, namesEs, 'es'));
});

test('each language\'s search index is built from army.json and its names file', async () => {
  assert.deepEqual(await moduleValue('virtual:search-index-en'), searchIndex(army, 'en'));
  assert.deepEqual(await moduleValue('virtual:search-index-es'), searchIndex(army, 'es', namesEs));
});

// A build with an older version: the fixture again, under an older id. The
// plugin writes each of its files as the build's (emitFile), and the list as
// a file too, and the build stops on a file the list names that isn't in it.
test('a build writes every file of an older version the list names, and the list, and stops on a file it lists and doesn\'t write', async () => {
  const fixture = await openArmySource({ARMY_DATA: 'fixture'});
  const older = {id: '20261214T090000Z', date: '2026-12-14', files: fixture.files};
  const built = armyModules({open: async () => ({...fixture, cap: 2, older: async function* () { yield older; }})});
  await built.config({}, {command: 'build'});
  /** @type {{fileName: string, source: string}[]} */
  const emitted = [];
  const code = /** @type {string} */ (await built.load.call({emitFile: (/** @type {{fileName: string, source: string}} */ file) => emitted.push(file)}, /** @type {string} */ (built.resolveId('virtual:army-versions'))));
  /** @type {import('../types.js').ArmyVersion[]} */
  const versions = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
  assert.deepEqual(versions.map(({id}) => id), ['fixture', older.id]);
  const bundle = Object.fromEntries(emitted.map((file) => [file.fileName, file]));
  assert.deepEqual(JSON.parse(bundle[VERSIONS_LIST.slice(1)].source), versions);
  const check = (/** @type {Record<string, unknown>} */ files) => built.generateBundle.call({error: (/** @type {string} */ message) => { throw new Error(message); }}, {}, files);
  await check(bundle);
  const core = /** @type {import('../types.js').ArmyVersionFiles} */ (versions[1].files).core;
  const {[core.slice(1)]: _, ...without} = bundle;
  await assert.rejects(check(without), {message: `Army data: the build lists older versions' files it doesn't write: ${core}`});
});

// The test copy (scripts/army/testCopy.mjs), as the app gets it from the
// files the list names: the copy's army.json, its core with its names.
/** @param {(path: string) => Promise<string>} read @param {import('../types.js').ArmyVersionFiles} files */
const armyOf = async (read, files) => {
  const {lang, terms, ...english} = withNames(JSON.parse(await read(files.core)), JSON.parse(await read(files.names.en)), 'en');
  return english;
};
const copyArmy = JSON.parse(testCopyFiles(await (await openArmySource({ARMY_DATA: 'fixture'})).files())['army.json']);
/** @param {string} code */
const exported = async (code) => (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;

test('a preview\'s build lists the test copy after the live one, flagged, and writes its files as an older version\'s: the copy\'s army', async () => {
  const built = armyModules({open: () => openArmySource({ARMY_DATA: 'fixture', PREVIEW: '1'})});
  await built.config({}, {command: 'build'});
  /** @type {{fileName: string, source: string}[]} */
  const emitted = [];
  /** @type {import('../types.js').ArmyVersion[]} */
  const versions = await exported(/** @type {string} */ (await built.load.call({emitFile: (/** @type {{fileName: string, source: string}} */ file) => emitted.push(file)}, /** @type {string} */ (built.resolveId('virtual:army-versions')))));
  assert.deepEqual(versions.map(({id, testCopy}) => [id, testCopy]), [['fixture', undefined], ['test-copy', true]]);
  const files = /** @type {import('../types.js').ArmyVersionFiles} */ (versions[1].files);
  assert.match(files.core, /^\/army\/test-copy\/core\.[A-Za-z0-9_-]{8}\.json$/);
  const read = async (/** @type {string} */ path) => /** @type {{source: string}} */ (emitted.find(({fileName}) => `/${fileName}` === path)).source;
  assert.deepEqual(await armyOf(read, files), copyArmy);
});

// The dev server (vite): the list names the test copy's files before
// anything is built, and its middleware answers for /army/ as the Worker
// does for a build (worker/armyFiles.js).
/** @typedef {{status: number, headers: Record<string, string>, body: string}} Answer */
/**
 * The dev server's plugin on the fixture, with its list, its middleware
 * and its log, counting how often the live data (for the plugin's modules)
 * and the test copy are built; the copy fails while `io.copyFails` says why.
 * `languages`: the source's, which the list names files in.
 */
async function devServer({languages = ['en', 'es']} = {}) {
  const source = {...await openArmySource({ARMY_DATA: 'fixture'}, {serve: true}), languages};
  const copy = /** @type {import('../../scripts/army/source.mjs').OpenVersion} */ (source.testCopy);
  const built = {live: 0, copy: 0};
  const io = {copyFails: /** @type {string | null} */ (null)};
  const dev = armyModules({open: async () => ({
    ...source,
    files: async () => { built.live++; return source.files(); },
    testCopy: {...copy, files: async () => {
      built.copy++;
      if (io.copyFails) throw new Error(io.copyFails);
      return copy.files();
    }},
  })});
  await dev.config({}, {command: 'serve'});
  /** @type {string[]} */
  const warnings = [];
  await dev.configResolved(/** @type {any} */ ({logger: {info: () => {}, warn: (/** @type {string} */ line) => warnings.push(line)}}));
  /** @type {import('../types.js').ArmyVersion[]} */
  const versions = await exported(/** @type {string} */ (await dev.load(/** @type {string} */ (dev.resolveId('virtual:army-versions')))));
  /** @type {(req: {url: string, method: string}, res: unknown, next: (e?: unknown) => void) => void} */
  let middleware = () => {};
  dev.configureServer(/** @type {any} */ ({middlewares: {use: (/** @type {typeof middleware} */ m) => { middleware = m; }}}));
  /** @param {string} url @returns {Promise<Answer | 'next'>} */
  const get = (url, method = 'GET') => new Promise((resolve, reject) => {
    const res = {
      status: 0, headers: {}, body: '',
      writeHead(/** @type {number} */ status, /** @type {Record<string, string>} */ headers) { Object.assign(res, {status, headers}); return res; },
      end(/** @type {string} */ body) { resolve({...res, body}); },
    };
    middleware({url, method}, res, (e) => (e ? reject(e) : resolve('next')));
  });
  const answer = async (/** @type {string} */ url, method = 'GET') => /** @type {Answer} */ (await get(url, method));
  const files = /** @type {import('../types.js').ArmyVersionFiles} */ (versions[1].files);
  return {versions, files, built, io, warnings, get, answer, listed: [files.core, ...Object.values(files.names), ...Object.values(files.search)]};
}

test('the dev server lists the test copy without building it, then serves each of its files as JSON, built on the first request; any other path under /army/ is a 404, never index.html, and builds nothing', async () => {
  const {versions, files, built, get, answer, listed} = await devServer();
  assert.deepEqual(versions.map(({id, testCopy}) => [id, testCopy]), [['fixture', undefined], ['test-copy', true]]);
  // The list names both from the live army, as the app's modules build it.
  assert.deepEqual(versions.map(({time, version}) => [time, version]), [['15:56', '7.26351.308–309'], ['15:56', '7.26351.308–309']]);
  assert.deepEqual(built, {live: 1, copy: 0}, 'the list builds the live one, not the copy');
  // Another tag (a file of the server's last start), another name, the folder.
  for (const path of [files.core.replace(/\.[^.]+\.json$/, '.AAAAAAAA.json'), '/army/test-copy/x.json', '/army/fixture/core.json', '/army/']) {
    const {status, headers} = await answer(path);
    assert.deepEqual([status, headers['cache-control']], [404, 'no-store'], path);
  }
  // A method but GET or HEAD, on a file or not, as the assets answer it.
  for (const path of [files.core, '/army/x.json']) {
    const {status, headers} = await answer(path, 'POST');
    assert.deepEqual([status, headers.allow, headers['cache-control']], [405, 'GET, HEAD', 'no-store'], path);
  }
  assert.deepEqual(built, {live: 1, copy: 0}, 'a path the list doesn\'t name builds nothing');
  for (const path of listed) {
    const {status, headers, body} = await answer(path);
    assert.deepEqual([status, headers['content-type']], [200, 'application/json'], path);
    JSON.parse(body);
  }
  assert.equal((await answer(files.core, 'HEAD')).status, 200);
  // The copy built once for all its files; the live data once, for the
  // list and the modules (the copy reads its files as source.mjs built
  // them, once for both: source.test.mjs).
  assert.deepEqual(built, {live: 1, copy: 1});
  assert.deepEqual(await armyOf(async (path) => (await answer(path)).body, files), copyArmy);
  // A file with a query is the file; any other path is Vite's.
  assert.equal((await answer(`${files.core}?t=1`)).status, 200);
  assert.equal(await get('/'), 'next');
  assert.equal(await get('/src/army/army.json'), 'next');
  assert.equal(await get('/armyx/core.json'), 'next');
});

// The pipeline builds the languages it knows (buildArmy.js LANGUAGES), and
// a manifest may list one it no longer does.
test('a file the dev server lists in a language the build doesn\'t make is a 404, as the others are files', async () => {
  const {files, answer} = await devServer({languages: ['en', 'es', 'fr']});
  assert.deepEqual([(await answer(files.names.fr)).status, (await answer(files.search.fr)).status], [404, 404]);
  assert.deepEqual([(await answer(files.names.es)).status, (await answer(files.core)).status], [200, 200]);
});

// As a preview's build leaves it out (scripts/army/versions.mjs), and says so.
test('when the test copy can\'t be made, the dev server answers each of its files with a 500 that says why, as text, says it once in the log, and tries again on the next request', async () => {
  const {files, built, io, warnings, answer, listed} = await devServer();
  io.copyFails = 'The test copy has no faction 102 to leave out';
  const why = 'Army data: the test copy can\'t be made: The test copy has no faction 102 to leave out';
  for (const path of listed) {
    const {status, headers, body} = await answer(path);
    assert.deepEqual([status, headers['content-type'], headers['cache-control'], body], [500, 'text/plain', 'no-store', why], path);
  }
  assert.deepEqual(warnings, [why]);
  assert.equal((await answer('/army/test-copy/x.json')).status, 404);
  assert.equal(built.copy, listed.length);
  io.copyFails = null;
  const {status, body} = await answer(files.core);
  assert.equal(status, 200);
  JSON.parse(body);
});
