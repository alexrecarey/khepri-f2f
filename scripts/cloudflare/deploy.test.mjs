import assert from 'node:assert/strict';
import test from 'node:test';
import {openArmySource} from '../army/source.mjs';
import {buildVersions} from '../army/versions.mjs';
import {army} from '../../src/army/testArmy.mjs';
import {deployMessage} from './deploy.mjs';

// The live version as buildVersions has it built, which names it.
const builtLive = async () => ({army});

const SHA = '3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6';
// The records a build writes (vite.config.js): JSON of the builtFrom its
// versions give (scripts/army/versions.mjs buildVersions), the source's
// with the older versions it built and those it left out.
const record = (/** @type {Pick<import('../army/source.mjs').BuiltFrom, 'data' | 'snapshot'> & Partial<import('../army/source.mjs').BuiltFrom>} */ builtFrom) => `${JSON.stringify({older: [], dropped: [], testCopy: false, ...builtFrom})}\n`;
const R2 = record({data: 'r2', snapshot: '20261217T155616Z'});

test('a deploy names the commit and the snapshot the build built from R2', () => {
  assert.equal(deployMessage(SHA, R2), '3c8e386 army 20261217T155616Z');
  assert.equal(deployMessage(SHA, R2, {preview: true}), '3c8e386 army 20261217T155616Z');
});

test('a deploy counts the older versions the build made too, and those it left out', () => {
  const older = ['20261210T052300Z', '20261203T052300Z'];
  const dropped = [{id: '20261126T052300Z', error: 'Army snapshot 20261126T052300Z doesn\'t build:\n...'}];
  assert.equal(deployMessage(SHA, record({data: 'r2', snapshot: '20261217T155616Z', older, dropped})), '3c8e386 army 20261217T155616Z +2 older, 1 dropped');
  assert.equal(deployMessage(SHA, record({data: 'r2', snapshot: '20261217T155616Z', older: older.slice(0, 1)})), '3c8e386 army 20261217T155616Z +1 older');
  assert.equal(deployMessage(SHA, record({data: 'r2', snapshot: '20261217T155616Z', dropped}), {preview: true}), '3c8e386 army 20261217T155616Z, 1 dropped');
});

// The build stopped already without the key (ARMY_DATA=r2); this is the
// deploy's own stop, for a build that wasn't build:production, whatever
// copy of R2 .cache holds from an earlier build.
test('production refuses a build from the fixture, or from any folder', async () => {
  const {builtFrom} = await buildVersions(await openArmySource({ARMY_DATA: 'fixture'}), {live: builtLive, build: async () => { throw new Error('the fixture is one version'); }});
  const fixture = `${JSON.stringify(builtFrom)}\n`;
  assert.equal(fixture, '{"data":"fixture","older":[],"dropped":[],"testCopy":false}\n');
  assert.throws(() => deployMessage(SHA, fixture), /only a build from R2's live snapshot, and dist\/ was built from the tests' fixture \(dist-worker\/army-source\.json\): build it with yarn build:production/);
  assert.throws(() => deployMessage(SHA, record({data: '.cache/army-r2', snapshot: '20261217T155616Z'})), /built from \.cache\/army-r2 /);
  assert.throws(() => deployMessage(SHA, record({data: 'r2'})), /only a build from R2's live snapshot/);
});

// The build adds it only with PREVIEW=1, which build:production empties
// (scripts/army/source.test.mjs): a build for production made another way
// with PREVIEW=1 stops here.
test('production refuses a build with the test copy, even from R2\'s live snapshot; a preview\'s message says it has one', async () => {
  const withCopy = record({data: 'r2', snapshot: '20261217T155616Z', testCopy: true});
  assert.throws(() => deployMessage(SHA, withCopy), /^Error: Production deploys no test copy of the army data, and dist\/ has one, as a preview's build does \(PREVIEW=1, dist-worker\/army-source\.json\): build it with yarn build:production$/);
  assert.equal(deployMessage(SHA, withCopy, {preview: true}), '3c8e386 army 20261217T155616Z +test copy');
  const dropped = [{id: '20261126T052300Z', error: '...'}];
  assert.equal(deployMessage(SHA, record({data: 'r2', snapshot: '20261217T155616Z', older: ['20261210T052300Z'], dropped, testCopy: true}), {preview: true}), '3c8e386 army 20261217T155616Z +1 older +test copy, 1 dropped');
  // What a preview's build of the fixture records.
  const {builtFrom} = await buildVersions(await openArmySource({PREVIEW: '1'}), {live: builtLive, build: async (version) => ({files: {core: `/army/${version.id}/core.json`, names: {}, search: {}}, assets: [], release: {time: '09:00', version: '7.0.0'}})});
  assert.equal(deployMessage(SHA, JSON.stringify(builtFrom), {preview: true}), '3c8e386 army fixture +test copy');
  assert.throws(() => deployMessage(SHA, record({data: 'r2', snapshot: '20261217T155616Z', testCopy: /** @type {any} */ ('yes')})));
});

test('a preview\'s message says it left the test copy out, apart from the snapshots it left out', async () => {
  const copy = {id: 'test-copy', error: 'The test copy has no faction 102 to leave out, or no unit 1 outside it: ...', testCopy: /** @type {const} */ (true)};
  const snapshot = {id: '20261126T052300Z', error: '...'};
  const at = (/** @type {import('../army/source.mjs').BuiltFrom['dropped']} */ dropped) => deployMessage(SHA, record({data: 'r2', snapshot: '20261217T155616Z', older: ['20261210T052300Z'], dropped}), {preview: true});
  assert.equal(at([copy]), '3c8e386 army 20261217T155616Z +1 older, test copy dropped');
  assert.equal(at([snapshot, copy]), '3c8e386 army 20261217T155616Z +1 older, 1 dropped, test copy dropped');
  // What a preview's build records of a copy it couldn't make.
  const {builtFrom} = await buildVersions(await openArmySource({PREVIEW: '1'}), {live: builtLive, build: async () => { throw new Error('no faction 102'); }});
  assert.deepEqual(builtFrom.dropped, [{id: 'test-copy', error: 'no faction 102', testCopy: true}]);
  assert.equal(deployMessage(SHA, JSON.stringify(builtFrom), {preview: true}), '3c8e386 army fixture, test copy dropped');
  assert.throws(() => at([{...snapshot, testCopy: /** @type {any} */ (false)}]), /Expected true but received false/);
});

test('no record, no deploy: the build comes first', () => {
  assert.throws(() => deployMessage(SHA, null), /No dist-worker\/army-source\.json.*yarn build:production/);
  assert.throws(() => deployMessage(SHA, null, {preview: true}), /yarn build:preview/);
});

test('a preview may come from the fixture, and says so', () => {
  assert.equal(deployMessage(SHA, record({data: 'fixture'}), {preview: true}), '3c8e386 army fixture');
});

test('a record that names no snapshot id, or misses what the build records, stops the deploy', () => {
  assert.throws(() => deployMessage(SHA, record({data: 'r2', snapshot: 'latest'})));
  assert.throws(() => deployMessage(SHA, record({data: 'r2', snapshot: '20261217T155616Z', older: ['latest']})));
  assert.throws(() => deployMessage(SHA, '{"data":"r2","snapshot":"20261217T155616Z"}'), /older/);
  // One written before the test copy was recorded, say.
  assert.throws(() => deployMessage(SHA, '{"data":"r2","snapshot":"20261217T155616Z","older":[],"dropped":[]}'), /testCopy/);
  assert.throws(() => deployMessage(SHA, 'not json', {preview: true}));
});
