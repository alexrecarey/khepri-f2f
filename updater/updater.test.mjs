// The army updater (check.js, status.js, report.js) over a fake R2 binding,
// a fake Army API (src/pipeline/testArmyApi.mjs: the pipeline fixture's
// three armies and a small army for each other) and a fake email.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {FACTIONS} from '../src/pipeline/armyApi.js';
import {armyInvariants} from '../src/data/invariants.js';
import {compactArmy, finishArmy} from '../src/pipeline/buildArmy.js';
import {LIVE, factionPath, makeManifest, snapshotKey, snapshotLanguage} from '../src/pipeline/snapshot.js';
import {LANGS, PATHS, RAW, SERVED, fakeApi} from '../src/pipeline/testArmyApi.mjs';
import {STATE, armyBucket, check, reportKey} from './check.js';
import {changeSummary, mimeMessage} from './report.js';
import {handle} from './status.js';

const OLD_AT = '2026-12-17T15:56:16.834Z';
const OLD = '20261217T155616Z';
const NEWER_AT = '2026-12-20T09:00:00.000Z';
const NEWER = '20261220T090000Z';
const AT = '2026-12-22T05:23:00.000Z';
const ID = '20261222T052300Z';

/**
 * The R2 binding, as much of it as the updater uses, over a Map; records
 * each put. list() answers two folders a page, so the cursor is followed.
 * @param {Map<string, string>} [keys]
 */
function fakeR2(keys = new Map()) {
  /** @type {string[]} */
  const puts = [];
  return {
    keys,
    puts,
    get: async (/** @type {string} */ key) => {
      const text = keys.get(key);
      return text === undefined ? null : {text: async () => text};
    },
    put: async (/** @type {string} */ key, /** @type {string} */ value) => {
      puts.push(key);
      keys.set(key, value);
    },
    list: async (/** @type {{prefix?: string, delimiter?: string, cursor?: string}} */ {prefix = '', delimiter = '/', cursor}) => {
      const folders = [...new Set([...keys.keys()].filter((k) => k.startsWith(prefix) && k.indexOf(delimiter, prefix.length) >= 0)
        .map((k) => k.slice(0, k.indexOf(delimiter, prefix.length) + 1)))].sort();
      const start = Number(cursor ?? 0);
      const more = start + 2 < folders.length;
      return {delimitedPrefixes: folders.slice(start, start + 2), truncated: more, cursor: more ? String(start + 2) : undefined};
    },
  };
}

/**
 * R2 holding a snapshot of `served` under `id`, made live when `live`.
 * @param {Map<string, string>} keys
 * @param {string} id
 * @param {string} fetchedAt
 * @param {Map<string, string>} [served]
 */
async function holding(keys, id, fetchedAt, served = SERVED) {
  for (const [p, text] of served) keys.set(snapshotKey(id, p), text);
  const manifest = await makeManifest(async (key) => /** @type {string} */ (keys.get(key)), {fetchedAt, languages: LANGS, factions: FACTIONS});
  keys.set(snapshotKey(id, 'manifest'), `${JSON.stringify(manifest, null, 1)}\n`);
  return keys;
}
/** R2 with the snapshot OLD of what the API serves, live. */
const liveR2 = async () => fakeR2(new Map([...await holding(new Map(), OLD, OLD_AT), [LIVE, `{"snapshot":"${OLD}"}`]]));

/** What the API serves with Fusiliers' first loadout 2 points dearer: PanOceania's English file, as a new version. */
function dearer() {
  const file = {...structuredClone(RAW.en.factions[101]), version: '7.26356.1'};
  const fusiliers = /** @type {import('../src/pipeline/raw.js').RawUnit} */ (file.units.find((u) => u.id === 1));
  const option = /** @type {import('../src/pipeline/raw.js').RawOption[]} */ (fusiliers.profileGroups?.[0].options)[0];
  option.points += 2;
  return new Map([...SERVED, [factionPath('en', 101), JSON.stringify(file)]]);
}

// A cut of the Army always fails the checks that need all of it
// (src/pipeline/buildArmy.test.mjs): buildSnapshot past those, as a
// release that passes.
const WHOLE_ARMY = /is on no trooper any more|is not in the data any more/;
/** @type {typeof import('../src/pipeline/snapshot.js').buildSnapshot} */
const passingBuild = async (get, snapshot) => {
  const en = await snapshotLanguage(get, snapshot, 'en');
  const compacted = compactArmy(en, {generatedAt: snapshot.manifest.fetchedAt});
  const checked = armyInvariants(compacted.army);
  return finishArmy(compacted, {...checked, problems: checked.problems.filter((p) => !WHOLE_ARMY.test(p))}, en, (lang) => snapshotLanguage(get, snapshot, lang));
};

/**
 * What a check is handed: the bucket over `r2`, the API, the clock at AT
 * and an email that is recorded (or fails, with `mailFails`).
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {ReturnType<typeof fakeApi>} api
 * @param {{build?: typeof passingBuild, mailFails?: Error}} [how]
 */
function io(r2, api, {build, mailFails} = {}) {
  /** @type {{subject: string, text: string}[]} */
  const mails = [];
  return {
    mails,
    io: {
      bucket: armyBucket(r2),
      fetch: api.fetch,
      now: () => new Date(AT),
      send: async (/** @type {{subject: string, text: string}} */ mail) => {
        if (mailFails) throw mailFails;
        mails.push(mail);
      },
      ...(build ? {build} : {}),
    },
  };
}
const json = (/** @type {ReturnType<typeof fakeR2>} */ r2, /** @type {string} */ key) => JSON.parse(/** @type {string} */ (r2.keys.get(key)));
const newFiles = [...PATHS.map((p) => snapshotKey(ID, p)), snapshotKey(ID, 'manifest')].sort();

test('nothing new: one request per file, and one write, the state', async () => {
  const r2 = await liveR2();
  const api = fakeApi(SERVED);
  const run = io(r2, api);
  const state = await check(run.io);
  assert.equal(api.asked.length, PATHS.length);
  assert.ok(api.asked.every((a) => a.etag !== null));
  assert.deepEqual(r2.puts, [STATE]);
  assert.deepEqual(run.mails, []);
  assert.deepEqual(state, {checkedAt: AT, outcome: 'unchanged', baseline: OLD, report: null, subject: null, mailError: null});
  assert.deepEqual(json(r2, STATE), state);
});

test('a new release that passes: its snapshot, then the report and the email; live.json untouched', async () => {
  const r2 = await liveR2();
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await check(run.io);
  // The snapshot (the manifest after its files), the state while it builds,
  // then the report and the state.
  assert.deepEqual(r2.puts.slice(0, -3).sort(), newFiles);
  assert.equal(r2.puts.indexOf(snapshotKey(ID, 'manifest')), PATHS.length);
  assert.deepEqual(r2.puts.slice(-3), [STATE, reportKey(ID), STATE]);
  assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.live, report.changedFiles], ['changed', ID, OLD, OLD, [factionPath('en', 101)]]);
  assert.equal(report.version, '7.26351.308–7.26356.1');
  assert.deepEqual([report.check.passed, report.check.errors], [true, []]);
  assert.deepEqual(report.summary, [{title: 'Points changed', count: 1, lines: ['Fusiliers (PanOceania): FUSILIER, 12 pts · 0 SWC · Combi Rifle, Pistol, CC Weapon: Points: 10 → 12']}]);
  assert.equal(run.mails.length, 1);
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks pass');
  assert.match(run.mails[0].text, /New snapshot: 20261222T052300Z .*1 file\(s\) changed since 20261217T155616Z/);
  assert.match(run.mails[0].text, /Not live: production still builds 20261217T155616Z/);
  assert.match(run.mails[0].text, /Points changed: 1\n {4}Fusiliers \(PanOceania\): FUSILIER/);
  assert.deepEqual(state, {checkedAt: AT, outcome: 'changed', baseline: OLD, report: ID, subject: run.mails[0].subject, mailError: null});
});

test('a release the checks fail: the snapshot is kept, the report lists the problems, and it is not reported again', async () => {
  const r2 = await liveR2();
  const run = io(r2, fakeApi(dearer()));
  await check(run.io);
  assert.ok(r2.keys.has(snapshotKey(ID, 'manifest')));
  const report = json(r2, reportKey(ID));
  assert.equal(report.check.passed, false);
  assert.match(report.check.errors[0], /^\d+ problem\(s\) the calculator can't take yet:$/);
  assert.ok(report.check.errors.some((/** @type {string} */ e) => WHOLE_ARMY.test(e)), report.check.errors.join('\n'));
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks FAIL');
  // The next day: the same files, compared with the kept snapshot.
  const next = io(r2, fakeApi(dearer()));
  const day2 = new Date('2026-12-23T05:23:00.000Z');
  const state = await check({...next.io, now: () => day2});
  assert.deepEqual([state.outcome, state.baseline, state.report], ['unchanged', ID, ID]);
  assert.deepEqual(next.mails, []);
});

test('a build that throws: the snapshot is kept and the report says where it stopped', async () => {
  const r2 = await liveR2();
  const run = io(r2, fakeApi(dearer()), {build: async () => { throw new Error('Faction 101 returned no units'); }});
  await check(run.io);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.check, report.changes], ['changed', {passed: false, errors: ['The build stopped: Faction 101 returned no units'], warnings: []}, null]);
  assert.ok(r2.keys.has(snapshotKey(ID, 'manifest')));
});

test('a check stopped while it builds (out of memory, CPU time): the next one reports the snapshot, without building it', async () => {
  const r2 = await liveR2();
  // A Worker over its limits is stopped where it is: here, a build that never returns.
  /** @type {() => void} */
  let building = () => {};
  const started = new Promise((resolve) => { building = () => resolve(undefined); });
  const stopped = io(r2, fakeApi(dearer()), {build: () => (building(), new Promise(() => {}))});
  void check(stopped.io);
  await started;
  assert.equal(json(r2, STATE).outcome, 'building');
  const page = await (await handle(new Request('https://army-updater.example/'), stopped.io)).text();
  assert.match(page, /building and checking the new snapshot 20261222T052300Z/);
  // The next check: the report the stopped one couldn't write, and no request to the API.
  const api = fakeApi(dearer());
  const next = io(r2, api, {build: async () => assert.fail('built again')});
  const state = await check({...next.io, now: () => new Date('2026-12-23T05:23:00.000Z')});
  assert.deepEqual(api.asked, []);
  const report = json(r2, reportKey('20261223T052300Z'));
  assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.changedFiles, report.check], ['changed', ID, OLD, [factionPath('en', 101)], null]);
  assert.match(report.error, /^The check of 2026-12-22 05:23 UTC downloaded this snapshot, then was stopped/);
  assert.equal(next.mails[0].subject, 'Army data: new Army files, checks did not finish');
  assert.deepEqual([state.outcome, state.baseline, state.report], ['changed', OLD, '20261223T052300Z']);
  // The day after, the API is asked again, against that snapshot.
  const day3 = await check({...io(r2, fakeApi(dearer())).io, now: () => new Date('2026-12-24T05:23:00.000Z')});
  assert.deepEqual([day3.outcome, day3.baseline], ['unchanged', ID]);
});

test('an API error or a file that isn\'t an army: no snapshot, a failure reported, live.json untouched', async () => {
  const path = factionPath('es', 504);
  for (const api of [fakeApi(dearer(), {status: {[path]: 500}}), fakeApi(new Map([...dearer(), [path, '<html>502</html>']]))]) {
    const r2 = await liveR2();
    const run = io(r2, api);
    const state = await check(run.io);
    assert.equal(r2.keys.has(snapshotKey(ID, 'manifest')), false);
    assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
    assert.deepEqual(r2.puts.slice(-2), [reportKey(ID), STATE]);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.outcome, report.snapshot, report.baseline], ['failed', null, OLD]);
    assert.match(report.error, /units\/es\/504/);
    assert.equal(run.mails[0].subject, 'Army data: the check of 2026-12-22 05:23 UTC failed');
    assert.match(run.mails[0].text, /No snapshot was written; the newest is still 20261217T155616Z/);
    assert.deepEqual([state.outcome, state.report], ['failed', ID]);
    // A download cut short is no snapshot: the next check compares with OLD.
    const next = await check({...io(r2, fakeApi(SERVED)).io, now: () => new Date('2026-12-23T05:23:00.000Z')});
    assert.deepEqual([next.outcome, next.baseline, next.report], ['unchanged', OLD, ID]);
  }
});

test('a newer snapshot than live, with what the API serves: nothing is written again', async () => {
  const r2 = await liveR2();
  await holding(r2.keys, NEWER, NEWER_AT, dearer());
  const api = fakeApi(dearer());
  const state = await check(io(r2, api).io);
  assert.deepEqual([state.outcome, state.baseline], ['unchanged', NEWER]);
  assert.deepEqual(r2.puts, [STATE]);
  // The newer snapshot's ETags were sent, not live's.
  assert.equal(api.asked.filter((a) => a.etag === null).length, 0);
});

test('an email that can\'t be sent: the report is written all the same, and the state says why', async () => {
  const r2 = await liveR2();
  const state = await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  assert.ok(r2.keys.has(reportKey(ID)));
  assert.equal(state.mailError, 'destination address not verified');
});

test('no snapshot in R2 yet: every file is downloaded, and there is no live one to compare with', async () => {
  const r2 = fakeR2();
  const api = fakeApi(SERVED);
  const run = io(r2, api, {build: passingBuild});
  await check(run.io);
  assert.ok(api.asked.every((a) => a.etag === null));
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.baseline, report.live, report.changes, report.changedFiles.length], [null, null, null, PATHS.length]);
  assert.match(run.mails[0].text, /No live snapshot to compare with/);
});

test('the status page and a report are read without a write or a request; GET /check does nothing', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer())).io);
  const writes = r2.puts.length;
  const api = fakeApi(SERVED);
  const {io: reading} = io(r2, api);
  const get = (/** @type {string} */ path) => handle(new Request(`https://army-updater.example${path}`), reading);
  const page = await get('/');
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.match(body, /Snapshot 20261217T155616Z, downloaded 2026-12-17T15:56:16\.834Z/);
  assert.match(body, /<a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a>: Army data: new release 7\.26351\.308–7\.26356\.1, checks FAIL/);
  assert.match(body, /<form method="post" action="\/check">/);
  assert.deepEqual(await (await get(`/reports/${ID}.json`)).json(), json(r2, reportKey(ID)));
  assert.equal((await get('/reports/..%2Fstate.json')).status, 404);
  assert.equal((await get('/reports/20991231T000000Z.json')).status, 404);
  assert.equal((await get('/check')).status, 405);
  assert.equal((await get('/live.json')).status, 404);
  assert.equal(r2.puts.length, writes);
  assert.deepEqual(api.asked, []);
});

test('POST /check runs a check and goes back to the page; from another site\'s page it is refused', async () => {
  const r2 = await liveR2();
  const api = fakeApi(SERVED);
  const {io: posting} = io(r2, api);
  const post = (/** @type {string | null} */ origin) => handle(new Request('https://army-updater.example/check',
    {method: 'POST', headers: origin ? {Origin: origin} : {}}), posting);
  assert.equal((await post('https://evil.example')).status, 403);
  assert.deepEqual([api.asked, r2.puts], [[], []]);
  const res = await post('https://army-updater.example');
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), 'https://army-updater.example/');
  assert.deepEqual(r2.puts, [STATE]);
});

test('the page escapes what it shows', async () => {
  const r2 = fakeR2(new Map([[STATE, JSON.stringify({checkedAt: AT, outcome: 'changed', baseline: OLD, report: ID, subject: '<script>x</script>', mailError: null})]]));
  const body = await (await handle(new Request('https://army-updater.example/'), io(r2, fakeApi(SERVED)).io)).text();
  assert.equal(body.includes('<script>'), false);
  assert.match(body, /&#60;script&#62;x&#60;\/script&#62;/);
});

test('the summary counts lines by what they are about, never their text', () => {
  /** @type {import('../src/pipeline/changelog.js').Changelog} */
  const changes = {
    from: {version: '7.1', date: OLD_AT}, to: {version: '7.2', date: AT},
    factions: [{id: 101, name: 'PanOceania', parent: 101, logo: null}, {id: 104, name: 'Neoterra', parent: 101, logo: null}],
    units: [
      {unit: 'Fusiliers', slug: 'fusiliers', crest: null, factions: [101, 104], changes: [
        {kind: 'points', key: 'swc', target: 'FUSILIER|10 pts · 0.5 SWC · Combi Rifle', op: 'up', text: 'SWC: 0 → 0.5'},
        {kind: 'stats', key: 'stat', target: 'FUSILIER', op: 'change', text: 'BS: 12 → 13'},
      ]},
      {unit: 'Bulleteer', slug: 'bulleteer', crest: null, factions: [101], changes: [{kind: 'new', key: 'unit', target: null, op: 'add', text: 'New unit'}]},
      {unit: 'Zondbot', slug: 'zondbot', crest: null, factions: [104], changes: [{kind: 'new', key: 'army', target: null, op: 'add', text: 'Added to this army'}]},
    ],
    weapons: [
      {weapon: 'Test Gun', factions: [], changes: [{kind: 'weapons', key: 'weapon', op: 'add', text: 'New weapon'}]},
      {weapon: 'Combi Rifle', factions: [101], changes: [{kind: 'weapons', key: 'field', op: 'change', text: 'burst: 3 → 4'}]},
    ],
  };
  assert.deepEqual(changeSummary(changes), [
    {title: 'New units', count: 1, lines: ['Bulleteer (PanOceania)']},
    {title: 'Units added to an army', count: 1, lines: ['Zondbot (Neoterra)']},
    {title: 'SWC changed', count: 1, lines: ['Fusiliers (PanOceania, Neoterra): FUSILIER, 10 pts · 0.5 SWC · Combi Rifle: SWC: 0 → 0.5']},
    {title: 'Other unit changes (stats, skills, equipment, names...)', count: 1, lines: ['Fusiliers (PanOceania, Neoterra)']},
    {title: 'New weapons', count: 1, lines: ['Test Gun']},
    {title: 'Weapons changed', count: 1, lines: ['Combi Rifle: burst: 3 → 4']},
  ]);
});

test('the email: headers, a subject beyond ASCII as an encoded word, the text in base64', () => {
  const raw = mimeMessage({from: 'army-updater@example.com', to: 'owner@example.org', subject: 'Army data: new release 7.1–7.2, checks pass',
    text: 'Señor Massacre: Points: 31 → 33\n', date: new Date(AT), messageId: 'abc'});
  const [head, body] = raw.split('\r\n\r\n');
  assert.deepEqual(head.split('\r\n'), [
    'From: Army updater <army-updater@example.com>',
    'To: owner@example.org',
    `Subject: =?UTF-8?B?${Buffer.from('Army data: new release 7.1–7.2, checks pass').toString('base64')}?=`,
    'Date: Tue, 22 Dec 2026 05:23:00 GMT',
    'Message-ID: <abc@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ]);
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Señor Massacre: Points: 31 → 33\n');
  assert.ok(body.split('\r\n').every((line) => line.length <= 76));
  assert.match(mimeMessage({from: 'a@b.c', to: 'd@e.f', subject: 'plain', text: '', date: new Date(AT), messageId: 'x'}), /\r\nSubject: plain\r\n/);
});
