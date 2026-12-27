// What both pickers show of a side's scope (useRecentIds.js shownScope) on
// an army data version that lacks the faction it names.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {shownScope} from './useRecentIds.js';
import {TOHAA, withoutTohaa} from '../../army/testArmy.mjs';
import {searchIndex} from '../../search/indexes.js';
import {createSearch} from '../../search/search.js';

test('a scope the loaded version lacks shows as All factions; a faction it has, and All, as they are; with no index yet, as asked', () => {
  const searcher = createSearch(searchIndex(withoutTohaa, 'en'));
  assert.equal(shownScope(searcher, TOHAA), null);
  assert.equal(shownScope(searcher, 101), 101);
  assert.equal(shownScope(searcher, null), null);
  assert.equal(shownScope(null, TOHAA), TOHAA);
});
