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
// uploads with wrangler, as whoever is logged in.
import {createHash, createHmac} from 'node:crypto';

export const ARMY_BUCKET = 'khepri-army';
// R2 takes any region name; 'auto' is the one its docs use.
const REGION = 'auto';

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
 * fetch sends it. For a request without a query string, whose URL path is
 * already encoded (an S3 key of plain characters is).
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
  const {host, pathname} = new URL(url);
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

/**
 * The bucket khepri-army as a store that reads (scripts/army/store.mjs).
 * @param {NonNullable<ReturnType<typeof r2Credentials>>} credentials
 * @param {typeof fetch} [fetchFn]
 * @returns {Pick<import('./store.mjs').Store, 'name' | 'get'>}
 */
export function r2Store({accountId, accessKeyId, secretAccessKey}, fetchFn = fetch) {
  const key = {accessKeyId, secretAccessKey, region: REGION, service: 's3'};
  return {
    name: `R2 ${ARMY_BUCKET}`,
    get: async (path) => {
      const url = `https://${accountId}.r2.cloudflarestorage.com/${ARMY_BUCKET}/${path}`;
      const headers = signV4({method: 'GET', url, headers: {'x-amz-content-sha256': 'UNSIGNED-PAYLOAD'}, payloadHash: 'UNSIGNED-PAYLOAD', now: new Date()}, key);
      const res = await fetchFn(url, {headers}).catch((/** @type {Error & {cause?: Error}} */ e) => {
        throw new Error(`R2 ${ARMY_BUCKET} unreachable for ${path} (is CLOUDFLARE_ACCOUNT_ID the account?): ${e.cause?.message ?? e.message}`);
      });
      if (res.status === 404) throw new Error(`${path} is not in R2 ${ARMY_BUCKET}`);
      if (!res.ok) throw new Error(`R2 ${ARMY_BUCKET} answered ${res.status} ${res.statusText} for ${path}: ${(await res.text()).slice(0, 300)}`);
      return res.text();
    },
  };
}
