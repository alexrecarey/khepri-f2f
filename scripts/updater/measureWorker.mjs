// wrangler dev only (scripts/updater/measure.mjs, measure.jsonc): the
// updater's check (updater/check.js) from the Cron Trigger, with the Army
// API's address swapped for the fake one and the email only logged, plus
// PUT /seed/<key> to fill the local R2 first. Never deployed.
import {ARMY_API} from '../../src/pipeline/armyApi.js';
import {armyBucket, check} from '../../updater/check.js';

/** @typedef {{ARMY: ArmyR2Bucket, FAKE_API: string}} MeasureEnv */

export default {
  /**
   * @param {Request} request
   * @param {MeasureEnv} env
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'PUT' || !url.pathname.startsWith('/seed/')) return new Response('PUT /seed/<key>', {status: 404});
    await env.ARMY.put(url.pathname.slice('/seed/'.length), await request.text());
    return new Response('ok');
  },
  /**
   * @param {unknown} _controller
   * @param {MeasureEnv} env
   */
  async scheduled(_controller, env) {
    // Subrequests, counted: the API's, and R2's.
    const count = {api: 0, r2: 0};
    /** @type {ArmyR2Bucket} */
    const r2 = {
      get: (key) => (count.r2++, env.ARMY.get(key)),
      put: (key, value, options) => (count.r2++, env.ARMY.put(key, value, options)),
      list: (options) => (count.r2++, env.ARMY.list(options)),
    };
    const state = await check({
      bucket: armyBucket(r2),
      fetch: (input, init) => (count.api++, fetch(String(input).replace(ARMY_API, env.FAKE_API), init)),
      now: () => new Date(),
      send: async ({subject}) => console.log(`MEASURE mail: ${subject}`),
    });
    console.log(`MEASURE ${JSON.stringify({state, count})}`);
  },
};
