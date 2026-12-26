// Which engine reply counts (engine/latestRequest.js), as useEngine runs
// it: a request per change of the params, and only the newest one's reply.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {nextRequest, replyCounts} from './latestRequest.js';

/**
 * useEngine's requests for a run of paramsKeys (null: no params), and which
 * of `replies` (request ids arriving after the last change) count.
 * @param {(string | null)[]} keys
 * @param {number[]} replies
 */
function run(keys, replies) {
  let latest = 0;
  const sent = [];
  for (const key of keys) {
    const {id, send} = nextRequest(latest, key);
    latest = id;
    if (send) sent.push(id);
  }
  return {sent, counted: replies.filter((id) => replyCounts(latest, id))};
}

test('only the reply to the newest request counts', () => {
  assert.deepEqual(run(['a', 'b'], [1, 2]), {sent: [1, 2], counted: [2]});
});

test('null params send nothing and cancel the request in flight: its reply, arriving later, doesn\'t count', () => {
  assert.deepEqual(run(['a', null], [1]), {sent: [1], counted: []});
});

test('null params, then the same params again: a new request, whose reply counts, not the first one\'s', () => {
  assert.deepEqual(run(['a', null, 'a'], [1, 3]), {sent: [1, 3], counted: [3]});
});
