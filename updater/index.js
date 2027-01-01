// The army updater, a Worker of its own (wrangler.jsonc here): once a day
// (its Cron Trigger) and when its status page's "Check now" asks, it checks
// whether Corvus Belli's Army files changed, and if so keeps them as a new
// snapshot in R2, checks it with the build's code and emails a report
// (check.js). While auto-live is on (Resume on the status page), a release
// that passes every check is made live in R2 and main's deploy hook asked
// for a production build (release.js, deploy.js); "Rebuild now" asks for
// one by hand. Workers Builds' events say how that build ended (one that
// failed or was canceled is mailed), and whether a later production build
// has built production since (events.js). A release whose checks
// failed is checked again once the updater's code changed (recheck.js).
// This file only wires the bindings to check.js, make.js, deploy.js,
// events.js, status.js and access.js, which the tests run without them.
//
// "Check now" (POST /check) and "Make live" (POST /live: make.js) put a
// message on the queue CHECKS, and the check or the make runs as its
// consumer: a Queue consumer has 15 minutes of wall time, where work a
// request leaves running (ctx.waitUntil) is cancelled 30 s after the
// answer, too soon for a release's check. The page answers at once, and
// closing it stops nothing. The Worker consumes a second queue,
// BUILDS_QUEUE, which an Event Subscription fills with Workers Builds'
// events of the site's builds; batch.queue tells the two apart.
import {EmailMessage} from 'cloudflare:email';
import {fromAccess} from './access.js';
import {armyBucket, check} from './check.js';
import {rebuild} from './deploy.js';
import {BUILDS_QUEUE, buildEvents} from './events.js';
import {checksBatch} from './make.js';
import {mimeMessage} from './report.js';
import {handle} from './status.js';

// Wrapped: workerd's fetch throws "Illegal invocation" if called as
// another object's method (io.fetch(...)).
/** @type {typeof fetch} */
const fetchFn = (input, init) => fetch(input, init);

/**
 * @param {UpdaterEnv} env
 * @returns {import('./check.js').IO}
 */
const io = (env) => ({
  bucket: armyBucket(env.ARMY),
  fetch: fetchFn,
  now: () => new Date(),
  hook: env.DEPLOY_HOOK,
  // A new one with each deploy (or secret put): a snapshot whose checks
  // failed is checked again with it (recheck.js). A Worker deployed
  // without the binding checks as before, and checks nothing again.
  code: env.CF_VERSION_METADATA?.id,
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
   * A batch of Workers Builds' events (BUILDS_QUEUE): each handled, then
   * acked or delivered again (events.js). Else a "Check now" or "Make
   * live" press, a batch of one (wrangler.jsonc max_batch_size; make.js
   * checksBatch): check.js refuses a check too soon after the last, and a
   * make the lock holds puts itself on CHECKS again, later. Never retried
   * (wrangler.jsonc max_retries 0): a check reports its own failures, a
   * make mails its own, and the next check finishes a check or a make the
   * runtime killed.
   * @param {{queue: string, messages: readonly import('./events.js').QueueMessage[], ackAll(): void}} batch
   * @param {UpdaterEnv} env
   */
  async queue(batch, env) {
    if (batch.queue === BUILDS_QUEUE) return buildEvents(io(env), batch.messages);
    await checksBatch(io(env), batch.messages, (body, delaySeconds) => env.CHECKS.send(body, {delaySeconds}));
    batch.ackAll();
  },
  /**
   * @param {Request} request
   * @param {UpdaterEnv} env
   * @param {{waitUntil(promise: Promise<unknown>): void}} ctx
   */
  fetch(request, env, ctx) {
    const bucket = armyBucket(env.ARMY);
    const now = () => new Date();
    return handle(request, {
      bucket,
      now,
      fromAccess: (r) => fromAccess(r, {team: env.ACCESS_TEAM, aud: env.ACCESS_AUD}, fetchFn, now()),
      start: async () => {
        await env.CHECKS.send('check');
      },
      make: async (press) => {
        await env.CHECKS.send(press);
      },
      rebuild: () => rebuild({bucket, fetch: fetchFn, now, hook: env.DEPLOY_HOOK}),
      hasHook: Boolean(env.DEPLOY_HOOK),
      // A method of ctx's: called on it, as fetch is wrapped above.
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
  },
};
