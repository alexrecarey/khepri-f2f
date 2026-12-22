// Waits for the Workers Builds preview of the pushed HEAD commit and prints
// its URL (scripts/preview-url.sh runs this). Workers Builds builds every
// branch pushed to this repo (not a fork's) and reports each build as a
// GitHub check run on the commit (docs/workers-builds.md). The run's name
// and details link are as observed in December 2026, not documented: the
// link is the build in the dashboard, which names the branch's Preview:
//   .../workers/services/view/khepri-f2f/production/previews/<preview>/builds/<id>
// and the Preview's URL is https://<preview>-khepri-f2f.alex-985.workers.dev,
// one per branch, serving its latest build. Check runs are public, so this
// needs no token; it sends $GH_TOKEN or gh's, if there is one, for GitHub's
// higher rate limit.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const REPO = 'alexrecarey/khepri-f2f';
// wrangler.jsonc's name, and the account's workers.dev subdomain.
const WORKER = 'khepri-f2f';
const SUBDOMAIN = 'alex-985.workers.dev';
const CHECK = `Workers Builds: ${WORKER}`;
const PREVIEW = /\/previews\/([a-z0-9-]+)\/builds\//;
// ~10 minutes; a build takes about 3.
const POLLS = 40;
const POLL_MS = 15_000;
// A Preview can take a few seconds to answer after its build reports success.
const PROBES = 6;
const PROBE_MS = 5_000;

/** @param {string} preview the Preview's name in its URL */
export const previewUrl = (preview) => `https://${preview}-${WORKER}.${SUBDOMAIN}`;

/**
 * @typedef {object} CheckRun what this reads of a GitHub check run
 * @property {number} id
 * @property {string} name
 * @property {string} status queued, in_progress, completed...
 * @property {string | null} conclusion success, failure, cancelled, skipped...
 * @property {string | null} details_url
 */

/**
 * The commit's preview, from its check runs: its URL, what it waits for, or
 * why there is none.
 * @param {CheckRun[]} runs
 * @returns {{url: string} | {wait: string} | {fail: string}}
 */
export function commitPreview(runs) {
  // The commit's latest build: a retry, or the same commit pushed to another branch.
  const [run] = runs.filter((r) => r.name === CHECK).sort((a, b) => b.id - a.id);
  if (!run) return {wait: 'no Workers Builds check run yet'};
  if (run.status !== 'completed') return {wait: `Workers Builds: ${run.status}`};
  if (run.conclusion !== 'success') {
    return {fail: `the preview build ended ${run.conclusion} (the log, for the Cloudflare account's members: ${run.details_url})`};
  }
  const preview = PREVIEW.exec(run.details_url ?? '')?.[1];
  return preview ? {url: previewUrl(preview)} : {
    fail: `this build made no Preview (main's production build?), or the check run's link no longer has the shape this reads ` +
      `(.../previews/<preview>/builds/<id>; the PR's Cloudflare comment has the URL): ${run.details_url}`,
  };
}

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();

function githubToken() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (token) return token;
  try { return execFileSync('gh', ['auth', 'token'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim(); } catch { return ''; }
}

/** @param {string} url */
async function answering(url) {
  let status = 0;
  for (let i = 0; i < PROBES; i++) {
    if (i > 0) await sleep(PROBE_MS);
    status = await fetch(url).then((r) => r.status, () => 0);
    if (status === 200) return url;
  }
  throw new Error(`the build succeeded, but ${url} answers ${status || 'nothing'}: the PR's Cloudflare comment links this build's own URL`);
}

async function main() {
  const sha = git('rev-parse', 'HEAD');
  if (!git('branch', '-r', '--contains', sha)) throw new Error(`HEAD ${sha} is not pushed yet`);
  const token = githubToken();
  const headers = {accept: 'application/vnd.github+json', ...(token ? {authorization: `Bearer ${token}`} : {})};
  let said = '';
  for (let i = 0; i < POLLS; i++) {
    if (i > 0) await sleep(POLL_MS);
    const res = await fetch(`https://api.github.com/repos/${REPO}/commits/${sha}/check-runs?per_page=100`, {headers});
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for the check runs of ${sha}: ${(await res.text()).slice(0, 200)}`);
    const found = commitPreview((await res.json()).check_runs);
    if ('fail' in found) throw new Error(found.fail);
    if ('url' in found) return answering(found.url);
    if (found.wait !== said) console.error(`${sha.slice(0, 7)}: ${(said = found.wait)}`);
  }
  throw new Error(`no preview for ${sha} after ${POLLS * POLL_MS / 60_000} minutes (${said}); Workers Builds builds the branches of ${REPO}, not a fork's`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then((url) => console.log(url), (e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
