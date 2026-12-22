// Run with: yarn test:js
// The R2 reader (r2.mjs): its signature against AWS's published examples,
// and what it asks R2 for, with fetch stood in for.
import test from 'node:test';
import assert from 'node:assert/strict';
import {r2Credentials, r2Store, signV4} from './r2.mjs';

const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const signature = (/** @type {Record<string, string>} */ headers) => /Signature=(\w+)$/.exec(headers.authorization)?.[1];

// The Signature Version 4 test suite's get-vanilla.
test('signV4 signs AWS\'s get-vanilla example as AWS does', () => {
  const headers = signV4({method: 'GET', url: 'https://example.amazonaws.com/', headers: {}, payloadHash: EMPTY, now: new Date('2015-08-30T12:36:00Z')},
    {accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service'});
  assert.equal(headers.authorization, 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, ' +
    'SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  assert.equal(headers['x-amz-date'], '20150830T123600Z');
  assert.equal(headers.host, undefined, 'fetch sends the host');
});

// S3's "GET Object" example (Signature Version 4, header-based auth).
test('signV4 signs S3\'s GET Object example as S3 does', () => {
  const headers = signV4({method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    headers: {Range: 'bytes=0-9', 'x-amz-content-sha256': EMPTY}, payloadHash: EMPTY, now: new Date('2013-05-24T00:00:00Z')},
  {accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 's3'});
  assert.equal(signature(headers), 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  assert.match(headers.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,/);
});

test('the R2 key comes from the environment, whole or not at all', () => {
  const env = {CLOUDFLARE_ACCOUNT_ID: 'acc', ARMY_R2_ACCESS_KEY_ID: 'id', ARMY_R2_SECRET_ACCESS_KEY: 'secret'};
  assert.deepEqual(r2Credentials(env), {accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'});
  assert.equal(r2Credentials({...env, ARMY_R2_SECRET_ACCESS_KEY: ''}), null);
  assert.equal(r2Credentials({}), null);
});

test('r2Store GETs the key from the account\'s S3 endpoint, signed, and says what is missing', async () => {
  /** @type {[string, Record<string, string>][]} */
  const asked = [];
  /** @type {Record<string, Response>} */
  const answers = {
    'live.json': new Response('{"snapshot": "20261217T155616Z"}'),
    'raw/x/manifest.json': new Response('<Error><Code>NoSuchKey</Code></Error>', {status: 404}),
    'raw/y/manifest.json': new Response('<Error><Code>AccessDenied</Code></Error>', {status: 403, statusText: 'Forbidden'}),
  };
  const fetchFn = /** @type {typeof fetch} */ (async (url, init) => {
    asked.push([String(url), /** @type {Record<string, string>} */ (init?.headers)]);
    return answers[String(url).replace(/^.*\/khepri-army\//, '')];
  });
  const store = r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'}, {fetch: fetchFn, wait: async () => {}});
  assert.equal(await store.get('live.json'), '{"snapshot": "20261217T155616Z"}');
  assert.equal(asked[0][0], 'https://acc.r2.cloudflarestorage.com/khepri-army/live.json');
  assert.equal(asked[0][1]['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
  assert.match(asked[0][1].authorization, /^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  await assert.rejects(store.get('raw/x/manifest.json'), /^Error: raw\/x\/manifest\.json is not in R2 khepri-army$/);
  await assert.rejects(store.get('raw/y/manifest.json'), /R2 khepri-army answered 403 Forbidden for raw\/y\/manifest\.json: AccessDenied$/);
  assert.ok(asked.every(([, headers]) => headers.authorization), 'every request signed');
  assert.equal(asked.length, 3, 'a 404 or a 403 is not tried again');
});

test('signV4 refuses what it can\'t sign right: a query string, a path that needs encoding', () => {
  const key = {accessKeyId: 'id', secretAccessKey: 'secret', region: 'auto', service: 's3'};
  const sign = (/** @type {string} */ url) => signV4({method: 'GET', url, headers: {}, payloadHash: EMPTY, now: new Date()}, key);
  assert.throws(() => sign('https://acc.r2.cloudflarestorage.com/khepri-army/live.json?versionId=1'), /signV4 doesn't sign a query string/);
  assert.throws(() => sign('https://acc.r2.cloudflarestorage.com/khepri-army/a b.json'), /signV4 signs only paths of \[A-Za-z0-9\/\._~-\]: \/khepri-army\/a%20b\.json/);
  assert.throws(() => sign('https://acc.r2.cloudflarestorage.com/khepri-army/ñ.json'), /signs only paths/);
  assert.ok(sign('https://acc.r2.cloudflarestorage.com/khepri-army/raw/20261217T155616Z/units/en/1103.json').authorization);
});

// A network error, a 429 or a 5xx is tried again, after a longer wait each
// time; the fourth failure stops the build, naming the key, never the secret.
test('r2Store tries a GET again on a network error, a 429 or a 5xx, up to 3 times, each with a timeout', async () => {
  const run = async (/** @type {(() => Response)[]} */ answers) => {
    /** @type {number[]} */
    const waits = [];
    /** @type {(AbortSignal | null | undefined)[]} */
    const signals = [];
    const fetchFn = /** @type {typeof fetch} */ (async (_url, init) => {
      signals.push(init?.signal);
      const answer = answers.shift();
      if (!answer) throw new Error('asked once too often');
      return answer();
    });
    const store = r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'super-secret'}, {fetch: fetchFn, wait: async (ms) => { waits.push(ms); }});
    return {get: store.get('live.json'), waits, signals};
  };
  const down = () => { throw new TypeError('fetch failed', {cause: new Error('getaddrinfo ENOTFOUND acc.r2.cloudflarestorage.com')}); };
  const busy = () => new Response('<Error><Code>SlowDown</Code></Error>', {status: 429});
  const broken = () => new Response('<Error><Code>InternalError</Code><Message>We encountered an internal error.</Message></Error>', {status: 500, statusText: 'Internal Server Error'});
  const ok = () => new Response('{"snapshot": "20261217T155616Z"}');

  const recovers = await run([down, busy, broken, ok]);
  assert.equal(await recovers.get, '{"snapshot": "20261217T155616Z"}');
  assert.deepEqual(recovers.waits, [500, 1000, 2000]);
  assert.ok(recovers.signals.every((signal) => signal instanceof AbortSignal), 'every try has a timeout');

  const offline = await run([down, down, down, down]);
  const error = await offline.get.then(() => null, (e) => e);
  assert.equal(error.name, 'R2Unreachable');
  assert.match(error.message, /^R2 khepri-army unreachable for live\.json after 4 tries \(is CLOUDFLARE_ACCOUNT_ID the account\?\): getaddrinfo ENOTFOUND/);
  assert.doesNotMatch(error.message, /super-secret|Signature/);

  const failing = await run([broken, broken, broken, broken]);
  await assert.rejects(failing.get, /^Error: R2 khepri-army answered 500 Internal Server Error for live\.json: InternalError: We encountered an internal error\.$/);
  assert.deepEqual(failing.waits, [500, 1000, 2000]);

  // A long message is cut, not dropped.
  const wordy = () => new Response(`<Error><Code>AccessDenied</Code><Message>${'x'.repeat(300)}</Message></Error>`, {status: 403, statusText: 'Forbidden'});
  await assert.rejects((await run([wordy])).get, new RegExp(`^Error: R2 khepri-army answered 403 Forbidden for live\\.json: AccessDenied: x{200}…$`));
});
