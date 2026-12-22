// The army updater, a Worker of its own (wrangler.jsonc here): once a day
// (its Cron Trigger) and on a POST from its status page, it checks whether
// Corvus Belli's Army files changed, and if so keeps them as a new snapshot
// in R2, checks it with the build's code and emails a report (check.js).
// Report-only: it never makes a snapshot live. This file only wires the
// bindings to check.js and status.js, which the tests run without them.
import {EmailMessage} from 'cloudflare:email';
import {armyBucket, check} from './check.js';
import {mimeMessage} from './report.js';
import {handle} from './status.js';

/**
 * @param {UpdaterEnv} env
 * @returns {import('./check.js').IO}
 */
const io = (env) => ({
  bucket: armyBucket(env.ARMY),
  // Wrapped: workerd's fetch throws "Illegal invocation" if called as
  // another object's method (io.fetch(...)).
  fetch: (input, init) => fetch(input, init),
  now: () => new Date(),
  send: async ({subject, text}) => {
    const raw = mimeMessage({from: env.REPORT_FROM, to: env.REPORT_TO, subject, text, date: new Date(), messageId: crypto.randomUUID()});
    await env.REPORT_EMAIL.send(new EmailMessage(env.REPORT_FROM, env.REPORT_TO, raw));
  },
});

export default {
  /**
   * @param {unknown} _controller
   * @param {UpdaterEnv} env
   */
  async scheduled(_controller, env) {
    await check(io(env));
  },
  /**
   * @param {Request} request
   * @param {UpdaterEnv} env
   */
  fetch: (request, env) => handle(request, io(env)),
};
