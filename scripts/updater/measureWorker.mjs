// wrangler dev only (scripts/updater/measure.mjs, measure.jsonc): the
// updater's check (updater/check.js) from the Cron Trigger, and POST
// /make/<snapshot> to run a "Make live" of it (updater/make.js) as the
// queue does, with the Army API's address swapped for the fake one, a stub
// deploy hook (FAKE_HOOK, on the fake API's server), the Worker's version
// as the updater's (updater/recheck.js) and the email only
// logged, plus PUT /seed/<key> to fill the local R2 first and GET
// /seed/<key> to read it after. Never deployed.
import {ARMY_API} from '../../src/pipeline/armyApi.js';
import {armyBucket, check} from '../../updater/check.js';
import {make} from '../../updater/make.js';

/** @typedef {{ARMY: ArmyR2Bucket, FAKE_API: string, FAKE_HOOK: string, CF_VERSION_METADATA: {id: string}}} MeasureEnv */

/**
 * What a check or a make runs with, its subrequests counted: the API's,
 * the hook's, and R2's.
 * @param {MeasureEnv} env
 */
function counted(env) {
  const count = {api: 0, hook: 0, r2: 0};
  /** @type {ArmyR2Bucket} */
  const r2 = {
    get: (key) => (count.r2++, env.ARMY.get(key)),
    put: (key, value, options) => (count.r2++, env.ARMY.put(key, value, options)),
    list: (options) => (count.r2++, env.ARMY.list(options)),
  };
  /** @type {import('../../updater/check.js').IO} */
  const io = {
    bucket: armyBucket(r2),
    fetch: (input, init) => (String(input) === env.FAKE_HOOK ? count.hook++ : count.api++, fetch(String(input).replace(ARMY_API, env.FAKE_API), init)),
    now: () => new Date(),
    hook: env.FAKE_HOOK,
    // A new one with each wrangler dev, as with each deploy.
    code: env.CF_VERSION_METADATA.id,
    send: async ({subject}) => console.log(`MEASURE mail: ${subject}`),
  };
  return {count, io};
}

export default {
  /**
   * @param {Request} request
   * @param {MeasureEnv} env
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname.startsWith('/make/')) {
      const {count, io} = counted(env);
      // The lock held: what the queue would be asked to deliver again.
      const state = await make(io, {make: url.pathname.slice('/make/'.length), at: new Date().toISOString(), tries: 0}, async (body) => console.log(`MEASURE again: ${JSON.stringify(body)}`));
      console.log(`MEASURE ${JSON.stringify({state, count})}`);
      return new Response('ok');
    }
    const key = url.pathname.slice('/seed/'.length);
    if (!url.pathname.startsWith('/seed/')) return new Response('PUT or GET /seed/<key>, POST /make/<snapshot>', {status: 404});
    if (request.method === 'GET') return new Response(await (await env.ARMY.get(key))?.text() ?? '', {status: 200});
    if (request.method !== 'PUT') return new Response('PUT or GET /seed/<key>', {status: 405});
    await env.ARMY.put(key, await request.text());
    return new Response('ok');
  },
  /**
   * @param {unknown} _controller
   * @param {MeasureEnv} env
   */
  async scheduled(_controller, env) {
    const {count, io} = counted(env);
    const state = await check(io);
    console.log(`MEASURE ${JSON.stringify({state, count})}`);
  },
};
