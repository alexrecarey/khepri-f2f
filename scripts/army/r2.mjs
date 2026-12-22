// Reading the Army snapshots' R2 bucket from a build, which has no Worker
// binding: R2's S3 API (https://<account>.r2.cloudflarestorage.com), signed
// with an R2 API token's access key (AWS Signature Version 4, below). The
// same code runs in GitHub Actions, in Workers Builds and on a laptop: all
// it needs is the environment.
//
//   CLOUDFLARE_ACCOUNT_ID       the account (deploy.yml already has it)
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
// Each GET gives up after TIMEOUT_MS, and is tried again RETRIES times on a
// network error, a 429 or a 5xx, after 0.5, 1 then 2 s: a build reads ~95
// keys, and one hiccup shouldn't fail a deploy.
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

/**
 * The headers that sign a request with AWS Signature Version 4
 * (https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html):
 * `headers`, plus x-amz-date and the authorization; host is signed too, and
 * fetch sends it. Only for what r2Store asks: no query string, and a path
 * of plain characters ([A-Za-z0-9/._~-]), which needs no encoding; it
 * throws on anything else rather than sign it wrong.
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
  if (search) throw new Error(`signV4 doesn't sign a query string: ${url}`);
  if (!/^[A-Za-z0-9/._~-]*$/.test(pathname)) throw new Error(`signV4 signs only paths of [A-Za-z0-9/._~-]: ${pathname}`);
  const date = now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '');
  const day = date.slice(0, 8);
  /** @type {Record<string, string>} */
  const signed = Object.fromEntries(Object.entries({...headers, host, 'x-amz-date': date}).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const names = Object.keys(signed).sort();
  const canonical = [method, pathname, '', ...names.map((n) => `${n}:${signed[n]}`), '', names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n')).digest('hex');
  const {host: _, ...send} = signed;
  return {...send, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`};
}

// R2's error code and message, from its XML, each cut to DETAIL_CHARS: never
// the whole body.
const DETAIL_CHARS = 200;
const errorDetail = (/** @type {string} */ body) => ['Code', 'Message']
  .map((tag) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(body)?.[1])
  .filter(Boolean)
  .map((s) => (/** @type {string} */ (s).length > DETAIL_CHARS ? `${/** @type {string} */ (s).slice(0, DETAIL_CHARS)}…` : s))
  .join(': ');

/**
 * The bucket khepri-army as a store that reads (scripts/army/store.mjs).
 * @param {NonNullable<ReturnType<typeof r2Credentials>>} credentials
 * @param {{fetch?: typeof fetch, wait?: (ms: number) => Promise<void>}} [io] for the tests
 * @returns {Pick<import('./store.mjs').Store, 'name' | 'get'>}
 */
export function r2Store({accountId, accessKeyId, secretAccessKey}, {fetch: fetchFn = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms))} = {}) {
  const key = {accessKeyId, secretAccessKey, region: REGION, service: 's3'};
  return {
    name: `R2 ${ARMY_BUCKET}`,
    get: async (path) => {
      const url = `https://${accountId}.r2.cloudflarestorage.com/${ARMY_BUCKET}/${path}`;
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
          throw Object.assign(new Error(`R2 ${ARMY_BUCKET} unreachable for ${path} after ${RETRIES + 1} tries (is CLOUDFLARE_ACCOUNT_ID the account?): ${err.cause?.message ?? err.message}`),
            {name: 'R2Unreachable'});
        }
        if (res.status === 404) throw new Error(`${path} is not in R2 ${ARMY_BUCKET}`);
        const detail = errorDetail(await res.text().catch(() => ''));
        if (last || !(res.status === 429 || res.status >= 500)) {
          throw new Error(`R2 ${ARMY_BUCKET} answered ${res.status} ${res.statusText} for ${path}${detail ? `: ${detail}` : ''}`);
        }
        await wait(BACKOFF_MS * 2 ** attempt);
      }
    },
  };
}
