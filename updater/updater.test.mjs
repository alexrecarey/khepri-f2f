// The army updater (check.js, release.js, make.js, recheck.js, deploy.js, events.js, status.js, report.js)
// over a fake R2 binding, a fake Army API (src/pipeline/testArmyApi.mjs: the
// pipeline fixture's three armies and a small army for each other), a fake
// deploy hook, fake Workers Builds events and a fake email.
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {format, isDeepStrictEqual} from 'node:util';
import * as v from 'valibot';
import {FACTIONS} from '../src/pipeline/armyApi.js';
import {armyInvariants} from '../src/data/invariants.js';
import {compactArmy, finishArmy} from '../src/pipeline/buildArmy.js';
import {LIVE, factionPath, isMetadataPath, liveText, makeManifest, snapshotId, snapshotKey, snapshotLanguage, snapshotTime} from '../src/pipeline/snapshot.js';
import {LANGS, PATHS, RAW, SERVED, fakeApi} from '../src/pipeline/testArmyApi.mjs';
import {DAILY_CHECK_UTC, MANUAL_GAP_MS, RECHECK_BY_MS, RUN_MS, STATE, UNSENT_MAX, armyBucket, check, newestSnapshot} from './check.js';
import {DEPLOY, DeploySchema, HOOK_TRIES, rebuild} from './deploy.js';
import {BUILDS_QUEUE, EVENT_RETRIES, EVENT_RETRY_DELAY_MS, buildEvents} from './events.js';
import {CHECKS_QUEUE, MAKE_DELAY_S, MAKE_TRIES, checksBatch, make} from './make.js';
import {reportKey, stored} from './r2.js';
import {LIVE_LOG, SWITCH, readLive} from './release.js';
import {MAX_LINES, changeSummary, mimeMessage} from './report.js';
import {SNAPSHOTS_PAGE} from './page/snapshots.js';
import {handle} from './status.js';

const OLD_AT = '2026-12-17T15:56:16.834Z';
const OLD = '20261217T155616Z';
const NEWER_AT = '2026-12-20T09:00:00.000Z';
const NEWER = '20261220T090000Z';
const AT = '2026-12-22T05:23:00.000Z';
const ID = '20261222T052300Z';
/** `ms` after AT. @param {number} ms */
const after = (ms) => new Date(Date.parse(AT) + ms);
const NEXT_DAY = after(24 * 3600_000);

/**
 * The R2 binding, as much of it as the updater uses, over a Map; records
 * each put. An object's ETag is its MD5, as R2's for a put; a put with
 * onlyIf writes nothing and answers null unless the key's ETag is
 * etagMatches, or isn't etagDoesNotMatch ('*': any, so only a key that
 * isn't there). list() answers two folders a page, so the cursor is
 * followed. `stop` says what a put does instead: 'stop' never returns (the
 * Worker is stopped there), 'fail' rejects, a promise holds it until it
 * settles; `getFails`, which gets reject.
 * @param {Map<string, string>} [keys]
 * @param {(key: string, value: string) => 'stop' | 'fail' | Promise<unknown> | undefined} [stop]
 * @param {(key: string) => boolean} [getFails]
 */
function fakeR2(keys = new Map(), stop = () => undefined, getFails = () => false) {
  /** @type {string[]} */
  const puts = [];
  const etag = (/** @type {string} */ key) => {
    const text = keys.get(key);
    return text === undefined ? null : createHash('md5').update(text).digest('hex');
  };
  return {
    keys,
    puts,
    get: async (/** @type {string} */ key) => {
      if (getFails(key)) throw new Error('R2 is down');
      const text = keys.get(key);
      return text === undefined ? null : {text: async () => text, etag: /** @type {string} */ (etag(key))};
    },
    put: async (/** @type {string} */ key, /** @type {string} */ value, /** @type {{onlyIf?: {etagMatches?: string, etagDoesNotMatch?: string}}} */ {onlyIf} = {}) => {
      const how = stop(key, value);
      if (how === 'stop') return new Promise(() => {});
      if (how === 'fail') throw new Error('R2 is down');
      if (how instanceof Promise) await how;
      const now = etag(key);
      if (onlyIf?.etagMatches !== undefined && now !== onlyIf.etagMatches) return null;
      if (onlyIf?.etagDoesNotMatch !== undefined && now !== null && (onlyIf.etagDoesNotMatch === '*' || now === onlyIf.etagDoesNotMatch)) return null;
      puts.push(key);
      keys.set(key, value);
      return {etag: /** @type {string} */ (etag(key))};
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
 * R2 holding a snapshot of `served` under `id`.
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
// The log as the first check left it: OLD, published by hand (the seed).
const SEEDED = {pending: null, log: [{at: OLD_AT, from: null, to: OLD, by: 'hand'}]};
/**
 * R2 with the snapshot OLD of what the API serves, live, and logged.
 * @param {Parameters<typeof fakeR2>[1]} [stop]
 */
const liveR2 = async (stop) => fakeR2(new Map([...await holding(new Map(), OLD, OLD_AT), [LIVE, `{"snapshot":"${OLD}"}`], [LIVE_LOG, JSON.stringify(SEEDED)]]), stop);
/** Auto-live on, in `r2`, as Resume leaves it. @param {ReturnType<typeof fakeR2>} r2 */
const switchedOn = (r2) => r2.keys.set(SWITCH, JSON.stringify({on: true, at: OLD_AT, by: 'owner', why: 'Resume pressed on the status page'}));
/** A put of the state that says `outcome`. @param {string} outcome */
const stateSays = (outcome) => (/** @type {string} */ key, /** @type {string} */ value) => key === STATE && JSON.parse(value).outcome === outcome;

/**
 * What the API serves with Fusiliers' first loadout `by` points dearer: PanOceania's English file, as a new version.
 * @param {number} [by] 4 for a later release than the 2 of most tests
 */
function dearer(by = 2) {
  const file = {...structuredClone(RAW.en.factions[101]), version: '7.26356.1'};
  const fusiliers = /** @type {import('../src/pipeline/raw.js').RawUnit} */ (file.units.find((u) => u.id === 1));
  const option = /** @type {import('../src/pipeline/raw.js').RawOption[]} */ (fusiliers.profileGroups?.[0].options)[0];
  option.points += by;
  return new Map([...SERVED, [factionPath('en', 101), JSON.stringify(file)]]);
}

/**
 * buildSnapshot with what the checks say as `edit` leaves it.
 * @param {(checked: {problems: string[], failed: string[]}) => {problems: string[], failed: string[]}} edit
 * @returns {typeof import('../src/pipeline/snapshot.js').buildSnapshot}
 */
const checkedBuild = (edit) => async (get, snapshot) => {
  const en = await snapshotLanguage(get, snapshot, 'en');
  const compacted = compactArmy(en, {generatedAt: snapshot.manifest.fetchedAt});
  return finishArmy(compacted, edit(armyInvariants(compacted.army)), en, (lang) => snapshotLanguage(get, snapshot, lang));
};
// A cut of the Army always fails the checks that need all of it
// (src/pipeline/buildArmy.test.mjs): buildSnapshot past those, as a
// release that passes.
const WHOLE_ARMY = /is on no trooper any more|is not in the data any more/;
const passingBuild = checkedBuild((checked) => ({...checked, problems: checked.problems.filter((p) => !WHOLE_ARMY.test(p))}));
// A Worker over its limits is stopped where it is: a build that never returns.
const stoppedBuild = () => new Promise(() => {});

/**
 * What a check is handed: the bucket over `r2`, the API and the deploy hook
 * (HOOK unless `hook`, answering `answers` in turn: fakeHook), the clock
 * (AT unless `at`), the updater's version (none unless `code`: nothing is
 * checked again) and an email that is recorded (or fails, with
 * `mailFails`, or never returns, with `mailStops`).
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {ReturnType<typeof fakeApi>} api
 * @param {{build?: typeof passingBuild, mailFails?: Error, mailStops?: boolean, at?: Date, hook?: string, answers?: HookAnswer[], code?: string}} [how]
 */
function io(r2, api, how = {}) {
  const {build, mailFails, mailStops, at = new Date(AT), answers = [HOOK_ANSWER], code} = how;
  const hook = 'hook' in how ? how.hook : HOOK;
  const deployHook = fakeHook(answers);
  /** @type {{subject: string, text: string}[]} */
  const mails = [];
  return {
    mails,
    posted: deployHook.posted,
    io: {
      bucket: armyBucket(r2),
      fetch: /** @type {typeof fetch} */ ((input, init) => (String(input) === HOOK ? deployHook.fetch(input, init) : api.fetch(input, init))),
      now: () => at,
      hook,
      send: async (/** @type {{subject: string, text: string}} */ mail) => {
        if (mailStops) return new Promise(() => {});
        if (mailFails) throw mailFails;
        mails.push(mail);
      },
      ...(build ? {build} : {}),
      ...(code ? {code} : {}),
    },
  };
}
/**
 * A check that runs (or is refused) and returns a state.
 * @param {Parameters<typeof check>} args
 */
async function checked(...args) {
  const state = await check(...args);
  assert.ok(state);
  return state;
}
/**
 * A check that never returns (the Worker is stopped in it), once it has
 * written the state that says `outcome`.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {import('./check.js').IO} checkIo
 * @param {string} outcome
 */
async function stoppedWhile(r2, checkIo, outcome) {
  void check(checkIo);
  for (let i = 0; i < 1000 && !(r2.keys.has(STATE) && JSON.parse(/** @type {string} */ (r2.keys.get(STATE))).outcome === outcome); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(json(r2, STATE).outcome, outcome);
}
// A stand-in for main's deploy hook: its URL is the credential, so the
// tests look for it, and its id, everywhere the updater writes or shows.
const HOOK_ID = 'stub-hook-id-7f3a9c';
const HOOK = `https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/${HOOK_ID}`;
const BUILD = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
// What the hook answers a POST (developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/):
// the build `uuid` it started; HOOK_QUEUED, BUILD handed back, a build of main still queued.
const hookAnswer = (/** @type {string} */ uuid) =>
  ({status: 200, body: JSON.stringify({success: true, errors: [], messages: [], result: {build_uuid: uuid, branch: 'main', worker: 'khepri-f2f'}})});
const HOOK_ANSWER = hookAnswer(BUILD);
const HOOK_QUEUED = {status: 200, body: JSON.stringify({success: true, errors: [], messages: [], result: {build_uuid: BUILD, status: 'queued', created_on: '2026-12-22T05:20:00Z', already_exists: true}})};
const HOOK_500 = {status: 500, body: 'Internal Server Error'};
/** @typedef {{status: number, body: string} | 'throws' | 'stops'} HookAnswer */
/**
 * The deploy hook: the nth POST gets the nth of `answers` (the last once
 * they run out); 'throws' throws as a fetch that gets no answer does,
 * naming the URL, and 'stops' never answers (the Worker is stopped while
 * it waits). Records each POST and its signal.
 * @param {HookAnswer[]} answers
 */
function fakeHook(answers) {
  /** @type {{url: string, method: string | undefined}[]} */
  const posted = [];
  /** @type {(AbortSignal | null | undefined)[]} */
  const signals = [];
  /** @type {typeof fetch} */
  const hookFetch = async (input, init) => {
    posted.push({url: String(input), method: init?.method});
    signals.push(init?.signal);
    const answer = answers[Math.min(posted.length, answers.length) - 1];
    if (answer === 'stops') return new Promise(() => {});
    if (answer === 'throws') throw new TypeError(`fetch failed: ${input} did not answer`);
    return new Response(answer.body, {status: answer.status});
  };
  return {fetch: hookFetch, posted, signals};
}
/**
 * What the Worker hands the pages, over `r2`; records each start, each
 * "Make live" asked for (`made`), each promise handed to the runtime to
 * see through (`kept`), and each POST to the deploy hook, which answers
 * `answer` (fakeHook). `hook` is the secret DEPLOY_HOOK, HOOK unless given
 * (undefined: not put).
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {{at?: Date, access?: boolean, hook?: string, answer?: HookAnswer}} [how]
 */
function pages(r2, how = {}) {
  const {at = new Date(AT), access = true, answer = HOOK_ANSWER} = how;
  const hook = 'hook' in how ? how.hook : HOOK;
  const started = {count: 0};
  /** @type {import('./make.js').Make[]} */
  const made = [];
  const deployHook = fakeHook([answer]);
  /** @type {Promise<unknown>[]} */
  const kept = [];
  const bucket = armyBucket(r2);
  const now = () => at;
  return {
    started,
    made,
    posted: deployHook.posted,
    signals: deployHook.signals,
    kept,
    pages: {
      bucket, now, fromAccess: async () => access, start: async () => { started.count++; },
      make: async (/** @type {import('./make.js').Make} */ press) => { made.push(press); },
      rebuild: () => rebuild({bucket, fetch: deployHook.fetch, now, hook}),
      waitUntil: (/** @type {Promise<unknown>} */ promise) => { kept.push(promise); },
      hasHook: hook !== undefined,
    },
  };
}
const json = (/** @type {ReturnType<typeof fakeR2>} */ r2, /** @type {string} */ key) => JSON.parse(/** @type {string} */ (r2.keys.get(key)));
/**
 * A panel of the status page, by its heading's id (live, auto, check,
 * report, build, snaps): its section, or '' with none.
 * @param {string} page
 * @param {string} id
 */
const panelOf = (page, id) => page.match(new RegExp(`<section class="panel[^"]*" aria-labelledby="h-${id}">[\\s\\S]*?</section>`))?.[0] ?? '';
/**
 * The report each email is of: the key of the report in `r2` that keeps it.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {{subject: string, text: string}[]} mails
 */
const mailedReports = (r2, mails) => mails.map((mail) => [...r2.keys.keys()].find((k) => k.startsWith('reports/') && isDeepStrictEqual(json(r2, k).mail, mail)));
const newFiles = [...PATHS.map((p) => snapshotKey(ID, p)), snapshotKey(ID, 'manifest')].sort();

test('nothing new: one request per file (an ETag only for the metadata), and three writes, the state', async () => {
  const r2 = await liveR2();
  const api = fakeApi(SERVED);
  const run = io(r2, api);
  const state = await checked(run.io);
  assert.equal(api.asked.length, PATHS.length);
  assert.ok(api.asked.every((a) => (a.etag !== null) === isMetadataPath(a.path)));
  // The check runs (the state it puts over the one it read), compares with OLD, then nothing new.
  assert.deepEqual(r2.puts, [STATE, STATE, STATE]);
  assert.deepEqual(run.mails, []);
  assert.deepEqual(state, {checkedAt: AT, outcome: 'unchanged', baseline: OLD, snapshot: null, report: null, subject: null, mailError: null, unsent: []});
  assert.deepEqual(json(r2, STATE), state);
});

test('a new release that passes: its snapshot, then the report and the email; live.json untouched', async () => {
  const r2 = await liveR2();
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(run.io);
  // The state that it runs, then that it checks against OLD, the snapshot (the manifest after its files),
  // the state while it builds, then built, then the report and the state.
  assert.deepEqual(r2.puts.slice(0, 2), [STATE, STATE]);
  assert.deepEqual(r2.puts.slice(2, -4).sort(), newFiles);
  assert.equal(r2.puts.indexOf(snapshotKey(ID, 'manifest')), PATHS.length + 2);
  assert.deepEqual(r2.puts.slice(-4), [STATE, STATE, reportKey(ID), STATE]);
  assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.live, report.changedFiles], ['changed', ID, OLD, OLD, [factionPath('en', 101)]]);
  assert.equal(report.version, '7.26351.308–7.26356.1');
  assert.deepEqual([report.check.passed, report.check.errors], [true, []]);
  assert.deepEqual(report.summary, [{title: 'Points changed', count: 1, lines: ['Fusiliers (PanOceania): FUSILIER, 12 pts · 0 SWC · Combi Rifle, Pistol, CC Weapon: Points: 10 → 12']}]);
  assert.equal(run.mails.length, 1);
  assert.deepEqual(report.mail, run.mails[0]);
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks pass');
  assert.match(run.mails[0].text, /New snapshot: 20261222T052300Z .*1 file\(s\) changed since 20261217T155616Z/);
  assert.match(run.mails[0].text, /\nNot live: auto-live is paused \("Resume" on the status page turns it on\)\. Production still builds 20261217T155616Z\. To release it by hand/);
  assert.match(run.mails[0].text, /Points changed: 1\n {4}Fusiliers \(PanOceania\): FUSILIER/);
  assert.deepEqual(state, {checkedAt: AT, outcome: 'changed', baseline: OLD, snapshot: null, report: ID, subject: run.mails[0].subject, mailError: null, unsent: []});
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
  const next = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(next.io);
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
  assert.match(run.mails[0].text, /\nNo army was built, so what changed since the live snapshot is not known\.\n/);
});

test('a check while another runs (Check now twice, the cron during a manual check) writes and sends nothing', async () => {
  for (const [outcome, how] of /** @type {const} */ ([
    // Stopped, or still running, while it asks the API: an answer that never comes.
    ['checking', {api: {...fakeApi(dearer()), fetch: () => new Promise(() => {})}}],
    ['building', {api: fakeApi(dearer()), build: stoppedBuild}],
  ])) {
    const r2 = await liveR2();
    const first = io(r2, how.api, 'build' in how ? {build: how.build} : {});
    await stoppedWhile(r2, first.io, outcome);
    const writes = r2.puts.length;
    const api = fakeApi(dearer());
    const second = io(r2, api, {build: async () => assert.fail('built twice'), at: after(RUN_MS - 1000)});
    const state = await checked(second.io);
    assert.deepEqual([state.outcome, state.checkedAt], [outcome, AT]);
    assert.deepEqual([r2.puts.length, api.asked, second.mails, first.mails], [writes, [], [], []]);
    const page = await (await handle(new Request('https://army-updater.example/'), pages(r2, {at: after(60_000)}).pages)).text();
    assert.match(page, outcome === 'building' ? /<dd>Building and checking the new snapshot 20261222T052300Z\.<\/dd>/ : /<dd>Asking the Army API: it is still running\.<\/dd>/);
  }
});

test('a check stopped while it builds (out of memory, CPU time): the next one reports the snapshot, without building it', async () => {
  const r2 = await liveR2();
  await stoppedWhile(r2, io(r2, fakeApi(dearer()), {build: stoppedBuild}).io, 'building');
  const stoppedPage = await (await handle(new Request('https://army-updater.example/'), pages(r2, {at: after(RUN_MS)}).pages)).text();
  assert.match(stoppedPage, /stopped \(past its 15 minutes, or out of memory or CPU time\) while it built snapshot 20261222T052300Z: the next check reports it/);
  // The next check: the report the stopped one couldn't write, under its id, and no request to the API.
  const api = fakeApi(dearer());
  const next = io(r2, api, {build: async () => assert.fail('built again'), at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(api.asked, []);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.checkedAt, report.snapshot, report.baseline, report.changedFiles, report.check], ['changed', AT, ID, OLD, [factionPath('en', 101)], null]);
  assert.match(report.error, /^The check of 2026-12-22 05:23 UTC downloaded this snapshot, then was stopped/);
  assert.equal(next.mails[0].subject, 'Army data: new Army files, checks did not finish');
  assert.match(next.mails[0].text, /\nNot live: its checks did not finish\. Production still builds 20261217T155616Z\.\n/);
  assert.deepEqual([state.outcome, state.baseline, state.report], ['changed', OLD, ID]);
  // The day after, the API is asked again, against that snapshot.
  const day3 = await checked(io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)}).io);
  assert.deepEqual([day3.outcome, day3.baseline], ['unchanged', ID]);
});

test('stopped between its snapshot\'s manifest and the state that says it builds: the next check builds and reports it', async () => {
  const r2 = await liveR2((key, value) => (stateSays('building')(key, value) ? 'stop' : undefined));
  // The put never returns: the Worker was stopped there.
  void check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(snapshotKey(ID, 'manifest')); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(json(r2, STATE).outcome, 'checking');
  const api = fakeApi(dearer());
  const next = io(fakeR2(r2.keys), api, {build: passingBuild, at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(api.asked, []);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.changedFiles, report.check.passed], ['changed', ID, OLD, [factionPath('en', 101)], true]);
  assert.equal(next.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks pass');
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  const day3 = await checked(io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(2 * 24 * 3600_000)}).io);
  assert.deepEqual([day3.outcome, day3.baseline, day3.report], ['unchanged', ID, ID]);
});

test('a state that can\'t be written while it builds: the check reports the snapshot all the same', async () => {
  const r2 = await liveR2((key, value) => (stateSays('building')(key, value) ? 'fail' : undefined));
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(run.io);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.snapshot, report.check.passed], ['changed', ID, true]);
  assert.equal(run.mails.length, 1);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
});

test('stopped after its report was written: the next check sends the email again, and reports nothing twice', async () => {
  const r2 = await liveR2();
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(ID)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(json(r2, STATE).outcome, 'checking');
  const writes = r2.puts.length;
  const next = io(r2, fakeApi(dearer()), {build: async () => assert.fail('built again'), at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(next.mails, [json(r2, reportKey(ID)).mail]);
  assert.equal(r2.puts.slice(writes).filter((k) => k.startsWith('reports/')).length, 0);
  // It asked the API as usual, against the snapshot.
  assert.deepEqual([state.outcome, state.baseline, state.report, state.mailError], ['unchanged', ID, ID, null]);
});

/**
 * A check whose Worker is stopped while it asks the API: it waits for the
 * last file's answer forever. Resolves once it does.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {Parameters<typeof io>[2]} [how]
 */
async function stoppedAsking(r2, how) {
  const api = fakeApi(dearer());
  let asking = false;
  const fetch = (/** @type {Parameters<typeof api.fetch>} */ ...[url, init]) => {
    if (!String(url).endsWith(PATHS.at(-1) ?? '')) return api.fetch(url, init);
    asking = true;
    return new Promise(() => {});
  };
  const run = io(r2, {...api, fetch}, how);
  void check(run.io);
  for (let i = 0; i < 1000 && !asking; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(asking);
  return run;
}

test('a check stopped while it asked the API (a slow API, 15 minutes): the next reports it failed, under its id, then asks the API itself; each email once', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, r2.keys.has(snapshotKey(ID, 'manifest'))], ['checking', ID, false]);
  const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: NEXT_DAY}).pages)).text();
  assert.match(page, /<dd>It was stopped \(past its 15 minutes, or out of memory or CPU time\) before it finished/);
  const NEXT = '20261223T052300Z';
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(NEXT)]);
  const stopped = json(r2, reportKey(ID));
  assert.deepEqual([stopped.outcome, stopped.checkedAt, stopped.snapshot, stopped.baseline, stopped.changedFiles], ['failed', AT, null, OLD, []]);
  assert.match(stopped.error, /^It began asking the Army API, and left neither a whole snapshot nor a report: it was stopped .*, or R2 refused its last write/);
  assert.deepEqual(run.mails.map((m) => m.subject), ['Army data: the check of 2026-12-22 05:23 UTC failed', 'Army data: new release 7.26351.308–7.26356.1, checks pass']);
  assert.match(run.mails[0].text, /No whole snapshot was written: the newest is still 20261217T155616Z/);
  assert.deepEqual([state.outcome, state.baseline, state.snapshot, state.report, state.unsent], ['changed', OLD, null, NEXT, []]);
  // The day after: nothing new, and nothing sent again.
  const day3 = io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const last = await checked(day3.io);
  assert.deepEqual(day3.mails, []);
  assert.deepEqual([last.outcome, last.baseline, last.report, last.unsent], ['unchanged', NEXT, NEXT, []]);
});

test('a slow API every day: each check stopped while it asked is reported by the next, once', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  // Day 2: reports day 1's, then is stopped while it asks the API too.
  const DAY2 = '20261223T052300Z';
  const day2 = await stoppedAsking(fakeR2(r2.keys), {at: NEXT_DAY});
  assert.deepEqual(mailedReports(r2, day2.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, json(r2, STATE).report, json(r2, STATE).unsent], ['checking', DAY2, ID, []]);
  // Day 3: day 2's alone, and the API answers: nothing new.
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(DAY2)]);
  assert.match(json(r2, reportKey(DAY2)).error, /The check of 2026-12-24 05:23 UTC wrote this report\.$/);
  assert.deepEqual([state.outcome, state.baseline, state.report, state.unsent], ['unchanged', OLD, DAY2, []]);
});

test('a check stopped while it asked the API, and email failing: its report and the release\'s are kept, and sent the next day, oldest first', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  const NEXT = '20261223T052300Z';
  const day2 = await checked(io(fakeR2(r2.keys), fakeApi(dearer()), {mailFails: new Error('destination address not verified'), at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.report, day2.unsent], ['changed', NEXT, [ID, NEXT]]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(NEXT)]);
  assert.deepEqual([state.outcome, state.report, state.unsent, state.mailError], ['unchanged', NEXT, [], null]);
});

test('a check stopped before it asked the API: nothing to report, and the next asks it', async () => {
  const r2 = await liveR2();
  // Stopped at its second state, the one it writes before it asks the API.
  const {r2: stopping, seen} = stoppingAt(r2.keys, {n: 2});
  void check(io(stopping, fakeApi(dearer())).io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', null]);
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual([run.mails, [...r2.keys.keys()].filter((k) => k.startsWith('reports/'))], [[], []]);
  assert.deepEqual([state.outcome, state.report], ['unchanged', null]);
});

test('a check stopped while it asked the API, then the next stopped as it wrote that report: the one after writes it, with the first\'s time', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: reportKey(ID)});
  void check(io(stopping, fakeApi(dearer()), {at: NEXT_DAY}).io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  // Its state, written first, still names day 1's snapshot.
  assert.deepEqual([json(r2, STATE).checkedAt, json(r2, STATE).snapshot, r2.keys.has(reportKey(ID))], [NEXT_DAY.toISOString(), ID, false]);
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, reportKey(ID)).outcome, json(r2, reportKey(ID)).checkedAt], ['failed', AT]);
  assert.deepEqual([state.outcome, state.report, state.unsent], ['unchanged', ID, []]);
});

test('a check whose last write R2 refuses (the state after nothing new, the report of an API error): the next reports it as one that left neither a whole snapshot nor a report', async () => {
  const path = factionPath('es', 504);
  for (const {api, refused} of [
    {api: fakeApi(SERVED), refused: stateSays('unchanged')},
    {api: fakeApi(dearer(), {status: {[path]: 500}}), refused: (/** @type {string} */ key, /** @type {string} */ _value) => key === reportKey(ID)},
  ]) {
    const r2 = await liveR2((key, value) => (refused(key, value) ? 'fail' : undefined));
    await assert.rejects(check(io(r2, api).io), /R2 is down/);
    assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, r2.keys.has(reportKey(ID))], ['checking', ID, false]);
    const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: NEXT_DAY});
    const state = await checked(run.io);
    assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
    assert.match(json(r2, reportKey(ID)).error, /left neither a whole snapshot nor a report: it was stopped .*, or R2 refused its last write \(the state that says nothing is new, or the report of a failure\)/);
    assert.deepEqual([state.outcome, state.report, state.unsent], ['unchanged', ID, []]);
  }
});

test('a check that fails (R2 refuses) as it writes the report of one that left no whole snapshot: its email and the status page say so, the next writes that report, and the newer stays the state\'s', async () => {
  const r2 = await liveR2();
  await stoppedAsking(r2);
  const DAY2 = '20261223T052300Z';
  const failed = io(fakeR2(r2.keys, (key) => (key === reportKey(ID) ? 'fail' : undefined)), fakeApi(SERVED), {at: NEXT_DAY});
  const day2 = await checked(failed.io);
  assert.deepEqual([day2.outcome, day2.snapshot, day2.report, r2.keys.has(reportKey(ID))], ['failed', ID, DAY2, false]);
  assert.match(failed.mails[0].text, /It was finishing what the check 20261222T052300Z left and did not report: its snapshot, or, if it left none whole, a report that says so\./);
  const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: NEXT_DAY}).pages)).text();
  assert.match(page, /<dd>It failed while it finished what the check 20261222T052300Z left \(its snapshot, or a report that it left none whole\)/);
  // R2 takes it again: day 1's report is written, with its time, and sent;
  // day 2's, newer, is still the state's newest report.
  const run = io(fakeR2(r2.keys), fakeApi(SERVED), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, reportKey(ID)).outcome, json(r2, reportKey(ID)).checkedAt], ['failed', AT]);
  assert.deepEqual([day3.outcome, day3.snapshot, day3.report, day3.subject, day3.unsent], ['unchanged', null, DAY2, day2.subject, []]);
});

test('a release reported and mailed whose last state R2 refuses, then a check that fails as it reads that report: the one after sends it again, and it is the state\'s newest, not the newer failure', async () => {
  const r2 = await liveR2((key, value) => (stateSays('changed')(key, value) ? 'fail' : undefined));
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  await assert.rejects(check(day1.io), /R2 is down/);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, day1.mails.length], ['checking', ID, 1]);
  const DAY2 = '20261223T052300Z';
  const day2 = await checked(io(fakeR2(r2.keys, undefined, (key) => key === reportKey(ID)), fakeApi(dearer()), {at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.snapshot, day2.report], ['failed', ID, DAY2]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([day3.outcome, day3.baseline, day3.snapshot, day3.report, day3.subject, day3.unsent], ['unchanged', ID, null, ID, day1.mails[0].subject, []]);
  // The status page links the release's report.
  const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: after(2 * 24 * 3600_000)}).pages)).text();
  assert.ok(page.includes(`<a class="btn" href="/reports/${ID}.json">Report <span class="id">${ID}</span></a>`));
});

test('an API error or a file that isn\'t an army: no whole snapshot, a failure reported, live.json untouched', async () => {
  const path = factionPath('es', 504);
  for (const api of [fakeApi(dearer(), {status: {[path]: 500}}), fakeApi(new Map([...dearer(), [path, '<html>502</html>']]))]) {
    const r2 = await liveR2();
    const run = io(r2, api);
    const state = await checked(run.io);
    assert.equal(r2.keys.has(snapshotKey(ID, 'manifest')), false);
    assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
    assert.deepEqual(r2.puts.slice(-2), [reportKey(ID), STATE]);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.outcome, report.snapshot, report.baseline], ['failed', null, OLD]);
    assert.match(report.error, /units\/es\/504/);
    assert.equal(run.mails[0].subject, 'Army data: the check of 2026-12-22 05:23 UTC failed');
    assert.match(run.mails[0].text, /No whole snapshot was written: the newest is still 20261217T155616Z\. A download cut short leaves its files in raw\/20261222T052300Z\/ with no manifest/);
    assert.deepEqual([state.outcome, state.report], ['failed', ID]);
    // A download cut short is no snapshot: the next check compares with OLD.
    const next = await checked(io(r2, fakeApi(SERVED), {at: NEXT_DAY}).io);
    assert.deepEqual([next.outcome, next.baseline, next.report], ['unchanged', OLD, ID]);
  }
});

test('a newer snapshot than live, with what the API serves: nothing is written again', async () => {
  const r2 = await liveR2();
  await holding(r2.keys, NEWER, NEWER_AT, dearer());
  const state = await checked(io(r2, fakeApi(dearer())).io);
  assert.deepEqual([state.outcome, state.baseline], ['unchanged', NEWER]);
  assert.deepEqual(r2.puts, [STATE, STATE, STATE]);
});

test('the baseline is the newest whole snapshot: R2\'s list is read to its last page, a folder without a manifest is skipped, and no older manifest is read', async () => {
  // A download that stopped, newer than ID: files, no manifest.
  const STOPPED = '20261223T052300Z';
  const keys = await holding(await holding(await holding(new Map(), OLD, OLD_AT), NEWER, NEWER_AT, dearer()), ID, AT);
  keys.set(snapshotKey(STOPPED, factionPath('en', 101)), /** @type {string} */ (keys.get(snapshotKey(ID, factionPath('en', 101)))));
  const r2 = fakeR2(keys);
  /** @type {string[]} */
  const read = [];
  /** @type {(string | undefined)[]} */
  const cursors = [];
  const bucket = armyBucket({...r2,
    get: (key) => { read.push(key); return r2.get(key); },
    list: (options) => { cursors.push(options.cursor); return r2.list(options); }});
  // Two folders a page: OLD and NEWER, then ID and STOPPED.
  const newest = await newestSnapshot(bucket);
  assert.deepEqual([newest?.id, newest?.manifest.fetchedAt], [ID, AT]);
  assert.deepEqual(cursors, [undefined, '2']);
  assert.deepEqual(read, [snapshotKey(STOPPED, 'manifest'), snapshotKey(ID, 'manifest')]);
  // None whole: null. A manifest it can't read stops it, with the key.
  assert.equal(await newestSnapshot(armyBucket(fakeR2(new Map([[snapshotKey(STOPPED, factionPath('en', 101)), '{}']])))), null);
  assert.equal(await newestSnapshot(armyBucket(fakeR2())), null);
  await assert.rejects(newestSnapshot(armyBucket(fakeR2(new Map([...keys, [snapshotKey(ID, 'manifest'), '{}']])))), /^Error: raw\/20261222T052300Z\/manifest\.json: fetchedAt: /);
});

test('an email that can\'t be sent: the report is written all the same, the state says why, and the next check sends it again', async () => {
  const r2 = await liveR2();
  const state = await checked(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  assert.ok(r2.keys.has(reportKey(ID)));
  assert.equal(state.mailError, 'destination address not verified');
  const page = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  assert.match(page, /Emails not sent yet: <a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a>\. The next check sends it again, oldest first \(last failure: destination address not verified\)\./);
  // Still failing the next day: the error stays, for the day after.
  const day2 = await checked(io(r2, fakeApi(dearer()), {mailFails: new Error('still not verified'), at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.report, day2.mailError], ['unchanged', ID, 'still not verified']);
  const run = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(run.mails, [json(r2, reportKey(ID)).mail]);
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks FAIL');
  assert.deepEqual([day3.outcome, day3.report, day3.subject, day3.mailError], ['unchanged', ID, run.mails[0].subject, null]);
  // Sent: not again.
  const day4 = io(r2, fakeApi(dearer()), {at: after(3 * 24 * 3600_000)});
  await check(day4.io);
  assert.deepEqual(day4.mails, []);
});

test('emails not sent before a newer report: each is kept until it is sent, oldest first', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  // R0 (ID): its email fails, and again the next day.
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified, at: NEXT_DAY}).io);
  // Day 3: R1, a newer release, and the email still fails.
  const R1 = '20261224T052300Z';
  const day3 = await checked(io(r2, fakeApi(dearer(4)), {mailFails: notVerified, at: after(2 * 24 * 3600_000)}).io);
  const page = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  // Day 4: the email works again: R0's, then R1's.
  const run = io(r2, fakeApi(dearer(4)), {at: after(3 * 24 * 3600_000)});
  const day4 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(R1)]);
  assert.deepEqual([day3.outcome, day3.report, day3.unsent, day3.mailError], ['changed', R1, [ID, R1], 'destination address not verified']);
  assert.match(page, /Emails not sent yet: <a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a>, <a href="\/reports\/20261224T052300Z\.json">20261224T052300Z<\/a>\. The next check sends them again, oldest first \(last failure: destination address not verified\)\./);
  assert.deepEqual([day4.outcome, day4.report, day4.unsent, day4.mailError], ['unchanged', R1, [], null]);
  const day5 = io(r2, fakeApi(dearer(4)), {at: after(4 * 24 * 3600_000)});
  await check(day5.io);
  assert.deepEqual(day5.mails, []);
});

test('an email not sent, then a check stopped after a newer report: the next check sends both, oldest first', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  // The next day: R1, its report written, then the Worker is stopped before the state says so.
  const R1 = '20261223T052300Z';
  const stopped = fakeR2(r2.keys, (key, value) => (stateSays('changed')(key, value) ? 'stop' : undefined));
  void check(io(stopped, fakeApi(dearer(4)), {mailFails: notVerified, at: NEXT_DAY}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(R1)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', R1]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer(4)), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID), reportKey(R1)]);
  assert.deepEqual([state.outcome, state.baseline, state.report, state.unsent, state.mailError], ['unchanged', R1, R1, [], null]);
});

test('a state from before `unsent` (phase 5) is read, and its report\'s email that wasn\'t sent is sent again', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // The state as phase 5 wrote it.
  r2.keys.set(STATE, JSON.stringify({checkedAt: AT, outcome: 'changed', baseline: OLD, snapshot: null, report: ID, subject: json(r2, reportKey(ID)).mail.subject,
    mailError: 'destination address not verified'}));
  const page = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  assert.match(page, /Emails not sent yet: <a href="\/reports\/20261222T052300Z\.json">20261222T052300Z<\/a>\. The next check sends it again, oldest first \(last failure: destination address not verified\)\./);
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([state.outcome, state.report, state.unsent, state.mailError], ['unchanged', ID, [], null]);
});

test('an email sent again, then a report R2 doesn\'t read: the one sent isn\'t sent again, the other is kept', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  // R0 (ID), then R1 the next day: neither email is sent.
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  const R1 = '20261223T052300Z';
  await check(io(r2, fakeApi(dearer(4)), {mailFails: notVerified, at: NEXT_DAY}).io);
  // The email works again, but R2 doesn't answer for R1's report.
  const run = io(fakeR2(r2.keys, undefined, (key) => key === reportKey(R1)), fakeApi(dearer(4)), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([day3.outcome, day3.report, day3.unsent], ['unchanged', R1, [R1]]);
  assert.equal(day3.mailError, 'reports/20261223T052300Z.json could not be read to send its email again: R2 is down');
  // R2 answers again: R1's alone.
  const day4 = io(r2, fakeApi(dearer(4)), {at: after(3 * 24 * 3600_000)});
  const state = await checked(day4.io);
  assert.deepEqual(mailedReports(r2, day4.mails), [reportKey(R1)]);
  assert.deepEqual([state.unsent, state.mailError], [[], null]);
});

test('a check stopped after a newer report, and an older email whose report R2 doesn\'t read: the newer is sent, the older kept', async () => {
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  await check(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  // The next day: R1, its report written, then the Worker is stopped before the state says so.
  const R1 = '20261223T052300Z';
  const stopped = fakeR2(r2.keys, (key, value) => (stateSays('changed')(key, value) ? 'stop' : undefined));
  void check(io(stopped, fakeApi(dearer(4)), {mailFails: notVerified, at: NEXT_DAY}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(R1)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  // The email works again, but R2 doesn't answer for R0's report.
  const run = io(fakeR2(r2.keys, undefined, (key) => key === reportKey(ID)), fakeApi(dearer(4)), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(R1)]);
  assert.deepEqual([day3.outcome, day3.baseline, day3.snapshot, day3.report, day3.unsent], ['unchanged', R1, null, R1, [ID]]);
  // R2 answers again: R0's alone.
  const day4 = io(r2, fakeApi(dearer(4)), {at: after(3 * 24 * 3600_000)});
  const state = await checked(day4.io);
  assert.deepEqual(mailedReports(r2, day4.mails), [reportKey(ID)]);
  assert.deepEqual(state.unsent, []);
});

test('a report gone from R2 (deleted by hand): its email is no longer kept to send again', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  r2.keys.delete(reportKey(ID));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([state.outcome, state.unsent, state.mailError], ['unchanged', [], null]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), ['reports/20261222T052300Z.json is not in R2 khepri-army, or keeps no email: it is not sent again']);
});

test(`at most ${UNSENT_MAX} emails are kept to send again: a newer one drops the oldest`, async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  const notVerified = new Error('destination address not verified');
  // UNSENT_MAX reports of 2026-11-01, oldest first, none of their emails sent.
  const old = Array.from({length: UNSENT_MAX}, (_, i) => `20261101T05${String(i).padStart(4, '0')}Z`);
  for (const id of old) r2.keys.set(reportKey(id), JSON.stringify({id, mail: {subject: id, text: id}}));
  r2.keys.set(STATE, JSON.stringify({checkedAt: '2026-11-02T05:23:00.000Z', outcome: 'unchanged', baseline: OLD, snapshot: null, report: old.at(-1), subject: old.at(-1),
    mailError: notVerified.message, unsent: old}));
  const state = await checked(io(r2, fakeApi(dearer()), {mailFails: notVerified}).io);
  assert.deepEqual([state.outcome, state.report, state.unsent], ['changed', ID, [...old.slice(1), ID]]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), [`reports/${old[0]}.json's email is not sent again: more than ${UNSENT_MAX} were not sent`]);
});

test('a state that names a report both as unsent and as a stopped check\'s: its email is sent once', async () => {
  const r2 = await liveR2();
  const unsent = await checked(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // Written by hand: the check as if stopped after its report.
  r2.keys.set(STATE, JSON.stringify({...unsent, outcome: 'checking', snapshot: ID}));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(ID)]);
  assert.deepEqual([state.outcome, state.unsent], ['unchanged', []]);
});

test('a check stopped after it sent the emails not sent before: the next doesn\'t send them again', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // The next day the email works, and the Worker is stopped at the state
  // put before the download (the first that names a baseline).
  let stopped = false;
  const stopping = fakeR2(r2.keys, (key, value) => {
    if (key !== STATE || JSON.parse(value).baseline === null) return undefined;
    stopped = true;
    return 'stop';
  });
  const day2 = io(stopping, fakeApi(dearer()), {at: NEXT_DAY});
  void check(day2.io);
  for (let i = 0; i < 1000 && !stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(mailedReports(r2, day2.mails), [reportKey(ID)]);
  const run = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([day3.outcome, day3.unsent], ['unchanged', []]);
});

/**
 * R2 over `keys` where the Worker is stopped at the `n`th put of the state
 * (1: the one that says the check runs), at the put of `key`, or at the
 * first put `when` picks.
 * @param {Map<string, string>} keys
 * @param {{n?: number, key?: string, when?: (key: string, value: string) => boolean}} at
 */
function stoppingAt(keys, {n = Infinity, key: at, when = () => false}) {
  const seen = {states: 0, stopped: false};
  const r2 = fakeR2(keys, (key, value) => {
    if (key === STATE) seen.states++;
    if (seen.states !== n && key !== at && !when(key, value)) return undefined;
    seen.stopped = true;
    return 'stop';
  });
  return {r2, seen};
}

test('a check stopped right after it said it sent a stopped check\'s email: the next doesn\'t send it again', async () => {
  const r2 = await liveR2();
  // Day 1: stopped after its report was written, before its email went.
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  for (let i = 0; i < 1000 && !r2.keys.has(reportKey(ID)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  // Day 2: sends it, says so (its second state), and is stopped at the next state.
  const {r2: stopping, seen} = stoppingAt(r2.keys, {n: 3});
  const day2 = io(stopping, fakeApi(dearer()), {at: NEXT_DAY});
  void check(day2.io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(mailedReports(r2, day2.mails), [reportKey(ID)]);
  // It hadn't asked the API: its state names no snapshot, so it isn't reported as stopped while it did.
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', null]);
  const run = io(r2, fakeApi(dearer()), {build: async () => assert.fail('built again'), at: after(2 * 24 * 3600_000)});
  const day3 = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([day3.outcome, day3.report, day3.unsent], ['unchanged', ID, []]);
});

test('a check stopped right after it said it sent the emails, while it reported a snapshot whose build was stopped: the next doesn\'t build it', async () => {
  const r2 = await liveR2();
  // Day 1: R0 (ID), its email not sent.
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  // Day 2: R0's email fails again; R1, a newer release, stopped while it builds.
  const R1 = '20261223T052300Z';
  await stoppedWhile(r2, io(r2, fakeApi(dearer(4)), {build: stoppedBuild, mailFails: new Error('destination address not verified'), at: NEXT_DAY}).io, 'building');
  // Day 3: R0's email sent and said so, then stopped as it writes R1's report.
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: reportKey(R1)});
  const day3 = io(stopping, fakeApi(dearer(4)), {at: after(2 * 24 * 3600_000)});
  void check(day3.io);
  for (let i = 0; i < 1000 && !seen.stopped; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(mailedReports(r2, day3.mails), [reportKey(ID)]);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, json(r2, STATE).unsent], ['building', R1, []]);
  // Day 4: R1 reported without a build, as stopped while it built; R0's not sent again.
  const api = fakeApi(dearer(4));
  const run = io(r2, api, {build: async () => assert.fail('built again'), at: after(3 * 24 * 3600_000)});
  const day4 = await checked(run.io);
  assert.deepEqual(api.asked, []);
  assert.deepEqual(mailedReports(r2, run.mails), [reportKey(R1)]);
  const report = json(r2, reportKey(R1));
  assert.deepEqual([report.outcome, report.check], ['changed', null]);
  assert.match(report.error, /^The check of 2026-12-23 05:23 UTC downloaded this snapshot, then was stopped/);
  assert.deepEqual([day4.outcome, day4.report, day4.unsent], ['changed', R1, []]);
});

test(`${UNSENT_MAX} emails not sent and a stopped check's: each is sent again, the oldest too`, async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  const old = Array.from({length: UNSENT_MAX + 1}, (_, i) => `20261101T05${String(i).padStart(4, '0')}Z`);
  for (const id of old) r2.keys.set(reportKey(id), JSON.stringify({id, mail: {subject: id, text: id}}));
  // Stopped after the last's report: its state still says it runs, and names that report's snapshot.
  r2.keys.set(STATE, JSON.stringify({checkedAt: '2026-11-02T05:23:00.000Z', outcome: 'checking', baseline: OLD, snapshot: old.at(-1), report: old.at(-2), subject: old.at(-2),
    mailError: 'destination address not verified', unsent: old.slice(0, -1)}));
  const run = io(r2, fakeApi(SERVED));
  const state = await checked(run.io);
  assert.deepEqual(run.mails.map((m) => m.subject), old);
  assert.deepEqual([state.outcome, state.report, state.unsent, state.mailError], ['unchanged', old.at(-1), [], null]);
  assert.deepEqual(errors.mock.calls, []);
});

test('a report that keeps no email: it is no longer kept to send again', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  const {mail: _, ...report} = json(r2, reportKey(ID));
  r2.keys.set(reportKey(ID), JSON.stringify(report));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(run.mails, []);
  assert.deepEqual([state.outcome, state.unsent, state.mailError], ['unchanged', [], null]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), ['reports/20261222T052300Z.json is not in R2 khepri-army, or keeps no email: it is not sent again']);
});

test('a check asked for by hand starts no sooner than ten minutes after the last began; the cron\'s always runs', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(SERVED)).io);
  const writes = r2.puts.length;
  const api = fakeApi(SERVED);
  const soon = await checked(io(r2, api, {at: after(MANUAL_GAP_MS - 1000)}).io, {manual: true});
  assert.deepEqual([soon.checkedAt, r2.puts.length, api.asked], [AT, writes, []]);
  const cron = await checked(io(r2, fakeApi(SERVED), {at: after(MANUAL_GAP_MS - 1000)}).io);
  assert.equal(cron.checkedAt, after(MANUAL_GAP_MS - 1000).toISOString());
  const later = await checked(io(r2, fakeApi(SERVED), {at: after(2 * MANUAL_GAP_MS)}).io, {manual: true});
  assert.equal(later.checkedAt, after(2 * MANUAL_GAP_MS).toISOString());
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

test('a check that fails (R2 doesn\'t answer) while it finishes a snapshot a stopped one left: its state still names it, and the next reports it', async () => {
  // What R2 fails to answer: the report the stopped check may have written
  // (leftBehind), the baseline's manifest (the files changed since it).
  for (const failing of [reportKey(ID), snapshotKey(OLD, 'manifest')]) {
    // Stopped between its snapshot's manifest and the state that says it builds.
    const r2 = await liveR2((key, value) => (stateSays('building')(key, value) ? 'stop' : undefined));
    void check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
    for (let i = 0; i < 1000 && !r2.keys.has(snapshotKey(ID, 'manifest')); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(json(r2, STATE).outcome, 'checking');
    const failed = io(fakeR2(r2.keys, undefined, (key) => key === failing), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
    const day2 = await checked(failed.io);
    assert.deepEqual([day2.outcome, day2.snapshot, day2.baseline], ['failed', ID, OLD]);
    assert.equal(r2.keys.has(reportKey(ID)), false);
    assert.match(failed.mails[0].text, /It was finishing what the check 20261222T052300Z left and did not report: its snapshot, or, if it left none whole, a report that says so\. The next check finishes it/);
    const page = await (await handle(new Request('https://army-updater.example/'), pages(fakeR2(r2.keys), {at: NEXT_DAY}).pages)).text();
    assert.match(page, /<dd>It failed while it finished what the check 20261222T052300Z left \(its snapshot, or a report that it left none whole\): see the report\. The next check finishes it\.<\/dd>/);
    // R2 answers again: the snapshot is reported, as its check's, against
    // OLD, and the API isn't asked.
    const api = fakeApi(dearer());
    const run = io(fakeR2(r2.keys), api, {build: passingBuild, at: after(2 * 24 * 3600_000)});
    const day3 = await checked(run.io);
    assert.deepEqual(api.asked, []);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.outcome, report.snapshot, report.baseline, report.changedFiles, report.check.passed], ['changed', ID, OLD, [factionPath('en', 101)], true]);
    assert.deepEqual(run.mails.map((m) => m.subject), ['Army data: new release 7.26351.308–7.26356.1, checks pass']);
    assert.deepEqual([day3.outcome, day3.snapshot, day3.report], ['changed', null, ID]);
    const day4 = await checked(io(fakeR2(r2.keys), fakeApi(dearer()), {at: after(3 * 24 * 3600_000)}).io);
    assert.deepEqual([day4.outcome, day4.baseline, day4.report], ['unchanged', ID, ID]);
  }
});

test('a build that passed and a report R2 doesn\'t take: the next check builds and reports it, not as stopped while it built', async () => {
  const r2 = await liveR2((key) => (key === reportKey(ID) ? 'fail' : undefined));
  await assert.rejects(check(io(r2, fakeApi(dearer()), {build: passingBuild}).io), /R2 is down/);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', ID]);
  const api = fakeApi(dearer());
  const next = io(fakeR2(r2.keys), api, {build: passingBuild, at: NEXT_DAY});
  const state = await checked(next.io);
  assert.deepEqual(api.asked, []);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.outcome, report.check.passed, report.error], ['changed', true, null]);
  assert.deepEqual(next.mails.map((m) => m.subject), ['Army data: new release 7.26351.308–7.26356.1, checks pass']);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
});

test('the cron and "Check now" begun at once, with or without a state yet: one checks and reports, the other writes and sends nothing', async () => {
  const withState = await liveR2();
  await check(io(withState, fakeApi(SERVED), {at: after(-24 * 3600_000)}).io);
  for (const r2 of [await liveR2(), withState]) {
    const cron = io(r2, fakeApi(dearer()), {build: passingBuild});
    const manual = io(r2, fakeApi(dearer()), {build: passingBuild, at: after(1000)});
    await Promise.all([check(cron.io), check(manual.io, {manual: true})]);
    const made = [...r2.keys.keys()].filter((k) => k.endsWith('/manifest.json') && k !== snapshotKey(OLD, 'manifest'));
    assert.equal(made.length, 1, made.join());
    assert.equal([...r2.keys.keys()].filter((k) => k.startsWith('reports/')).length, 1);
    assert.equal(cron.mails.length + manual.mails.length, 1);
    assert.equal(json(r2, STATE).outcome, 'changed');
  }
});

test('a baseline file gone from R2 is downloaded again, as a change, so the checks don\'t all fail; R2 failing to answer still fails the check', async () => {
  const path = factionPath('es', 801);
  const r2 = await liveR2();
  r2.keys.delete(snapshotKey(OLD, path));
  const run = io(r2, fakeApi(SERVED), {build: passingBuild});
  const state = await checked(run.io);
  assert.deepEqual([state.outcome, state.baseline, json(r2, reportKey(ID)).changedFiles], ['changed', OLD, [path]]);
  assert.equal(r2.keys.get(snapshotKey(ID, path)), SERVED.get(path));
  const day2 = await checked(io(r2, fakeApi(SERVED), {at: NEXT_DAY}).io);
  assert.deepEqual([day2.outcome, day2.baseline], ['unchanged', ID]);
  const down = await liveR2();
  const failed = await checked(io(fakeR2(down.keys, undefined, (key) => key === snapshotKey(OLD, path)), fakeApi(SERVED)).io);
  assert.equal(failed.outcome, 'failed');
  assert.match(json(down, reportKey(ID)).error, /R2 is down/);
});

test('the status page and a report are read without a write or a request; GET /check does nothing', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(dearer())).io);
  const writes = r2.puts.length;
  const {pages: reading, started} = pages(r2);
  const get = (/** @type {string} */ path) => handle(new Request(`https://army-updater.example${path}`), reading);
  const page = await get('/');
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.match(body, /Snapshot 20261217T155616Z, downloaded 2026-12-17T15:56:16\.834Z/);
  assert.match(panelOf(body, 'report'), /<p class="subject">Army data: new release 7\.26351\.308–7\.26356\.1, checks FAIL<\/p>\n<div class="act"><a class="btn" href="\/reports\/20261222T052300Z\.json">Report <span class="id">20261222T052300Z<\/span><\/a><\/div>/);
  assert.match(body, /<form method="post" action="\/check">/);
  assert.deepEqual(await (await get(`/reports/${ID}.json`)).json(), json(r2, reportKey(ID)));
  assert.equal((await get('/reports/..%2Fstate.json')).status, 404);
  assert.equal((await get('/reports/20991231T000000Z.json')).status, 404);
  assert.equal((await get('/check')).status, 405);
  assert.equal((await get('/live.json')).status, 404);
  assert.equal(r2.puts.length, writes);
  assert.equal(started.count, 0);
  // R2's folders (OLD's and ID's: one page of its list) are listed once a page view, for the first screen and the snapshots both (read.js pageView).
  let lists = 0;
  const counted = {...r2, list: (/** @type {{prefix?: string, delimiter?: string, cursor?: string}} */ options) => { lists++; return r2.list(options); }};
  await (await handle(new Request('https://army-updater.example/'), pages(counted).pages)).text();
  assert.equal(lists, 1);
});

test('a page is one response: no script, nothing from another host, and a Content-Security-Policy that says so; its answers to a POST too', async () => {
  const r2 = await liveR2();
  const run = pages(r2);
  for (const res of [await handle(new Request('https://army-updater.example/'), run.pages), await postTo(run.pages, '/check')]) {
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    // No form-action: after the Access session ran out, a button's POST is sent on to Access's login, on another host (html.js).
    assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; frame-ancestors 'none'");
    const body = await res.text();
    assert.doesNotMatch(body, /<script|<link|<img|<iframe| on[a-z]+=/i);
    // Every URL is this site's own path, or a font inlined as data.
    assert.deepEqual([...body.matchAll(/(?:href|action|src)=["']?([^"' >]+)|url\(([^)]*)\)/g)].map((m) => m[1] ?? m[2]).filter((u) => !/^\/|^data:font\/woff2;/.test(u)), []);
  }
  // An answer to a POST has its way back.
  assert.match(await (await postTo(pages(r2, {at: after(MANUAL_GAP_MS)}).pages, '/check')).text(), /<p><a class="btn" href="\/">Back to the status<\/a><\/p>/);
});

test('the status page says first whether all is well; else what needs the owner, each with its button where there is one', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const well = await statusText(pages(r2).pages);
  assert.match(well, /<p class="signal st-ok"><span>Signal · <span class="nw">2026-12-22 05:23 UTC<\/span><\/span><\/p>\n<h2 class="headline" id="h-status">All systems nominal<\/h2>/);
  assert.doesNotMatch(well, /class="issues"/);
  // Auto-live paused, then a release whose checks fail, its email not sent, seen by a Worker with no hook.
  r2.keys.set(SWITCH, JSON.stringify({on: false, at: AT, by: 'owner', why: 'Pause pressed on the status page'}));
  await check(io(r2, fakeApi(dearer()), {mailFails: new Error('destination address not verified')}).io);
  const page = await statusText(pages(r2, {hook: undefined, at: after(3600_000)}).pages);
  assert.match(page, /<p class="signal st-warn"><span>Alert · 4 items need you · /);
  const issues = issuesOf(page);
  assert.deepEqual(issueTitles(page), ['Release 7.26351.308–7.26356.1 failed its checks', 'Auto-live is paused', 'No deploy hook', '1 email not sent']);
  // Its checks fail: the report says what to mend, and "Make live" would fail them again.
  assert.match(issues, new RegExp(`<p>Snapshot ${ID} is not live: its checks do not pass\\. Its report says what failed\\.</p>\\n<div class="go"><a class="btn" href="/reports/${ID}\\.json">Open report</a></div>`));
  assert.ok(issues.includes(`<a class="btn" href="/reports/${ID}.json">Open report</a>`));
  assert.ok(issues.includes('<form method="post" action="/resume"><button class="btn primary">Resume</button></form>'));
  assert.ok(issues.includes('<p>The next check sends it again, oldest first (last failure: destination address not verified).</p>\n' +
    '<div class="go"><form method="post" action="/check"><button class="btn primary">Check now</button></form></div>'));
  // No button for the hook: a secret put by hand.
  assert.match(issues, /<h3>No deploy hook<\/h3><p>The Worker has no deploy hook \(the secret DEPLOY_HOOK\), so every release is held until it has one\.<\/p><\/li>/);
  // A check that runs: at work, nothing wrong.
  switchedOn(r2);
  r2.keys.set(STATE, JSON.stringify({...json(r2, STATE), checkedAt: after(3600_000).toISOString(), outcome: 'checking', unsent: []}));
  r2.keys.set(LIVE, liveText(ID));
  r2.keys.set(reportKey(ID), JSON.stringify({...json(r2, reportKey(ID)), check: {passed: true, errors: [], warnings: []}}));
  assert.match(await statusText(pages(r2, {at: after(3600_000 + 60_000)}).pages), /<p class="signal st-run"><span>Working · check running · [^\n]*\n<h2 class="headline" id="h-status">Check in progress<\/h2>\n<dl/);
  // A build that failed, while the check runs: the page says first what needs the owner, with the button that builds again.
  r2.keys.set(DEPLOY, JSON.stringify({snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200, outcome: {status: 'failed', at: AT, mailError: null}}));
  const failed = await statusText(pages(r2, {at: after(3600_000 + 60_000)}).pages);
  assert.match(failed, /<h2 class="headline" id="h-status">Needs attention<\/h2>/);
  assert.deepEqual(issueTitles(failed), ['Production build failed']);
  assert.match(issuesOf(failed), /<div class="go"><form method="post" action="\/rebuild"><button class="btn warn">Rebuild now<\/button><\/form><\/div><\/li>/);
  // What can't be read: the page can't say all is well.
  r2.keys.set(STATE, '{"oops"');
  r2.keys.set(DEPLOY, '[');
  r2.keys.set(LIVE_LOG, '{"pending":3}');
  const lost = await statusText(pages(r2, {at: after(3600_000 + 60_000)}).pages);
  assert.deepEqual(issueTitles(lost), ['updater/live-log.json can&#39;t be read', 'updater/state.json can&#39;t be read', 'updater/deploy.json can&#39;t be read']);
  assert.match(issuesOf(lost), /<h3>updater\/state\.json can&#39;t be read<\/h3><p>[^<]*<\/p>\n<div class="go"><form method="post" action="\/check">/);
  assert.match(issuesOf(lost), /<h3>updater\/deploy\.json can&#39;t be read<\/h3><p>[^<]*<\/p>\n<div class="go"><form method="post" action="\/rebuild">/);
  // None there yet (a fresh bucket) is no error.
  for (const key of [STATE, DEPLOY, LIVE_LOG]) r2.keys.delete(key);
  assert.deepEqual(issueTitles(await statusText(pages(r2, {at: after(3600_000 + 60_000)}).pages)), []);
});

test('a release held while auto-live was paused still needs the owner once auto-live is back on: the first screen says why, with its "Make live" ("Check now" while a stopped make refuses it, none with no hook); once made live, nothing', async () => {
  const r2 = await liveR2();
  r2.keys.set(SWITCH, JSON.stringify({on: false, at: OLD_AT, by: 'owner', why: 'Pause pressed on the status page'}));
  await check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: false, held: 'paused', live: OLD});
  const run = pages(r2, {at: after(60_000)});
  assert.equal((await postTo(run.pages, '/resume')).status, 303);
  const page = await statusText(run.pages);
  assert.deepEqual(issueTitles(page), ['Release 7.26351.308–7.26356.1 passed its checks, and is held']);
  const issues = issuesOf(page);
  assert.match(issues, new RegExp(`<p>Snapshot ${ID} is not live\\. Its report says it was held: auto-live is paused \\(&#34;Resume&#34; on the status page ` +
    'turns it on\\)\\.</p>'));
  // "Make live", behind its second tap, goes forward; and the report.
  const report = `<a class="btn" href="/reports/${ID}\\.json">Open report</a></div>`;
  assert.match(issues, new RegExp(`<div class="go"><details class="arm"><summary class="btn danger">[^\\n]*</summary>\\n<div class="arm-body"><p>[^\\n]*</p>\\n` +
    `<form method="post" action="/live"><input type="hidden" name="snapshot" value="${ID}"><button class="btn danger solid">Confirm make live</button></form>` +
    `</div></details><span class="does">goes forward</span>${report}`));
  // A "Make live" stopped, still to report: POST /live refuses another until a check reports it, so "Check now" in its place, on both items.
  const state = r2.keys.get(STATE);
  r2.keys.set(STATE, JSON.stringify({...json(r2, STATE), making: {snapshot: OLD, at: AT}}));
  const refused = pages(r2, {at: after(3600_000)}).pages;
  assert.equal((await postLive(refused, ID)).status, 409);
  const stopped = issuesOf(await statusText(refused));
  const checkNow = '<div class="go"><form method="post" action="/check"><button class="btn primary">Check now</button></form>';
  assert.match(stopped, new RegExp(`and is held</h3><p>[^<]*</p>\\n${checkNow}${report}`));
  assert.match(stopped, new RegExp(`<h3>&#34;Make live&#34; of ${OLD} was stopped</h3><p>[^<]*</p>\\n${checkNow}</div></li>`));
  // No deploy hook: made live, it would be held again, so no "Make live".
  r2.keys.set(STATE, /** @type {string} */ (state));
  assert.match(issuesOf(await statusText(pages(r2, {hook: undefined, at: after(3600_000)}).pages)), new RegExp(`and is held</h3><p>[^<]*</p>\\n<div class="go">${report}`));
  // Made live with it: nothing needs the owner.
  await makeRun(r2, ID, {at: after(120_000)});
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.match(await statusText(pages(r2, {at: after(3600_000)}).pages), /<h2 class="headline" id="h-status">All systems nominal<\/h2>/);
});

test('the daily check that didn\'t begin (no Cron Trigger) needs the owner once it is RUN_MS late, with "Check now"; not after a check begun up to RUN_MS before it', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  await check(io(r2, fakeApi(SERVED)).io);
  const seen = async (/** @type {number} */ ms) => issuesOf(await statusText(pages(r2, {at: new Date(NEXT_DAY.getTime() + ms)}).pages));
  assert.equal(await seen(RUN_MS - 1000), '');
  assert.match(await seen(RUN_MS), new RegExp('<h3>The daily check did not begin</h3><p>No check began at 2026-12-23 05:23 UTC, when the daily one is due\\. ' +
    `The last began at 2026-12-22 05:23 UTC: nothing new since snapshot ${OLD}\\.</p>\\n<div class="go"><form method="post" action="/check">`));
  // A check begun 10 minutes before the daily one may have held the lock then: nothing missed; the next day's is.
  await check(io(r2, fakeApi(SERVED), {at: new Date(NEXT_DAY.getTime() - 10 * 60_000)}).io, {manual: true});
  assert.equal(await seen(12 * 3600_000), '');
  assert.match(await seen(24 * 3600_000 + RUN_MS), /<h3>The daily check did not begin<\/h3><p>No check began at 2026-12-24 05:23 UTC/);
});

test('POST /check starts a check and answers at once; refused from another site\'s page, past Access, or sooner than ten minutes after the last', async () => {
  const r2 = await liveR2();
  const post = (/** @type {ReturnType<typeof pages>['pages']} */ io, /** @type {string | null} */ origin = 'https://army-updater.example') =>
    handle(new Request('https://army-updater.example/check', {method: 'POST', headers: origin ? {Origin: origin} : {}}), io);
  const run = pages(r2);
  assert.equal((await post(run.pages, 'https://evil.example')).status, 403);
  assert.equal((await post(pages(r2, {access: false}).pages)).status, 403);
  assert.equal(run.started.count, 0);
  // The check runs after the answer (index.js, the queue): nothing is written here.
  const res = await post(run.pages, null);
  assert.equal(res.status, 202);
  assert.match(await res.text(), /Check started\. It runs on its own, so this page can be closed/);
  assert.deepEqual([run.started.count, r2.puts], [1, []]);
  // Once a check has begun, not again for ten minutes.
  await check(io(r2, fakeApi(SERVED)).io, {manual: true});
  const soon = pages(r2, {at: after(MANUAL_GAP_MS - 60_000)});
  const refused = await post(soon.pages);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('retry-after'), '60');
  assert.match(await refused.text(), /The next can start at 2026-12-22 05:33 UTC/);
  assert.equal(soon.started.count, 0);
  const later = pages(r2, {at: after(MANUAL_GAP_MS)});
  assert.equal((await post(later.pages)).status, 202);
  assert.equal(later.started.count, 1);
});

/**
 * POST `path` to the pages, from the updater's own page unless `origin`.
 * @param {ReturnType<typeof pages>['pages']} io
 * @param {string} path
 * @param {string | null} [origin]
 */
const postTo = (io, path, origin = 'https://army-updater.example') =>
  handle(new Request(`https://army-updater.example${path}`, {method: 'POST', headers: origin ? {Origin: origin} : {}}), io);
const statusText = async (/** @type {ReturnType<typeof pages>['pages']} */ io) => (await handle(new Request('https://army-updater.example/'), io)).text();
/** What the first screen lists as needing the owner (hero.js). @param {string} page */
const issuesOf = (page) => page.match(/<ol class="issues">[\s\S]*?<\/ol>/)?.[0] ?? '';
/** Their titles. @param {string} page */
const issueTitles = (page) => [...issuesOf(page).matchAll(/<h3>([^<]*)<\/h3>/g)].map((m) => m[1]);

test('POST /rebuild asks the deploy hook once, then sends the browser back to the status, which shows the build; deploy.json says so, the check\'s state is untouched', async () => {
  const r2 = await liveR2();
  await check(io(r2, fakeApi(SERVED)).io);
  const state = r2.keys.get(STATE);
  const puts = r2.puts.length;
  const run = pages(r2, {at: after(60_000)});
  assert.match(panelOf(await statusText(run.pages), 'build'), /<p class="empty">None asked for from here yet\.<\/p>\n(?:.*\n)*<div class="act"><form method="post" action="\/rebuild"><button class="btn">Rebuild now<\/button><\/form>/);
  const res = await postTo(run.pages, '/rebuild');
  assert.deepEqual([res.status, res.headers.get('location'), await res.text()], [303, '/', '']);
  assert.deepEqual(run.posted, [{url: HOOK, method: 'POST'}]);
  // With a timeout: a hook that never answers would outlast what the runtime keeps of a closed tab's request.
  assert.ok(run.signals[0] instanceof AbortSignal);
  assert.equal(run.signals[0].aborted, false);
  assert.deepEqual(r2.puts.slice(puts), [DEPLOY]);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: after(60_000).toISOString(), status: 'started', code: 200});
  assert.equal(r2.keys.get(STATE), state);
  assert.match(panelOf(await statusText(run.pages), 'build'), new RegExp(`<dd>2026-12-22 05:24 UTC: Production build ${BUILD} started, of snapshot ${OLD}: Workers Builds builds and deploys it`));
  assert.equal(run.started.count, 0);
});

test('a closed tab loses no record: POST /rebuild hands the runtime the build and its record (ctx.waitUntil), which outlive the request', async () => {
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  const r2 = await liveR2((key) => (key === DEPLOY ? held : undefined));
  const run = pages(r2);
  // The tab closes: its answer is never read, and the runtime sees through only what it was handed.
  void postTo(run.pages, '/rebuild');
  for (let i = 0; i < 1000 && run.posted.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(run.posted.length, 1);
  assert.equal(run.kept.length, 1);
  const settles = (/** @type {Promise<unknown>} */ p) => Promise.race([p.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 20))]);
  // Still running while the record's put waits.
  assert.equal(await settles(run.kept[0]), false);
  assert.equal(r2.keys.has(DEPLOY), false);
  release();
  assert.equal(await settles(run.kept[0]), true);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: AT, status: 'started', code: 200});
});

test('POST /rebuild while a check runs: the build is asked for, and the check\'s state and deploy.json both stay as each wrote them', async () => {
  const r2 = await liveR2();
  /** @type {() => void} */
  let finish = () => {};
  const held = new Promise((resolve) => { finish = () => resolve(undefined); });
  /** @type {typeof passingBuild} */
  const build = async (get, snapshot) => {
    await held;
    return passingBuild(get, snapshot);
  };
  const running = check(io(r2, fakeApi(dearer()), {build}).io);
  for (let i = 0; i < 1000 && !(r2.keys.has(STATE) && json(r2, STATE).outcome === 'building'); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(json(r2, STATE).outcome, 'building');
  const run = pages(r2, {at: after(60_000)});
  assert.equal((await postTo(run.pages, '/rebuild')).status, 303);
  const deploy = json(r2, DEPLOY);
  finish();
  const state = await running;
  assert.equal(state?.outcome, 'changed');
  assert.deepEqual(json(r2, STATE), state);
  assert.deepEqual(json(r2, DEPLOY), deploy);
  assert.equal(r2.puts.filter((k) => k === DEPLOY).length, 1);
  assert.equal(run.posted.length, 1);
});

test('a build of main still queued: the hook hands it back (already_exists), and the status page says no second one was started', async () => {
  const r2 = await liveR2();
  const run = pages(r2, {answer: HOOK_QUEUED});
  assert.equal((await postTo(run.pages, '/rebuild')).status, 303);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: AT, status: 'queued', code: 200});
  assert.match(panelOf(await statusText(run.pages), 'build'), new RegExp(`<dd>2026-12-22 05:23 UTC: Production build ${BUILD} was already queued, so no second one was started\\. It builds the snapshot live\\.json names when it runs \\(${OLD} when asked\\)\\.</dd>`));
});

test('POST /rebuild is refused from another site\'s page, past Access, and as a GET: nothing asked, nothing written', async () => {
  const r2 = await liveR2();
  const run = pages(r2);
  assert.equal((await postTo(run.pages, '/rebuild', 'https://evil.example')).status, 403);
  const outside = pages(r2, {access: false});
  assert.equal((await postTo(outside.pages, '/rebuild')).status, 403);
  for (const method of ['GET', 'HEAD']) {
    const res = await handle(new Request('https://army-updater.example/rebuild', {method}), run.pages);
    assert.deepEqual([res.status, res.headers.get('allow')], [405, 'POST']);
  }
  assert.deepEqual([run.posted, outside.posted, r2.puts], [[], [], []]);
});

test('a deploy hook that answers an error or doesn\'t answer: asked once, no retry, and the status page says so', async () => {
  for (const [answer, code, says] of /** @type {const} */ ([
    [{status: 500, body: 'Internal Server Error'}, 500, 'No build started, as the deploy hook answered HTTP 500\\. Press &#34;Rebuild now&#34; again\\.'],
    // It may have queued one before the timeout, or before the connection dropped.
    ['throws', null, 'The deploy hook did not answer, so the build may not have started: Workers Builds&#39; dashboard shows whether it did\\. If not, press &#34;Rebuild now&#34; again\\.'],
  ])) {
    const r2 = await liveR2();
    const run = pages(r2, {answer});
    const res = await postTo(run.pages, '/rebuild');
    assert.deepEqual([res.status, res.headers.get('location')], [303, '/']);
    assert.equal(run.posted.length, 1);
    assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: null, at: AT, status: 'not-started', code});
    assert.match(panelOf(await statusText(run.pages), 'build'), new RegExp(`<dd>2026-12-22 05:23 UTC: ${says}</dd>`));
  }
});

test('no hook, or no live.json it can read: not started, and the answer says why; nothing asked, nothing written', async () => {
  const r2 = await liveR2();
  const unset = pages(r2, {hook: undefined});
  const res = await postTo(unset.pages, '/rebuild');
  assert.equal(res.status, 502);
  assert.match(await res.text(), /<p>Not started: the Worker has no deploy hook \(the secret DEPLOY_HOOK, README &#34;The army updater&#34;\)\.<\/p>/);
  assert.deepEqual([unset.posted, r2.puts], [[], []]);
  // The build reads that snapshot, and stops without it.
  for (const [live, why] of [[null, 'live\\.json is not in R2 khepri-army'], ['{"snapshot":"<script>x</script>"}', 'live\\.json: snapshot: .*&#60;script&#62;x&#60;/script&#62;']]) {
    const broken = await liveR2();
    if (live === null) broken.keys.delete(LIVE);
    else broken.keys.set(LIVE, live);
    const run = pages(broken);
    const res = await postTo(run.pages, '/rebuild');
    assert.equal(res.status, 502);
    const body = await res.text();
    assert.match(body, new RegExp(`<p>Not started: the build reads the snapshot live\\.json names, and live\\.json can&#39;t be read: ${why}`));
    assert.equal(body.includes('<script>'), false);
    assert.deepEqual([run.posted, broken.puts], [[], []]);
  }
});

test('the deploy hook\'s URL is in no R2 write, mail, page or console line', async (t) => {
  const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) => t.mock.method(console, /** @type {'log'} */ (m), () => {}));
  const r2 = await liveR2();
  /** @type {string[]} */
  const seen = [];
  const written = () => [...r2.keys.values()];
  for (const answer of [HOOK_ANSWER, {status: 500, body: `no hook at ${HOOK}`}, /** @type {const} */ ('throws')]) {
    const run = pages(r2, {answer});
    const res = await postTo(run.pages, '/rebuild');
    seen.push(await res.text(), JSON.stringify([...res.headers]), await statusText(run.pages), ...written());
    assert.equal(run.posted[0].url, HOOK);
  }
  // A check after a rebuild, auto-live on: the release made live, the hook
  // asked until it answers; its writes and its email.
  switchedOn(r2);
  const day = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY, answers: [{status: 500, body: `no hook at ${HOOK}`}, 'throws', HOOK_ANSWER]});
  await check(day.io);
  assert.deepEqual([day.posted.length, json(r2, DEPLOY).status], [HOOK_TRIES, 'started']);
  seen.push(...day.mails.flatMap((m) => [m.subject, m.text]), ...written(), await statusText(pages(r2).pages));
  seen.push(...logs.flatMap((m) => m.mock.calls.map((c) => format(...c.arguments))));
  assert.ok(seen.length > 10);
  assert.deepEqual(seen.filter((s) => s.includes(HOOK_ID)), []);
});

/**
 * Waits until `done()`: a check left running gets there, or is stopped
 * there.
 * @param {() => boolean} done
 */
async function until(done) {
  for (let i = 0; i < 1000 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(done());
}
// The log once ID is made live by the check of AT.
const MADE = {pending: null, log: [...SEEDED.log, {at: AT, from: OLD, to: ID, by: 'auto'}]};
const POINTS = [{title: 'Points changed', count: 1, lines: ['Fusiliers (PanOceania): FUSILIER, 12 pts · 0 SWC · Combi Rifle, Pistol, CC Weapon: Points: 10 → 12']}];
const LIVE_SUBJECT = 'Army data: new release 7.26351.308–7.26356.1, checks pass, live in R2';
// The log's put that says live.json names ID (the flip still pending): before the build is asked for.
const landing = (/** @type {string} */ key, /** @type {string} */ value) => key === LIVE_LOG && JSON.parse(value).log.length === 2;

test('auto-live, stopped between the flip and its report: the next check flips nothing, asks for the build unless it was, and diffs against what was live', async () => {
  // Stopped at the log that says live.json names it (before the build is asked for), while the
  // hook is asked (it never answers), at the build's record (asked for, not recorded), or at the
  // report (both done).
  /** @type {{where: string, key?: string, stop?: typeof landing, answers: HookAnswer[], posts: number, asks: number}[]} */
  const cases = [
    {where: 'the log', stop: landing, answers: [HOOK_ANSWER], posts: 0, asks: 1},
    {where: 'the POST', answers: ['stops'], posts: 1, asks: 1},
    {where: 'the record', key: DEPLOY, answers: [HOOK_ANSWER], posts: 1, asks: 1},
    {where: 'the report', key: reportKey(ID), answers: [HOOK_ANSWER], posts: 1, asks: 0},
  ];
  const BEING = 'Being made live since 2026-12-22 05:23 UTC: snapshot 20261222T052300Z, after 20261217T155616Z. If no check runs now, the next finishes it ' +
    'if live.json names it; else it decides again, and holds it if a rule does.';
  const LANDED = 'Snapshot 20261222T052300Z was made live by the updater at 2026-12-22 05:23 UTC, after 20261217T155616Z.</dd></div>\n' +
    '<div><dt class="lbl">Under way</dt><dd>Its report is not ' +
    'written yet. If no check runs now, the next writes it and asks for its build, unless one was; a publish by hand since stays, and holds it.';
  for (const {where, key, stop, answers, posts, asks} of cases) {
    const r2 = await liveR2();
    switchedOn(r2);
    const {r2: stopping, seen} = stoppingAt(r2.keys, {key, when: stop});
    const day1 = io(stopping, fakeApi(dearer()), {build: passingBuild, answers});
    void check(day1.io);
    await until(() => (key || stop ? seen.stopped : day1.posted.length === 1));
    assert.equal(r2.keys.get(LIVE), liveText(ID), where);
    assert.deepEqual(json(r2, LIVE_LOG).pending, {at: AT, from: OLD, to: ID, by: 'auto'});
    assert.deepEqual([day1.posted.length, day1.mails], [posts, []], where);
    assert.ok((await statusText(pages(r2).pages)).includes(stop ? BEING : LANDED), where);
    const next = fakeR2(r2.keys);
    const api = fakeApi(dearer());
    const day2 = io(next, api, {build: passingBuild, at: NEXT_DAY});
    const state = await checked(day2.io);
    assert.deepEqual(api.asked, []);
    assert.equal(next.puts.includes(LIVE), false);
    assert.equal(day2.posted.length, asks, where);
    // What changed since OLD, which live.json named before the flip: not since ID itself.
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.live, report.summary], [OLD, POINTS]);
    const asked = asks ? NEXT_DAY.toISOString() : AT;
    assert.deepEqual(report.release, {made: true, from: OLD, deploy: {snapshot: ID, build: BUILD, at: asked, status: 'started', code: 200}});
    assert.deepEqual(json(r2, DEPLOY), report.release.deploy);
    assert.deepEqual(json(r2, LIVE_LOG), MADE);
    assert.deepEqual(day2.mails.map((m) => m.subject), [LIVE_SUBJECT]);
    assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  }
});

test('a rollback by hand once a flip made live.json name the release, its check stopped before the report: the next keeps the rollback, holds the release and logs the publish', async () => {
  // The flip asked for the build (production builds ID), then the check was stopped at the report.
  const r2 = await liveR2();
  switchedOn(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: reportKey(ID)});
  const day1 = io(stopping, fakeApi(dearer()), {build: passingBuild});
  void check(day1.io);
  await until(() => seen.stopped);
  assert.deepEqual([r2.keys.get(LIVE), day1.posted.length, day1.mails], [liveText(ID), 1, []]);
  // yarn fetch-army --publish of OLD, without Pause.
  r2.keys.set(LIVE, liveText(OLD));
  const next = fakeR2(r2.keys);
  const day2 = io(next, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const state = await checked(day2.io);
  assert.equal(r2.keys.get(LIVE), liveText(OLD));
  assert.deepEqual([day2.posted, next.puts.includes(LIVE), next.puts.includes(DEPLOY)], [[], false, false]);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.live, report.summary], [OLD, POINTS]);
  assert.deepEqual(report.release, {made: false, held: 'older', live: OLD, landed: AT});
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...MADE.log, {at: NEXT_DAY.toISOString(), from: ID, to: OLD, by: 'hand'}]});
  assert.deepEqual(day2.mails.map((m) => m.subject), ['Army data: new release 7.26351.308–7.26356.1, checks pass']);
  assert.match(day2.mails[0].text, /\nNot live: it was made live in R2 at 2026-12-22 05:23 UTC, then live\.json was published by hand before this report was written: a publish by hand stays, and auto-live never makes this release live again\. Production now builds 20261217T155616Z\. To release it by hand/);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  // A newer release still goes live by itself: Pause holds it.
  const LATER = '20261224T052300Z';
  const day3 = io(r2, fakeApi(dearer(4)), {build: passingBuild, at: after(2 * 24 * 3600_000)});
  await check(day3.io);
  assert.deepEqual([r2.keys.get(LIVE), json(r2, reportKey(LATER)).release.from], [liveText(LATER), OLD]);
});

test('auto-live, R2 refusing live.json\'s write: the check stops there, flip pending, and the next makes the release live', async () => {
  let refused = 0;
  const r2 = await liveR2((key) => (key === LIVE && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  await assert.rejects(check(day1.io), /R2 is down/);
  assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`);
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot], ['checking', ID]);
  assert.deepEqual(json(r2, LIVE_LOG).pending, {at: AT, from: OLD, to: ID, by: 'auto'});
  assert.deepEqual([day1.posted, day1.mails], [[], []]);
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const state = await checked(day2.io);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.equal(day2.posted.length, 1);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.live, report.summary, report.release.made, report.release.from], [OLD, POINTS, true, OLD]);
  // Decided again, and made live, by the check of the next day: the log says when.
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: ID, by: 'auto'}]});
  assert.deepEqual(day2.mails.map((m) => m.subject), [LIVE_SUBJECT]);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
});

test('a flip left pending while live.json still names `from` is decided again: a Pause since, checks that fail when it is built again, or that did not finish hold it, and the flip is cleared', async () => {
  /** @type {{why: string, hold: string, says: RegExp, diffed?: null, stop?: (r2: ReturnType<typeof fakeR2>, key: string, value: string) => 'fail' | undefined, then?: (r2: ReturnType<typeof fakeR2>) => Promise<unknown>, how: Parameters<typeof io>[2]}[]} */
  const cases = [
    {why: 'Pause pressed since', hold: 'paused', then: (r2) => postTo(pages(r2, {at: after(3600_000)}).pages, '/pause'), how: {build: passingBuild},
      says: /\nNot live: auto-live is paused \("Resume" on the status page turns it on\)\. Production still builds 20261217T155616Z\. To release it by hand/},
    // Built with buildSnapshot itself: a cut of the Army fails the checks that need all of it.
    {why: 'the checks fail when it is built again', hold: 'checks', how: {}, says: /\nNot live: its checks do not pass\. Production still builds 20261217T155616Z\.\n/},
    // The state couldn't say the build returned: the next check reports it without building it, nor a diff.
    {why: 'its checks did not finish', hold: 'checks', diffed: null, how: {build: async () => assert.fail('built again')},
      stop: (r2, key, value) => (key === STATE && r2.keys.has(STATE) && json(r2, STATE).outcome === 'building' && JSON.parse(value).outcome === 'checking' ? 'fail' : undefined),
      says: /\nNot live: its checks did not finish\. Production still builds 20261217T155616Z\.\n/},
  ];
  for (const c of cases) {
    let refused = 0;
    /** @type {ReturnType<typeof fakeR2>} */
    const r2 = await liveR2((key, value) => c.stop?.(r2, key, value) ?? (key === LIVE && refused++ === 0 ? 'fail' : undefined));
    switchedOn(r2);
    await assert.rejects(check(io(r2, fakeApi(dearer()), {build: passingBuild}).io), /R2 is down/);
    assert.deepEqual([r2.keys.get(LIVE), json(r2, LIVE_LOG).pending?.to], [`{"snapshot":"${OLD}"}`, ID], c.why);
    await c.then?.(r2);
    const next = fakeR2(r2.keys);
    const day2 = io(next, fakeApi(dearer()), {...c.how, at: NEXT_DAY});
    await check(day2.io);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.live, report.release], ['diffed' in c ? c.diffed : OLD, {made: false, held: c.hold, live: OLD}], c.why);
    assert.equal(r2.keys.get(LIVE), `{"snapshot":"${OLD}"}`, c.why);
    assert.deepEqual([day2.posted, next.puts.includes(LIVE), next.puts.includes(DEPLOY)], [[], false, false], c.why);
    assert.deepEqual(json(r2, LIVE_LOG), SEEDED, c.why);
    assert.doesNotMatch(day2.mails[0].subject, /live in R2/, c.why);
    assert.match(day2.mails[0].text, c.says, c.why);
  }
});

test('a hand publish between a resumed flip\'s read of live.json and its write wins: the write is refused, the release held, the publish logged', async () => {
  let refused = 0;
  const r2 = await liveR2((key) => (key === LIVE && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  await assert.rejects(check(io(r2, fakeApi(dearer()), {build: passingBuild}).io), /R2 is down/);
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  // By hand, as the next check writes live.json: after it read it.
  const racing = fakeR2(r2.keys, (key) => {
    if (key === LIVE) r2.keys.set(LIVE, liveText(NEWER));
    return undefined;
  });
  const day2 = io(racing, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await check(day2.io);
  assert.deepEqual([r2.keys.get(LIVE), day2.posted], [liveText(NEWER), []]);
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: false, held: 'moved', live: NEWER});
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.match(day2.mails[0].text, /\nNot live: live\.json changed while it was checked or made live \(published by hand\?\)\. Production still builds 20261220T090000Z\./);
});

test('R2 refusing deploy.json\'s write after the hook took the build: logged, and the check goes on to report and mail the release; the next asks again', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  let refused = 0;
  const r2 = await liveR2((key) => (key === DEPLOY && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(day1.io);
  assert.deepEqual([r2.keys.get(LIVE), day1.posted.length, r2.keys.has(DEPLOY)], [liveText(ID), 1, false]);
  const deploy = {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200};
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: true, from: OLD, deploy});
  assert.deepEqual(day1.mails.map((m) => m.subject), [LIVE_SUBJECT]);
  assert.match(day1.mails[0].text, new RegExp(`\n2026-12-22 05:23 UTC: Production build ${BUILD} started`));
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.deepEqual([state.outcome, state.report], ['changed', ID]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]),
    [`${DEPLOY} could not record the build of ${ID} asked for at ${AT} (started, HTTP 200): R2 is down. The next check asks for it again.`]);
  // No record of it: the next check asks for it again, and records it.
  const day2 = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  await check(day2.io);
  assert.deepEqual([day2.posted.length, json(r2, DEPLOY).at, day2.mails], [1, NEXT_DAY.toISOString(), []]);
});

test('a read R2 drops while the diff is worked out is tried again, so the release is made live; one that keeps failing holds it, its checks passed', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  // Read only by the diff, once the new snapshot is whole: the live snapshot's English file.
  const en = snapshotKey(OLD, factionPath('en', 101));
  for (const [fails, made] of /** @type {const} */ ([[1, true], [3, false]])) {
    errors.mock.resetCalls();
    let failed = 0;
    const keys = (await liveR2()).keys;
    const r2 = fakeR2(keys, undefined, (key) => key === en && keys.has(snapshotKey(ID, 'manifest')) && failed++ < fails);
    switchedOn(r2);
    const run = io(r2, fakeApi(dearer()), {build: passingBuild});
    await check(run.io);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.check.passed, report.release.made, r2.keys.get(LIVE)], [true, made, made ? liveText(ID) : `{"snapshot":"${OLD}"}`]);
    assert.equal(errors.mock.calls.length, Math.min(fails, 2));
    if (made) {
      assert.deepEqual([report.live, report.summary, report.error], [OLD, POINTS, null]);
    } else {
      assert.deepEqual(report.release, {made: false, held: 'unknown', live: OLD});
      assert.match(report.error, /^The changes since the live snapshot could not be worked out: R2 is down$/);
    }
  }
});

test('a flip left once live.json named it, finished by a check with no deploy hook: made, no build asked for, and the next check with a hook asks for it', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: DEPLOY});
  void check(io(stopping, fakeApi(dearer()), {build: passingBuild}).io);
  await until(() => seen.stopped);
  // The secret deleted since.
  const day2 = io(fakeR2(r2.keys), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY, hook: undefined});
  await check(day2.io);
  assert.deepEqual([json(r2, reportKey(ID)).release, day2.posted, r2.keys.has(DEPLOY)], [{made: true, from: OLD, deploy: null}, [], false]);
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.equal(day2.mails[0].subject, LIVE_SUBJECT);
  assert.match(day2.mails[0].text, /\nLive in R2: live\.json names 20261222T052300Z \(it named 20261217T155616Z\)\.\nNo production build was asked for: the Worker has no deploy hook\. The next check that has one asks for it\.\n/);
  const day3 = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)});
  await check(day3.io);
  assert.deepEqual([day3.posted.length, json(r2, DEPLOY).snapshot, json(r2, DEPLOY).status], [1, ID, 'started']);
});

test('a flip left pending with no report and no check to write it (the state lost): logged as made once live.json named it, its build asked for, and the console says no report comes', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const made = `${LIVE_LOG}: ${ID} was made live at ${AT}, but its check was stopped before its report, and no check's state names it to write one: ` +
    'the flip is logged, with no report or email';
  // Stopped at live.json's write (not made), at the log that says it landed (no build asked for
  // yet), or at the report (the build asked for).
  const cases = [
    {where: 'live.json', at: {key: LIVE}, live: `{"snapshot":"${OLD}"}`, log: SEEDED, asks: 0, says: `${LIVE_LOG}: the flip of ${ID} was left with no report to finish it: not made live`},
    {where: 'the log', at: {when: landing}, live: liveText(ID), log: MADE, asks: 1, says: made},
    {where: 'the report', at: {key: reportKey(ID)}, live: liveText(ID), log: MADE, asks: 0, says: made},
  ];
  for (const c of cases) {
    errors.mock.resetCalls();
    const r2 = await liveR2();
    switchedOn(r2);
    const {r2: stopping, seen} = stoppingAt(r2.keys, c.at);
    void check(io(stopping, fakeApi(dearer()), {build: passingBuild}).io);
    await until(() => seen.stopped);
    r2.keys.delete(STATE);
    const run = io(fakeR2(r2.keys), fakeApi(dearer()), {at: NEXT_DAY});
    const state = await checked(run.io);
    assert.deepEqual([r2.keys.get(LIVE), json(r2, LIVE_LOG), run.posted.length, run.mails], [c.live, c.log, c.asks, []], c.where);
    assert.deepEqual([state.outcome, state.baseline], ['unchanged', ID], c.where);
    assert.deepEqual(errors.mock.calls.map((call) => call.arguments[0]), [c.says], c.where);
  }
});

test('a held flip whose report was written, stopped before the log: the next check logs the hand publish that won, not a flip', async () => {
  const r2 = await liveR2((key, value) => {
    // By hand, as the flip says it is pending.
    if (key === LIVE_LOG && JSON.parse(value).pending) r2.keys.set(LIVE, liveText(NEWER));
    return undefined;
  });
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  switchedOn(r2);
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  await until(() => r2.keys.has(reportKey(ID)));
  assert.deepEqual([json(r2, reportKey(ID)).release.held, json(r2, LIVE_LOG).pending?.to], ['moved', ID]);
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {at: NEXT_DAY});
  await check(run.io);
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.deepEqual(run.posted, []);
});

test('R2 refusing the log once a flip is reported: logged, the check ends as usual, and the next logs the flip, with no second build', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  let refused = 0;
  const r2 = await liveR2((key, value) => (key === LIVE_LOG && JSON.parse(value).pending === null && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(day1.io);
  assert.deepEqual([state.outcome, day1.mails.map((m) => m.subject), json(r2, LIVE_LOG).pending?.to], ['changed', [LIVE_SUBJECT], ID]);
  assert.deepEqual(errors.mock.calls.map((c) => c.arguments[0]), [`${LIVE_LOG} could not say the flip of ${ID} is done: R2 is down`]);
  const day2 = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  await check(day2.io);
  assert.deepEqual([json(r2, LIVE_LOG), day2.posted, day2.mails], [MADE, [], []]);
});

test('a hand publish (yarn fetch-army --publish) is logged by the next check, by hand, once; the first check logs the one it finds', async () => {
  // The first check, with no log yet: the seed, published by hand.
  const fresh = await liveR2();
  fresh.keys.delete(LIVE_LOG);
  await check(io(fresh, fakeApi(SERVED)).io);
  assert.deepEqual(json(fresh, LIVE_LOG), {pending: null, log: [{at: AT, from: null, to: OLD, by: 'hand'}]});
  const r2 = await liveR2();
  await holding(r2.keys, NEWER, NEWER_AT, dearer());
  r2.keys.set(LIVE, liveText(NEWER));
  const run = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.deepEqual([state.outcome, run.mails, run.posted], ['unchanged', [], []]);
  assert.match(await statusText(pages(r2).pages), /<dd>Snapshot 20261220T090000Z was published by hand: the check of 2026-12-23 05:23 UTC saw it\.<\/dd>/);
  const puts = r2.puts.length;
  await check(io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000)}).io);
  assert.equal(r2.puts.slice(puts).includes(LIVE_LOG), false);
});

test('a hand publish while a flip was left pending wins: the release is held, nothing asked, and the publish logged', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: LIVE});
  void check(io(stopping, fakeApi(dearer()), {build: passingBuild}).io);
  await until(() => seen.stopped);
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  r2.keys.set(LIVE, liveText(NEWER));
  const run = io(fakeR2(r2.keys), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await check(run.io);
  assert.deepEqual([r2.keys.get(LIVE), run.posted], [liveText(NEWER), []]);
  const report = json(r2, reportKey(ID));
  assert.deepEqual([report.live, report.release], [OLD, {made: false, held: 'moved', live: NEWER}]);
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: NEXT_DAY.toISOString(), from: OLD, to: NEWER, by: 'hand'}]});
  assert.equal(run.mails[0].subject, 'Army data: new release 7.26351.308–7.26356.1, checks pass');
  assert.match(run.mails[0].text, /\nNot live: live\.json changed while it was checked or made live \(published by hand\?\)\. Production still builds 20261220T090000Z\. To release it by hand/);
});

test(`a deploy hook that answers 500 ${HOOK_TRIES} times: live.json stays flipped, the email says no build started, and each check asks again until one does`, async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const day1 = io(r2, fakeApi(dearer()), {build: passingBuild, answers: [HOOK_500]});
  await check(day1.io);
  assert.equal(day1.posted.length, HOOK_TRIES);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: null, at: AT, status: 'not-started', code: 500});
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.equal(day1.mails[0].subject, LIVE_SUBJECT);
  assert.match(day1.mails[0].text, /\nLive in R2: live\.json names 20261222T052300Z \(it named 20261217T155616Z\)\.\n2026-12-22 05:23 UTC: No build started, as the deploy hook answered HTTP 500\. Press "Rebuild now" again\.\nThe next check asks for it again, until the hook takes one\.\n/);
  // Still failing the next day: asked again, as many times, before the API.
  const day2 = io(r2, fakeApi(dearer()), {at: NEXT_DAY, answers: [HOOK_500]});
  await check(day2.io);
  assert.deepEqual([day2.posted.length, json(r2, DEPLOY).at, day2.mails], [HOOK_TRIES, NEXT_DAY.toISOString(), []]);
  // A 500, then a build: asked twice, and no more.
  const day3 = io(r2, fakeApi(dearer()), {at: after(2 * 24 * 3600_000), answers: [HOOK_500, HOOK_ANSWER]});
  const state = await checked(day3.io);
  assert.deepEqual([day3.posted.length, json(r2, DEPLOY).status, json(r2, DEPLOY).build, state.outcome], [2, 'started', BUILD, 'unchanged']);
  const day4 = io(r2, fakeApi(dearer()), {at: after(3 * 24 * 3600_000)});
  await check(day4.io);
  assert.deepEqual(day4.posted, []);
});

test('auto-live, stopped after a flip\'s report was written: the next check sends its email again and logs the flip, with no second build', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  void check(io(r2, fakeApi(dearer()), {build: passingBuild, mailStops: true}).io);
  await until(() => r2.keys.has(reportKey(ID)));
  assert.deepEqual(json(r2, LIVE_LOG).pending, {at: AT, from: OLD, to: ID, by: 'auto'});
  const run = io(r2, fakeApi(dearer()), {build: async () => assert.fail('built again'), at: NEXT_DAY});
  const state = await checked(run.io);
  assert.deepEqual([mailedReports(r2, run.mails), run.posted], [[reportKey(ID)], []]);
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.deepEqual([state.outcome, state.report, state.unsent], ['unchanged', ID, []]);
});

test('auto-live on: a release that passes is made live in R2 and production build asked for; the email and the page say so, never "is live"', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  const state = await checked(run.io);
  // After the build: the flip pending, live.json, the flip logged (still pending), the build's record, the report,
  // pending cleared, the state.
  assert.deepEqual(r2.puts.slice(-8), [STATE, LIVE_LOG, LIVE, LIVE_LOG, DEPLOY, reportKey(ID), LIVE_LOG, STATE]);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.deepEqual(run.posted, [{url: HOOK, method: 'POST'}]);
  const deploy = {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200};
  assert.deepEqual(json(r2, DEPLOY), deploy);
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: true, from: OLD, deploy});
  assert.deepEqual(json(r2, LIVE_LOG), MADE);
  assert.equal(run.mails[0].subject, LIVE_SUBJECT);
  assert.match(run.mails[0].text, new RegExp(`\nLive in R2: live\\.json names ${ID} \\(it named ${OLD}\\)\\.\n2026-12-22 05:23 UTC: Production build ${BUILD} started, of snapshot ${ID}: Workers Builds builds and deploys it`));
  assert.doesNotMatch(run.mails[0].text, /is live/);
  assert.deepEqual([state.outcome, state.report, state.subject], ['changed', ID, LIVE_SUBJECT]);
  const page = await statusText(pages(r2).pages);
  assert.match(page, /<dd>Snapshot 20261222T052300Z was made live by the updater at 2026-12-22 05:23 UTC, after 20261217T155616Z\.<\/dd>/);
  assert.match(panelOf(page, 'auto'), /<form method="post" action="\/pause"><button class="btn">Pause<\/button><\/form>/);
  // The next check: nothing new, nothing asked, nothing logged.
  const puts = r2.puts.length;
  const next = io(r2, fakeApi(dearer()), {at: NEXT_DAY});
  await check(next.io);
  assert.deepEqual([next.posted, r2.puts.slice(puts).includes(LIVE_LOG)], [[], false]);
});

test('warnings (names unresolved or kept in English) don\'t hold a release: it is made live, and the email lists them', async () => {
  const r2 = await liveR2();
  switchedOn(r2);
  /** @type {typeof passingBuild} */
  const warned = async (get, snapshot) => ({...await passingBuild(get, snapshot), unresolved: ['Equipment 9999']});
  const run = io(r2, fakeApi(dearer()), {build: warned});
  await check(run.io);
  const report = json(r2, reportKey(ID));
  // The Spanish file is still the older version: its names stay in English.
  const warnings = ['Unresolved names: Equipment 9999', 'es names, kept in English for now:', '  - es faction 101 is version 7.26351.308, English is 7.26356.1'];
  assert.deepEqual([report.check.passed, report.check.warnings, report.release.made], [true, warnings, true]);
  assert.match(run.mails[0].text, /\nChecks: pass\n {2}Unresolved names: Equipment 9999\n {2}es names, kept in English for now:\n/);
});

test('auto-live holds a release when a rule says so: live.json untouched, nothing asked, and the email says which', async (t) => {
  // The diff that fails is tried again, logged.
  t.mock.method(console, 'error', () => {});
  const LATER = '20261230T000000Z';
  /** @type {{why: string, hold: string, says: RegExp, live?: string, unreadable?: true, set?: (r2: ReturnType<typeof fakeR2>) => void, how?: Parameters<typeof io>[2]}[]} */
  const cases = [
    {why: 'switch never turned on', hold: 'paused', set: (r2) => r2.keys.delete(SWITCH), says: /auto-live is paused/},
    {why: 'Pause pressed', hold: 'paused', set: (r2) => r2.keys.set(SWITCH, JSON.stringify({on: false, at: AT, by: 'owner', why: 'Pause pressed on the status page'})), says: /auto-live is paused/},
    {why: 'a switch that can\'t be read', hold: 'paused', set: (r2) => r2.keys.set(SWITCH, '{"on":"yes"}'), says: /auto-live is paused/},
    {why: 'no deploy hook', hold: 'no-hook', how: {hook: undefined}, says: /the Worker has no deploy hook \(the secret DEPLOY_HOOK\)/},
    {why: 'the checks fail', hold: 'checks', how: {build: undefined}, says: /Not live: its checks do not pass\. Production still builds 20261217T155616Z\.\n/},
    {why: 'no live.json', hold: 'unknown', live: undefined, set: (r2) => r2.keys.delete(LIVE),
      says: /\nNot live: what changed since the live snapshot is not known \(no live\.json, or the diff failed\), so nothing says what it would change\. R2 has no live\.json, so production keeps what it last built\. To release it by hand/},
    {why: 'a live.json that can\'t be read', hold: 'unknown', live: '{"snapshot":1}', unreadable: true, set: (r2) => r2.keys.set(LIVE, '{"snapshot":1}'),
      says: /\nNot live: what changed since the live snapshot is not known \(no live\.json, or the diff failed\), so nothing says what it would change\. R2's live\.json can't be read, so a production build stops before it deploys: production keeps what it last built\. To release it by hand/},
    // live.json names a snapshot R2 doesn't hold: the diff fails.
    {why: 'the diff failed', hold: 'unknown', live: liveText(NEWER), set: (r2) => r2.keys.set(LIVE, liveText(NEWER)), says: /not known/},
    // A rollback by hand from LATER, made live before.
    {why: 'older than the log', hold: 'older', set: (r2) => r2.keys.set(LIVE_LOG, JSON.stringify({pending: null, log: [{at: AT, from: OLD, to: LATER, by: 'auto'}, {at: AT, from: LATER, to: OLD, by: 'hand'}]})),
      says: /it is not newer than every snapshot made live: auto-live never goes back to one, so a rollback sticks\./},
  ];
  for (const c of cases) {
    const r2 = await liveR2();
    switchedOn(r2);
    c.set?.(r2);
    const run = io(r2, fakeApi(dearer()), {build: passingBuild, ...c.how});
    await check(run.io);
    const report = json(r2, reportKey(ID));
    assert.deepEqual([report.release.made, report.release.held, report.release.unreadable], [false, c.hold, c.unreadable], c.why);
    assert.equal(r2.keys.get(LIVE), 'live' in c ? c.live : `{"snapshot":"${OLD}"}`, c.why);
    assert.deepEqual([run.posted, r2.puts.includes(DEPLOY), json(r2, LIVE_LOG).pending], [[], false, null], c.why);
    assert.match(run.mails[0].text, c.says, c.why);
    assert.doesNotMatch(run.mails[0].subject, /live in R2/, c.why);
  }
});

test('auto-live, live.json published by hand while the check made it live: the write is refused (its ETag moved), and the release held', async () => {
  const r2 = await liveR2((key, value) => {
    // By hand, as the flip says it is pending.
    if (key === LIVE_LOG && JSON.parse(value).pending) r2.keys.set(LIVE, liveText(NEWER));
    return undefined;
  });
  await holding(r2.keys, NEWER, NEWER_AT, SERVED);
  switchedOn(r2);
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  await check(run.io);
  assert.deepEqual([r2.keys.get(LIVE), run.posted], [liveText(NEWER), []]);
  assert.deepEqual(json(r2, reportKey(ID)).release, {made: false, held: 'moved', live: NEWER});
  assert.match(run.mails[0].text, /\nNot live: live\.json changed while it was checked or made live \(published by hand\?\)\. Production still builds 20261220T090000Z\./);
  const logged = {pending: null, log: [...SEEDED.log, {at: AT, from: OLD, to: NEWER, by: 'hand'}]};
  assert.deepEqual(json(r2, LIVE_LOG), logged);
  // Logged once.
  await check(io(r2, fakeApi(dearer()), {at: NEXT_DAY}).io);
  assert.deepEqual(json(r2, LIVE_LOG), logged);
});

test('a live-log.json that can\'t be read stops the check, which reports why; it is not written over', async () => {
  const r2 = await liveR2();
  const broken = '{"pending":null,"log":[{"to":"x"}]}';
  r2.keys.set(LIVE_LOG, broken);
  const api = fakeApi(dearer());
  const state = await checked(io(r2, api, {build: passingBuild}).io);
  assert.deepEqual([state.outcome, api.asked, r2.keys.get(LIVE_LOG)], ['failed', [], broken]);
  assert.match(json(r2, reportKey(ID)).error, /^updater\/live-log\.json can't be read: log\.0\.at: /);
  assert.match(await statusText(pages(r2).pages), /<dd>updater\/live-log\.json can&#39;t be read: /);
});

test('POST /resume and /pause turn auto-live on and off, then back to the status; refused from another site\'s page, past Access, and as a GET', async () => {
  const r2 = await liveR2();
  const run = pages(r2);
  const RESUME = /<form method="post" action="\/resume"><button class="btn primary">Resume<\/button><\/form>/;
  const never = panelOf(await statusText(run.pages), 'auto');
  assert.match(never, /<dd>Off: it has never been turned on \(R2 has no updater\/switch\.json\)\. &#34;Resume&#34; turns it on\.<\/dd>/);
  assert.match(never, RESUME);
  for (const path of ['/resume', '/pause']) {
    assert.equal((await postTo(run.pages, path, 'https://evil.example')).status, 403);
    assert.equal((await postTo(pages(r2, {access: false}).pages, path)).status, 403);
    for (const method of ['GET', 'HEAD']) assert.equal((await handle(new Request(`https://army-updater.example${path}`, {method}), run.pages)).status, 405);
  }
  assert.deepEqual(r2.puts, []);
  const res = await postTo(run.pages, '/resume');
  assert.deepEqual([res.status, res.headers.get('location')], [303, '/']);
  assert.deepEqual(json(r2, SWITCH), {on: true, at: AT, by: 'owner', why: 'Resume pressed on the status page'});
  const on = panelOf(await statusText(run.pages), 'auto');
  assert.match(on, /<dd>On since 2026-12-22 05:23 UTC \(Resume pressed on the status page\): a release that passes every check is made live in R2, and production is built from it\.<\/dd>/);
  assert.match(on, /<form method="post" action="\/pause"><button class="btn">Pause<\/button><\/form>/);
  const later = pages(r2, {at: after(60_000)});
  assert.equal((await postTo(later.pages, '/pause')).status, 303);
  assert.deepEqual(json(r2, SWITCH), {on: false, at: after(60_000).toISOString(), by: 'owner', why: 'Pause pressed on the status page'});
  const paused = panelOf(await statusText(later.pages), 'auto');
  assert.match(paused, /<dd>Paused since 2026-12-22 05:24 UTC \(Pause pressed on the status page\): a release is reported, not made live, until &#34;Resume&#34;\.<\/dd>/);
  assert.match(paused, RESUME);
  assert.deepEqual(r2.puts, [SWITCH, SWITCH]);
  // The panel says it in its own row (the first screen does too: hero.js).
  assert.match(panelOf(await statusText(pages(r2, {hook: undefined}).pages), 'auto'),
    /<div><dt class="lbl">Hook<\/dt><dd>The Worker has no deploy hook \(the secret DEPLOY_HOOK\), so every release is held until it has one\.<\/dd><\/div>/);
  r2.keys.set(SWITCH, '{"on":"yes"}');
  const unreadable = panelOf(await statusText(pages(r2).pages), 'auto');
  assert.match(unreadable, /<dd>Off: updater\/switch\.json can&#39;t be read\. &#34;Resume&#34; writes it again, on\.<\/dd>/);
  assert.match(unreadable, RESUME);
});

test('deploy.json, written by a check and by "Rebuild now": the record of the later ask is kept, whichever lands last', async () => {
  let raced = false;
  const press = pages(fakeR2(), {at: after(60_000)});
  const r2 = await liveR2((key) => {
    if (key !== DEPLOY || raced) return undefined;
    raced = true;
    // "Rebuild now", pressed a minute after the check asked, records first.
    return postTo({...press.pages, bucket: armyBucket(r2), rebuild: () => rebuild({...press.pages, bucket: armyBucket(r2), fetch: fakeHook([HOOK_ANSWER]).fetch, hook: HOOK})}, '/rebuild');
  });
  switchedOn(r2);
  const run = io(r2, fakeApi(dearer()), {build: passingBuild});
  await check(run.io);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: BUILD, at: after(60_000).toISOString(), status: 'started', code: 200});
  // The check's own record is in its report.
  assert.equal(json(r2, reportKey(ID)).release.deploy.at, AT);
});

// How a build Workers Builds' events are of ends: [payload.status, payload.buildOutcome].
const ENDS = {succeeded: ['success', 'success'], failed: ['failed', 'failure'], canceled: ['canceled', 'canceled']};
/**
 * A Workers Builds event as its Event Subscription puts it on the queue
 * (developers.cloudflare.com/queues/event-subscriptions/events-schemas/,
 * "Workers Builds"): the build `uuid` (BUILD unless given) ended as
 * `outcome`, on `branch`, started by `source`, created at `created` and
 * stopped at `stopped` (unless given, a second and four minutes after AT).
 * @param {keyof typeof ENDS} outcome
 * @param {{uuid?: string, branch?: string, source?: string, created?: Date, stopped?: Date}} [how]
 */
function buildEventBody(outcome, {uuid = BUILD, branch = 'main', source = 'deploy_hook', created = after(1000), stopped = after(4 * 60_000)} = {}) {
  const [status, buildOutcome] = ENDS[outcome];
  const since = (/** @type {number} */ ms) => new Date(created.getTime() + ms).toISOString();
  return {
    type: `cf.workersBuilds.worker.build.${outcome}`,
    source: {type: 'workersBuilds.worker', workerName: 'khepri-f2f'},
    payload: {
      buildUuid: `build-${uuid}`, status, buildOutcome,
      createdAt: created.toISOString(), initializingAt: since(1000), runningAt: since(9000), stoppedAt: stopped.toISOString(),
      buildTriggerMetadata: {buildTriggerSource: source, branch, commitHash: 'abc1234', commitMessage: 'A commit', author: 'someone',
        buildCommand: 'yarn build:production', deployCommand: 'yarn deploy:production', rootDirectory: '/', repoName: 'khepri-f2f', providerAccountName: 'someone', providerType: 'github'},
    },
    metadata: {accountId: 'account-id', eventSubscriptionId: 'subscription-id', eventSchemaVersion: 1, eventTimestamp: stopped.toISOString()},
  };
}
/**
 * `bodies` delivered as one batch of BUILDS_QUEUE (events.js buildEvents),
 * with the clock at `at` and the email failing with `mailFails`: what was
 * done with each (acked, or retried: delivered again), and the emails.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {unknown[]} bodies
 * @param {{at?: Date, mailFails?: Error}} [how]
 */
async function deliver(r2, bodies, how = {}) {
  const run = io(r2, fakeApi(SERVED), how);
  /** @type {string[]} */
  const done = [];
  await buildEvents(run.io, bodies.map((body) => ({body, ack: () => done.push('ack'), retry: () => done.push('retry')})));
  return {done, mails: run.mails};
}
// R2 once the check of AT made ID live, auto-live on, and the hook started BUILD for it.
async function flipped() {
  const r2 = await liveR2();
  switchedOn(r2);
  await check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200});
  return r2;
}
/** What the consumer logged, by `method`: its own lines only. @param {{mock: {calls: {arguments: unknown[]}[]}}} method */
const queueLines = (method) => method.mock.calls.map((c) => format(...c.arguments)).filter((l) => l.startsWith(`${BUILDS_QUEUE}: `));

test('the production build of a release made live fails, or is canceled: one email with its id and the rollback steps, however often its event comes; deploy.json and the status page say so, the check\'s state untouched', async () => {
  for (const [outcome, ended] of /** @type {const} */ ([['failed', 'failed'], ['canceled', 'was canceled']])) {
    const r2 = await flipped();
    const state = r2.keys.get(STATE);
    const puts = r2.puts.length;
    const heard = after(5 * 60_000);
    // A queue delivers at least once (developers.cloudflare.com/queues/reference/delivery-guarantees/): twice at once, then later.
    const first = await deliver(r2, [buildEventBody(outcome), buildEventBody(outcome)], {at: heard});
    const later = await deliver(r2, [buildEventBody(outcome)], {at: after(10 * 60_000)});
    assert.deepEqual([first.done, later.done, first.mails.length, later.mails], [['ack', 'ack'], ['ack'], 1, []]);
    assert.equal(first.mails[0].subject, `Army data: the production build of snapshot ${ID} ${ended}`);
    assert.equal(first.mails[0].text, [
      `Workers Builds says production build ${BUILD} ${ended} (the army updater heard at 2026-12-22 05:28 UTC). The updater asked for it at 2026-12-22 05:23 UTC, ` +
        `to build main with snapshot ${ID}, the one live.json named.`,
      '',
      `Production still serves what it last deployed. While live.json names ${ID}, every production and preview build builds it: if it is what broke this ` +
        'build, they fail too. Workers Builds\' dashboard (the Worker khepri-f2f) has the build\'s log.',
      '',
      'To build it again: "Rebuild now" on the updater\'s status page.',
      `To roll back to ${OLD}, the snapshot live before it: "Make live" on it on the updater's status page, which checks it again first and pauses auto-live.`,
      `Or by hand: yarn fetch-army --offline ${OLD} --publish, from a checkout of main whose .cache/army holds ${OLD} (not one only the updater ` +
        'downloaded: no script copies a snapshot from R2), then "Rebuild now" (README, "Updating the Army data"); press Pause first, or auto-live makes ' +
        'the next release live by itself.',
    ].join('\n'));
    assert.deepEqual(r2.puts.slice(puts), [DEPLOY]);
    assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200, outcome: {status: outcome, at: heard.toISOString(), mailError: null}});
    assert.equal(r2.keys.get(STATE), state);
    assert.match(panelOf(await statusText(pages(r2).pages), 'build'), new RegExp(`<dd>2026-12-22 05:23 UTC: Production build ${BUILD} started, of snapshot ${ID}: [^<]*</dd></div>\n` +
      `<div><dt class="lbl">Outcome</dt><dd>Workers Builds said at 2026-12-22 05:28 UTC that it ${ended}: production still serves what it last deployed\\. Emailed\\.</dd>`));
  }
});

test('the production build of a release made live succeeds: deploy.json and the status page say so, with no email; the check\'s state untouched', async () => {
  const r2 = await flipped();
  const state = r2.keys.get(STATE);
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [buildEventBody('succeeded'), buildEventBody('succeeded')], {at: after(5 * 60_000)});
  assert.deepEqual([done, mails, r2.puts.slice(puts)], [['ack', 'ack'], [], [DEPLOY]]);
  assert.deepEqual(json(r2, DEPLOY).outcome, {status: 'succeeded', at: after(5 * 60_000).toISOString()});
  assert.equal(r2.keys.get(STATE), state);
  assert.match(panelOf(await statusText(pages(r2).pages), 'build'), /<dd>Workers Builds said at 2026-12-22 05:28 UTC that it succeeded: built and deployed\.<\/dd>/);
});

test('a "Rebuild now" build canceled by hand is mailed too: the updater asked for it', async () => {
  const r2 = await liveR2();
  assert.equal((await postTo(pages(r2).pages, '/rebuild')).status, 303);
  const {done, mails} = await deliver(r2, [buildEventBody('canceled')], {at: after(60_000)});
  assert.deepEqual([done, mails.length, json(r2, DEPLOY).outcome.status], [['ack'], 1, 'canceled']);
  assert.equal(mails[0].subject, `Army data: the production build of snapshot ${OLD} was canceled`);
  // The seed, published by hand, has none before it.
  assert.match(mails[0].text, /\nTo roll back to an earlier snapshot: "Make live" on it on the updater's status page[^\n]*\nOr by hand: yarn fetch-army --offline <id> --publish, from a checkout of main whose \.cache\/army holds <id> \(/);
});

test('every other build\'s outcome is ignored, and logged with both ids: one asked for before the flip, a preview\'s, a push to main\'s, any while none was asked for or the hook gave no id; nothing written or mailed', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const EARLIER = '0f0f0f0f-1111-2222-3333-444444444444';
  const PREVIEW = '1e1e1e1e-5555-6666-7777-888888888888';
  const PUSH = '2d2d2d2d-9999-aaaa-bbbb-cccccccccccc';
  const r2 = await liveR2();
  const none = await deliver(r2, [buildEventBody('failed', {uuid: EARLIER})]);
  assert.deepEqual([none.done, none.mails, r2.puts], [['ack'], [], []]);
  // "Rebuild now" whose hook answered without a build id: deploy.json names none, so no event is its build's.
  assert.equal((await postTo(pages(r2, {at: after(-2 * 60_000), answer: {status: 200, body: 'ok'}}).pages, '/rebuild')).status, 303);
  const unnamed = r2.keys.get(DEPLOY);
  assert.equal(json(r2, DEPLOY).build, null);
  const noId = await deliver(r2, [buildEventBody('failed')]);
  assert.deepEqual([noId.done, noId.mails, r2.keys.get(DEPLOY)], [['ack'], [], unnamed]);
  // "Rebuild now" a minute before the check that made ID live, and asked for BUILD.
  assert.equal((await postTo(pages(r2, {at: after(-60_000), answer: hookAnswer(EARLIER)}).pages, '/rebuild')).status, 303);
  switchedOn(r2);
  await check(io(r2, fakeApi(dearer()), {build: passingBuild}).io);
  const deploy = r2.keys.get(DEPLOY);
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [
    buildEventBody('failed', {uuid: EARLIER}),
    buildEventBody('failed', {uuid: PREVIEW, branch: 'updater/build-failed-mail', source: 'push_event'}),
    buildEventBody('canceled', {uuid: PUSH, source: 'push_event'}),
  ]);
  assert.deepEqual([done, mails, r2.puts.slice(puts), r2.keys.get(DEPLOY)], [['ack', 'ack', 'ack'], [], [], deploy]);
  const ignored = (/** @type {string} */ uuid, /** @type {string} */ outcome, /** @type {string} */ asked) =>
    `${BUILDS_QUEUE}: build build-${uuid} ${outcome}, not the last production build the updater asked for (${asked}): ignored`;
  assert.deepEqual(queueLines(logs), [
    ignored(EARLIER, 'failed', 'none'), ignored(BUILD, 'failed', 'none'), ignored(EARLIER, 'failed', BUILD), ignored(PREVIEW, 'failed', BUILD), ignored(PUSH, 'canceled', BUILD),
  ]);
});

test('a build of main the hook handed back still queued (already_exists) is the one asked for: its failure is matched and mailed', async () => {
  const r2 = await liveR2();
  assert.equal((await postTo(pages(r2, {answer: HOOK_QUEUED}).pages, '/rebuild')).status, 303);
  assert.equal(json(r2, DEPLOY).status, 'queued');
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [buildEventBody('failed')], {at: after(60_000)});
  assert.deepEqual([done, mails.map((m) => m.subject), r2.puts.slice(puts)], [['ack'], [`Army data: the production build of snapshot ${OLD} failed`], [DEPLOY]]);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: BUILD, at: AT, status: 'queued', code: 200, outcome: {status: 'failed', at: after(60_000).toISOString(), mailError: null}});
});

test('the rebuild of a snapshot rolled back to by hand fails: the email names no snapshot to roll back to, never the release just left', async () => {
  // ID made live and its build failed; Alex published OLD by hand, as the next check logs it, then pressed "Rebuild now".
  const r2 = await flipped();
  r2.keys.set(LIVE, liveText(OLD));
  r2.keys.set(LIVE_LOG, JSON.stringify({pending: null, log: [...MADE.log, {at: NEXT_DAY.toISOString(), from: ID, to: OLD, by: 'hand'}]}));
  const REBUILT = '3c3c3c3c-dddd-eeee-ffff-000000000000';
  const pressed = new Date(NEXT_DAY.getTime() + 60_000);
  assert.equal((await postTo(pages(r2, {at: pressed, answer: hookAnswer(REBUILT)}).pages, '/rebuild')).status, 303);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: OLD, build: REBUILT, at: pressed.toISOString(), status: 'started', code: 200});
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [buildEventBody('failed', {uuid: REBUILT})], {at: new Date(pressed.getTime() + 5 * 60_000)});
  assert.deepEqual([done, mails.map((m) => m.subject), r2.puts.slice(puts)], [['ack'], [`Army data: the production build of snapshot ${OLD} failed`], [DEPLOY]]);
  assert.deepEqual(mails[0].text.split('\n').slice(-2), ['To roll back to an earlier snapshot: "Make live" on it on the updater\'s status page, which checks it ' +
    'again first and pauses auto-live.', 'Or by hand: yarn fetch-army --offline <id> --publish, from a checkout of main whose .cache/army holds <id> ' +
    '(not one only the updater downloaded: no script copies a snapshot from R2), then "Rebuild now" (README, "Updating the Army data"); press Pause ' +
    'first, or auto-live makes the next release live by itself.']);
});

test('a message that isn\'t a build\'s outcome from Workers Builds is dropped (acked, never delivered again) with what is wrong logged; nothing written or mailed', async (t) => {
  const r2 = await flipped();
  const errors = t.mock.method(console, 'error', () => {});
  const puts = r2.puts.length;
  const {done, mails} = await deliver(r2, [
    'check', null, {type: 'cf.r2.object.created'},
    // Subscribed to by mistake: no outcome yet.
    {...buildEventBody('failed'), type: 'cf.workersBuilds.worker.build.started'},
    {...buildEventBody('failed'), payload: {}},
    // An event is delivered as the object it is, not as JSON text.
    JSON.stringify(buildEventBody('failed')),
  ]);
  assert.deepEqual([done, mails, r2.puts.slice(puts)], [Array(6).fill('ack'), [], []]);
  const lines = queueLines(errors);
  assert.equal(lines.length, 6);
  for (const l of lines) assert.match(l, /^khepri-army-builds: dropped a message that is not a build's outcome from Workers Builds: ./);
  assert.match(lines[3], /: type: Invalid type: Expected \("succeeded" \| "failed" \| "canceled"\) but received "started"$/);
  assert.match(lines[4], /: payload\.buildUuid: /);
});

test('an email that can\'t be sent, or R2 failing: the event is delivered again; deploy.json and the status page say why the email wasn\'t sent, and the next delivery sends it, once', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await flipped();
  const down = await deliver(fakeR2(r2.keys, undefined, () => true), [buildEventBody('failed')]);
  assert.deepEqual([down.done, down.mails], [['retry'], []]);
  const heard = after(5 * 60_000);
  const failed = await deliver(r2, [buildEventBody('failed')], {at: heard, mailFails: new Error('Email Routing is down')});
  assert.deepEqual([failed.done, failed.mails], [['retry'], []]);
  assert.deepEqual(json(r2, DEPLOY).outcome, {status: 'failed', at: heard.toISOString(), mailError: 'Email Routing is down'});
  assert.match(await statusText(pages(r2).pages), /that it failed: production still serves what it last deployed\. Its email was not sent \(Email Routing is down\): the event is delivered again up to 5 times, 5 minutes apart, and each delivery tries it again; after that, it is not sent\.<\/dd>/);
  const again = await deliver(r2, [buildEventBody('failed'), buildEventBody('failed')], {at: after(10 * 60_000)});
  assert.deepEqual([again.done, again.mails.length], [['ack', 'ack'], 1]);
  // Heard at its first delivery.
  assert.match(again.mails[0].text, /\(the army updater heard at 2026-12-22 05:28 UTC\)/);
  assert.deepEqual(json(r2, DEPLOY).outcome, {status: 'failed', at: heard.toISOString(), mailError: null});
  assert.deepEqual(queueLines(errors), [
    `${BUILDS_QUEUE}: an event could not be handled, so it is delivered again: R2 is down`,
    `${BUILDS_QUEUE}: the email of build build-${BUILD}, which failed, was not sent, so the event is delivered again: Email Routing is down`,
  ]);
});

test('a build asked for while the email of the last one\'s failure goes: its record is kept, never written over with the older build\'s outcome', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const r2 = await flipped();
  const run = io(r2, fakeApi(SERVED), {at: after(5 * 60_000)});
  const newer = JSON.stringify({snapshot: ID, build: 'newer-build', at: after(4 * 60_000).toISOString(), status: 'started', code: 200});
  /** @type {string[]} */
  const done = [];
  const send = async (/** @type {{subject: string, text: string}} */ mail) => {
    await run.io.send(mail);
    r2.keys.set(DEPLOY, newer);
  };
  await buildEvents({...run.io, send}, [{body: buildEventBody('failed'), ack: () => done.push('ack'), retry: () => done.push('retry')}]);
  assert.deepEqual([done, run.mails.length, r2.keys.get(DEPLOY)], [['ack'], 1, newer]);
  assert.deepEqual(queueLines(logs), [`${BUILDS_QUEUE}: build build-${BUILD} failed, and a build was asked for since: its outcome is not written over that one's`]);
});

test('a build asked for between the read of the record the outcome goes on and its write: the write, only over the record it read, keeps the newer one', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const r2 = await flipped();
  const newer = JSON.stringify({snapshot: ID, build: 'newer-build', at: after(4 * 60_000).toISOString(), status: 'started', code: 200});
  let landed = false;
  // fakeR2 calls this at each put, before it checks the put's condition: the other writer lands there, once.
  const racing = fakeR2(r2.keys, (key) => {
    if (key === DEPLOY && !landed) {
      landed = true;
      r2.keys.set(DEPLOY, newer);
    }
    return undefined;
  });
  const {done, mails} = await deliver(racing, [buildEventBody('failed')], {at: after(5 * 60_000)});
  assert.deepEqual([landed, done, mails.length, r2.keys.get(DEPLOY), racing.puts], [true, ['ack'], 1, newer, []]);
  assert.deepEqual(queueLines(logs), [`${BUILDS_QUEUE}: build build-${BUILD} failed, and a build was asked for since: its outcome is not written over that one's`]);
});

// Builds the updater didn't ask for: a push's, or a preview's, each its own.
const other = (/** @type {number} */ n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
/**
 * A push's build of `branch` (main unless given) that ended as `outcome`,
 * created `created` ms after AT and stopped four minutes after that.
 * @param {keyof typeof ENDS} outcome
 * @param {string} uuid
 * @param {number} created
 * @param {string} [branch]
 */
const pushBody = (outcome, uuid, created, branch = 'main') =>
  buildEventBody(outcome, {uuid, branch, source: 'push_event', created: after(created), stopped: after(created + 4 * 60_000)});
/** deploy.json's `later`, of the build pushBody made `created` ms after AT. @param {string} uuid @param {number} created */
const laterOf = (uuid, created) => ({build: uuid, begun: after(created).toISOString(), at: after(created + 4 * 60_000).toISOString()});
/** The first screen's readout of `label` (hero.js). @param {string} page @param {string} label */
const readoutOf = (page, label) => page.match(new RegExp(`<div class="ro[^"]*"><dt class="lbl">${label}</dt>.*?</div>`))?.[0] ?? '';
// What the first screen titles a build that needs the owner (hero.js).
const BUILD_TITLES = {failed: 'Production build failed', canceled: 'Production build was canceled', 'not-started': 'Production build did not start'};
/**
 * R2 once the build asked for at the flip failed or was canceled (its
 * event heard 5 minutes after AT), or once "Rebuild now" a minute after AT
 * started none (the hook answered HTTP 500).
 * @param {keyof typeof BUILD_TITLES} ended
 */
async function askedEnded(ended) {
  const r2 = await flipped();
  if (ended === 'not-started') assert.equal((await postTo(pages(r2, {at: after(60_000), answer: HOOK_500}).pages, '/rebuild')).status, 303);
  else await deliver(r2, [buildEventBody(ended)], {at: after(5 * 60_000)});
  assert.deepEqual(issueTitles(await statusText(pages(r2, {at: after(6 * 60_000)}).pages)), [BUILD_TITLES[ended]]);
  return r2;
}

test('the build asked for failed, was canceled or didn\'t start, then a production build begun after it succeeds: written beside it, with no email; the first screen lists nothing and says production is built, and when; the build panel says both. A push\'s build that fails after it changes nothing', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  for (const ended of /** @type {const} */ (['failed', 'canceled', 'not-started'])) {
    const r2 = await askedEnded(ended);
    const asked = json(r2, DEPLOY);
    const puts = r2.puts.length;
    const {done, mails} = await deliver(r2, [pushBody('succeeded', other(1), 10 * 60_000)], {at: after(15 * 60_000)});
    assert.deepEqual([done, mails, r2.puts.slice(puts)], [['ack'], [], [DEPLOY]], ended);
    // What became of the build asked for is kept.
    assert.deepEqual(json(r2, DEPLOY), {...asked, later: laterOf(other(1), 10 * 60_000)}, ended);
    const page = await statusText(pages(r2, {at: after(16 * 60_000)}).pages);
    assert.match(page, /<h2 class="headline" id="h-status">All systems nominal<\/h2>/, ended);
    assert.equal(issuesOf(page), '', ended);
    assert.equal(readoutOf(page, 'Production'), '<div class="ro"><dt class="lbl">Production</dt><dd class="v"><span class="st-ok"><i class="sig ok" aria-hidden="true"></i></span>' +
      '<span>Built</span></dd><dd class="s">2026-12-22 05:37 UTC</dd></div>', ended);
    const panel = panelOf(page, 'build');
    assert.match(panel, /^<section class="panel" aria-labelledby="h-build">\n<div class="ph"><h2 id="h-build">Production build<\/h2><span class="tag st-ok"><i class="sig ok" aria-hidden="true"><\/i>Built<\/span><\/div>/, ended);
    const said = ended === 'not-started' ? 'No build started, as the deploy hook answered HTTP 500\\.'
      : `Production build ${BUILD} started, [^<]*</dd></div>\n<div><dt class="lbl">Outcome</dt><dd>Workers Builds said at 2026-12-22 05:28 UTC that it ${ended === 'failed' ? 'failed' : 'was canceled'}: [^<]*`;
    assert.match(panel, new RegExp(`<dt class="lbl">Asked</dt><dd>[^<]*${said}[^<]*</dd></div>\n<div><dt class="lbl">Later</dt><dd>Production build ${other(1)}, begun after this one was asked ` +
      'for, succeeded at 2026-12-22 05:37 UTC: built and deployed, with the snapshot live\\.json named when it ran\\.</dd></div>\n</dl>'), ended);
    assert.match(panel, /<form method="post" action="\/rebuild"><button class="btn">Rebuild now<\/button><\/form>/, ended);
    // A push's build that fails since: production still serves the one that succeeded.
    const built = r2.keys.get(DEPLOY);
    const failed = await deliver(r2, [pushBody('failed', other(2), 20 * 60_000)], {at: after(25 * 60_000)});
    assert.deepEqual([failed.done, failed.mails, r2.keys.get(DEPLOY)], [['ack'], [], built], ended);
    assert.equal(issuesOf(await statusText(pages(r2, {at: after(26 * 60_000)}).pages)), '', ended);
  }
  const askedFor = (/** @type {string} */ asked) => [
    `${BUILDS_QUEUE}: build build-${other(1)} succeeded, a production build begun after the last production build the updater asked for (${asked}): production is built`,
    `${BUILDS_QUEUE}: build build-${other(2)} failed, not the last production build the updater asked for (${asked}): ignored`,
  ];
  assert.deepEqual(queueLines(logs), [...askedFor(BUILD), ...askedFor(BUILD), ...askedFor('none')]);
});

test('still listed, with nothing written or mailed, and acked: a preview\'s build that succeeded, a build of main created before the ask or at it (even one run after it), and one whose event lacks its branch or creation time, or writes a time Date can\'t read; each logged with why', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const r2 = await askedEnded('failed');
  const deploy = r2.keys.get(DEPLOY);
  const puts = r2.puts.length;
  const {payload} = pushBody('succeeded', other(5), 10 * 60_000);
  const {createdAt: _, ...noStart} = payload;
  const {done, mails} = await deliver(r2, [
    pushBody('succeeded', other(1), 10 * 60_000, 'conductor/stale-build-alarm'),
    // Queued a minute before the ask, run and stopped after it: it may have read the live.json of before.
    pushBody('succeeded', other(2), -60_000),
    pushBody('succeeded', other(3), 0),
    {...pushBody('succeeded', other(4), 10 * 60_000), payload: {...payload, buildUuid: `build-${other(4)}`, buildTriggerMetadata: {buildTriggerSource: 'push_event'}}},
    {...pushBody('succeeded', other(5), 10 * 60_000), payload: noStart},
    // ISO as isoTimestamp takes it, with a zone Date can't read: misshaped, never delivered again.
    {...pushBody('succeeded', other(6), 10 * 60_000), payload: {...payload, buildUuid: `build-${other(6)}`, createdAt: '2026-12-22T05:33:00.000+00'}},
    {...pushBody('succeeded', other(7), 10 * 60_000), payload: {...payload, buildUuid: `build-${other(7)}`, stoppedAt: '2026-12-22T05:37:00.000+00'}},
  ], {at: after(15 * 60_000)});
  assert.deepEqual([done, mails, r2.puts.slice(puts), r2.keys.get(DEPLOY)], [Array(7).fill('ack'), [], [], deploy]);
  assert.deepEqual(issueTitles(await statusText(pages(r2, {at: after(16 * 60_000)}).pages)), ['Production build failed']);
  const ignored = (/** @type {number} */ n, /** @type {string} */ why) =>
    `${BUILDS_QUEUE}: build build-${other(n)} succeeded, not the last production build the updater asked for (${BUILD}), nor one begun after it (${why}): ignored`;
  const unread = 'not a build of main with the times it needs: payload.';
  assert.deepEqual(queueLines(logs), [
    ignored(1, `${unread}buildTriggerMetadata.branch: Invalid type: Expected "main" but received "conductor/stale-build-alarm"`),
    ignored(2, `created at 2026-12-22T05:22:00.000Z, not after the ask at ${AT}`),
    ignored(3, `created at ${AT}, not after the ask at ${AT}`),
    ignored(4, `${unread}buildTriggerMetadata.branch: Invalid key: Expected "branch" but received undefined`),
    ignored(5, `${unread}createdAt: Invalid key: Expected "createdAt" but received undefined`),
    ignored(6, `${unread}createdAt: Invalid date`),
    ignored(7, `${unread}stoppedAt: Invalid date`),
  ]);
});

test('a build asked for between the read of the record a later build goes beside and its write: the write, only over the record it read, keeps the new ask without it, and the log names the ask it was compared with', async (t) => {
  const logs = t.mock.method(console, 'log', () => {});
  const r2 = await askedEnded('failed');
  // "Rebuild now", two minutes after the later build was created.
  const pressed = after(12 * 60_000).toISOString();
  const newer = JSON.stringify({snapshot: ID, build: 'newer-build', at: pressed, status: 'started', code: 200});
  let landed = false;
  // fakeR2 calls this at each put, before it checks the put's condition: the other writer lands there, once.
  const racing = fakeR2(r2.keys, (key) => {
    if (key === DEPLOY && !landed) {
      landed = true;
      r2.keys.set(DEPLOY, newer);
    }
    return undefined;
  });
  const {done, mails} = await deliver(racing, [pushBody('succeeded', other(1), 10 * 60_000)], {at: after(15 * 60_000)});
  assert.deepEqual([landed, done, mails, r2.keys.get(DEPLOY), racing.puts], [true, ['ack'], [], newer, []]);
  assert.deepEqual(queueLines(logs), [`${BUILDS_QUEUE}: build build-${other(1)} succeeded, not the last production build the updater asked for (${BUILD}), ` +
    `nor one begun after it (created at ${after(10 * 60_000).toISOString()}, not after the ask at ${pressed}): ignored`]);
});

test('a later build\'s times as deploy.json keeps them: in UTC, whatever zone the event writes; with no stop (none, or null), when it was heard, as for the outcome; the alarm ends all the same', async (t) => {
  t.mock.method(console, 'log', () => {});
  const heard = after(15 * 60_000);
  const zoned = pushBody('succeeded', other(1), 10 * 60_000);
  const {stoppedAt: _, ...noStop} = zoned.payload;
  /** @type {[string, unknown, {begun: string, at: string}, string][]} */
  const cases = [
    ['+02:00', {...zoned, payload: {...zoned.payload, createdAt: '2026-12-22T07:33:00.000+02:00', stoppedAt: '2026-12-22T07:37:00+02:00'}},
      {begun: after(10 * 60_000).toISOString(), at: after(14 * 60_000).toISOString()}, '2026-12-22 05:37 UTC'],
    ['no stop', {...zoned, payload: noStop}, {begun: after(10 * 60_000).toISOString(), at: heard.toISOString()}, '2026-12-22 05:38 UTC'],
    ['a null stop', {...zoned, payload: {...zoned.payload, stoppedAt: null}}, {begun: after(10 * 60_000).toISOString(), at: heard.toISOString()}, '2026-12-22 05:38 UTC'],
  ];
  for (const [what, body, times, shown] of cases) {
    const r2 = await askedEnded('failed');
    const {done, mails} = await deliver(r2, [body], {at: heard});
    assert.deepEqual([done, mails, json(r2, DEPLOY).later], [['ack'], [], {build: other(1), ...times}], what);
    const page = await statusText(pages(r2, {at: after(16 * 60_000)}).pages);
    assert.equal(issuesOf(page), '', what);
    assert.ok(readoutOf(page, 'Production').endsWith(`<span>Built</span></dd><dd class="s">${shown}</dd></div>`), what);
  }
});

test('the same events delivered twice, or in any order, give the same deploy.json: the outcome of the build asked for, mailed once, and the first production build begun after it', async (t) => {
  t.mock.method(console, 'log', () => {});
  const failed = buildEventBody('failed');
  const first = pushBody('succeeded', other(1), 10 * 60_000);
  const second = pushBody('succeeded', other(2), 20 * 60_000);
  const preview = pushBody('succeeded', other(3), 5 * 60_000, 'conductor/stale-build-alarm');
  /** @type {unknown[][]} */
  const orders = [[failed, first, second], [second, first, failed], [first, failed, second, first, failed, second], [preview, second, failed, preview, first, second]];
  const records = [];
  for (const order of orders) {
    const r2 = await flipped();
    let mailed = 0;
    // One a batch, all heard at the same time: the outcome's `at` is when its event first came.
    for (const body of order) mailed += (await deliver(r2, [body], {at: after(30 * 60_000)})).mails.length;
    assert.equal(mailed, 1);
    records.push(json(r2, DEPLOY));
  }
  assert.deepEqual(records[0], {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200, outcome: {status: 'failed', at: after(30 * 60_000).toISOString(), mailError: null},
    later: laterOf(other(1), 10 * 60_000)});
  for (const record of records) assert.deepEqual(record, records[0]);
});

test('a new ask starts clean: "Rebuild now" after a later build built production writes a record without it; a build created before that ask doesn\'t count for it, one created after does', async (t) => {
  t.mock.method(console, 'log', () => {});
  const r2 = await askedEnded('failed');
  await deliver(r2, [pushBody('succeeded', other(1), 10 * 60_000)], {at: after(15 * 60_000)});
  assert.deepEqual(issueTitles(await statusText(pages(r2, {at: after(16 * 60_000)}).pages)), []);
  const REBUILT = '7a7a7a7a-1111-2222-3333-444444444444';
  assert.equal((await postTo(pages(r2, {at: after(60 * 60_000), answer: hookAnswer(REBUILT)}).pages, '/rebuild')).status, 303);
  assert.deepEqual(json(r2, DEPLOY), {snapshot: ID, build: REBUILT, at: after(60 * 60_000).toISOString(), status: 'started', code: 200});
  // Created ten minutes before the press, stopped after it.
  await deliver(r2, [pushBody('succeeded', other(2), 50 * 60_000)], {at: after(65 * 60_000)});
  await deliver(r2, [buildEventBody('failed', {uuid: REBUILT, created: after(60 * 60_000 + 1000), stopped: after(64 * 60_000)})], {at: after(66 * 60_000)});
  assert.equal(json(r2, DEPLOY).later, undefined);
  assert.deepEqual(issueTitles(await statusText(pages(r2, {at: after(67 * 60_000)}).pages)), ['Production build failed']);
  await deliver(r2, [pushBody('succeeded', other(3), 70 * 60_000)], {at: after(75 * 60_000)});
  assert.deepEqual(json(r2, DEPLOY).later, laterOf(other(3), 70 * 60_000));
  assert.deepEqual(issueTitles(await statusText(pages(r2, {at: after(76 * 60_000)}).pages)), []);
});

test('deploy.json read both ways: this version reads one from before `later` as it was, and the version before (its schema, which has no `later`) reads one with it, without it', () => {
  const before = {snapshot: ID, build: BUILD, at: AT, status: 'started', code: 200, outcome: {status: 'failed', at: after(5 * 60_000).toISOString(), mailError: null}};
  const withLater = {...before, later: laterOf(other(1), 10 * 60_000)};
  assert.deepEqual(stored(DeploySchema, JSON.stringify(before)), before);
  assert.deepEqual(stored(DeploySchema, JSON.stringify(withLater)), withLater);
  // The version before's schema: this one's entries but `later` (an object schema drops a key it doesn't list).
  const previous = v.omit(DeploySchema, ['later']);
  assert.deepEqual(Object.keys(previous.entries), ['snapshot', 'build', 'at', 'status', 'code', 'outcome']);
  assert.deepEqual(stored(previous, JSON.stringify(withLater)), before);
});

// The Worker's wrangler.jsonc, read; its comments are whole lines.
const wranglerConfig = async () => JSON.parse((await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));

test('wrangler.jsonc consumes BUILDS_QUEUE one event at a time, delivered again while its email isn\'t sent, as often and as far apart as events.js says; nothing in the Worker sends to it', async () => {
  const config = await wranglerConfig();
  const consumer = config.queues.consumers.find((/** @type {{queue: string}} */ c) => c.queue === BUILDS_QUEUE);
  assert.equal(consumer?.max_concurrency, 1);
  // retry_delay is in seconds (developers.cloudflare.com/queues/configuration/batching-retries/).
  assert.deepEqual([consumer.max_retries, consumer.retry_delay * 1000], [EVENT_RETRIES, EVENT_RETRY_DELAY_MS]);
  assert.equal(config.queues.producers.some((/** @type {{queue: string}} */ p) => p.queue === BUILDS_QUEUE), false);
});

test('wrangler.jsonc\'s Cron Trigger begins the daily check when the status page says the next one is (check.js DAILY_CHECK_UTC)', async () => {
  const config = await wranglerConfig();
  assert.deepEqual(config.triggers.crons, [`${DAILY_CHECK_UTC.minute} ${DAILY_CHECK_UTC.hour} * * *`]);
  const page = await statusText(pages(await liveR2(), {at: new Date('2026-12-31T17:48:00.000Z')}).pages);
  assert.match(panelOf(page, 'check'), /<dt class="lbl">Next<\/dt><dd>2027-01-01 05:23 UTC<\/dd>/);
  assert.match(page, /<dt class="lbl">Next check<\/dt><dd class="v"><span>05:23<\/span><\/dd><dd class="s">daily, UTC<\/dd>/);
});

test('the page escapes what it shows', async () => {
  const r2 = fakeR2(new Map([
    [STATE, JSON.stringify({checkedAt: AT, outcome: 'changed', baseline: OLD, snapshot: null, report: ID, subject: '<script>x</script>', mailError: null})],
    [DEPLOY, JSON.stringify({snapshot: OLD, build: '<script>y</script>', at: AT, status: 'started', code: 200, outcome: {status: 'failed', at: AT, mailError: '<script>z</script>'}})],
  ]));
  const body = await (await handle(new Request('https://army-updater.example/'), pages(r2).pages)).text();
  assert.equal(body.includes('<script>'), false);
  assert.match(body, /&#60;script&#62;x&#60;\/script&#62;/);
  assert.match(body, /Production build &#60;script&#62;y&#60;\/script&#62; started/);
  assert.match(body, /Its email was not sent \(&#60;script&#62;z&#60;\/script&#62;\)/);
});

test('the page escapes what it shows first too: a release\'s version, why auto-live is off, live.json\'s error, an email\'s', async () => {
  const keys = await holding(new Map(), ID, AT);
  keys.set(reportKey(ID), JSON.stringify({outcome: 'changed', snapshot: ID, version: '<script>v</script>', check: {passed: false, errors: ['x'], warnings: []}}));
  keys.set(STATE, JSON.stringify({checkedAt: AT, outcome: 'failed', baseline: OLD, snapshot: null, report: ID, subject: 's', mailError: '<script>m</script>', unsent: [ID]}));
  keys.set(SWITCH, JSON.stringify({on: false, at: AT, by: 'owner', why: '<script>w</script>'}));
  keys.set(LIVE, '<script>l</script>');
  const body = await statusText(pages(fakeR2(keys), {at: after(3600_000)}).pages);
  assert.equal(/<script|<\/script/.test(body), false);
  const issues = body.match(/<ol class="issues">[\s\S]*?<\/ol>/)?.[0] ?? '';
  assert.match(issues, /<h3>Release &#60;script&#62;v&#60;\/script&#62; failed its checks<\/h3>/);
  assert.match(issues, /\(&#60;script&#62;w&#60;\/script&#62;\): a release is reported/);
  assert.match(issues, /<h3>live\.json can&#39;t be read<\/h3><p>live\.json[^<]*&#60;script&#62;l/);
  assert.match(issues, /\(last failure: &#60;script&#62;m&#60;\/script&#62;\)/);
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

// "Make live" (make.js), pressed an hour after the check of AT made ID live
// (flipped): the make's id is when it began.
const MADE_AT = after(3600_000);
const MAKE = snapshotId(MADE_AT.toISOString());
const MAKE_BUILD = '4d4d4d4d-eeee-ffff-0000-111111111111';
// ID's Fusiliers back at OLD's points: what a rollback from ID to OLD changes.
const BACK = [{title: 'Points changed', count: 1, lines: ['Fusiliers (PanOceania): FUSILIER, 10 pts · 0 SWC · Combi Rifle, Pistol, CC Weapon: Points: 12 → 10']}];
const MADE_SUBJECT = `Army data: snapshot ${OLD} made live in R2 by "Make live"`;
/**
 * "Make live" of `snapshot` as the queue hands it (tries 0 unless given),
 * at MADE_AT unless `at`, pressed then unless `pressed`, with what
 * live.json names now unless `live` (undefined: an earlier updater's
 * message, with none), built as a release that passes unless `build`,
 * the hook starting MAKE_BUILD: what io() records, the state it returned,
 * and each message it put on the queue again (or that failed, with
 * `againFails`).
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {string} snapshot
 * @param {Parameters<typeof io>[2] & {tries?: number, pressed?: Date, live?: string | null, againFails?: Error}} [how]
 */
async function makeRun(r2, snapshot, how = {}) {
  const {tries = 0, pressed = how.at ?? MADE_AT, live: named, againFails, ...rest} = how;
  // As the page read it at the press: R2's keys, never failing or stopping.
  const live = 'live' in how ? named : (await readLive(armyBucket(fakeR2(r2.keys)))).live;
  const run = io(r2, fakeApi(dearer()), {build: passingBuild, at: MADE_AT, answers: [hookAnswer(MAKE_BUILD)], ...rest});
  /** @type {{body: unknown, delaySeconds: number}[]} */
  const again = [];
  const state = await make(run.io, press(snapshot, pressed, tries, live), async (body, delaySeconds) => {
    if (againFails) throw againFails;
    again.push({body, delaySeconds});
  });
  return {...run, again, state};
}
/**
 * The message "Make live" of `snapshot` pressed at `at` puts on CHECKS, sent again `tries` times, with what live.json named then
 * (`live`; undefined: an earlier updater's message, with none).
 * @param {string} snapshot
 * @param {Date} [at]
 * @param {string | null} [live]
 */
const press = (snapshot, at = MADE_AT, tries = 0, live = undefined) => ({make: snapshot, at: at.toISOString(), ...(live === undefined ? {} : {live}), tries});
/**
 * POST /live of `snapshot`, as its form sends it, from the updater's own page unless `origin`.
 * @param {ReturnType<typeof pages>['pages']} io
 * @param {string} snapshot
 * @param {string | null} [origin]
 */
const postLive = (io, snapshot, origin = 'https://army-updater.example') => handle(new Request('https://army-updater.example/live', {method: 'POST',
  headers: {...(origin ? {Origin: origin} : {}), 'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({snapshot})}), io);

test('"Make live" of an older snapshot (a rollback): built and checked again with this code, made live by the owner, its build asked for and auto-live paused; the log, the email and the page say so', async () => {
  const r2 = await flipped();
  const before = json(r2, STATE);
  const run = await makeRun(r2, OLD);
  assert.deepEqual(run.again, []);
  assert.equal(r2.keys.get(LIVE), liveText(OLD));
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...MADE.log, {at: MADE_AT.toISOString(), from: ID, to: OLD, by: 'owner'}]});
  assert.deepEqual(run.posted, [{url: HOOK, method: 'POST'}]);
  const deploy = {snapshot: OLD, build: MAKE_BUILD, at: MADE_AT.toISOString(), status: 'started', code: 200};
  assert.deepEqual(json(r2, DEPLOY), deploy);
  assert.deepEqual(json(r2, SWITCH), {on: false, at: MADE_AT.toISOString(), by: 'owner', why: `"Make live" of ${OLD}, older than ${ID}`});
  const report = json(r2, reportKey(MAKE));
  assert.deepEqual([report.outcome, report.snapshot, report.live, report.check.passed, report.summary], ['make', OLD, ID, true, BACK]);
  assert.deepEqual(report.release, {made: true, from: ID, deploy, paused: true});
  assert.deepEqual(run.mails.map((m) => m.subject), [MADE_SUBJECT]);
  assert.deepEqual(report.mail, run.mails[0]);
  assert.match(run.mails[0].text, new RegExp(`^"Make live" was pressed on the army updater's status page for snapshot ${OLD} \\(raw/${OLD}/ in R2 khepri-army\\): ` +
    'the updater built and checked it again with its code at 2026-12-22 06:23 UTC\\.\\n'));
  assert.match(run.mails[0].text, new RegExp(`\\nLive in R2: live\\.json names ${OLD} \\(it named ${ID}\\)\\.\\n2026-12-22 06:23 UTC: Production build ${MAKE_BUILD} ` +
    `started, of snapshot ${OLD}: [^\\n]*\\nAuto-live is paused, as ${OLD} is older than ${ID}: Corvus Belli's next release waits for "Resume" on the status page\\.\\n\\nChecks: pass\\n`));
  assert.match(run.mails[0].text, new RegExp(`\\nWhat changed since the live snapshot \\(${ID}\\):\\n {2}Points changed: 1\\n`));
  // The lock let go: the last check's state as it was, with the make's report the newest.
  assert.deepEqual(json(r2, STATE), {...before, report: MAKE, subject: MADE_SUBJECT});
  assert.deepEqual(run.state, json(r2, STATE));
  const page = await statusText(pages(r2, {at: after(2 * 3600_000)}).pages);
  assert.match(page, new RegExp(`<dd>Snapshot ${OLD} was made live with &#34;Make live&#34; at 2026-12-22 06:23 UTC, after ${ID}\\.</dd>`));
  // ID, the newest, rolled back from: not one to see to. Auto-live, paused by the rollback, is.
  assert.deepEqual(issueTitles(page), ['Auto-live is paused']);
  assert.match(page, new RegExp(`Paused since 2026-12-22 06:23 UTC \\(&#34;Make live&#34; of ${OLD}, older than ${ID}\\)`));
  assert.match(panelOf(page, 'report'), new RegExp(`<p class="subject">Army data: snapshot ${OLD} made live in R2 by &#34;Make live&#34;</p>\n` +
    `<div class="act"><a class="btn" href="/reports/${MAKE}\\.json">`));
  // The checks' last state, untouched: "Last check" still says what the check of AT found.
  assert.match(panelOf(page, 'check'), /<dd>2026-12-22 05:23 UTC<\/dd><\/div>\n<div><dt class="lbl">Found<\/dt><dd>New files: a new snapshot and a report\.<\/dd>/);
  // Pressed twice, both on the queue before the first ran: the second finds OLD live, and only says so.
  const twice = await makeRun(r2, OLD, {at: after(2 * 3600_000)});
  assert.deepEqual([twice.posted, json(r2, LIVE_LOG).log.length, json(r2, DEPLOY), json(r2, SWITCH).at], [[], MADE.log.length + 1, deploy, MADE_AT.toISOString()]);
  assert.deepEqual(twice.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${OLD}: not made live`]);
  assert.match(twice.mails[0].text, new RegExp(`\\n\\nNot made live: live\\.json names ${OLD} already: nothing was done\\. "Rebuild now" builds production from it again\\.`));
});

test('after a rollback, auto-live never makes the release rolled back from live again; "Make live" goes forward again, with no pause; once resumed, auto-live takes Corvus Belli\'s next release', async () => {
  const r2 = await flipped();
  await makeRun(r2, OLD);
  // Resumed, then a check: the API still serves ID's files, nothing new, and OLD stays.
  assert.equal((await postTo(pages(r2, {at: after(2 * 3600_000)}).pages, '/resume')).status, 303);
  await check(io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY}).io);
  assert.equal(r2.keys.get(LIVE), liveText(OLD));
  // Forward to ID again, newer than live: auto-live stays on.
  const forwardAt = new Date(NEXT_DAY.getTime() + 3600_000);
  const forward = await makeRun(r2, ID, {at: forwardAt});
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  const report = json(r2, reportKey(snapshotId(forwardAt.toISOString())));
  assert.deepEqual(report.release, {made: true, from: OLD, deploy: {snapshot: ID, build: MAKE_BUILD, at: forwardAt.toISOString(), status: 'started', code: 200}});
  assert.deepEqual(report.summary, POINTS);
  assert.equal(json(r2, SWITCH).on, true);
  assert.doesNotMatch(forward.mails[0].text, /Auto-live is paused/);
  const rolled = [...MADE.log, {at: MADE_AT.toISOString(), from: ID, to: OLD, by: 'owner'}, {at: forwardAt.toISOString(), from: OLD, to: ID, by: 'owner'}];
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: rolled});
  // Corvus Belli's next release goes live by itself.
  const LATER = '20261224T052300Z';
  await check(io(r2, fakeApi(dearer(4)), {build: passingBuild, at: after(2 * 24 * 3600_000)}).io);
  assert.equal(r2.keys.get(LIVE), liveText(LATER));
  assert.deepEqual(json(r2, LIVE_LOG).log.at(-1), {at: after(2 * 24 * 3600_000).toISOString(), from: ID, to: LATER, by: 'auto'});
});

test('"Make live" of a snapshot whose checks fail with this code: not made live; live.json, the log, the switch and production untouched; the email says why', async () => {
  const r2 = await flipped();
  const kept = [LIVE, LIVE_LOG, SWITCH, DEPLOY].map((k) => r2.keys.get(k));
  // Built with buildSnapshot itself: a cut of the Army fails the checks that need all of it.
  const run = await makeRun(r2, OLD, {build: undefined});
  assert.deepEqual([[LIVE, LIVE_LOG, SWITCH, DEPLOY].map((k) => r2.keys.get(k)), run.posted], [kept, []]);
  const report = json(r2, reportKey(MAKE));
  assert.deepEqual([report.check.passed, report.release], [false, {made: false, held: 'checks', live: ID}]);
  assert.deepEqual(run.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${OLD}: not made live, checks FAIL`]);
  assert.match(run.mails[0].text, new RegExp(`\\nNot live: its checks do not pass\\. Production still builds ${ID}\\.\\n\\nChecks: FAIL\\n {2}\\S`));
  assert.equal(json(r2, STATE).report, MAKE);
});

test('"Make live" while a check runs, or one began at once: sent again 2 minutes later, up to 10 times, then mailed, never dropped; nothing written; the page answers 409 until it is done', async () => {
  const r2 = await flipped();
  // A check that began a minute before and still runs.
  const began = new Date(MADE_AT.getTime() - 60_000);
  r2.keys.set(STATE, JSON.stringify({...json(r2, STATE), checkedAt: began.toISOString(), outcome: 'checking', snapshot: null}));
  const puts = r2.puts.length;
  // Pressed a minute before it runs: sent again with that time, never its own.
  const pressed = new Date(MADE_AT.getTime() - 60_000);
  const first = await makeRun(r2, OLD, {pressed});
  assert.deepEqual([first.again, first.mails, first.state, r2.puts.length], [[{body: press(OLD, pressed, 1, ID), delaySeconds: MAKE_DELAY_S}], [], null, puts]);
  const last = await makeRun(r2, OLD, {tries: MAKE_TRIES});
  assert.deepEqual([last.again, r2.puts.length], [[], puts]);
  assert.deepEqual(last.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${OLD}: not made live`]);
  assert.match(last.mails[0].text, /nothing was done: it could not take the check's lock, 11 tries over 20 minutes: longer than a check can hold it \(15 minutes\)\. The last time, a check \(or another "Make live"\) held it\. Press "Make live" again\.$/);
  // The queue refusing it: mailed, not dropped.
  const lost = await makeRun(r2, OLD, {againFails: new Error('Queue is down')});
  assert.match(lost.mails[0].text, new RegExp(`it could not take the check's lock \\(a check \\(or another "Make live"\\) held it\\), and could not be put on ${CHECKS_QUEUE} again to wait for it \\(Queue is down\\)\\. Press "Make live" again\\.$`));
  const res = await postLive(pages(r2, {at: MADE_AT}).pages, OLD);
  assert.deepEqual([res.status, res.headers.get('retry-after')], [409, String(14 * 60)]);
  assert.match(await res.text(), /Not now: a check or "Make live" runs\. Try again once it is done: by 2026-12-22 06:37 UTC at the latest\./);
  assert.equal(r2.puts.length, puts);
  // Once that check can't be running any more, it takes the lock, and the state still says the check was stopped, for the next to finish.
  await makeRun(r2, OLD, {at: new Date(began.getTime() + RUN_MS), tries: 3});
  assert.deepEqual([r2.keys.get(LIVE), json(r2, STATE).outcome, json(r2, STATE).checkedAt], [liveText(OLD), 'checking', began.toISOString()]);
  // A check that wrote its state between the make's read of it and its write: that one runs.
  const raced = await flipped();
  const racing = fakeR2(raced.keys, (key) => {
    if (key === STATE) raced.keys.set(STATE, JSON.stringify({...json(raced, STATE), checkedAt: MADE_AT.toISOString(), outcome: 'checking'}));
    return undefined;
  });
  const lostRace = await makeRun(racing, OLD);
  assert.deepEqual([lostRace.again, raced.keys.get(LIVE)], [[{body: press(OLD, MADE_AT, 1, ID), delaySeconds: MAKE_DELAY_S}], liveText(ID)]);
  // No state yet: refused, and mailed.
  const fresh = await liveR2();
  const none = await makeRun(fresh, OLD);
  assert.deepEqual([none.again, fresh.puts, none.mails.length], [[], [], 1]);
  assert.match(none.mails[0].text, /nothing was done: no check has run yet/);
});

// Back to OLD, which has no report, and forward again to ID after that
// rollback: ID has the report of the check of AT, auto-live is paused, and
// the flip is the make's all the same.
for (const [way, to, from, at] of /** @type {const} */ ([['back', OLD, ID, MADE_AT], ['forward again, while paused', ID, OLD, after(2 * 3600_000)]])) {
  test(`"Make live" (${way}) stopped between live.json and the log: the next check logs the flip as the owner's, asks for its build, and mails the make's report, made live`, async () => {
    const r2 = await flipped();
    if (to === ID) await makeRun(r2, OLD);
    const {log} = json(r2, LIVE_LOG);
    const id = snapshotId(at.toISOString());
    const flip = {at: at.toISOString(), from, to, by: 'owner'};
    // Stopped at the log's put that says live.json names `to` (the flip still pending).
    const {r2: stopping, seen} = stoppingAt(r2.keys, {when: (key, value) => key === LIVE_LOG && JSON.parse(value).log.length === log.length + 1});
    const run = io(stopping, fakeApi(dearer()), {build: passingBuild, at});
    void make(run.io, press(to, at), async () => assert.fail('sent again'));
    await until(() => seen.stopped);
    assert.equal(r2.keys.get(LIVE), liveText(to));
    assert.deepEqual(json(r2, LIVE_LOG), {pending: flip, log});
    assert.deepEqual(json(r2, STATE).making, {snapshot: to, at: at.toISOString()});
    // Paused before the flip (back), or by the rollback before it: a make stopped after it leaves auto-live paused.
    assert.deepEqual([json(r2, SWITCH).on, run.posted, run.mails], [false, [], []]);
    const next = fakeR2(r2.keys);
    const day2 = io(next, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY, answers: [hookAnswer(MAKE_BUILD)]});
    const state = await checked(day2.io);
    assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...log, flip]});
    const deploy = {snapshot: to, build: MAKE_BUILD, at: NEXT_DAY.toISOString(), status: 'started', code: 200};
    assert.deepEqual([day2.posted.length, json(r2, DEPLOY)], [1, deploy]);
    const report = json(r2, reportKey(id));
    // Back: the make paused auto-live before its flip, and its report says so.
    const back = to === OLD;
    assert.deepEqual([report.outcome, report.snapshot, report.live, report.check, report.release],
      ['make', to, from, null, {made: true, from, deploy, ...(back ? {paused: true} : {})}]);
    assert.deepEqual(day2.mails.map((m) => m.subject), [`Army data: snapshot ${to} made live in R2 by "Make live"`]);
    assert.match(day2.mails[0].text, new RegExp(`\\nLive in R2: live\\.json names ${to} \\(it named ${from}\\)\\.\\n2026-12-23 05:23 UTC: Production build ${MAKE_BUILD} started`));
    assert.equal(day2.mails[0].text.includes(`\nAuto-live is paused, as ${OLD} is older than ${ID}: Corvus Belli's next release waits for "Resume" on the status page.\n`), back);
    assert.match(day2.mails[0].text, /was stopped before it finished: [^\n]*The check of 2026-12-23 05:23 UTC wrote this report\. It had got as far as live\.json, after its checks passed: that check logged the flip as yours, and asked for its build unless one was\.\n/);
    assert.deepEqual([state.outcome, state.report, state.unsent, 'making' in json(r2, STATE)], ['unchanged', id, [], false]);
    // Nothing more for the one after.
    const day3 = io(r2, fakeApi(dearer()), {build: passingBuild, at: new Date(NEXT_DAY.getTime() + 24 * 3600_000)});
    await check(day3.io);
    assert.deepEqual([day3.mails, day3.posted], [[], []]);
  });
}

test('"Make live" stopped while it built the snapshot again (out of memory): a check meanwhile does nothing, "Check now" and "Make live" wait; the next check mails that it was not made live', async () => {
  const r2 = await flipped();
  const kept = [LIVE, LIVE_LOG, SWITCH, DEPLOY].map((k) => r2.keys.get(k));
  const run = io(r2, fakeApi(dearer()), {build: stoppedBuild, at: MADE_AT});
  void make(run.io, press(OLD), async () => assert.fail('sent again'));
  await until(() => r2.keys.has(STATE) && json(r2, STATE).making !== undefined);
  // While it can still run: the cron's check writes and sends nothing, and "Check now" waits.
  const soon = after(3600_000 + 60_000);
  const puts = r2.puts.length;
  const cron = io(r2, fakeApi(dearer()), {at: soon});
  await check(cron.io);
  assert.deepEqual([r2.puts.length, cron.mails], [puts, []]);
  const checkNow = await postTo(pages(r2, {at: soon}).pages, '/check');
  assert.equal(checkNow.status, 429);
  assert.match(await checkNow.text(), /or a check or "Make live" still runs\. The next can start at 2026-12-22 06:38 UTC\./);
  assert.match(await statusText(pages(r2, {at: soon}).pages), new RegExp(`<dd>&#34;Make live&#34; of ${OLD} runs, since 2026-12-22 06:23 UTC: `));
  // Past its 15 minutes, stopped: "Make live" is refused until a check reports it.
  const late = new Date(MADE_AT.getTime() + RUN_MS);
  assert.match(await statusText(pages(r2, {at: late}).pages), new RegExp(`<dd>&#34;Make live&#34; of ${OLD}, begun at 2026-12-22 06:23 UTC, was stopped before it finished`));
  const refused = await postLive(pages(r2, {at: late}).pages, OLD);
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /Not now: the last &#34;Make live&#34; \(of 20261217T155616Z, begun at 2026-12-22 06:23 UTC\) was stopped before it finished/);
  const again = await makeRun(r2, OLD, {at: late});
  assert.deepEqual([again.again, r2.puts.length], [[], puts]);
  assert.match(again.mails[0].text, /nothing was done: the last "Make live" \(of 20261217T155616Z, begun at 2026-12-22 06:23 UTC\) was stopped before it finished/);
  // A check stopped as it writes the make's report: its state still names the make, for the next.
  const {r2: stopping, seen} = stoppingAt(r2.keys, {key: reportKey(MAKE)});
  void check(io(stopping, fakeApi(dearer()), {build: passingBuild, at: new Date(NEXT_DAY.getTime() - 3600_000)}).io);
  await until(() => seen.stopped);
  assert.deepEqual(json(r2, STATE).making, {snapshot: OLD, at: MADE_AT.toISOString()});
  // The next check.
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const state = await checked(day2.io);
  assert.deepEqual([[LIVE, LIVE_LOG, SWITCH, DEPLOY].map((k) => r2.keys.get(k)), day2.posted], [kept, []]);
  const report = json(r2, reportKey(MAKE));
  assert.deepEqual([report.outcome, report.check, report.release], ['make', null, undefined]);
  assert.deepEqual(day2.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${OLD}: not made live`]);
  assert.match(day2.mails[0].text, new RegExp(`\\n\\nNot made live: "Make live" of ${OLD}, begun at 2026-12-22 06:23 UTC, was stopped before it finished: .* It had not ` +
    `got as far as live\\.json, so ${OLD} is not live\\. It builds as much as a release's check: if it stops again, make it live by hand: yarn fetch-army --offline ${OLD} ` +
    `--publish, from a checkout of main whose \\.cache/army holds ${OLD} \\(not one only the updater downloaded: no script copies a snapshot from R2\\), then "Rebuild now"`));
  assert.deepEqual([state.report, 'making' in json(r2, STATE)], [MAKE, false]);
});

test('"Make live" while a release\'s flip is left pending for the next check: refused under the lock, nothing moved; the next check still finishes the release', async () => {
  let refused = 0;
  const r2 = await liveR2((key) => (key === LIVE && refused++ === 0 ? 'fail' : undefined));
  switchedOn(r2);
  await assert.rejects(check(io(r2, fakeApi(dearer()), {build: passingBuild}).io), /R2 is down/);
  const at = after(RUN_MS);
  const run = await makeRun(r2, ID, {at});
  assert.deepEqual([r2.keys.get(LIVE), json(r2, LIVE_LOG).pending.to, run.posted], [`{"snapshot":"${OLD}"}`, ID, []]);
  assert.deepEqual(run.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${ID}: not made live`]);
  assert.match(run.mails[0].text, /\n\nNot made live: a release's flip \(snapshot 20261222T052300Z\) was left pending by a check that was stopped, for the next check to finish/);
  // The state still owes the release's report: the next check makes it live.
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).snapshot, json(r2, STATE).report], ['checking', ID, snapshotId(at.toISOString())]);
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await check(day2.io);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.deepEqual(day2.mails.map((m) => m.subject), [LIVE_SUBJECT]);
});

test('"Make live" when R2 fails as it takes the check\'s lock, as it reads the state or writes it: a lock not taken, sent again, then mailed with R2\'s error; never dropped', async () => {
  const r2 = await flipped();
  const kept = r2.keys.get(STATE);
  const reading = await makeRun(fakeR2(r2.keys, undefined, (key) => key === STATE), OLD);
  assert.deepEqual([reading.again, reading.mails, reading.state, r2.keys.get(STATE)], [[{body: press(OLD, MADE_AT, 1, ID), delaySeconds: MAKE_DELAY_S}], [], null, kept]);
  // Its write fails at the last try: mailed, with R2's error.
  const writing = fakeR2(r2.keys, (key, value) => (key === STATE && 'making' in JSON.parse(value) ? 'fail' : undefined));
  const last = await makeRun(writing, OLD, {tries: MAKE_TRIES});
  assert.deepEqual([last.again, r2.keys.get(STATE), r2.keys.get(LIVE)], [[], kept, liveText(ID)]);
  assert.deepEqual(last.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${OLD}: not made live`]);
  assert.match(last.mails[0].text, /it could not take the check's lock, 11 tries over 20 minutes: [^\n]*\. The last time, R2 failed as it took it \(R2 is down\)\. Press "Make live" again\.$/);
  // R2 back, a try in between makes it live.
  await makeRun(r2, OLD, {tries: 2});
  assert.equal(r2.keys.get(LIVE), liveText(OLD));
});

test('"Make live" held (no deploy hook, or live.json published by hand as it made it live): its email gives the hand recipe for that snapshot, --offline, never "Make live" itself; one paused before its flip says it stays paused', async () => {
  const r2 = await flipped();
  const noHook = await makeRun(r2, OLD, {hook: undefined});
  assert.deepEqual([json(r2, reportKey(MAKE)).release, json(r2, SWITCH).on], [{made: false, held: 'no-hook', live: ID}, true]);
  assert.match(noHook.mails[0].text, new RegExp(`\\nNot live: the Worker has no deploy hook [^\\n]* Production still builds ${ID}\\. To make it live by hand: yarn fetch-army --offline ${OLD} ` +
    `--publish, from a checkout of main whose \\.cache/army holds ${OLD} \\(not one only the updater downloaded: no script copies a snapshot from R2\\), then ` +
    '"Rebuild now" \\(README, "Updating the Army data"\\)\\.\\n\\nChecks: pass\\n'));
  // Published by hand between the log's pending flip and the write of live.json.
  const raced = await flipped();
  const racing = fakeR2(raced.keys, (key, value) => {
    if (key === LIVE_LOG && JSON.parse(value).pending?.to === OLD) raced.keys.set(LIVE, liveText(NEWER));
    return undefined;
  });
  const moved = await makeRun(racing, OLD);
  assert.deepEqual([json(raced, reportKey(MAKE)).release, raced.keys.get(LIVE), json(raced, SWITCH).on], [{made: false, held: 'moved', live: NEWER, paused: true}, liveText(NEWER), false]);
  assert.match(moved.mails[0].text, new RegExp(`\\nNot live: live\\.json changed while it was checked or made live \\(published by hand\\?\\)\\. Production still builds ${NEWER}\\. To make it ` +
    `live by hand: yarn fetch-army --offline ${OLD} --publish, [^\\n]*\\nAuto-live was paused before the flip, and stays paused: "Resume" on the status page turns it on again\\.\\n`));
  for (const mail of [noHook.mails[0], moved.mails[0]]) assert.doesNotMatch(mail.text, /press "Make live"|run yarn fetch-army --publish/);
  // Published by hand while it built OLD again, after the make read live.json: held, whether the diff read that publish (NEWER whole in R2) or
  // failed (not), and nothing paused: it never got as far as its flip.
  for (const whole of [true, false]) {
    const built = await flipped();
    if (whole) await holding(built.keys, NEWER, NEWER_AT, SERVED);
    /** @type {typeof passingBuild} */
    const publishing = async (get, snapshot) => {
      built.keys.set(LIVE, liveText(NEWER));
      return passingBuild(get, snapshot);
    };
    const run = await makeRun(built, OLD, {build: publishing});
    const report = json(built, reportKey(MAKE));
    assert.deepEqual([report.release, report.live, report.summary === null, built.keys.get(LIVE), json(built, SWITCH).on, run.posted],
      [{made: false, held: 'moved', live: NEWER}, whole ? NEWER : null, !whole, liveText(NEWER), true, []], `whole: ${whole}`);
  }
});

test('"Make live" pressed before a flip that ran first, by another "Make live" or a publish by hand: refused when it runs, saying so; nothing moved, nothing built. A publish by hand of what live.json named at the press is none, even one the make logs first (counted for a message that doesn\'t say)', async () => {
  const r2 = await flipped();
  // ID pressed at 06:13, sent again while a check held the lock; OLD, pressed at 06:23, ran first.
  await makeRun(r2, OLD);
  const kept = [LIVE, LIVE_LOG, SWITCH, DEPLOY].map((k) => r2.keys.get(k));
  const at = after(3600_000 + 20 * 60_000);
  const stale = await makeRun(r2, ID, {at, pressed: after(3600_000 - 10 * 60_000), tries: 5});
  assert.deepEqual([[LIVE, LIVE_LOG, SWITCH, DEPLOY].map((k) => r2.keys.get(k)), stale.posted, json(r2, reportKey(snapshotId(at.toISOString()))).check], [kept, [], null]);
  assert.deepEqual(stale.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${ID}: not made live`]);
  assert.match(stale.mails[0].text, new RegExp(`\\n\\nNot made live: it was pressed at 2026-12-22 06:13 UTC, and since then another "Make live" made ${OLD} live \\(logged at ` +
    `2026-12-22 06:23 UTC\\): a press never undoes a flip made after it\\. To make ${ID} live all the same, press "Make live" again\\.\\n`));
  // OLD pressed at 07:18, while live.json named ID; then published by hand, and logged by the check of 07:23.
  const hand = await flipped();
  await holding(hand.keys, NEWER, NEWER_AT, SERVED);
  hand.keys.set(LIVE, liveText(NEWER));
  await check(io(hand, fakeApi(dearer()), {build: passingBuild, at: after(2 * 3600_000)}).io);
  const late = await makeRun(hand, OLD, {at: after(2 * 3600_000 + 10 * 60_000), pressed: after(2 * 3600_000 - 5 * 60_000), live: ID, tries: 4});
  assert.equal(hand.keys.get(LIVE), liveText(NEWER));
  assert.match(late.mails[0].text, new RegExp(`\\n\\nNot made live: it was pressed at 2026-12-22 07:18 UTC, and since then a publish by hand made ${NEWER} live \\(logged at 2026-12-22 07:23 UTC\\)`));
  // Published by hand before OLD's press at 06:18, logged by no check: the make logs it as it begins (06:23), after the press, but the page read
  // live.json at the press, and it named that publish. Made live: a rollback from NEWER, which pauses auto-live.
  const published = async () => {
    const r2 = await flipped();
    await holding(r2.keys, NEWER, NEWER_AT, SERVED);
    r2.keys.set(LIVE, liveText(NEWER));
    return r2;
  };
  const pressed = after(3600_000 - 5 * 60_000);
  const seen = await published();
  const back = await makeRun(seen, OLD, {pressed});
  assert.deepEqual([seen.keys.get(LIVE), json(seen, LIVE_LOG).log.slice(-2), json(seen, SWITCH).on, back.mails.map((m) => m.subject)],
    [liveText(OLD), [{at: MADE_AT.toISOString(), from: ID, to: NEWER, by: 'hand'}, {at: MADE_AT.toISOString(), from: NEWER, to: OLD, by: 'owner'}], false, [MADE_SUBJECT]]);
  // An earlier updater's message doesn't say what live.json named: every publish by hand logged since its press counts.
  const unsaid = await published();
  const refused = await makeRun(unsaid, OLD, {pressed, live: undefined});
  assert.equal(unsaid.keys.get(LIVE), liveText(NEWER));
  assert.match(refused.mails[0].text, new RegExp(`\\n\\nNot made live: it was pressed at 2026-12-22 06:18 UTC, and since then a publish by hand made ${NEWER} live \\(logged at 2026-12-22 06:23 UTC\\)`));
});

test('"Make live" that R2 fails: before its flip, the report says so and the lock is let go; in it, mailed at once and the lock kept, for the next check to finish and report (auto-live, paused before live.json, stays so); after it, mailed all the same', async () => {
  // Before the flip: nothing moved.
  const early = await flipped();
  const stopped = await makeRun(fakeR2(early.keys, undefined, (key) => key === LIVE_LOG), OLD);
  assert.deepEqual([early.keys.get(LIVE), 'making' in json(early, STATE), json(early, STATE).report], [liveText(ID), false, MAKE]);
  assert.match(stopped.mails[0].text, /\n\nNot made live: it stopped before its flip, so nothing was made live: R2 is down\. Press "Make live" again\.\n/);
  // In the flip, at live.json's write.
  const r2 = await flipped();
  const run = await makeRun(fakeR2(r2.keys, (key) => (key === LIVE ? 'fail' : undefined)), OLD);
  assert.equal(run.state, null);
  assert.deepEqual(run.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${OLD}: stopped in its flip`]);
  assert.match(run.mails[0].text, new RegExp(`, then R2 failed in its flip \\(R2 is down\\), so live\\.json may name it or not: when the status page's Live line names ${OLD}, ` +
    '"Rebuild now" builds production from it without waiting\\. The check\'s lock stays: the next check \\(the daily one, or "Check now" from 2026-12-22 06:38 UTC\\) ' +
    'finishes the flip if it got as far as live\\.json, and reports it, made live or not\\. "Make live" is refused until then\\.$'));
  assert.deepEqual([r2.keys.get(LIVE), json(r2, STATE).making, json(r2, LIVE_LOG).pending?.to, json(r2, SWITCH).on, r2.keys.has(reportKey(MAKE))],
    [liveText(ID), {snapshot: OLD, at: MADE_AT.toISOString()}, OLD, false, false]);
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await checked(day2.io);
  // Its pending flip cleared, never logged: live.json still names ID.
  assert.deepEqual([r2.keys.get(LIVE), json(r2, LIVE_LOG), 'making' in json(r2, STATE), day2.posted], [liveText(ID), MADE, false, []]);
  assert.deepEqual(day2.mails.map((m) => m.subject), [`Army data: "Make live" of snapshot ${OLD}: not made live`]);
  assert.match(day2.mails[0].text, new RegExp(`It had not got as far as live\\.json, so ${OLD} is not live\\. [^\\n]* Auto-live was turned off at 2026-12-22 06:23 UTC \\("Make live" of ${OLD}, ` +
    `older than ${ID}\\), and stays off: "Resume" on the status page turns it on again\\.\\n`));
  // After the flip, as it writes its report: mailed, saying so, and the lock let go.
  const late = await flipped();
  const before = json(late, STATE);
  const noReport = await makeRun(fakeR2(late.keys, (key) => (key === reportKey(MAKE) ? 'fail' : undefined)), OLD);
  assert.deepEqual([late.keys.get(LIVE), noReport.mails.map((m) => m.subject), json(late, STATE)], [liveText(OLD), [MADE_SUBJECT], before]);
  assert.match(noReport.mails[0].text, /\n\nR2 did not take this report \(R2 is down\): the status page doesn't show it\.$/);
  await makeRun(late, ID, {at: after(2 * 3600_000)});
  assert.equal(late.keys.get(LIVE), liveText(ID));
  // As it lets go of the lock: mailed that it stays, and the next check lets go of it and sends the make's email again.
  const held = await flipped();
  const locked = await makeRun(fakeR2(held.keys, (key, value) => (key === STATE && !('making' in JSON.parse(value)) ? 'fail' : undefined)), OLD);
  assert.deepEqual([locked.state, locked.mails.map((m) => m.subject), json(held, STATE).making],
    [null, [MADE_SUBJECT, `Army data: "Make live" of snapshot ${OLD}: the check's lock stays`], {snapshot: OLD, at: MADE_AT.toISOString()}]);
  assert.match(locked.mails[1].text, /is done, as its email says, but R2 failed as it let go of the check's lock \(R2 is down\): the next check \(the daily one, or "Check now" from 2026-12-22 06:38 UTC\) lets go of it, and sends that email again\./);
  const next = io(held, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await checked(next.io);
  assert.deepEqual([next.mails.map((m) => m.subject), 'making' in json(held, STATE)], [[MADE_SUBJECT], false]);
});

test('a stopped "Make live" reported: live.json naming its snapshot all the same once published by hand; a build the hook answered 500 to, never "no deploy hook"', async () => {
  const r2 = await flipped();
  void make(io(r2, fakeApi(dearer()), {build: stoppedBuild, at: MADE_AT}).io, press(OLD), async () => assert.fail('sent again'));
  await until(() => json(r2, STATE).making !== undefined);
  r2.keys.set(LIVE, liveText(OLD));
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await checked(day2.io);
  assert.match(day2.mails[0].text, new RegExp(`It had not got as far as live\\.json, but live\\.json names ${OLD} now all the same: published by hand, as the log says \\(2026-12-23 05:23 UTC\\)\\.\\n`));
  assert.doesNotMatch(day2.mails[0].text, /is not live/);
  // Stopped between live.json and the log, then the hook answers 500 to the next check.
  const hooked = await flipped();
  const {r2: stopping, seen} = stoppingAt(hooked.keys, {when: (key, value) => key === LIVE_LOG && JSON.parse(value).log.length === MADE.log.length + 1});
  void make(io(stopping, fakeApi(dearer()), {build: passingBuild, at: MADE_AT}).io, press(OLD), async () => assert.fail('sent again'));
  await until(() => seen.stopped);
  const next = io(hooked, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY, answers: [HOOK_500]});
  await checked(next.io);
  const deploy = {snapshot: OLD, build: null, at: NEXT_DAY.toISOString(), status: 'not-started', code: 500};
  assert.deepEqual([next.posted.length, json(hooked, reportKey(MAKE)).release], [HOOK_TRIES, {made: true, from: ID, deploy, paused: true}]);
  assert.match(next.mails[0].text, /\nLive in R2: [^\n]*\n[^\n]*No build started, as the deploy hook answered HTTP 500\. [^\n]*\nThe next check asks for it again, until the hook takes one\.\n/);
  assert.doesNotMatch(next.mails[0].text, /no deploy hook/);
});

test('"Make live" with nothing to compare with (no live.json, one that names none it can read, or one whose snapshot can\'t be read): one that passes its checks goes live, and the email says so; taken as a rollback, which pauses auto-live, unless live.json names an older snapshot', async () => {
  for (const [what, live] of /** @type {const} */ ([['absent', null], ['unreadable', '{}'], ['broken', liveText(NEWER)]])) {
    const r2 = await flipped();
    if (live === null) r2.keys.delete(LIVE);
    else r2.keys.set(LIVE, live);
    const res = await postLive(pages(r2, {at: MADE_AT}).pages, ID);
    // NEWER, named but not in R2, is older than ID: it goes forward.
    const forward = what === 'broken';
    assert.equal((await res.text()).includes('R2 has no live snapshot it can read: once its checks pass, auto-live is paused too'), !forward, what);
    const run = await makeRun(r2, ID);
    assert.equal(r2.keys.get(LIVE), liveText(ID), what);
    const from = forward ? NEWER : null;
    const deploy = {snapshot: ID, build: MAKE_BUILD, at: MADE_AT.toISOString(), status: 'started', code: 200};
    assert.deepEqual([json(r2, reportKey(MAKE)).release, json(r2, SWITCH).on], [{made: true, from, deploy, ...(forward ? {} : {paused: true})}, forward], what);
    assert.deepEqual(json(r2, LIVE_LOG).log.at(-1), {at: MADE_AT.toISOString(), from, to: ID, by: 'owner'}, what);
    // No live.json: nothing to compare with; one that can't be read, or whose snapshot can't: the diff failed.
    const nothing = what === 'absent' ? 'There was no live snapshot to compare it with, so what it changes is not known\\.'
      : 'What it changes since the live snapshot is not known: working it out failed \\(below\\)\\.';
    assert.match(run.mails[0].text, forward ? new RegExp(`\\nLive in R2: live\\.json names ${ID} \\(it named ${NEWER}\\)\\.\\n${nothing}\\n`)
      : new RegExp(`\\nLive in R2: live\\.json names ${ID} \\(before, it named no snapshot that could be read\\)\\.\\n${nothing}\\n[^\\n]*\\n` +
        'Auto-live is paused, as what was live could not be known: '), what);
    assert.match(run.mails[0].text, /\n\nChecks: pass\n[^]*\n\n(No live snapshot to compare with\.|The changes since the live snapshot could not be worked out: [^\n]*)\n\nThe full report is /, what);
    assert.doesNotMatch(run.mails[0].text, /What changed since the live snapshot/, what);
  }
});

test('"Make live" whose email doesn\'t go: its state keeps it unsent, and the next check sends it', async () => {
  const r2 = await flipped();
  await makeRun(r2, OLD, {mailFails: new Error('Email is down')});
  assert.deepEqual([json(r2, STATE).report, json(r2, STATE).unsent, json(r2, STATE).mailError], [MAKE, [MAKE], 'Email is down']);
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await checked(day2.io);
  assert.deepEqual([day2.mails.map((m) => m.subject), json(r2, STATE).unsent], [[MADE_SUBJECT], []]);
});

test('a stopped "Make live" of a snapshot "Make live" made live before: reported not made, never as the earlier flip', async () => {
  const r2 = await flipped();
  await makeRun(r2, OLD);
  await makeRun(r2, ID, {at: after(2 * 3600_000)});
  const began = after(3 * 3600_000);
  void make(io(r2, fakeApi(dearer()), {build: stoppedBuild, at: began}).io, press(OLD, began), async () => assert.fail('sent again'));
  await until(() => json(r2, STATE).making?.at === began.toISOString());
  const day2 = io(r2, fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  await checked(day2.io);
  const report = json(r2, reportKey(snapshotId(began.toISOString())));
  assert.deepEqual([report.release, r2.keys.get(LIVE), day2.posted], [undefined, liveText(ID), []]);
  assert.match(day2.mails[0].text, new RegExp(`It had not got as far as live\\.json, so ${OLD} is not live\\.`));
});

test('a check that fails before it reports a stopped "Make live": its state still names the make, and the next check reports it', async () => {
  const r2 = await flipped();
  void make(io(r2, fakeApi(dearer()), {build: stoppedBuild, at: MADE_AT}).io, press(OLD), async () => assert.fail('sent again'));
  await until(() => json(r2, STATE).making !== undefined);
  const making = json(r2, STATE).making;
  const failing = io(fakeR2(r2.keys, undefined, (key) => key === LIVE_LOG), fakeApi(dearer()), {build: passingBuild, at: NEXT_DAY});
  const failed = await checked(failing.io);
  assert.deepEqual([failed.outcome, failed.making, json(r2, STATE).making], ['failed', making, making]);
  assert.equal(r2.keys.has(reportKey(MAKE)), false);
  const day3 = io(r2, fakeApi(dearer()), {build: passingBuild, at: new Date(NEXT_DAY.getTime() + 24 * 3600_000)});
  await checked(day3.io);
  assert.deepEqual([day3.mails.map((m) => m.subject), 'making' in json(r2, STATE)], [[`Army data: "Make live" of snapshot ${OLD}: not made live`], false]);
});

test('the status page while "Make live" runs over a check that was stopped: the check said stopped, not running; the make\'s flip under way said as the make\'s', async () => {
  const r2 = await flipped();
  // A check stopped while it asked the API, an hour before the make that runs.
  r2.keys.set(STATE, JSON.stringify({...json(r2, STATE), checkedAt: AT, outcome: 'checking', making: {snapshot: OLD, at: MADE_AT.toISOString()}}));
  r2.keys.set(LIVE_LOG, JSON.stringify({...MADE, pending: {at: MADE_AT.toISOString(), from: null, to: OLD, by: 'owner'}}));
  const page = await statusText(pages(r2, {at: after(3600_000 + 60_000)}).pages);
  assert.match(panelOf(page, 'check'), /<dd>2026-12-22 05:23 UTC<\/dd><\/div>\n<div><dt class="lbl">Found<\/dt><dd>It was stopped \(past its 15 minutes, or out of memory or CPU time\) before it finished: the next check finishes what it left\.<\/dd>/);
  assert.match(page, new RegExp(`<dd>Being made live by &#34;Make live&#34; since 2026-12-22 06:23 UTC: snapshot ${OLD}\\. If it was stopped, the next check finishes it if live\\.json ` +
    'names it; else it is not made live\\.</dd>'));
  // Once live.json names it, logged: its report is the make's.
  r2.keys.set(LIVE_LOG, JSON.stringify({pending: {at: MADE_AT.toISOString(), from: ID, to: OLD, by: 'owner'}, log: [...MADE.log, {at: MADE_AT.toISOString(), from: ID, to: OLD, by: 'owner'}]}));
  assert.match(await statusText(pages(r2, {at: after(3600_000 + 60_000)}).pages),
    /<dd>Its &#34;Make live&#34; is still to report it\. If it was stopped, the next check reports it, and asks for its build unless one was\.<\/dd>/);
});

test('POST /live asks for "Make live" and answers at once, with no gap since the last check; refused from another site\'s page, past Access, as a GET, for no whole snapshot, and for the live one', async () => {
  const r2 = await flipped();
  const puts = r2.puts.length;
  // A minute after the check of AT: "Check now" would wait, "Make live" doesn't.
  const run = pages(r2, {at: after(60_000)});
  assert.equal((await postLive(run.pages, OLD, 'https://evil.example')).status, 403);
  assert.equal((await postLive(pages(r2, {access: false}).pages, OLD)).status, 403);
  assert.equal((await handle(new Request('https://army-updater.example/live'), run.pages)).status, 405);
  assert.equal((await postLive(run.pages, '20991231T000000Z')).status, 404);
  assert.equal((await postLive(run.pages, '../state')).status, 404);
  const live = await postLive(run.pages, ID);
  assert.equal(live.status, 409);
  assert.match(await live.text(), /Snapshot 20261222T052300Z is live already\. "Rebuild now" builds production from it again\./);
  assert.deepEqual(run.made, []);
  const res = await postLive(run.pages, OLD, null);
  assert.equal(res.status, 202);
  assert.match(await res.text(), new RegExp(`<p>Making snapshot ${OLD} live: the updater builds and checks it again with its code first .* It is older than the live ` +
    `snapshot, ${ID}: once its checks pass, auto-live is paused too, so Corvus Belli's next release waits for "Resume"\\. It runs on its own`));
  assert.deepEqual([run.made, r2.puts.length], [[press(OLD, after(60_000), 0, ID)], puts]);
});

test('the queue CHECKS: one check for its "Check now" presses, each "Make live", and a message that is neither dropped, logged', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const r2 = await flipped();
  const api = fakeApi(dearer());
  const run = io(r2, api, {build: passingBuild, at: MADE_AT, answers: [hookAnswer(MAKE_BUILD)]});
  await checksBatch(run.io, [{body: 'check'}, {body: press(OLD)}, {body: 'check'}, {body: press('nope')}], async () => assert.fail('sent again'));
  // One check (nothing new), then the make.
  assert.equal(api.asked.length, PATHS.length);
  assert.deepEqual([r2.keys.get(LIVE), run.mails.map((m) => m.subject)], [liveText(OLD), [MADE_SUBJECT]]);
  const lines = errors.mock.calls.map((c) => format(...c.arguments)).filter((l) => l.startsWith(`${CHECKS_QUEUE}: `));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^khepri-army-checks: dropped a message that is neither "Check now"'s nor "Make live"'s: make: /);
});

test('wrangler.jsonc: the Worker sends to CHECKS_QUEUE as CHECKS, and consumes it one message a batch, one batch at a time, never delivered again: a make the lock holds sends itself again', async () => {
  const config = await wranglerConfig();
  assert.deepEqual(config.queues.producers.filter((p) => p.queue === CHECKS_QUEUE).map((p) => p.binding), ['CHECKS']);
  const consumer = config.queues.consumers.find((c) => c.queue === CHECKS_QUEUE);
  // One message a batch: CPU and wall time are an invocation's, so a check
  // and a make never share them, and a batch the runtime kills (nothing is
  // retried) loses no other message.
  assert.deepEqual([consumer?.max_batch_size, consumer?.max_concurrency, consumer?.max_retries], [1, 1, 0]);
});

test('the status page lists every whole snapshot, newest first, a page at a time: when downloaded, its check when found ("unknown" with no report), "Make live" on each but the live one; a manifest that can\'t be read hides none older', async () => {
  const r2 = await flipped();
  // More than a page: OLD's manifest again, a minute apart from 2026-12-23 (no files: a page reads only manifests and reports).
  const manifest = json(r2, snapshotKey(OLD, 'manifest'));
  const ids = Array.from({length: SNAPSHOTS_PAGE + 3}, (_, i) => snapshotId(new Date(Date.parse('2026-12-23T00:00:00.000Z') + i * 60_000).toISOString()));
  for (const id of ids) r2.keys.set(snapshotKey(id, 'manifest'), JSON.stringify({...manifest, fetchedAt: snapshotTime(id)}));
  const [oldest, broken, notFinished] = ids;
  r2.keys.set(snapshotKey(broken, 'manifest'), '{}');
  r2.keys.set(reportKey(oldest), JSON.stringify({outcome: 'changed', snapshot: oldest, version: '7.1', check: {passed: false, errors: ['x'], warnings: []}}));
  // The check that downloaded it, stopped by an error while it built it.
  r2.keys.set(reportKey(notFinished), JSON.stringify({outcome: 'failed', snapshot: notFinished, version: null, check: null, error: 'R2 is down'}));
  const puts = r2.puts.length;
  const {pages: reading} = pages(r2);
  const get = (/** @type {string} */ path) => handle(new Request(`https://army-updater.example${path}`), reading);
  const rows = (/** @type {string} */ body) => [...body.matchAll(/<tr(?: class="[^"]*")?><td class="sid">(\d{8}T\d{6}Z)<\/td>/g)].map((m) => m[1]);
  // "Make live", behind its second tap, with what it does against the live ID: forward, or back.
  const button = (/** @type {string} */ id, does = 'goes forward') => '<td class="cta"><details class="arm"><summary class="btn danger">' +
    `<i class="sig warn" aria-hidden="true"></i><span class="when-shut">Make live<span class="vh"> ${id}</span></span><span class="when-open">Cancel</span></summary>\n` +
    `<div class="arm-body"><p><strong>This changes production.</strong> Once its checks pass again, snapshot <span class="id">${id}</span> is made live in R2 and a ` +
    `production build is asked for (${does}).</p>\n` +
    `<form method="post" action="/live"><input type="hidden" name="snapshot" value="${id}"><button class="btn danger solid">Confirm make live</button></form>` +
    `</div></details><span class="does">${does}</span></td>`;
  const LIVE_CELL = '<td class="cta"><strong class="livebadge"><i class="sig ok" aria-hidden="true"></i>Live</strong></td>';
  /** What its check said, and its report's link. @param {string} tone @param {string} word @param {string} id */
  const said = (tone, word, id) => `<a class="vd st-${tone}" href="/reports/${id}.json"><i class="sig ${tone}" aria-hidden="true"></i>${word}</a>`;
  /** A row's cells. @param {string} id @param {string} downloaded @param {string} version @param {string} check @param {string} cta */
  const row = (id, downloaded, version, check, cta) => `<td class="sid">${id}</td><td data-l="Downloaded">${downloaded}</td>` +
    `<td data-l="Corvus Belli&#39;s version">${version}</td><td data-l="Its check, when found"><div>${check}</div></td>${cta}</tr>`;
  const first = await (await get('/')).text();
  assert.deepEqual(rows(first), ids.slice(3).reverse());
  assert.ok(ids.slice(3).every((id) => first.includes(button(id))));
  assert.ok(first.includes(`<nav class="pager" aria-label="Snapshot pages"><a class="btn" href="/?from=${notFinished}">Older snapshots<span aria-hidden="true"> →</span></a></nav>`));
  assert.doesNotMatch(first, /Newest snapshots/);
  const second = await (await get(`/?from=${notFinished}`)).text();
  assert.deepEqual(rows(second), [notFinished, broken, oldest, ID, OLD]);
  assert.ok(second.includes(`<tr>${row(notFinished, '2026-12-23 00:02 UTC', '—', said('warn', 'checks did not finish', notFinished), button(notFinished))}`));
  assert.match(second, new RegExp(`<tr class="broken"><td class="sid">${broken}</td><td colspan="4">Its manifest can't be read, so it can't be made live: raw/${broken}/manifest\\.json: fetchedAt: [^<]*</td></tr>`));
  assert.ok(second.includes(`<tr>${row(oldest, '2026-12-23 00:00 UTC', '<span class="id">7.1</span>', said('bad', 'checks FAIL', oldest), button(oldest))}`));
  assert.ok(second.includes(`<tr class="is-live">${row(ID, '2026-12-22 05:23 UTC', '<span class="id">7.26351.308–7.26356.1</span>', said('ok', 'checks pass', ID), LIVE_CELL)}`));
  // Published by hand (the seed): no report.
  assert.ok(second.includes(`<tr>${row(OLD, '2026-12-17 15:56 UTC', '—', '<span class="vd st-none"><i class="sig none" aria-hidden="true"></i>unknown</span>',
    button(OLD, 'rolls back, and pauses auto-live'))}`));
  assert.ok(second.includes('<nav class="pager" aria-label="Snapshot pages"><a class="btn" href="/"><span aria-hidden="true">← </span>Newest snapshots</a></nav>'));
  assert.doesNotMatch(second, /Older snapshots/);
  assert.match(panelOf(await (await get('/?from=20200101T000000Z')).text(), 'snaps'), /<p class="explain">[^<]*<\/p>\n<p class="empty">None from 20200101T000000Z down\.<\/p>/);
  const bad = await get('/?from=..%2Fstate');
  assert.deepEqual([bad.status, await bad.text()], [400, 'Not a snapshot id']);
  // Why a manifest can't be read comes from its text: escaped.
  r2.keys.set(snapshotKey(broken, 'manifest'), '<b>not json');
  const escaped = await (await get(`/?from=${notFinished}`)).text();
  assert.match(escaped, new RegExp(`<tr class="broken"><td class="sid">${broken}</td><td colspan="4">Its manifest can't be read, so it can't be made live: [^<]*&#60;b&#62;not json`));
  assert.doesNotMatch(escaped, /<b>not json/);
  assert.equal(r2.puts.length, puts);
  // A live.json that names none it can read: every row's would pause auto-live.
  r2.keys.set(LIVE, '{}');
  const unknown = await (await get(`/?from=${notFinished}`)).text();
  assert.ok([notFinished, ID, OLD].every((id) => unknown.includes(button(id, 'pauses auto-live: no live snapshot it can read'))));
});

test('"Make live" takes a second tap: each of its forms is inside a <details> the page leaves shut, whose summary is the first tap; the form posts what it always did', async () => {
  const r2 = await flipped();
  // Three whole snapshots: ID (live), NEWER and OLD, each older a rollback.
  await holding(r2.keys, NEWER, NEWER_AT);
  const page = await statusText(pages(r2).pages);
  const forms = [...page.matchAll(/<form method="post" action="\/live">/g)];
  const armed = [...page.matchAll(new RegExp('<details class="arm"><summary class="btn danger">[^\\n]*</summary>\\n<div class="arm-body"><p>[^\\n]*</p>\\n' +
    '<form method="post" action="/live"><input type="hidden" name="snapshot" value="(\\d{8}T\\d{6}Z)"><button class="btn danger solid">Confirm make live</button>' +
    '</form></div></details>', 'g'))];
  assert.deepEqual(armed.map((m) => m[1]), [NEWER, OLD]);
  assert.equal(forms.length, armed.length);
  assert.doesNotMatch(page, /<details[^>]*\bopen\b/);
  // The confirm is the form POST /live takes.
  const run = pages(r2, {at: after(3600_000)});
  assert.equal((await postLive(run.pages, armed[0][1])).status, 202);
  assert.deepEqual(run.made.map((m) => m.make), [NEWER]);
});

// A release whose checks failed, checked again once the updater's version
// changed (recheck.js): found by the check of AT with V1, then the checks of
// the days after (day(n)) with the versions deployed since.
const V1 = 'aaaa1111-0000-4000-8000-000000000001';
const V2 = 'bbbb2222-0000-4000-8000-000000000002';
const V3 = 'cccc3333-0000-4000-8000-000000000003';
const V4 = 'dddd4444-0000-4000-8000-000000000004';
/** `n` days after AT, when that day's check runs. @param {number} n */
const day = (n) => after(n * 24 * 3600_000);
/** That check's id: a re-check's report has it. @param {number} n */
const dayId = (n) => snapshotId(day(n).toISOString());
const RECHECK_SUBJECT = `Army data: snapshot ${ID} checked again with new code`;
// live.json as liveR2 seeds it, naming OLD, never written since.
const OLD_LIVE = `{"snapshot":"${OLD}"}`;
/**
 * R2 where the check of AT, with V1, found ID: a release whose checks fail
 * (buildSnapshot itself: a cut of the Army fails the checks that need all
 * of it), reported and mailed; auto-live on unless `paused`.
 * @param {{paused?: boolean, stop?: Parameters<typeof fakeR2>[1]}} [how]
 */
async function failedRelease({paused = false, stop} = {}) {
  const r2 = await liveR2(stop);
  if (!paused) switchedOn(r2);
  const run = io(r2, fakeApi(dearer()), {code: V1});
  await check(run.io);
  assert.deepEqual([json(r2, reportKey(ID)).check.passed, json(r2, reportKey(ID)).code, run.mails.length], [false, V1, 1]);
  return r2;
}
/**
 * The check of day `n` with the updater's version `code`, the API still serving ID's files: nothing new.
 * @param {ReturnType<typeof fakeR2>} r2
 * @param {number} n
 * @param {string} code
 * @param {Parameters<typeof io>[2]} [how]
 */
const quiet = (r2, n, code, how = {}) => io(r2, fakeApi(dearer()), {at: day(n), code, ...how});
// A build that records each snapshot it is asked for, as one that passes:
// buildChecked would catch an assert.fail.
function counting() {
  /** @type {string[]} */
  const built = [];
  /** @type {typeof passingBuild} */
  const build = async (get, snapshot) => {
    built.push(snapshot.id);
    return passingBuild(get, snapshot);
  };
  return {built, build};
}

test('a release whose checks failed is checked again once the updater\'s version changed, by a check that finds nothing new: made live, mailed once; never again', async () => {
  const r2 = await failedRelease();
  // The same version the next day: nothing built, nothing sent.
  const same = counting();
  const run1 = quiet(r2, 1, V1, {build: same.build});
  const state1 = await checked(run1.io);
  assert.deepEqual([same.built, run1.mails, state1.outcome, state1.report, state1.recheck], [[], [], 'unchanged', ID, undefined]);
  // V2 deployed: the state says it is tried before it is built.
  const api = fakeApi(dearer());
  const trying = {snapshot: ID, code: V2, at: day(2).toISOString(), passed: null};
  const run = io(r2, api, {at: day(2), code: V2, build: async (get, snapshot) => {
    assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).recheck], ['checking', trying]);
    return passingBuild(get, snapshot);
  }});
  const state = await checked(run.io);
  assert.equal(api.asked.length, PATHS.length);
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: day(2).toISOString(), from: OLD, to: ID, by: 'auto'}]});
  assert.deepEqual(run.posted, [{url: HOOK, method: 'POST'}]);
  const report = json(r2, reportKey(dayId(2)));
  assert.deepEqual([report.outcome, report.checkedAt, report.snapshot, report.baseline, report.changedFiles, report.live, report.code, report.check.passed, report.summary],
    ['recheck', day(2).toISOString(), ID, ID, [], OLD, V2, true, POINTS]);
  assert.deepEqual(report.release, {made: true, from: OLD, deploy: {snapshot: ID, build: BUILD, at: day(2).toISOString(), status: 'started', code: 200}});
  // How it was found stays as it was.
  assert.deepEqual([json(r2, reportKey(ID)).check.passed, json(r2, reportKey(ID)).code], [false, V1]);
  assert.deepEqual(run.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, checks pass, live in R2`]);
  assert.deepEqual(report.mail, run.mails[0]);
  assert.match(run.mails[0].text, new RegExp(`^Snapshot ${ID} \\(raw/${ID}/ in R2 khepri-army\\) failed its checks with the army updater's code of then, and ` +
    `Corvus Belli still serves it\\. The updater's code has changed since \\(version ${V2}\\), so it was built and checked again at 2026-12-24 05:23 UTC`));
  assert.match(run.mails[0].text, new RegExp(`\\nLive in R2: live\\.json names ${ID} \\(it named ${OLD}\\)\\.\\n2026-12-24 05:23 UTC: Production build ${BUILD} started`));
  assert.match(run.mails[0].text, /\n\nChecks: pass\n/);
  assert.deepEqual(state, {checkedAt: day(2).toISOString(), outcome: 'unchanged', baseline: ID, snapshot: null, report: dayId(2), subject: run.mails[0].subject,
    mailError: null, unsent: [], recheck: {...trying, passed: true}});
  const page = await statusText(pages(r2, {at: day(2)}).pages);
  assert.match(page, new RegExp(`<p>Snapshot ${ID}, whose checks had failed, was checked again with the updater&#39;s version ${V2} by the check of 2026-12-24 05:23 UTC: ` +
    `its checks pass, so it was made live, or held as a release is \\(its report says which\\)\\. Report: <a href="/reports/${dayId(2)}\\.json">`));
  // Its row: how it was found, and how it was checked again.
  assert.match(page, new RegExp(`<td data-l="Its check, when found"><div><a class="vd st-bad" href="/reports/${ID}\\.json"><i class="sig bad" aria-hidden="true"></i>checks FAIL</a>` +
    `<span class="again">; checked again:</span> <a class="vd st-ok" href="/reports/${dayId(2)}\\.json"><i class="sig ok" aria-hidden="true"></i>checks pass</a></div></td>` +
    '<td class="cta"><strong class="livebadge"><i class="sig ok" aria-hidden="true"></i>Live</strong></td>'));
  // Live now: no version checks it again.
  for (const [n, code] of /** @type {const} */ ([[3, V2], [4, V3]])) {
    const later = counting();
    const run2 = quiet(r2, n, code, {build: later.build});
    await check(run2.io);
    assert.deepEqual([later.built, run2.mails, run2.posted], [[], [], []]);
  }
});

test('auto-live off: a release checked again that passes is reported and held, mailed; no later version checks it again, and "Make live" releases it', async () => {
  const r2 = await failedRelease({paused: true});
  const run = quiet(r2, 1, V2, {build: passingBuild});
  const state = await checked(run.io);
  assert.deepEqual([r2.keys.get(LIVE), run.posted, json(r2, LIVE_LOG)], [OLD_LIVE, [], SEEDED]);
  const report = json(r2, reportKey(dayId(1)));
  assert.deepEqual([report.outcome, report.check.passed, report.release], ['recheck', true, {made: false, held: 'paused', live: OLD}]);
  assert.deepEqual(run.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, checks pass`]);
  assert.match(run.mails[0].text, new RegExp(`\\nNot live: auto-live is paused \\("Resume" on the status page turns it on\\)\\. Production still builds ${OLD}\\. ` +
    'To release it by hand, press "Make live" on it'));
  assert.deepEqual(state.recheck, {snapshot: ID, code: V2, at: day(1).toISOString(), passed: true});
  // Resumed, and a newer version: held as a release that passes is, it isn't checked again.
  switchedOn(r2);
  const later = counting();
  const run2 = quiet(r2, 2, V3, {build: later.build});
  await check(run2.io);
  assert.deepEqual([later.built, run2.mails, r2.keys.get(LIVE)], [[], [], OLD_LIVE]);
  // The first screen: held as its re-check's report says, not as its own (checks that fail), with "Make live" and that report.
  const issues = issuesOf(await statusText(pages(r2, {at: day(2)}).pages));
  assert.match(issues, new RegExp(`passed its checks, and is held</h3><p>Snapshot ${ID} is not live\\. Its report says it was held: auto-live is paused ` +
    '\\(&#34;Resume&#34; on the status page turns it on\\)\\.</p>\\n<div class="go"><details class="arm">'));
  assert.ok(issues.includes(`<a class="btn" href="/reports/${dayId(1)}.json">Open report</a></div>`));
});

test('checks that still fail with the new version, with the errors the release\'s email gave: reported with no email; not checked again with that version, and a newer one tries again', async () => {
  const r2 = await failedRelease();
  // buildSnapshot itself: the checks still fail, the same way.
  const run = quiet(r2, 1, V2);
  const state = await checked(run.io);
  assert.deepEqual(run.mails, []);
  const report = json(r2, reportKey(dayId(1)));
  assert.deepEqual([report.outcome, report.snapshot, report.code, report.check.passed, report.release], ['recheck', ID, V2, false, {made: false, held: 'checks', live: OLD}]);
  assert.deepEqual([report.check.errors, report.errorsSince], [json(r2, reportKey(ID)).check.errors, {report: ID, added: [], gone: []}]);
  assert.equal(report.mail.subject, `${RECHECK_SUBJECT}, checks still FAIL`);
  assert.match(report.mail.text, new RegExp(`\\nNot live: its checks do not pass\\. Production still builds ${OLD}\\.\\n\\n` +
    `Its checks still fail with the same errors as in reports/${ID}\\.json\\.\\n\\nChecks: FAIL\\n {2}\\S`));
  assert.deepEqual(state, {checkedAt: day(1).toISOString(), outcome: 'unchanged', baseline: ID, snapshot: null, report: dayId(1), subject: report.mail.subject,
    mailError: null, unsent: [], recheck: {snapshot: ID, code: V2, at: day(1).toISOString(), passed: false}});
  const page = await statusText(pages(r2, {at: day(1)}).pages);
  assert.match(page, new RegExp('by the check of 2026-12-23 05:23 UTC: its checks still fail, mailed only if its errors changed ' +
    '\\(its report says which are new and which are no longer reported\\); a newer version checks it again\\.'));
  // The first screen opens the report with its last verdict: the re-check's.
  assert.deepEqual(issueTitles(page), ['Release 7.26351.308–7.26356.1 failed its checks']);
  assert.match(issuesOf(page), new RegExp(`<div class="go"><a class="btn" href="/reports/${dayId(1)}\\.json">Open report</a></div>`));
  // V2 again: nothing built, nothing written but the state, nothing sent.
  const puts = r2.puts.length;
  const same = counting();
  const run2 = quiet(r2, 2, V2, {build: same.build});
  await check(run2.io);
  assert.deepEqual([same.built, run2.mails, r2.puts.slice(puts)], [[], [], [STATE, STATE, STATE]]);
  // V3, with the fix: made live.
  const fixed = quiet(r2, 3, V3, {build: passingBuild});
  await check(fixed.io);
  assert.deepEqual([fixed.mails.map((m) => m.subject), r2.keys.get(LIVE)], [[`${RECHECK_SUBJECT}, checks pass, live in R2`], liveText(ID)]);
});

// The release's errors (buildSnapshot on a cut of the Army: WHOLE_ARMY's
// problems, under one heading with their count, then what to do): a fix
// that only half works teaches the rules the weapons, not the skills and
// equipment.
const WEAPONS_GONE = /is not in the data any more/;
const heading = (/** @type {number} */ n) => `${n} problem(s) the calculator can't take yet:`;
/** @param {string[]} problems */
const halfFix = (problems) => problems.filter((p) => !WEAPONS_GONE.test(p));
const halfFixed = checkedBuild((checked) => ({...checked, problems: halfFix(checked.problems)}));
const CHANGED_SUBJECT = `${RECHECK_SUBJECT}, checks still FAIL, errors changed`;
/** The release's errors, its problems and those about the weapons. @param {ReturnType<typeof fakeR2>} r2 */
function releaseErrors(r2) {
  /** @type {string[]} */
  const found = json(r2, reportKey(ID)).check.errors;
  const problems = found.slice(1, -1);
  return {found, problems, weapons: problems.filter((line) => WEAPONS_GONE.test(line))};
}
const indented = (/** @type {string[]} */ lines) => lines.map((line) => `  ${line}`).join('\n');

test('checks that still fail with other errors: mailed once, with the errors new and no longer reported, not live; the same errors with a newer version, in another order or counted again, are not mailed again; errors that come back are', async () => {
  const r2 = await failedRelease();
  const {found, problems, weapons} = releaseErrors(r2);
  const n = problems.length;
  // Its heading counts them: it changes with them, and is no error of its own.
  assert.deepEqual([found[0], weapons.length > 0, n - weapons.length > 0, weapons.length <= MAX_LINES], [heading(n), true, true, true]);
  const run = quiet(r2, 1, V2, {build: halfFixed});
  const state = await checked(run.io);
  const report = json(r2, reportKey(dayId(1)));
  assert.deepEqual(report.errorsSince, {report: ID, added: [], gone: weapons});
  assert.deepEqual(run.mails.map((m) => m.subject), [CHANGED_SUBJECT]);
  assert.deepEqual(report.mail, run.mails[0]);
  const {text} = run.mails[0];
  assert.match(text, new RegExp(`^Snapshot ${ID} \\(raw/${ID}/ in R2 khepri-army\\) failed its checks with the army updater's code of then, and Corvus Belli still ` +
    `serves it\\. The updater's code has changed since \\(version ${V2}\\), so it was built and checked again at 2026-12-23 05:23 UTC`));
  assert.ok(text.includes(`\nNot live: its checks do not pass. Production still builds ${OLD}.\n\n` +
    `Its checks still fail, with other errors than in reports/${ID}.json. New:\n  none\nNo longer reported:\n${indented(weapons)}\n` +
    'To release it, teach the updater\'s code about the errors left'), text);
  assert.ok(text.includes(`\n\nChecks: FAIL\n  ${heading(n - weapons.length)}\n`));
  assert.doesNotMatch(text, /Live in R2|live\.json names/);
  assert.deepEqual([r2.keys.get(LIVE), run.posted, state.report, state.subject, state.unsent, state.recheck],
    [OLD_LIVE, [], dayId(1), CHANGED_SUBJECT, [], {snapshot: ID, code: V2, at: day(1).toISOString(), passed: false}]);
  // V3: the same errors, in another order and one of them twice (its heading counts one more), against V2's: not mailed again.
  const twice = checkedBuild((checked) => {
    const left = halfFix(checked.problems).reverse();
    return {...checked, problems: [...left, left[0]]};
  });
  const again = quiet(r2, 2, V3, {build: twice});
  await check(again.io);
  const reordered = json(r2, reportKey(dayId(2)));
  assert.deepEqual([again.mails, reordered.errorsSince, reordered.check.errors[0]], [[], {report: dayId(1), added: [], gone: []}, heading(n - weapons.length + 1)]);
  // V4 builds as V1 did: the weapons' errors come back, against the last heard of (V3's): mailed, nothing no longer reported.
  const back = quiet(r2, 3, V4);
  await check(back.io);
  assert.deepEqual([back.mails.map((m) => m.subject), json(r2, reportKey(dayId(3))).errorsSince],
    [[CHANGED_SUBJECT], {report: dayId(2), added: weapons, gone: []}]);
  assert.ok(back.mails[0].text.includes(`than in reports/${dayId(2)}.json. New:\n${indented(weapons)}\nNo longer reported:\n  none\nTo release it`));
});

test('a re-check\'s report with no errorsSince (from before re-checks were mailed for their errors, which it never was) is not the errors last heard of: the snapshot\'s own are', async () => {
  const r2 = await failedRelease();
  const {weapons} = releaseErrors(r2);
  await check(quiet(r2, 1, V2, {build: halfFixed}).io);
  const {errorsSince: _, ...before} = json(r2, reportKey(dayId(1)));
  r2.keys.set(reportKey(dayId(1)), JSON.stringify(before));
  const run = quiet(r2, 2, V3, {build: halfFixed});
  await check(run.io);
  assert.deepEqual([run.mails.map((m) => m.subject), json(r2, reportKey(dayId(2))).errorsSince], [[CHANGED_SUBJECT], {report: ID, added: [], gone: weapons}]);
});

test('a re-check whose build throws, or one of its checks does: a failed check whose error is new, mailed once, not live; the same again with a newer version is not', async () => {
  const thrown = 'Cannot read properties of undefined (reading \'units\')';
  /** @type {[typeof passingBuild, string, boolean][]} */
  const breaks = [
    // Nothing checked: each problem is no longer reported, MAX_LINES of them listed.
    [async () => { throw new TypeError(thrown); }, `The build stopped: ${thrown}`, true],
    // Under a heading of its own: the line is new, not the heading.
    [checkedBuild((checked) => ({...checked, failed: ['check findRowProblems could not run: rows is not iterable']})), '  - check findRowProblems could not run: rows is not iterable', false],
  ];
  for (const [build, line, stopped] of breaks) {
    const r2 = await failedRelease();
    const {problems} = releaseErrors(r2);
    assert.ok(problems.length > MAX_LINES);
    const run = quiet(r2, 1, V2, {build});
    const state = await checked(run.io);
    const report = json(r2, reportKey(dayId(1)));
    assert.deepEqual([report.outcome, report.check.passed, report.release, report.errorsSince],
      ['recheck', false, {made: false, held: 'checks', live: OLD}, {report: ID, added: [line], gone: stopped ? problems : []}], line);
    // One email, the re-check's: no failed check's beside it.
    assert.deepEqual(run.mails.map((m) => m.subject), [CHANGED_SUBJECT], line);
    const gone = stopped ? `${indented(problems.slice(0, MAX_LINES))}\n  ... and ${problems.length - MAX_LINES} more (in the report)` : '  none';
    assert.ok(run.mails[0].text.includes(`New:\n  ${line}\nNo longer reported:\n${gone}\nTo release it`), line);
    assert.deepEqual([state.outcome, state.report, state.unsent, state.recheck?.passed, r2.keys.get(LIVE)], ['unchanged', dayId(1), [], false, OLD_LIVE], line);
    // V3, the same code: the same error, not mailed again.
    const again = quiet(r2, 2, V3, {build});
    await check(again.io);
    assert.deepEqual([again.mails, json(r2, reportKey(dayId(2))).errorsSince], [[], {report: dayId(1), added: [], gone: []}], line);
  }
});

test('a re-check with other errors whose email fails: kept to send, and the next check sends it, once', async () => {
  const r2 = await failedRelease();
  const run = quiet(r2, 1, V2, {build: halfFixed, mailFails: new Error('Email Routing is down')});
  const state = await checked(run.io);
  assert.deepEqual([run.mails, state.report, state.unsent, state.mailError, state.recheck?.passed], [[], dayId(1), [dayId(1)], 'Email Routing is down', false]);
  // The same version the next day: not checked again; the email sent.
  const next = quiet(r2, 2, V2);
  const sent = await checked(next.io);
  assert.deepEqual([next.mails, sent.unsent, sent.mailError], [[json(r2, reportKey(dayId(1))).mail], [], null]);
  assert.equal(next.mails[0].subject, CHANGED_SUBJECT);
  const last = quiet(r2, 3, V2);
  await check(last.io);
  assert.deepEqual(last.mails, []);
});

test('after a re-check that was stopped, the errors last heard of are the snapshot\'s own; R2 failing to read the last re-check\'s fails the check before it tries the snapshot', async () => {
  const r2 = await failedRelease();
  void check(quiet(r2, 1, V2, {build: stoppedBuild}).io);
  await until(() => json(r2, STATE).recheck?.code === V2);
  const reported = quiet(r2, 2, V2);
  await check(reported.io);
  assert.deepEqual(reported.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, stopped before it finished`]);
  // V3 fails as V1 did: the errors of ID's own report, not mailed.
  const run = quiet(r2, 3, V3);
  await check(run.io);
  assert.deepEqual([run.mails, json(r2, reportKey(dayId(3))).errorsSince], [[], {report: ID, added: [], gone: []}]);
  // V4 half fixes it, mailed; then V5 can't read V4's report: the check fails, untried, mailed as such; the next tries it, against V4's.
  const fix = quiet(r2, 4, V4, {build: halfFixed});
  await check(fix.io);
  assert.deepEqual(fix.mails.map((m) => m.subject), [CHANGED_SUBJECT]);
  const {get} = r2;
  r2.get = async (key) => (key === reportKey(dayId(4)) ? Promise.reject(new Error('R2 is down')) : get(key));
  const V5 = 'eeee5555-0000-4000-8000-000000000005';
  const counter = counting();
  const failing = quiet(r2, 5, V5, {build: counter.build});
  const failed = await checked(failing.io);
  assert.deepEqual([counter.built, failed.outcome, failed.recheck, failing.mails.map((m) => m.subject)],
    [[], 'failed', {snapshot: ID, code: V4, at: day(4).toISOString(), passed: false}, ['Army data: the check of 2026-12-27 05:23 UTC failed']]);
  r2.get = get;
  const retried = quiet(r2, 6, V5, {build: halfFixed});
  await check(retried.io);
  assert.deepEqual([retried.mails, json(r2, reportKey(dayId(6))).errorsSince], [[], {report: dayId(4), added: [], gone: []}]);
});

test('a release whose report names no version (checked before versions were kept) is checked again once, by the first version that finds nothing new', async () => {
  const r2 = await failedRelease();
  const {code: _, ...before} = json(r2, reportKey(ID));
  r2.keys.set(reportKey(ID), JSON.stringify(before));
  const run = quiet(r2, 1, V1);
  await check(run.io);
  assert.deepEqual([json(r2, reportKey(dayId(1))).outcome, run.mails], ['recheck', []]);
  const again = counting();
  await check(quiet(r2, 2, V1, {build: again.build}).io);
  assert.deepEqual(again.built, []);
});

test('a snapshot never built here is not checked again: one with no report (published by hand), or whose check was stopped while it built; nor with no version known', async () => {
  for (const report of [null, {outcome: 'changed', snapshot: NEWER, version: null, check: null}]) {
    // NEWER, newer than the live OLD, and what the API serves.
    const r2 = await liveR2();
    await holding(r2.keys, NEWER, NEWER_AT, SERVED);
    if (report) r2.keys.set(reportKey(NEWER), JSON.stringify(report));
    const counter = counting();
    const run = io(r2, fakeApi(SERVED), {code: V2, build: counter.build});
    const state = await checked(run.io);
    assert.deepEqual([counter.built, run.mails, state.outcome, state.baseline, state.recheck], [[], [], 'unchanged', NEWER, undefined]);
  }
  // A release that failed, and no version known (none bound): nothing checked again.
  const r2 = await failedRelease();
  const counter = counting();
  await check(io(r2, fakeApi(dearer()), {at: day(1), build: counter.build}).io);
  assert.deepEqual(counter.built, []);
});

test('a release rolled back from, or one made live before, is never checked again by itself, whatever the version: nothing built, nothing moved', async () => {
  // Made live with "Make live" once its fix was deployed (V2), then rolled back to OLD (which pauses auto-live), and resumed.
  const r2 = await failedRelease();
  await makeRun(r2, ID, {code: V2});
  assert.equal(r2.keys.get(LIVE), liveText(ID));
  assert.equal(json(r2, reportKey(MAKE)).code, V2);
  await makeRun(r2, OLD, {code: V2, at: after(2 * 3600_000)});
  assert.equal(r2.keys.get(LIVE), liveText(OLD));
  assert.equal((await postTo(pages(r2, {at: after(3 * 3600_000)}).pages, '/resume')).status, 303);
  const log = json(r2, LIVE_LOG).log;
  assert.deepEqual(log.slice(-2).map((/** @type {{to: string, by: string}} */ e) => [e.to, e.by]), [[ID, 'owner'], [OLD, 'owner']]);
  const counter = counting();
  const run = quiet(r2, 1, V3, {build: counter.build});
  await check(run.io);
  assert.deepEqual([counter.built, run.mails, run.posted, r2.keys.get(LIVE), json(r2, LIVE_LOG).log], [[], [], [], liveText(OLD), log]);
  const LATER = '20261230T000000Z';
  for (const rolled of [
    // Published by hand, then rolled back by hand.
    [...SEEDED.log, {at: AT, from: OLD, to: ID, by: 'hand'}, {at: AT, from: ID, to: OLD, by: 'hand'}],
    // A newer snapshot made live, then rolled back: ID is older than one made live.
    [...SEEDED.log, {at: AT, from: OLD, to: LATER, by: 'auto'}, {at: AT, from: LATER, to: OLD, by: 'hand'}],
  ]) {
    const r = await failedRelease();
    r.keys.set(LIVE_LOG, JSON.stringify({pending: null, log: rolled}));
    const c = counting();
    const run2 = quiet(r, 1, V2, {build: c.build});
    await check(run2.io);
    assert.deepEqual([c.built, run2.mails, run2.posted, r.keys.get(LIVE), json(r, LIVE_LOG).log], [[], [], [], OLD_LIVE, rolled]);
  }
});

test('a release checked again, stopped while it builds (out of memory): a check meanwhile does nothing and "Make live" waits; the next reports it, mailed once, and no check of that version builds it again; a newer one does', async () => {
  const r2 = await failedRelease();
  void check(quiet(r2, 1, V2, {build: stoppedBuild}).io);
  for (let i = 0; i < 1000 && json(r2, STATE).recheck?.code !== V2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const running = json(r2, STATE);
  assert.deepEqual([running.outcome, running.snapshot, running.recheck], ['checking', dayId(1), {snapshot: ID, code: V2, at: day(1).toISOString(), passed: null}]);
  // Meanwhile, the lock holds: a check (the cron, "Check now") writes and sends nothing, and "Make live" is refused.
  const writes = r2.puts.length;
  const soon = new Date(day(1).getTime() + 60_000);
  const meanwhile = counting();
  const other = quiet(r2, 1, V3, {at: soon, build: meanwhile.build});
  assert.deepEqual(await check(other.io), running);
  assert.deepEqual([r2.puts.length, other.mails, meanwhile.built], [writes, [], []]);
  const reading = pages(r2, {at: soon}).pages;
  assert.equal((await postLive(reading, ID)).status, 409);
  assert.match(await statusText(reading), new RegExp(`<dd>Nothing new; checking snapshot ${ID} again with the updater&#39;s new code: it is still running\\.</dd>`));
  // The next day, the same version: the stopped re-check reported, never built again, then the API asked as usual.
  const api = fakeApi(dearer());
  const counter = counting();
  const next = io(r2, api, {at: day(2), code: V2, build: counter.build});
  const state = await checked(next.io);
  assert.deepEqual([counter.built, api.asked.length], [[], PATHS.length]);
  const report = json(r2, reportKey(dayId(1)));
  assert.deepEqual([report.outcome, report.checkedAt, report.snapshot, report.code, report.check, report.release], ['recheck', day(1).toISOString(), ID, V2, null, undefined]);
  assert.match(report.error, new RegExp(`^The check of 2026-12-23 05:23 UTC found nothing new, and began checking snapshot ${ID} again with the updater's new code ` +
    `\\(version ${V2}\\), then was stopped before it reported: .* The check of 2026-12-24 05:23 UTC wrote this report\\. It had not got as far as live\\.json, ` +
    `so ${ID} is not live, and this version does not check it again`));
  assert.deepEqual(next.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, stopped before it finished`]);
  assert.deepEqual(report.mail, next.mails[0]);
  assert.deepEqual([state.outcome, state.report, state.recheck, r2.keys.get(LIVE)], ['unchanged', dayId(1), running.recheck, OLD_LIVE]);
  assert.match(await statusText(pages(r2, {at: day(2)}).pages), /: it was stopped before it finished: the check after it reports how far it got, and only a newer version checks it again\./);
  // V2 again: nothing; V3: built and made live.
  const again = counting();
  const run3 = quiet(r2, 3, V2, {build: again.build});
  await check(run3.io);
  assert.deepEqual([again.built, run3.mails], [[], []]);
  const fixed = quiet(r2, 4, V3, {build: passingBuild});
  await check(fixed.io);
  assert.deepEqual([fixed.mails.map((m) => m.subject), r2.keys.get(LIVE)], [[`${RECHECK_SUBJECT}, checks pass, live in R2`], liveText(ID)]);
});

test('a release checked again, stopped in its flip: the next check finishes it if live.json names it (logged as auto-live\'s, never by hand; its build asked for), else not; either way it mails the re-check\'s report', async () => {
  for (const made of [true, false]) {
    // Stopped as the log says the flip landed (live.json names ID), or as live.json would.
    /** @type {Parameters<typeof fakeR2>[1]} */
    const stop = made ? (key, value) => (key === LIVE_LOG && JSON.parse(value).log.some((/** @type {{to: string}} */ e) => e.to === ID) ? 'stop' : undefined)
      : (key, value) => (key === LIVE && value === liveText(ID) ? 'stop' : undefined);
    const r2 = await failedRelease({stop});
    void check(quiet(r2, 1, V2, {build: passingBuild}).io);
    const reached = () => (made ? r2.keys.get(LIVE) === liveText(ID) : Boolean(json(r2, LIVE_LOG).pending));
    for (let i = 0; i < 1000 && !reached(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual([json(r2, LIVE_LOG).pending?.to, json(r2, LIVE_LOG).log, r2.keys.get(LIVE)], [ID, SEEDED.log, made ? liveText(ID) : OLD_LIVE], String(made));
    const counter = counting();
    const next = io(fakeR2(r2.keys), fakeApi(dearer()), {at: day(2), code: V2, build: counter.build});
    const state = await checked(next.io);
    assert.deepEqual(counter.built, [], String(made));
    assert.equal(r2.keys.get(LIVE), made ? liveText(ID) : OLD_LIVE);
    assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: made ? [...SEEDED.log, {at: day(1).toISOString(), from: OLD, to: ID, by: 'auto'}] : SEEDED.log}, String(made));
    assert.deepEqual(next.posted, made ? [{url: HOOK, method: 'POST'}] : []);
    const report = json(r2, reportKey(dayId(1)));
    assert.deepEqual(report.release, made ? {made: true, from: OLD, deploy: {snapshot: ID, build: BUILD, at: day(2).toISOString(), status: 'started', code: 200}} : undefined);
    assert.match(report.error, made ? /\. It had got as far as live\.json, after its checks passed: that check logged the flip as auto-live's, and asked for its build unless one was\.$/
      : /\. It had not got as far as live\.json, so /);
    assert.deepEqual(next.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, stopped before it finished${made ? ', live in R2' : ''}`]);
    if (made) assert.match(next.mails[0].text, new RegExp(`\\nLive in R2: live\\.json names ${ID} \\(it named ${OLD}\\)\\.\\n2026-12-24 05:23 UTC: Production build ${BUILD} started`));
    assert.deepEqual([state.outcome, state.recheck], ['unchanged', {snapshot: ID, code: V2, at: day(1).toISOString(), passed: null}]);
  }
});

test(`a check that finds nothing new ${RECHECK_BY_MS / 60_000} minutes or more after it began (a slow API) leaves the release untried, for the next`, async () => {
  const r2 = await failedRelease();
  const counter = counting();
  const slow = quiet(r2, 1, V2, {build: counter.build});
  // The clock as the check reads it: when it began, then RECHECK_BY_MS on.
  let reads = 0;
  const state = await checked({...slow.io, now: () => (reads++ === 0 ? day(1) : new Date(day(1).getTime() + RECHECK_BY_MS))});
  assert.deepEqual([counter.built, slow.mails, state.outcome, state.recheck], [[], [], 'unchanged', undefined]);
  const next = quiet(r2, 2, V2, {build: passingBuild});
  await check(next.io);
  assert.deepEqual(next.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, checks pass, live in R2`]);
});

test('"Make live" keeps the state\'s re-check: after a make, a check with the version that tried the release builds nothing', async () => {
  const r2 = await failedRelease();
  // Still failing with V2.
  await check(quiet(r2, 1, V2).io);
  const {recheck} = json(r2, STATE);
  assert.equal(recheck.code, V2);
  // "Make live" of ID with V2: its checks fail again, so it is held, and the lock let go.
  const madeAt = new Date(day(1).getTime() + 3600_000);
  const made = await makeRun(r2, ID, {code: V2, build: undefined, at: madeAt});
  assert.equal(json(r2, reportKey(snapshotId(madeAt.toISOString()))).check.passed, false);
  assert.deepEqual([made.state?.recheck, json(r2, STATE).recheck], [recheck, recheck]);
  const counter = counting();
  const run = quiet(r2, 2, V2, {build: counter.build});
  await check(run.io);
  assert.deepEqual([counter.built, run.mails], [[], []]);
});

test('a release checked again, stopped while it builds, then made live with "Make live": the next check\'s report says live.json names it, never that it is not live', async () => {
  const r2 = await failedRelease();
  void check(quiet(r2, 1, V2, {build: stoppedBuild}).io);
  await until(() => json(r2, STATE).recheck?.code === V2);
  // Past the check's 15 minutes, "Make live" takes the lock and makes ID live.
  await makeRun(r2, ID, {code: V2, at: new Date(day(1).getTime() + RUN_MS + 60_000)});
  assert.deepEqual([r2.keys.get(LIVE), json(r2, LIVE_LOG).log.at(-1).by], [liveText(ID), 'owner']);
  const counter = counting();
  const next = quiet(r2, 2, V2, {build: counter.build});
  await check(next.io);
  const report = json(r2, reportKey(dayId(1)));
  assert.deepEqual([counter.built, report.release, report.live], [[], undefined, null]);
  assert.match(report.error, new RegExp(`The check of 2026-12-24 05:23 UTC wrote this report\\. It had not got as far as live\\.json, but live\\.json names ${ID} now ` +
    'all the same: made live with "Make live", as the log says \\(2026-12-23 05:39 UTC\\)\\.$'));
  assert.deepEqual(next.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, stopped before it finished`]);
});

test('the status page links a stopped re-check\'s report once the next check has written it, never before; its first screen offers "Make live", as nothing failed again', async () => {
  const r2 = await failedRelease();
  void check(quiet(r2, 1, V2, {build: stoppedBuild}).io);
  await until(() => json(r2, STATE).recheck?.code === V2);
  const stopped = await statusText(pages(r2, {at: new Date(day(1).getTime() + RUN_MS + 60_000)}).pages);
  assert.match(stopped, /: it was stopped before it finished: the check after it reports how far it got, and only a newer version checks it again\.<\/p>/);
  assert.doesNotMatch(stopped, new RegExp(`/reports/${dayId(1)}\\.json`));
  const unfinished = `is held: its checks did not finish</h3><p>Snapshot ${ID} is not live: its checks did not finish`;
  const makeLive = `<div class="go"><details class="arm">[^\\n]*\\n[^\\n]*\\n<form method="post" action="/live"><input type="hidden" name="snapshot" value="${ID}">`;
  assert.match(issuesOf(stopped), new RegExp(`${unfinished}, and no report on them is written yet\\.</p>\\n${makeLive}[^\\n]*</div></li>`));
  assert.doesNotMatch(issuesOf(stopped), /Open report/);
  await check(quiet(r2, 2, V2).io);
  const reported = await statusText(pages(r2, {at: day(2)}).pages);
  assert.match(reported, new RegExp(`only a newer version checks it again\\. Report: <a href="/reports/${dayId(1)}\\.json">`));
  assert.match(issuesOf(reported), new RegExp(`${unfinished}\\. Its report says where it stopped\\.</p>\\n${makeLive}[^\\n]*` +
    `<a class="btn" href="/reports/${dayId(1)}\\.json">Open report</a></div></li>`));
});

test('a version that tried a release, then a check stopped while it asks the API: that check\'s state keeps the re-check, so the one after builds nothing', async () => {
  const r2 = await failedRelease();
  // Still failing with V2.
  await check(quiet(r2, 1, V2).io);
  const {recheck} = json(r2, STATE);
  assert.deepEqual(recheck, {snapshot: ID, code: V2, at: day(1).toISOString(), passed: false});
  await stoppedAsking(r2, {at: day(2), code: V2});
  assert.deepEqual([json(r2, STATE).outcome, json(r2, STATE).recheck], ['checking', recheck]);
  const counter = counting();
  const run = quiet(r2, 3, V2, {build: counter.build});
  const state = await checked(run.io);
  assert.deepEqual([counter.built, state.recheck], [[], recheck]);
  assert.ok(run.mails.every((m) => !m.subject.startsWith(RECHECK_SUBJECT)));
});

test('"Make live" stopped after it took the check\'s lock: the lock keeps the state\'s re-check, so the next check with that version builds nothing again', async () => {
  const r2 = await failedRelease();
  await check(quiet(r2, 1, V2).io);
  const {recheck} = json(r2, STATE);
  const madeAt = new Date(day(1).getTime() + 3600_000);
  void make(io(r2, fakeApi(dearer()), {build: stoppedBuild, at: madeAt, code: V2}).io, press(ID, madeAt), async () => assert.fail('sent again'));
  await until(() => json(r2, STATE).making !== undefined);
  assert.deepEqual(json(r2, STATE).recheck, recheck);
  const counter = counting();
  const next = quiet(r2, 2, V2, {build: counter.build});
  const state = await checked(next.io);
  assert.deepEqual([counter.built, state.recheck], [[], recheck]);
});

test('a release checked again that passes and is held, stopped before its last state: the next check reads that it passed from its report, so no newer version checks it again or mails it', async () => {
  const r2 = await failedRelease({paused: true});
  const {r2: stopping, seen} = stoppingAt(r2.keys, {when: stateSays('unchanged')});
  const run = quiet(stopping, 1, V2, {build: passingBuild});
  void check(run.io);
  await until(() => seen.stopped);
  assert.deepEqual([json(r2, reportKey(dayId(1))).check.passed, json(r2, STATE).recheck.passed, run.mails.length], [true, null, 1]);
  const state = await checked(quiet(r2, 2, V2).io);
  assert.deepEqual(state.recheck, {snapshot: ID, code: V2, at: day(1).toISOString(), passed: true});
  const counter = counting();
  const later = quiet(r2, 3, V3, {build: counter.build});
  await check(later.io);
  assert.deepEqual([counter.built, later.mails], [[], []]);
});

test('a held flip whose report was written, then R2 failing as settle clears it, then its snapshot published by hand: the next check logs that publish by hand and asks for no build; a re-check\'s too', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const rechecked of [false, true]) {
    let settling = false;
    /** @type {Parameters<typeof fakeR2>[1]} */
    const stop = (key, value) => {
      const {pending} = key === LIVE_LOG ? JSON.parse(value) : {pending: undefined};
      // By hand, as the flip says it is pending: the release is held.
      if (settling && pending) r2.keys.set(LIVE, liveText(NEWER));
      return settling && pending === null ? 'fail' : undefined;
    };
    const r2 = rechecked ? await failedRelease({stop}) : await liveR2(stop);
    await holding(r2.keys, NEWER, NEWER_AT, SERVED);
    switchedOn(r2);
    settling = true;
    const found = rechecked ? reportKey(dayId(1)) : reportKey(ID);
    await check(rechecked ? quiet(r2, 1, V2, {build: passingBuild}).io : io(r2, fakeApi(dearer()), {build: passingBuild}).io);
    settling = false;
    assert.deepEqual([json(r2, found).release.held, json(r2, LIVE_LOG).pending?.to], ['moved', ID], String(rechecked));
    // yarn fetch-army --offline ID --publish
    r2.keys.set(LIVE, liveText(ID));
    const at = rechecked ? day(2) : NEXT_DAY;
    const run = io(r2, fakeApi(dearer()), {at, code: V2});
    await check(run.io);
    assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: at.toISOString(), from: OLD, to: ID, by: 'hand'}]}, String(rechecked));
    assert.deepEqual(run.posted, [], String(rechecked));
  }
});

test('a release checked again, stopped once live.json names it but before the log says so, then "Make live" past the check\'s 15 minutes: the make logs the flip as auto-live\'s and asks for its build; the next check reports it live', async () => {
  /** @type {Parameters<typeof fakeR2>[1]} */
  const stop = (key, value) => (key === LIVE_LOG && JSON.parse(value).log.some((/** @type {{to: string}} */ e) => e.to === ID) ? 'stop' : undefined);
  const r2 = await failedRelease({stop});
  void check(quiet(r2, 1, V2, {build: passingBuild}).io);
  await until(() => r2.keys.get(LIVE) === liveText(ID));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([json(r2, LIVE_LOG).pending?.to, json(r2, LIVE_LOG).log], [ID, SEEDED.log]);
  const madeAt = new Date(day(1).getTime() + RUN_MS + 60_000);
  const made = await makeRun(fakeR2(r2.keys), ID, {code: V2, at: madeAt});
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: day(1).toISOString(), from: OLD, to: ID, by: 'auto'}]});
  assert.deepEqual(made.posted, [{url: HOOK, method: 'POST'}]);
  const counter = counting();
  const next = io(fakeR2(r2.keys), fakeApi(dearer()), {at: day(2), code: V2, build: counter.build});
  await check(next.io);
  assert.deepEqual([counter.built, next.posted], [[], []]);
  assert.deepEqual(json(r2, reportKey(dayId(1))).release, {made: true, from: OLD, deploy: {snapshot: ID, build: MAKE_BUILD, at: madeAt.toISOString(), status: 'started', code: 200}});
  assert.deepEqual(next.mails.map((m) => m.subject), [`${RECHECK_SUBJECT}, stopped before it finished, live in R2`]);
});

test('a re-check that still failed, kept by the state, then a new release that passes, stopped once live.json names it but before the log says so: the next check finishes that release, logged as auto-live\'s, its build asked for, mailed live', async () => {
  const NEW = dayId(2);
  /** @type {Parameters<typeof fakeR2>[1]} */
  const stop = (key, value) => (key === LIVE_LOG && JSON.parse(value).log.some((/** @type {{to: string}} */ e) => e.to === NEW) ? 'stop' : undefined);
  const r2 = await failedRelease({stop});
  // Still failing with V2: its report written, the state's record kept.
  await check(quiet(r2, 1, V2).io);
  assert.deepEqual([json(r2, STATE).recheck, json(r2, reportKey(dayId(1))).outcome], [{snapshot: ID, code: V2, at: day(1).toISOString(), passed: false}, 'recheck']);
  // Day 2: Corvus Belli's next release, which passes.
  void check(io(r2, fakeApi(dearer(4)), {at: day(2), code: V2, build: passingBuild}).io);
  await until(() => r2.keys.get(LIVE) === liveText(NEW));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([json(r2, LIVE_LOG).pending?.to, json(r2, LIVE_LOG).log], [NEW, SEEDED.log]);
  const counter = counting();
  const next = io(fakeR2(r2.keys), fakeApi(dearer(4)), {at: day(3), code: V2, build: counter.build});
  await check(next.io);
  assert.deepEqual(counter.built, [NEW]);
  assert.deepEqual(json(r2, LIVE_LOG), {pending: null, log: [...SEEDED.log, {at: day(2).toISOString(), from: OLD, to: NEW, by: 'auto'}]});
  assert.deepEqual(next.posted, [{url: HOOK, method: 'POST'}]);
  assert.deepEqual([json(r2, reportKey(NEW)).release.made, r2.keys.get(LIVE)], [true, liveText(NEW)]);
  assert.deepEqual(next.mails.map((m) => m.subject).filter((s) => s.startsWith('Army data: new release')).map((s) => s.endsWith(', checks pass, live in R2')), [true]);
});
