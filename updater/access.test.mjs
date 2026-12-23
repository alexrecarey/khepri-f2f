// The Access token check (access.js) with keys made here: a team's
// certificates served by a fake fetch, and tokens signed as Access signs
// them (RS256).
// Run with: yarn test:js
import test from 'node:test';
import assert from 'node:assert/strict';
import {fromAccess} from './access.js';

const TEAM = 'khepri.cloudflareaccess.com';
const AUD = 'a1b2c3';
const NOW = new Date('2026-12-22T05:23:00.000Z');
const RS256 = {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'};
const RSA = {...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1])};

const base64url = (/** @type {Uint8Array} */ b) => Buffer.from(b).toString('base64url');
const encoded = (/** @type {unknown} */ value) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** A key pair, with its public key as the team's certificates list it. @param {string} kid */
async function keyPair(kid) {
  const {publicKey, privateKey} = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']));
  return {privateKey, jwk: {...(await crypto.subtle.exportKey('jwk', publicKey)), kid, alg: 'RS256', use: 'sig'}};
}
const [signer, other] = await Promise.all([keyPair('k1'), keyPair('k2')]);
const certs = {keys: [signer.jwk, {...other.jwk, kid: 'k0'}]};

/**
 * A token signed with `key`.
 * @param {Record<string, unknown>} [claims] over the good ones
 * @param {{key?: CryptoKey, kid?: string}} [how]
 */
async function token(claims = {}, {key = signer.privateKey, kid = 'k1'} = {}) {
  const signed = `${encoded({alg: 'RS256', kid})}.${encoded({aud: [AUD], iss: `https://${TEAM}`, exp: NOW.getTime() / 1000 + 60, email: 'owner@example.org', ...claims})}`;
  return `${signed}.${base64url(new Uint8Array(await crypto.subtle.sign(RS256, key, new TextEncoder().encode(signed))))}`;
}

/** The team's certificates, and the URLs asked for. */
function teamCerts() {
  /** @type {string[]} */
  const asked = [];
  /** @type {typeof fetch} */
  const fetchFn = async (url) => {
    asked.push(String(url));
    return String(url) === `https://${TEAM}/cdn-cgi/access/certs` ? Response.json(certs) : new Response('', {status: 404});
  };
  return {fetch: fetchFn, asked};
}
const request = (/** @type {string | null} */ jwt) => new Request('https://army-updater.example/check', {method: 'POST', headers: jwt ? {'Cf-Access-Jwt-Assertion': jwt} : {}});

test('a token Access signed for this application is let through, checked against the team\'s keys', async () => {
  const team = teamCerts();
  assert.equal(await fromAccess(request(await token()), {team: TEAM, aud: AUD}, team.fetch, NOW), true);
  assert.deepEqual(team.asked, [`https://${TEAM}/cdn-cgi/access/certs`]);
  assert.equal(await fromAccess(request(await token({aud: AUD})), {team: TEAM, aud: AUD}, team.fetch, NOW), true);
});

test('no token, another application\'s, another team\'s, an expired one or a forged one: refused', async () => {
  const team = teamCerts();
  const refused = async (/** @type {string | null} */ jwt, access = {team: TEAM, aud: AUD}) =>
    assert.equal(await fromAccess(request(jwt), access, team.fetch, NOW), false, String(jwt));
  await refused(null);
  await refused('not.a token');
  await refused(await token({aud: ['other']}));
  await refused(await token({iss: 'https://evil.cloudflareaccess.com'}));
  await refused(await token({exp: NOW.getTime() / 1000}));
  // Signed with a key the team doesn't list, or with another listed key's kid.
  await refused(await token({}, {key: other.privateKey}));
  await refused(await token({}, {kid: 'k9'}));
  await refused(await token({}, {key: other.privateKey, kid: 'k1'}));
  // A claim changed after signing.
  const [head, , signature] = (await token()).split('.');
  await refused(`${head}.${encoded({aud: [AUD], iss: `https://${TEAM}`, exp: NOW.getTime() / 1000 + 3600})}.${signature}`);
  // Access not set up in the Worker's vars: nothing is let through.
  await refused(await token(), {team: '', aud: AUD});
  await refused(await token(), {team: TEAM, aud: ''});
});
