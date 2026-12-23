// The Army API download (armyApi.js), over a fake API serving the cut of a
// real download (testArmyApi.mjs) and a store in memory.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {FACTIONS, apiEtag, downloadSnapshot} from './armyApi.js';
import {factionPath, isMetadataPath, makeManifest, metadataPath, snapshotKey} from './snapshot.js';
import {LANGS, PATHS, RAW as raw, SERVED, fakeApi as api} from './testArmyApi.mjs';

const AT = '2026-12-22T05:23:00.000Z';
const ID = '20261222T052300Z';
const OLD_AT = '2026-12-17T15:56:16.834Z';
const OLD = '20261217T155616Z';

/**
 * A store in memory, holding `keys`; records each put. `get` rejects for a
 * key it doesn't hold (a snapshot.js Get), `find` answers null (a
 * Baseline's).
 * @param {Map<string, string>} [keys]
 */
function store(keys = new Map()) {
  /** @type {string[]} */
  const puts = [];
  return {
    keys,
    puts,
    /** @param {string} key */
    get: async (key) => {
      const text = keys.get(key);
      if (text === undefined) throw new Error(`${key} is not in the store`);
      return text;
    },
    /** @param {string} key */
    find: async (key) => keys.get(key) ?? null,
    /** @param {string} key @param {string} text */
    put: async (key, text) => {
      puts.push(key);
      keys.set(key, text);
    },
  };
}

/** A store holding a snapshot of what the API serves, fetched at OLD_AT, as the baseline. */
async function baselineStore() {
  const s = store(new Map([...SERVED].map(([p, text]) => [snapshotKey(OLD, p), text])));
  const manifest = await makeManifest(s.get, {fetchedAt: OLD_AT, languages: LANGS, factions: FACTIONS});
  s.keys.set(snapshotKey(OLD, 'manifest'), JSON.stringify(manifest));
  return {store: s, baseline: {snapshot: {id: OLD, manifest}, get: s.find}};
}

test('a metadata file\'s ETag is Express\'s: the length in hex and the SHA-1, base64, cut to 27 characters', async () => {
  // As the etag package makes it for "hello world" (11 bytes).
  assert.equal(await apiEtag('hello world'), '"b-Kq5sNclPz7QV2+lfQIuc6R7oRu0"');
  // UTF-8 bytes: 'ñ' is 2.
  assert.match(await apiEtag('ñ'), /^"2-/);
});

test('without a baseline, every file is downloaded, one request each, then the manifest', async () => {
  const cb = api(SERVED);
  const s = store();
  const {snapshot, changed} = await downloadSnapshot({fetch: cb.fetch, get: s.get, put: s.put}, AT);
  assert.deepEqual(cb.asked, PATHS.map((path) => ({path, etag: null})));
  assert.deepEqual(changed, PATHS);
  assert.deepEqual(s.puts, [...PATHS.map((p) => snapshotKey(ID, p)), snapshotKey(ID, 'manifest')]);
  assert.equal(snapshot?.id, ID);
  assert.deepEqual(snapshot?.manifest, await makeManifest(s.get, {fetchedAt: AT, languages: LANGS, factions: FACTIONS}));
  // As fetch-army has always written it.
  assert.equal(s.keys.get(snapshotKey(ID, 'manifest')), `${JSON.stringify(snapshot?.manifest, null, 1)}\n`);
  for (const p of PATHS) assert.equal(s.keys.get(snapshotKey(ID, p)), SERVED.get(p));
});

test('nothing new since the baseline: the metadata asked for with its ETag (304), each army downloaded and compared by hash, nothing written', async () => {
  const cb = api(SERVED);
  const {store: s, baseline} = await baselineStore();
  const result = await downloadSnapshot({fetch: cb.fetch, get: s.get, put: s.put}, AT, baseline);
  assert.deepEqual(result, {snapshot: null, changed: []});
  assert.deepEqual(s.puts, []);
  assert.equal(cb.asked.length, PATHS.length);
  // The armies' ETags are of no use (they always come back whole): none is sent.
  for (const {path, etag} of cb.asked) assert.equal(etag, isMetadataPath(path) ? await apiEtag(/** @type {string} */ (SERVED.get(path))) : null);
  assert.deepEqual(cb.asked.filter((a) => a.etag !== null).map((a) => a.path), LANGS.map(metadataPath));
});

test('an API that answers 200 all the same: the files are compared by hash, nothing written', async () => {
  const {store: s, baseline} = await baselineStore();
  assert.deepEqual(await downloadSnapshot({fetch: api(SERVED, {ignoresEtags: true}).fetch, get: s.get, put: s.put}, AT, baseline),
    {snapshot: null, changed: []});
  assert.deepEqual(s.puts, []);
});

test('one army changed: it goes in as sent, the rest copied from the baseline, the manifest last', async () => {
  const path = factionPath('es', 104);
  const sent = JSON.stringify({...raw.es.factions[104], version: '7.26400.1'});
  const {store: s, baseline} = await baselineStore();
  const cb = api(new Map([...SERVED, [path, sent]]));
  const {snapshot, changed} = await downloadSnapshot({fetch: cb.fetch, get: s.get, put: s.put}, AT, baseline);
  assert.deepEqual(changed, [path]);
  assert.equal(cb.asked.length, PATHS.length);
  assert.deepEqual(s.puts[0], snapshotKey(ID, path));
  assert.deepEqual(s.puts.at(-1), snapshotKey(ID, 'manifest'));
  assert.deepEqual([...s.puts].sort(), [...PATHS.map((p) => snapshotKey(ID, p)), snapshotKey(ID, 'manifest')].sort());
  for (const p of PATHS) assert.equal(s.keys.get(snapshotKey(ID, p)), p === path ? sent : SERVED.get(p));
  assert.equal(snapshot?.manifest.files[path].sha256 === baseline.snapshot.manifest.files[path].sha256, false);
  assert.deepEqual(snapshot?.manifest.files[metadataPath('en')], baseline.snapshot.manifest.files[metadataPath('en')]);
});

test('a baseline without one of the files: that file is new', async () => {
  const path = factionPath('en', 1103);
  const {store: s, baseline} = await baselineStore();
  s.keys.delete(snapshotKey(OLD, path));
  const partial = {...baseline, snapshot: {...baseline.snapshot, manifest: {...baseline.snapshot.manifest,
    files: Object.fromEntries(Object.entries(baseline.snapshot.manifest.files).filter(([p]) => p !== path))}}};
  const {snapshot, changed} = await downloadSnapshot({fetch: api(SERVED).fetch, get: s.get, put: s.put}, AT, partial);
  assert.deepEqual(changed, [path]);
  assert.equal(snapshot?.id, ID);
});

test('an error from the API, or a file that isn\'t an army, stops the download before the manifest', async () => {
  const path = factionPath('en', 501);
  /** @type {[ReturnType<typeof api>, RegExp][]} */
  const cases = [
    [api(SERVED, {status: {[path]: 500}}), /^Error: 500 Internal Server Error for https:\/\/api\.corvusbelli\.com\/army\/units\/en\/501$/],
    [api(new Map([...SERVED, [path, '<html>Bad gateway</html>']])), /^Error: raw\/20261222T052300Z\/units\/en\/501\.json: not JSON/],
    [api(new Map([...SERVED, [path, '{"version": "7.1"}']])), /^Error: raw\/20261222T052300Z\/units\/en\/501\.json: units: Invalid key/],
    [api(new Map([...SERVED, [metadataPath('es'), '{"factions": []}']])), /infinity\/es\/metadata\.json: weapons: Invalid key/],
  ];
  for (const [cb, error] of cases) {
    const {store: s, baseline} = await baselineStore();
    await assert.rejects(downloadSnapshot({fetch: cb.fetch, get: s.get, put: s.put}, AT, baseline), error);
    assert.equal(s.keys.has(snapshotKey(ID, 'manifest')), false);
    const fresh = store();
    await assert.rejects(downloadSnapshot({fetch: cb.fetch, get: fresh.get, put: fresh.put}, AT), error);
    assert.equal(fresh.keys.has(snapshotKey(ID, 'manifest')), false);
  }
});

test('an id the store already holds stops before any request: snapshots never change', async () => {
  const cb = api(SERVED);
  const s = store(new Map([[snapshotKey(ID, 'manifest'), '{}']]));
  await assert.rejects(downloadSnapshot({fetch: cb.fetch, get: s.get, put: s.put}, AT), /raw\/20261222T052300Z\/manifest\.json is already there/);
  assert.deepEqual([cb.asked, s.puts], [[], []]);
});

test('a baseline file that isn\'t the one its manifest names is downloaded again, as a change: never sent as an ETag nor copied', async () => {
  for (const path of [metadataPath('en'), factionPath('es', 801)]) {
    const {store: s, baseline} = await baselineStore();
    s.keys.set(snapshotKey(OLD, path), '{"version": "cut');
    const cb = api(SERVED);
    const {snapshot, changed} = await downloadSnapshot({fetch: cb.fetch, get: s.get, put: s.put}, AT, baseline);
    assert.deepEqual(changed, [path]);
    assert.equal(cb.asked.find((a) => a.path === path)?.etag, null);
    // The new snapshot holds the file whole, and is the next baseline.
    assert.equal(s.keys.get(snapshotKey(ID, path)), SERVED.get(path));
    assert.deepEqual(snapshot?.manifest.files[path], baseline.snapshot.manifest.files[path]);
  }
});

test('a baseline file gone from the store (its manifest still names it) is downloaded again, as a change', async () => {
  const path = factionPath('es', 801);
  const {store: s, baseline} = await baselineStore();
  s.keys.delete(snapshotKey(OLD, path));
  const {snapshot, changed} = await downloadSnapshot({fetch: api(SERVED).fetch, get: s.get, put: s.put}, AT, baseline);
  assert.deepEqual(changed, [path]);
  assert.equal(s.keys.get(snapshotKey(ID, path)), SERVED.get(path));
  assert.deepEqual(snapshot?.manifest.files[path], baseline.snapshot.manifest.files[path]);
});

test('a store that fails to answer for a baseline file stops the download before the manifest', async () => {
  const path = factionPath('es', 801);
  const {store: s, baseline} = await baselineStore();
  /** @param {string} key */
  const failing = async (key) => {
    if (key === snapshotKey(OLD, path)) throw new Error('R2 is down');
    return s.find(key);
  };
  await assert.rejects(downloadSnapshot({fetch: api(SERVED).fetch, get: s.get, put: s.put}, AT, {...baseline, get: failing}), /^Error: R2 is down$/);
  assert.equal(s.keys.has(snapshotKey(ID, 'manifest')), false);
});
