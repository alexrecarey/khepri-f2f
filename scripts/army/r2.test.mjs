// Run with: yarn test:js
// The R2 reader (r2.mjs): its signature against AWS's published examples,
// and what it asks R2 for, with fetch stood in for.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isR2Failure, queryString, r2Credentials, r2Store, signV4} from './r2.mjs';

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

// S3's "GET Bucket (List Objects)" example (Signature Version 4,
// header-based auth): a list, as r2Store's folders asks for one.
test('signV4 signs S3\'s List Objects example, a query string, as S3 does', () => {
  const headers = signV4({method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J',
    headers: {'x-amz-content-sha256': EMPTY}, payloadHash: EMPTY, now: new Date('2013-05-24T00:00:00Z')},
  {accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 's3'});
  assert.equal(signature(headers), '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  assert.match(headers.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date,/);
});

// The Signature Version 4 test suite's query cases: names sorted, the
// unreserved characters kept, every other byte encoded (UTF-8 too), and a
// name with no value.
test('signV4 signs the test suite\'s query strings as AWS does: sorted, and encoded as RFC 3986 says', () => {
  const UNRESERVED = '-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  /** @type {[string, string, string, string][]} name, method, query, signature */
  const cases = [
    ['get-vanilla-query-order-key-case', 'GET', '?Param2=value2&Param1=value1', 'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500'],
    ['get-vanilla-empty-query-key', 'GET', '?Param1=value1', 'a67d582fa61cc504c4bae71f336f98b97f1ea3c7a6bfe1b6e45aec72011b9aeb'],
    ['get-vanilla-query-unreserved', 'GET', `?${UNRESERVED}=${UNRESERVED}`, '9c3e54bfcdf0b19771a7f523ee5669cdf59bc7cc0884027167c21bb143a40197'],
    ['get-vanilla-utf8-query', 'GET', '?%E1%88%B4=bar', '2cdec8eed098649ff3a119c94853b13c643bcf08f8b0a1d91e12c9027818dd04'],
    // @#$%^ with no value, and + = /,?><`";:\|][{}, as a URL carries them.
    ['post-vanilla-query-nonunreserved', 'POST', '?%40%23%24%25%5E&%2B=%2F%2C%3F%3E%3C%60%22%3B%3A%5C%7C%5D%5B%7B%7D', '66c82657c86e26fb25238d0e69f011edc4c6df5ae71119d7cb98ed9b87393c1e'],
  ];
  for (const [name, method, query, want] of cases) {
    const headers = signV4({method, url: `https://example.amazonaws.com/${query}`, headers: {}, payloadHash: EMPTY, now: new Date('2015-08-30T12:36:00Z')},
      {accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service'});
    assert.equal(signature(headers), want, name);
  }
});

// signV4 decodes each name and value and encodes it again, so a query
// signs the same however the URL spells it, as S3 reads it.
test('signV4 signs a query the same however it is spelled: in any order, encoded or not, %2f or %2F, with or without an =', () => {
  const key = {accessKeyId: 'id', secretAccessKey: 'secret', region: 'auto', service: 's3'};
  const now = new Date('2026-12-25T10:00:00Z');
  const sign = (/** @type {string} */ query) => signature(signV4({method: 'GET', url: `https://acc.r2.cloudflarestorage.com/khepri-army${query}`, headers: {}, payloadHash: EMPTY, now}, key));
  /** @type {string[][]} */
  const same = [
    ['?list-type=2&prefix=raw%2F&delimiter=%2F', '?prefix=raw/&delimiter=/&list-type=2', '?list-type=2&prefix=raw%2f&delimiter=%2f'],
    // An unreserved character is signed as itself, encoded or not.
    ['?q=~a-b_c.d', '?q=%7Ea%2Db%5Fc%2Ed'],
    ['?q=a%20b', '?q=a b'],
    // A name with no value is a name with an empty one, and the name ends at
    // the first =.
    ['?acl', '?acl='],
    ['?continuation-token=a%3Db%3D', '?continuation-token=a=b='],
  ];
  for (const spellings of same) {
    assert.deepEqual(spellings.map(sign), spellings.map(() => sign(spellings[0])), spellings.join(' '));
  }
  assert.notEqual(sign('?prefix=raw%2F'), sign('?prefix=raw'));
  assert.notEqual(sign('?a=1&b=2'), sign('?a=2&b=1'));
});

test('queryString encodes as signV4 signs: a space as %20, a + as %2B, a / as %2F', () => {
  assert.equal(queryString({'list-type': '2', prefix: 'raw/', 'continuation-token': 'a+b/c= d'}), 'list-type=2&prefix=raw%2F&continuation-token=a%2Bb%2Fc%3D%20d');
  assert.equal(queryString({q: "!'()*~"}), 'q=%21%27%28%29%2A~');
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
  /** @type {Record<string, () => Response>} */
  const answers = {
    'live.json': () => new Response('{"snapshot": "20261217T155616Z"}'),
    'raw/x/manifest.json': () => new Response('<Error><Code>NoSuchKey</Code></Error>', {status: 404}),
    'raw/y/manifest.json': () => new Response('<Error><Code>AccessDenied</Code></Error>', {status: 403, statusText: 'Forbidden'}),
  };
  const fetchFn = /** @type {typeof fetch} */ (async (url, init) => {
    asked.push([String(url), /** @type {Record<string, string>} */ (init?.headers)]);
    return answers[String(url).replace(/^.*\/khepri-army\//, '')]();
  });
  const store = r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'}, {fetch: fetchFn, wait: async () => {}});
  assert.equal(await store.get('live.json'), '{"snapshot": "20261217T155616Z"}');
  assert.equal(asked[0][0], 'https://acc.r2.cloudflarestorage.com/khepri-army/live.json');
  assert.equal(asked[0][1]['x-amz-content-sha256'], 'UNSIGNED-PAYLOAD');
  assert.match(asked[0][1].authorization, /^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  await assert.rejects(store.get('raw/x/manifest.json'), /^Error: raw\/x\/manifest\.json is not in R2 khepri-army$/);
  await assert.rejects(store.get('raw/y/manifest.json'), /^R2Failed: R2 khepri-army answered 403 Forbidden for raw\/y\/manifest\.json: AccessDenied$/);
  // A key that isn't there is the snapshot's fault; a refused one, R2's.
  assert.equal(isR2Failure(await store.get('raw/x/manifest.json').catch((e) => e)), false);
  assert.equal(isR2Failure(await store.get('raw/y/manifest.json').catch((e) => e)), true);
  // find: the same GET, with null for a key that isn't there.
  assert.equal(await store.find('live.json'), '{"snapshot": "20261217T155616Z"}');
  assert.equal(await store.find('raw/x/manifest.json'), null);
  await assert.rejects(store.find('raw/y/manifest.json'), /answered 403 Forbidden for raw\/y\/manifest\.json/);
  assert.ok(asked.every(([, headers]) => headers.authorization), 'every request signed');
  assert.equal(asked.length, 8, 'a 404 or a 403 is not tried again');
});

// ListObjectsV2's answer, as R2 gives it: the folders under the prefix as
// CommonPrefixes (the list's own Prefix is not one), and a token for the
// next page while it is truncated.
/** @param {string[]} folders @param {string} [next] */
const listPage = (folders, next) => '<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
  `<Name>khepri-army</Name><Prefix>raw/</Prefix><Delimiter>/</Delimiter><KeyCount>${folders.length}</KeyCount><MaxKeys>1000</MaxKeys>` +
  `<IsTruncated>${next !== undefined}</IsTruncated>${next === undefined ? '' : `<NextContinuationToken>${next}</NextContinuationToken>`}` +
  `${folders.map((f) => `<CommonPrefixes><Prefix>raw/${f}/</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`;

test('r2Store lists the folders under a prefix page by page, each page asked with the last one\'s token, signed', async () => {
  /** @type {URL[]} */
  const asked = [];
  // The token holds what a query must encode, and XML escapes its &.
  const pages = [listPage(['20261217T155616Z', '20261220T090000Z'], '1/a+b=&amp;c'), listPage(['20261222T052300Z'], 'z'), listPage([])];
  /** @type {Record<string, string>[]} */
  const headers = [];
  const fetchFn = /** @type {typeof fetch} */ (async (url, init) => {
    asked.push(new URL(String(url)));
    headers.push(/** @type {Record<string, string>} */ (init?.headers));
    return new Response(pages.shift());
  });
  const store = r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'}, {fetch: fetchFn, wait: async () => {}});
  assert.deepEqual(await store.folders('raw/'), ['20261217T155616Z', '20261220T090000Z', '20261222T052300Z']);
  // The last page said IsTruncated false: three asks, not four.
  assert.equal(asked.length, 3);
  assert.equal(asked[0].href, 'https://acc.r2.cloudflarestorage.com/khepri-army?list-type=2&prefix=raw%2F&delimiter=%2F');
  assert.equal(asked[1].search, '?list-type=2&prefix=raw%2F&delimiter=%2F&continuation-token=1%2Fa%2Bb%3D%26c');
  assert.equal(asked[1].searchParams.get('continuation-token'), '1/a+b=&c');
  assert.equal(asked[2].searchParams.get('continuation-token'), 'z');
  assert.ok(headers.every((h) => /^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, /.test(h.authorization)), 'every page signed');
});

test('r2Store asks a page of the folder list again on a 5xx, with the same token', async () => {
  /** @type {URL[]} */
  const asked = [];
  /** @type {number[]} */
  const waits = [];
  const unavailable = () => new Response('<Error><Code>ServiceUnavailable</Code></Error>', {status: 503, statusText: 'Service Unavailable'});
  const pages = [() => new Response(listPage(['20261217T155616Z'], 'next')), unavailable, () => new Response(listPage(['20261220T090000Z']))];
  const fetchFn = /** @type {typeof fetch} */ (async (url) => {
    asked.push(new URL(String(url)));
    return /** @type {() => Response} */ (pages.shift())();
  });
  const store = r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'}, {fetch: fetchFn, wait: async (ms) => { waits.push(ms); }});
  assert.deepEqual(await store.folders('raw/'), ['20261217T155616Z', '20261220T090000Z']);
  assert.deepEqual(asked.map((url) => url.searchParams.get('continuation-token')), [null, 'next', 'next']);
  assert.deepEqual(waits, [500]);
});

test('r2Store\'s folder list says what failed: a refused key, a missing bucket, a page cut short without a token, a page that isn\'t a list', async () => {
  const run = (/** @type {() => Response} */ answer) => r2Store({accountId: 'acc', accessKeyId: 'id', secretAccessKey: 'secret'},
    {fetch: /** @type {typeof fetch} */ (async () => answer()), wait: async () => {}}).folders('raw/');
  await assert.rejects(run(() => new Response('<Error><Code>AccessDenied</Code></Error>', {status: 403, statusText: 'Forbidden'})),
    /^R2Failed: R2 khepri-army answered 403 Forbidden for the folders under raw\/: AccessDenied$/);
  await assert.rejects(run(() => new Response('<Error><Code>NoSuchBucket</Code></Error>', {status: 404})), /answered 404 for the folders under raw\/: no such bucket/);
  await assert.rejects(run(() => new Response(listPage(['20261217T155616Z']).replace('<IsTruncated>false', '<IsTruncated>true'))), /cut the folders under raw\/ short with no token/);
  // A 200 that is something else (a proxy's page, an error R2 sent as a 200)
  // would read as no folder at all.
  for (const page of ['<!doctype html><title>Sign in</title>', '<?xml version="1.0"?><Error><Code>InternalError</Code></Error>', '']) {
    await assert.rejects(run(() => new Response(page)), /^R2Failed: R2 khepri-army answered the folders under raw\/ with something that isn't a list \(no ListBucketResult\)$/, page);
  }
  assert.deepEqual(await run(() => new Response(listPage([]))), []);
});

test('signV4 refuses what it can\'t sign right: a + in the query, a path that needs encoding', () => {
  const key = {accessKeyId: 'id', secretAccessKey: 'secret', region: 'auto', service: 's3'};
  const sign = (/** @type {string} */ url) => signV4({method: 'GET', url, headers: {}, payloadHash: EMPTY, now: new Date()}, key);
  assert.throws(() => sign('https://acc.r2.cloudflarestorage.com/khepri-army?continuation-token=a+b'), /signV4 doesn't sign a \+ in a query string \(write it %20 or %2B\)/);
  assert.ok(sign('https://acc.r2.cloudflarestorage.com/khepri-army?continuation-token=a%2Bb').authorization);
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
  assert.ok(isR2Failure(error));
  assert.match(error.message, /^R2 khepri-army unreachable for live\.json after 4 tries \(is CLOUDFLARE_ACCOUNT_ID the account\?\): getaddrinfo ENOTFOUND/);
  assert.doesNotMatch(error.message, /super-secret|Signature/);

  const failing = await run([broken, broken, broken, broken]);
  await assert.rejects(failing.get, /^R2Failed: R2 khepri-army answered 500 Internal Server Error for live\.json: InternalError: We encountered an internal error\.$/);
  assert.deepEqual(failing.waits, [500, 1000, 2000]);

  // A long message is cut, not dropped.
  const wordy = () => new Response(`<Error><Code>AccessDenied</Code><Message>${'x'.repeat(300)}</Message></Error>`, {status: 403, statusText: 'Forbidden'});
  await assert.rejects((await run([wordy])).get, new RegExp(`^R2Failed: R2 khepri-army answered 403 Forbidden for live\\.json: AccessDenied: x{200}…$`));
});
