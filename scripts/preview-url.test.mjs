import assert from 'node:assert/strict';
import test from 'node:test';
import {commitPreview, previewUrl} from './preview-url.mjs';

// Shaped as Workers Builds' check runs on public repos were (December 2026):
// named for the Worker, the details link to the build in the dashboard, under
// its Preview for a branch, under production/builds for a failed or a
// production build.
const DASH = 'https://dash.cloudflare.com/0123456789abcdef0123456789abcdef/workers/services/view/khepri-f2f/production';
const BUILD = '636861f4-d35c-46a3-bc46-ef27002b3413';
const run = (over) => ({
  id: 100,
  name: 'Workers Builds: khepri-f2f',
  status: 'completed',
  conclusion: 'success',
  details_url: `${DASH}/previews/deploy-workers-builds/builds/${BUILD}`,
  ...over,
});
// What else runs on a commit: test.yml's jobs, another Worker's builds.
const others = [
  {id: 7, name: 'js', status: 'completed', conclusion: 'success', details_url: 'https://github.com/alexrecarey/khepri-f2f/actions/runs/1/job/2'},
  {id: 8, name: 'Workers Builds: khepri-f2f-n4', status: 'completed', conclusion: 'failure', details_url: `${DASH}/builds/${BUILD}`},
];

test('a successful build of a branch gives its Preview URL', () => {
  assert.deepEqual(commitPreview([...others, run()]), {url: 'https://deploy-workers-builds-khepri-f2f.alex-985.workers.dev'});
  assert.equal(previewUrl('fix-e2e'), 'https://fix-e2e-khepri-f2f.alex-985.workers.dev');
});

test('no build yet, or one still running, is waited for', () => {
  assert.deepEqual(commitPreview(others), {wait: 'no Workers Builds check run yet'});
  assert.deepEqual(commitPreview([run({status: 'queued', conclusion: null})]), {wait: 'Workers Builds: queued'});
  assert.deepEqual(commitPreview([run({status: 'in_progress', conclusion: null, details_url: `${DASH}/builds/${BUILD}`})]),
    {wait: 'Workers Builds: in_progress'});
});

test('the latest build of the commit decides: a retry, or the commit pushed to another branch', () => {
  const failed = run({id: 100, conclusion: 'failure', details_url: `${DASH}/builds/${BUILD}`});
  assert.deepEqual(commitPreview([run({id: 101, status: 'in_progress', conclusion: null}), failed]), {wait: 'Workers Builds: in_progress'});
  assert.deepEqual(commitPreview([failed, run({id: 101})]), {url: 'https://deploy-workers-builds-khepri-f2f.alex-985.workers.dev'});
  assert.deepEqual(commitPreview([run({id: 102, details_url: `${DASH}/previews/builds-smoke/builds/${BUILD}`}), run({id: 101})]),
    {url: 'https://builds-smoke-khepri-f2f.alex-985.workers.dev'});
});

test('a failed, cancelled or skipped build says so, with its log', () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
    const {fail} = /** @type {{fail: string}} */ (commitPreview([run({conclusion, details_url: `${DASH}/builds/${BUILD}`})]));
    assert.match(fail, new RegExp(`ended ${conclusion} .*${BUILD}`));
  }
});

// The link's shape is observed, not documented: if it changes, say so.
test('a successful build with no Preview in its link (main, or a new link shape) is not a preview', () => {
  assert.match(/** @type {{fail: string}} */ (commitPreview([run({details_url: `${DASH}/builds/${BUILD}`})])).fail,
    /no Preview .*the check run's link no longer has the shape .*\/previews\/<preview>\/builds\/<id>; the PR's Cloudflare comment has the URL/);
  assert.match(/** @type {{fail: string}} */ (commitPreview([run({details_url: null})])).fail, /no Preview/);
});
