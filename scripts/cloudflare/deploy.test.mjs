import assert from 'node:assert/strict';
import test from 'node:test';
import {openArmySource} from '../army/source.mjs';
import {buildVersions} from '../army/versions.mjs';
import {deployMessage} from './deploy.mjs';

const SHA = '3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6';
// The records a build writes (vite.config.js): JSON of the builtFrom its
// versions give (scripts/army/versions.mjs buildVersions), the source's
// with the older versions it built and those it left out.
const record = (/** @type {Pick<import('../army/source.mjs').BuiltFrom, 'data' | 'snapshot'> & Partial<import('../army/source.mjs').BuiltFrom>} */ builtFrom) => `${JSON.stringify({older: [], dropped: [], ...builtFrom})}\n`;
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
  const {builtFrom} = await buildVersions(await openArmySource({ARMY_DATA: 'fixture'}), {live: async () => {}, build: async () => { throw new Error('the fixture is one version'); }});
  const fixture = `${JSON.stringify(builtFrom)}\n`;
  assert.equal(fixture, '{"data":"fixture","older":[],"dropped":[]}\n');
  assert.throws(() => deployMessage(SHA, fixture), /only a build from R2's live snapshot, and dist\/ was built from the tests' fixture \(dist-worker\/army-source\.json\): build it with yarn build:production/);
  assert.throws(() => deployMessage(SHA, record({data: '.cache/army-r2', snapshot: '20261217T155616Z'})), /built from \.cache\/army-r2 /);
  assert.throws(() => deployMessage(SHA, record({data: 'r2'})), /only a build from R2's live snapshot/);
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
  assert.throws(() => deployMessage(SHA, 'not json', {preview: true}));
});
