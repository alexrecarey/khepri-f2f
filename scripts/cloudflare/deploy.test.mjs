import assert from 'node:assert/strict';
import test from 'node:test';
import {deployMessage} from './deploy.mjs';

const SHA = '3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6';
const LIVE = '{"snapshot":"20261217T155616Z"}\n';

test('a deploy names the commit and the snapshot the build copied from R2', () => {
  assert.equal(deployMessage(SHA, LIVE), '3c8e386 army 20261217T155616Z');
  assert.equal(deployMessage(SHA, LIVE, {preview: true}), '3c8e386 army 20261217T155616Z');
});

// The build stopped already without the key (ARMY_DATA=r2); this is the
// deploy's own stop, for a build that wasn't build:production.
test('production refuses a build that did not read R2', () => {
  assert.throws(() => deployMessage(SHA, null), /only a build from R2's live snapshot.*yarn build:production/);
});

test('a preview may come from the fixture, and says so', () => {
  assert.equal(deployMessage(SHA, null, {preview: true}), '3c8e386 army fixture');
});

test('a live.json that names no snapshot stops the deploy', () => {
  assert.throws(() => deployMessage(SHA, '{"snapshot":"latest"}'));
  assert.throws(() => deployMessage(SHA, 'not json'));
});
