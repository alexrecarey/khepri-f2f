// The status page (status.js GET /): what R2 holds, read once (read.js),
// how it stands (glance.js), then its first screen (hero.js), a panel a
// part (panels.js) and the snapshots (snapshots.js), the ones from `from`
// down.
import {glance, liveNamed} from './glance.js';
import {hero} from './hero.js';
import {page, panel} from './html.js';
import {autoLivePanel, buildPanel, checkPanel, livePanel, reportPanel} from './panels.js';
import {pageView, statusRead} from './read.js';
import {snapshotsList} from './snapshots.js';

/**
 * The status page, its snapshots from `from` down (null: the newest).
 * @param {Pick<import('../status.js').Pages, 'bucket' | 'now' | 'hasHook'>} io
 * @param {string | null} from
 */
export async function statusPage({bucket, now, hasHook}, from) {
  const view = pageView(bucket);
  const read = await statusRead(view, now(), hasHook);
  const g = glance(read);
  const snapshots = await snapshotsList(view, from, liveNamed(read.live), read.state?.recheck);
  return page(`${hero(read, g)}
<div class="grid">
${livePanel(read, g)}
${autoLivePanel(read, g)}
${checkPanel(read, g)}
<div class="stack">
${reportPanel(read)}
${buildPanel(read, g)}
</div>
</div>
${panel({id: 'snaps', title: 'Snapshots', body: `<p class="explain">Every whole snapshot kept in R2, newest first. "Make live" builds and checks one again with this updater's code, then makes it live in R2 and asks for a production build, as auto-live does for a release that passes; one older than the live snapshot (a rollback), or any while none live can be read, also pauses auto-live, so a rollback sticks. An email says how it went.</p>
${snapshots}`})}`);
}
