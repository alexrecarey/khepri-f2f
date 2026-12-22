import assert from 'node:assert/strict';
import test from 'node:test';
import {openArmySource} from '../army/source.mjs';
import {deployMessage} from './deploy.mjs';

const SHA = '3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6';
// The records a build writes (vite.config.js): JSON of the source's builtFrom.
const record = (/** @type {import('../army/source.mjs').BuiltFrom} */ builtFrom) => `${JSON.stringify(builtFrom)}\n`;
const R2 = record({data: 'r2', snapshot: '20261217T155616Z'});

test('a deploy names the commit and the snapshot the build built from R2', () => {
  assert.equal(deployMessage(SHA, R2), '3c8e386 army 20261217T155616Z');
  assert.equal(deployMessage(SHA, R2, {preview: true}), '3c8e386 army 20261217T155616Z');
});

// The build stopped already without the key (ARMY_DATA=r2); this is the
// deploy's own stop, for a build that wasn't build:production, whatever
// copy of R2 .cache holds from an earlier build.
test('production refuses a build from the fixture, or from any folder', async () => {
  const fixture = record((await openArmySource({ARMY_DATA: 'fixture'})).builtFrom);
  assert.equal(fixture, '{"data":"fixture"}\n');
  assert.throws(() => deployMessage(SHA, fixture), /only a build from R2's live snapshot, and dist\/ was built from the tests' fixture \(dist-worker\/army-source\.json\): build it with yarn build:production/);
  assert.throws(() => deployMessage(SHA, record({data: '.cache/army-r2', snapshot: '20261217T155616Z'})), /built from \.cache\/army-r2 /);
  assert.throws(() => deployMessage(SHA, '{"data":"r2"}'), /only a build from R2's live snapshot/);
});

test('no record, no deploy: the build comes first', () => {
  assert.throws(() => deployMessage(SHA, null), /No dist-worker\/army-source\.json.*yarn build:production/);
  assert.throws(() => deployMessage(SHA, null, {preview: true}), /yarn build:preview/);
});

test('a preview may come from the fixture, and says so', () => {
  assert.equal(deployMessage(SHA, record({data: 'fixture'}), {preview: true}), '3c8e386 army fixture');
});

test('a record that names no snapshot id stops the deploy', () => {
  assert.throws(() => deployMessage(SHA, '{"data":"r2","snapshot":"latest"}'));
  assert.throws(() => deployMessage(SHA, 'not json', {preview: true}));
});
