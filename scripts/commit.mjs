// The commit a build or a deploy is of: About and the menu show it
// (vite.config.js), the deploy's message names it (scripts/cloudflare/deploy.mjs).
// CI names it: Workers Builds in WORKERS_CI_COMMIT_SHA, GitHub Actions in
// GITHUB_SHA (test.yml). But a build that main's deploy hook starts gets the
// branch there, "main", not the commit (observed 2026-12-23,
// docs/workers-builds.md). So a value is used only if it looks like a sha;
// otherwise git is asked, as on a laptop (Builds clones the repository and
// has git; that git answers in a hook's build is not yet observed). If git
// can't say, the label is what CI gave, else "unknown": a label never stops
// a build or a deploy, and the hook is how new army data ships.
import {execFileSync} from 'node:child_process';

const SHA = /^[0-9a-f]{7,40}$/i;

/**
 * The commit's sha, or, when git can't say, the value CI gave or "unknown"
 * (with a warning). Never throws.
 * @param {Record<string, string | undefined>} [env]
 */
export function commitSha(env = process.env) {
  const given = [env.WORKERS_CI_COMMIT_SHA, env.GITHUB_SHA].filter(/** @returns {value is string} */ (value) => !!value);
  const named = given.find((value) => SHA.test(value));
  if (named) return named;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  } catch (e) {
    const {stderr, message} = /** @type {{stderr?: string, message: string}} */ (e);
    const label = given[0] ?? 'unknown';
    console.warn(`No commit sha, so "${label}" names this build: git rev-parse HEAD failed (${(stderr || message).trim().split('\n')[0]})`);
    return label;
  }
}
