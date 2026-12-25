// Reading the Army snapshots' R2 bucket from a build, which has no Worker
// binding: R2's S3 API (https://<account>.r2.cloudflarestorage.com), signed
// with an R2 API token's access key (AWS Signature Version 4, below). The
// same code runs in GitHub Actions, in Workers Builds and on a laptop: all
// it needs is the environment.
//
//   CLOUDFLARE_ACCOUNT_ID       the account (a Workers Builds variable)
//   ARMY_R2_ACCESS_KEY_ID       an R2 token's access key: Object Read only,
//   ARMY_R2_SECRET_ACCESS_KEY   on khepri-army only
//
// Writing to the bucket is not done here: scripts/fetch-army.mjs --publish
// uploads with wrangler, as whoever is logged in. Nothing here logs the key
// or a signed header: an error names the key read, R2's status and its
// error code only.
import {createHash, createHmac} from 'node:crypto';

export const ARMY_BUCKET = 'khepri-army';
// R2 takes any region name; 'auto' is the one its docs use.
const REGION = 'auto';
// Each GET (a key, or a page of the folder list) gives up after TIMEOUT_MS,
// and is tried again RETRIES times on a network error, a 429 or a 5xx,
// after 0.5, 1 then 2 s: a build reads ~95 keys a snapshot, and one hiccup
// shouldn't fail a deploy.
const TIMEOUT_MS = 30_000;
const RETRIES = 3;
const BACKOFF_MS = 500;

/**
 * The R2 key in `env`, or null when there is none.
 * @param {Record<string, string | undefined>} env
 * @returns {{accountId: string, accessKeyId: string, secretAccessKey: string} | null}
 */
export function r2Credentials(env) {
  const {CLOUDFLARE_ACCOUNT_ID: accountId, ARMY_R2_ACCESS_KEY_ID: accessKeyId, ARMY_R2_SECRET_ACCESS_KEY: secretAccessKey} = env;
  return accountId && accessKeyId && secretAccessKey ? {accountId, accessKeyId, secretAccessKey} : null;
}

const sha256 = (/** @type {string} */ s) => createHash('sha256').update(s).digest('hex');
const hmac = (/** @type {string | Buffer} */ key, /** @type {string} */ s) => createHmac('sha256', key).update(s).digest();

// A query string's name or value as S3 signs it (RFC 3986): every byte but
// A-Z a-z 0-9 - . _ ~ as %XX, so a space is %20, never +.
const encode = (/** @type {string} */ s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * `params` as a query string, encoded as signV4 signs it.
 * @param {Record<string, string>} params
 */
export const queryString = (params) => Object.entries(params).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');

// Two strings in byte order, as S3 sorts a query's names and values (they
// are ASCII once encoded).
const byCode = (/** @type {string} */ a, /** @type {string} */ b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The headers that sign a request with AWS Signature Version 4
 * (https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html):
 * `headers`, plus x-amz-date and the authorization; host is signed too, and
 * fetch sends it. Only for what r2Store asks: a path of plain characters
 * ([A-Za-z0-9/._~-]), which needs no encoding, and a query string, signed
 * in its canonical form: each name and value decoded, encoded again
 * (RFC 3986), and sorted by name, then value. It throws on what it can't
 * sign right rather than sign it wrong: a path that needs encoding, or a +
 * in the query (a space to some readers, a plus to others; queryString
 * writes %20 or %2B).
 * @param {object} request
 * @param {string} request.method
 * @param {string} request.url
 * @param {Record<string, string>} request.headers signed too
 * @param {string} request.payloadHash the body's SHA-256, or UNSIGNED-PAYLOAD
 * @param {Date} request.now
 * @param {{accessKeyId: string, secretAccessKey: string, region: string, service: string}} key
 * @returns {Record<string, string>}
 */
export function signV4({method, url, headers, payloadHash, now}, {accessKeyId, secretAccessKey, region, service}) {
  const {host, pathname, search} = new URL(url);
  if (search.includes('+')) throw new Error(`signV4 doesn't sign a + in a query string (write it %20 or %2B): ${url}`);
  if (!/^[A-Za-z0-9/._~-]*$/.test(pathname)) throw new Error(`signV4 signs only paths of [A-Za-z0-9/._~-]: ${pathname}`);
  const query = search.slice(1).split('&').filter(Boolean)
    .map((part) => {
      const at = part.indexOf('=');
      return (at < 0 ? [part, ''] : [part.slice(0, at), part.slice(at + 1)]).map((s) => encode(decodeURIComponent(s)));
    })
    .sort(([a, x], [b, y]) => byCode(a, b) || byCode(x, y))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  const date = now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
  const day = date.slice(0, 8);
  /** @type {Record<string, string>} */
  const signed = Object.fromEntries(Object.entries({...headers, host, 'x-amz-date': date}).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const names = Object.keys(signed).sort();
  const canonical = [method, pathname, query, ...names.map((n) => `${n}:${signed[n]}`), '', names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n')).digest('hex');
  const {host: _, ...send} = signed;
  return {...send, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`};
}

// R2 failing to answer as it should, as against answering that a key isn't
// there (find's null, get's "is not in"): out of reach (R2Unreachable), or
// an error still after the retries, no bucket, a list that isn't one
// (R2Failed). It says nothing of the snapshot asked for, so a build stops on
// it whichever version it was reading (scripts/army/versions.mjs).
export const R2_UNREACHABLE = 'R2Unreachable';
const R2_FAILED = 'R2Failed';
/** @param {string} message @param {string} [name] */
const r2Error = (message, name = R2_FAILED) => Object.assign(new Error(message), {name});
/** @param {unknown} e */
export const isR2Failure = (e) => e instanceof Error && (e.name === R2_UNREACHABLE || e.name === R2_FAILED);

// R2's error code and message, from its XML, each cut to DETAIL_CHARS: never
// the whole body.
const DETAIL_CHARS = 200;
const errorDetail = (/** @type {string} */ body) => ['Code', 'Message']
  .map((tag) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(body)?.[1])
  .filter(Boolean)
  .map((s) => (/** @type {string} */ (s).length > DETAIL_CHARS ? `${/** @type {string} */ (s).slice(0, DETAIL_CHARS)}…` : s))
  .join(': ');

// An element's text in R2's XML, with the five entities XML has decoded.
const ENTITIES = /** @type {Record<string, string>} */ ({amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"});
const xmlText = (/** @type {string} */ s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ENTITIES[name]);

/**
 * The bucket khepri-army as a store that reads (scripts/army/store.mjs).
 * @param {NonNullable<ReturnType<typeof r2Credentials>>} credentials
 * @param {{fetch?: typeof fetch, wait?: (ms: number) => Promise<void>}} [io] for the tests
 * @returns {import('./store.mjs').Reader}
 */
export function r2Store({accountId, accessKeyId, secretAccessKey}, {fetch: fetchFn = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms))} = {}) {
  const key = {accessKeyId, secretAccessKey, region: REGION, service: 's3'};
  const bucket = `https://${accountId}.r2.cloudflarestorage.com/${ARMY_BUCKET}`;
  /**
   * A GET's text, or null when R2 answers 404; `what` names it in an error.
   * @param {string} url
   * @param {string} what
   * @returns {Promise<string | null>}
   */
  const request = async (url, what) => {
    for (let attempt = 0; ; attempt++) {
      const last = attempt === RETRIES;
      // Signed again each time: the signature holds the time.
      const headers = signV4({method: 'GET', url, headers: {'x-amz-content-sha256': 'UNSIGNED-PAYLOAD'}, payloadHash: 'UNSIGNED-PAYLOAD', now: new Date()}, key);
      /** @type {Response} */
      let res;
      try {
        res = await fetchFn(url, {headers, signal: AbortSignal.timeout(TIMEOUT_MS)});
        if (res.ok) return await res.text();
      } catch (e) {
        if (!last) { await wait(BACKOFF_MS * 2 ** attempt); continue; }
        const err = /** @type {Error & {cause?: Error}} */ (e);
        throw r2Error(`R2 ${ARMY_BUCKET} unreachable for ${what} after ${RETRIES + 1} tries (is CLOUDFLARE_ACCOUNT_ID the account?): ${err.cause?.message ?? err.message}`,
          R2_UNREACHABLE);
      }
      if (res.status === 404) return null;
      const detail = errorDetail(await res.text().catch(() => ''));
      if (last || !(res.status === 429 || res.status >= 500)) {
        throw r2Error(`R2 ${ARMY_BUCKET} answered ${res.status} ${res.statusText} for ${what}${detail ? `: ${detail}` : ''}`);
      }
      await wait(BACKOFF_MS * 2 ** attempt);
    }
  };
  /** @param {string} path */
  const find = (path) => request(`${bucket}/${path}`, path);
  return {
    name: `R2 ${ARMY_BUCKET}`,
    get: async (path) => {
      const text = await find(path);
      if (text === null) throw new Error(`${path} is not in R2 ${ARMY_BUCKET}`);
      return text;
    },
    find,
    // ListObjectsV2 (https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListObjectsV2.html),
    // which R2's S3 API answers, and an Object Read key may ask: up to 1,000
    // names a page, the next page from the token the last one ends with. A
    // page that isn't a ListBucketResult stops it: read as one, it would list
    // no folder.
    folders: async (prefix) => {
      const what = `the folders under ${prefix}`;
      /** @type {string[]} */
      const names = [];
      /** @type {string | undefined} */
      let token;
      do {
        const params = {'list-type': '2', prefix, delimiter: '/', ...(token === undefined ? {} : {'continuation-token': token})};
        const page = await request(`${bucket}?${queryString(params)}`, what);
        if (page === null) throw r2Error(`R2 ${ARMY_BUCKET} answered 404 for ${what}: no such bucket`);
        if (!/<ListBucketResult[\s>]/.test(page)) throw r2Error(`R2 ${ARMY_BUCKET} answered ${what} with something that isn't a list (no ListBucketResult)`);
        for (const [, folder] of page.matchAll(/<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>\s*<\/CommonPrefixes>/g)) {
          names.push(xmlText(folder).slice(prefix.length, -1));
        }
        const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(page)?.[1];
        token = /<IsTruncated>true<\/IsTruncated>/.test(page) ? xmlText(next ?? '') : undefined;
        if (token === '') throw r2Error(`R2 ${ARMY_BUCKET} cut ${what} short with no token for the rest`);
      } while (token !== undefined);
      return names;
    },
  };
}
