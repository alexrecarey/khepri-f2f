// The army data and the search indexes the build gives the app (vite.config.js
// armyModules), built from the tests' fixture: the versions it ships, and
// what data/army.js and the picker's useTrooperSearch.js load, for each
// language. Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {splitNames, withNames} from '../army/localize.js';
import {army} from '../army/testArmy.mjs';
import {searchIndex} from '../search/indexes.js';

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

// A module as the app gets it: a .json id is JSON (Vite's JSON plugin compiles
// it, as for any .json import), any other is its code's default export.
/** @param {string} id */
async function moduleValue(id) {
  const resolved = plugin.resolveId(id);
  const code = await plugin.load(resolved);
  return resolved.endsWith('.json') ? JSON.parse(code) : (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
}
const core = await moduleValue('virtual:army-core');

test('the build ships one version of the army data, the Latest: the fixture, dated by army.json', async () => {
  assert.deepEqual(await moduleValue('virtual:army-versions'), [{id: 'fixture', date: army.generatedAt.slice(0, 10)}]);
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
// plugin writes each of its files as the build's (emitFile), and the build
// stops on a file the list names that isn't in it.
test('a build writes every file of an older version the list names, and stops on one it lists and doesn\'t write', async () => {
  const fixture = await openArmySource({ARMY_DATA: 'fixture'});
  const older = {id: '20261214T090000Z', date: '2026-12-14', files: fixture.files};
  const built = armyModules({open: async () => ({...fixture, cap: 2, older: async function* () { yield older; }})});
  await built.config({}, {command: 'build'});
  /** @type {{fileName: string}[]} */
  const emitted = [];
  const code = /** @type {string} */ (await built.load.call({emitFile: (/** @type {{fileName: string}} */ file) => emitted.push(file)}, /** @type {string} */ (built.resolveId('virtual:army-versions'))));
  /** @type {import('../types.js').ArmyVersion[]} */
  const versions = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
  assert.deepEqual(versions.map(({id}) => id), ['fixture', older.id]);
  const bundle = Object.fromEntries(emitted.map((file) => [file.fileName, file]));
  const check = (/** @type {Record<string, unknown>} */ files) => built.generateBundle.call({error: (/** @type {string} */ message) => { throw new Error(message); }}, {}, files);
  await check(bundle);
  const core = /** @type {import('../types.js').ArmyVersionFiles} */ (versions[1].files).core;
  const {[core.slice(1)]: _, ...without} = bundle;
  await assert.rejects(check(without), {message: `Army data: the build lists older versions' files it doesn't write: ${core}`});
});
