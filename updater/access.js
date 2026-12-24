// Cloudflare Access, checked again by the Worker before it starts a check
// or a build, or turns auto-live on or off (status.js, each POST): Access
// adds to each request it lets through a token (the Cf-Access-Jwt-Assertion
// header, a JWT) signed with the team's keys for this application. A
// request without one that verifies is refused, so if Access were ever off
// or let others in, a POST still could not make the Worker download the
// Army files, build production or turn auto-live on.
// developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
import * as v from 'valibot';
import {parseJsonOr} from '../src/lib/parse.js';

const HeaderSchema = v.object({alg: v.literal('RS256'), kid: v.string()});
const PayloadSchema = v.object({
  aud: v.union([v.string(), v.array(v.string())]),
  iss: v.string(),
  // Seconds since the epoch.
  exp: v.number(),
});
const KeysSchema = v.object({keys: v.array(v.object({kid: v.string(), kty: v.literal('RSA'), n: v.string(), e: v.string()}))});
const RS256 = {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'};

/** @param {string} text base64url; throws when it isn't */
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/**
 * A token's part (base64url JSON) read with `schema`, or null.
 * @template {v.GenericSchema} S
 * @param {S} schema
 * @param {string} text
 * @returns {v.InferOutput<S> | null}
 */
function tokenPart(schema, text) {
  let json;
  try {
    json = new TextDecoder().decode(bytes(text));
  } catch {
    return null;
  }
  return parseJsonOr(schema, json, null);
}

/**
 * Whether `request` carries a token Access signed for the application
 * `aud` of the team `team`, unexpired at `now`.
 * @param {Request} request
 * @param {{team: string, aud: string}} access the team's domain (<name>.cloudflareaccess.com)
 *   and the application's AUD tag; when either is empty, nothing is let through
 * @param {typeof fetch} fetchFn
 * @param {Date} now
 */
export async function fromAccess(request, {team, aud}, fetchFn, now) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion')?.split('.') ?? [];
  if (!team || !aud || token.length !== 3) return false;
  const [head, body, signature] = token;
  const header = tokenPart(HeaderSchema, head);
  const payload = tokenPart(PayloadSchema, body);
  if (!header || !payload || payload.iss !== `https://${team}` || ![payload.aud].flat().includes(aud) || payload.exp * 1000 <= now.getTime()) return false;
  const res = await fetchFn(`https://${team}/cdn-cgi/access/certs`);
  const jwk = (res.ok ? parseJsonOr(KeysSchema, await res.text(), null) : null)?.keys.find((k) => k.kid === header.kid);
  if (!jwk) return false;
  try {
    const key = await crypto.subtle.importKey('jwk', {kty: jwk.kty, n: jwk.n, e: jwk.e}, RS256, false, ['verify']);
    return await crypto.subtle.verify(RS256, key, bytes(signature), new TextEncoder().encode(`${head}.${body}`));
  } catch {
    return false;
  }
}
