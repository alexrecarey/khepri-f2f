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
  const store = r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'}, fetchFn);
  assert.equal(await store.get('live.json'), '{"snapshot": "20261217T155616Z"}');
  assert.equal(asked[0][0], 'https://acc.r2.cloudflarestorage.com/khepri-army/live.json');
  assert.equal(asked[0][1]['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
  assert.match(asked[0][1].authorization, /^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  await assert.rejects(store.get('raw/x/manifest.json'), /^Error: raw\/x\/manifest\.json is not in R2 khepri-army$/);
  await assert.rejects(store.get('raw/y/manifest.json'), /R2 khepri-army answered 403 Forbidden for raw\/y\/manifest\.json: <Error><Code>AccessDenied/);
});
