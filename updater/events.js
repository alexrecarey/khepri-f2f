// How a production build the army updater asked for ended (deploy.js: the
// build of a snapshot a check or "Make live" made live, or "Rebuild now"'s),
// as Workers Builds says: an Event Subscription on the Worker khepri-f2f's
// builds puts each build's outcome on the queue BUILDS_QUEUE, which the
// updater consumes (index.js, wrangler.jsonc). Each message is read with
// BuildEventSchema; one that isn't a build's outcome is dropped (logged).
//
// Only the build deploy.json names is the updater's: the last it asked for,
// matched by its id (deploy.js sameBuild). Every other build is ignored
// (logged): a preview's, a push to main's, one asked for before the last
// ask, so one from before a flip. Its outcome is written onto that record
// (never the check's state, which is its lock), and one that failed or was
// canceled is mailed, once, with its id, what it was to build, and how to
// build it again or roll back ("Make live", make.js, or by hand):
// production still serves what it last deployed, and while live.json names
// a snapshot main's code rejects, every later build fails too. The
// snapshot to roll back to is the one live before it, as the live log
// says, and only when it is older: after a rollback ("Make live" or by
// hand), the one before is the release just rolled back from.
//
// A queue delivers at least once, so an event can come twice: one whose
// outcome is recorded, and mailed if it had to be, does nothing more. An
// email that isn't sent is recorded with why (the status page says so) and
// the event delivered again, EVENT_RETRIES times at most, each trying it
// again; R2 failing delivers it again too. Past that the queue deletes the
// event, and the record still says the email wasn't sent. The email goes
// before its record is written, so while R2 refuses that write each
// delivery sends it again: up to EVENT_RETRIES + 1 emails, rather than none.
//
// The docs' examples write an event's build as `build-<uuid>` and the
// hook's answer as the bare uuid; that they are the same uuid is what they
// suggest, not what they say (docs/workers-builds.md). An event ignored is
// logged with both ids, so the console shows it if they never match.
import * as v from 'valibot';
import {issuesText} from '../src/lib/parse.js';
import {BUILD_OUTCOMES, lastDeploy, recordOutcome, sameBuild} from './deploy.js';
import {message} from './r2.js';
import {liveLog} from './release.js';
import {handRecipe, utcTime} from './report.js';

// The queue the events come on: wrangler.jsonc's second consumer.
export const BUILDS_QUEUE = 'khepri-army-builds';
// How often, and how long apart, an event is delivered again before the
// queue deletes it: that consumer's max_retries and retry_delay (in seconds
// there), which a test holds to these.
export const EVENT_RETRIES = 5;
export const EVENT_RETRY_DELAY_MS = 5 * 60_000;
// An outcome's event type is this and the outcome: cf.workersBuilds.worker.build.failed.
const TYPE = 'cf.workersBuilds.worker.build.';
// What the updater reads of an event: its type and its build. The rest
// (when, which branch and commit, what started it) it doesn't need
// (developers.cloudflare.com/queues/event-subscriptions/events-schemas/,
// "Workers Builds").
const BuildEventSchema = v.object({
  type: v.pipe(v.string(), v.startsWith(TYPE), v.transform((type) => type.slice(TYPE.length)), v.picklist(BUILD_OUTCOMES)),
  payload: v.object({buildUuid: v.string()}),
});

/**
 * A message of a batch, as much of it as the updater uses
 * (developers.cloudflare.com/queues/configuration/javascript-apis/).
 * @typedef {{body: unknown, ack(): void, retry(): void}} QueueMessage
 */
/** @typedef {Pick<import('./check.js').IO, 'bucket' | 'send' | 'now'>} EventIO */
/** @typedef {NonNullable<import('./deploy.js').Deploy['outcome']>} Outcome */

/**
 * The email of a build of the updater's that failed or was canceled.
 * @param {import('./deploy.js').Deploy} deploy its record
 * @param {'failed' | 'canceled'} status
 * @param {string} at when the updater heard
 * @param {string | null} before the snapshot to roll back to: live before deploy's and older; null when there is none
 * @returns {import('./check.js').Mail}
 */
export function buildMail({build, snapshot, at: asked}, status, at, before) {
  const ended = status === 'failed' ? 'failed' : 'was canceled';
  return {
    subject: `Army data: the production build of snapshot ${snapshot} ${ended}`,
    text: [
      `Workers Builds says production build ${build} ${ended} (the army updater heard at ${utcTime(at)}). The updater asked for it at ${utcTime(asked)}, ` +
        `to build main with snapshot ${snapshot}, the one live.json named.`,
      '',
      `Production still serves what it last deployed. While live.json names ${snapshot}, every production and preview build builds it: if it is what ` +
        'broke this build, they fail too. Workers Builds\' dashboard (the Worker khepri-f2f) has the build\'s log.',
      '',
      'To build it again: "Rebuild now" on the updater\'s status page.',
      `To roll back to ${before ?? 'an earlier snapshot'}${before ? ', the snapshot live before it' : ''}: "Make live" on it on the updater's ` +
        'status page, which checks it again first and pauses auto-live.',
      `Or by hand: ${handRecipe(before ?? '<id>')}; press Pause first, or auto-live makes the next release live by itself.`,
    ].join('\n'),
  };
}

/**
 * How the build deploy.json names ended, worded for the status page.
 * @param {Outcome} outcome
 */
export function buildOutcomeLine({status, at, mailError = null}) {
  const said = `Workers Builds said at ${utcTime(at)} that it`;
  if (status === 'succeeded') return `${said} succeeded: built and deployed.`;
  return `${said} ${status === 'failed' ? 'failed' : 'was canceled'}: production still serves what it last deployed. ` +
    (mailError === null ? 'Emailed.' : `Its email was not sent (${mailError}): the event is delivered again up to ${EVENT_RETRIES} times, ` +
      `${EVENT_RETRY_DELAY_MS / 60_000} minutes apart, and each delivery tries it again; after that, it is not sent.`);
}

/**
 * One message: the outcome of the build deploy.json names written onto its
 * record, and mailed if it failed or was canceled; the outcome of any other
 * build ignored, and a message that isn't one dropped. Whether to deliver
 * it again: its email wasn't sent. Rejects when R2 does.
 * @param {EventIO} io
 * @param {unknown} body
 */
export async function buildEvent({bucket, send, now}, body) {
  const read = v.safeParse(BuildEventSchema, body);
  if (!read.success) {
    console.error(`${BUILDS_QUEUE}: dropped a message that is not a build's outcome from Workers Builds: ${issuesText(read.issues)}`);
    return false;
  }
  const {type: status, payload: {buildUuid: id}} = read.output;
  const deploy = await lastDeploy(bucket);
  if (!deploy || !sameBuild(deploy.build, id)) {
    console.log(`${BUILDS_QUEUE}: build ${id} ${status}, not the last production build the updater asked for (${deploy?.build ?? 'none'}): ignored`);
    return false;
  }
  // Delivered again: done if it was recorded, and mailed if it had to be.
  const heard = deploy.outcome?.status === status ? deploy.outcome : null;
  if (heard && (status === 'succeeded' || (heard.mailError ?? null) === null)) return false;
  const at = heard?.at ?? now().toISOString();
  if (status === 'succeeded') {
    await recordOutcome(bucket, id, {status, at});
    return false;
  }
  // Unread, the log only leaves the snapshot to roll back to unnamed. One
  // newer is the release a rollback by hand left, never one to go back to.
  const from = await liveLog(bucket).then(({log}) => log.filter((e) => e.to === deploy.snapshot).at(-1)?.from ?? null, () => null);
  const before = from !== null && from < deploy.snapshot ? from : null;
  const mailError = await send(buildMail(deploy, status, at, before)).then(() => null, message);
  if (mailError !== null) console.error(`${BUILDS_QUEUE}: the email of build ${id}, which ${status}, was not sent, so the event is delivered again: ${mailError}`);
  if (!await recordOutcome(bucket, id, {status, at, mailError})) console.log(`${BUILDS_QUEUE}: build ${id} ${status}, and a build was asked for since: its outcome is not written over that one's`);
  return mailError !== null;
}

/**
 * A batch from BUILDS_QUEUE, one message at a time: each acked once
 * handled, or delivered again when its email wasn't sent or R2 failed.
 * @param {EventIO} io
 * @param {readonly QueueMessage[]} messages
 */
export async function buildEvents(io, messages) {
  for (const m of messages) {
    const again = await buildEvent(io, m.body).catch((e) => {
      console.error(`${BUILDS_QUEUE}: an event could not be handled, so it is delivered again: ${message(e)}`);
      return true;
    });
    if (again) m.retry();
    else m.ack();
  }
}
