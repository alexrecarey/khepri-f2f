// The commit a build and a deploy name (scripts/commit.mjs).
// Run with: yarn test:js
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {commitSha} from './commit.mjs';

const SHA = '3c8e3863f1c2d0a4b5e6f7a8b9c0d1e2f3a4b5c6';
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();

test('the sha Workers Builds or GitHub Actions names is the commit', () => {
  assert.equal(commitSha({WORKERS_CI_COMMIT_SHA: SHA}), SHA);
  assert.equal(commitSha({GITHUB_SHA: SHA}), SHA);
  assert.equal(commitSha({WORKERS_CI_COMMIT_SHA: SHA.slice(0, 7)}), '3c8e386');
});

// A build started by main's deploy hook (observed 2026-12-23).
test('a branch name in WORKERS_CI_COMMIT_SHA is not a commit: git says which', () => {
  assert.equal(commitSha({WORKERS_CI_COMMIT_SHA: 'main'}), head());
  assert.equal(commitSha({WORKERS_CI_COMMIT_SHA: 'main', GITHUB_SHA: SHA}), SHA);
});

test('with no CI variable, git says which', () => {
  assert.equal(commitSha({}), head());
  assert.equal(commitSha({WORKERS_CI_COMMIT_SHA: ''}), head());
});

// git, as commitSha runs it, with `vars` in its environment: GIT_DIR names
// no repository (a build outside a checkout), an empty PATH finds no git.
/** @param {import('node:test').TestContext} t @param {Record<string, string>} vars */
function gitFails(t, vars) {
  const before = {...process.env};
  Object.assign(process.env, vars);
  t.after(() => {
    for (const key of Object.keys(vars)) delete process.env[key];
    Object.assign(process.env, before);
  });
  return t.mock.method(console, 'warn', () => {});
}

test('outside a checkout, the label is what CI gave, else "unknown": never a throw', (t) => {
  const warn = gitFails(t, {GIT_DIR: '/nonexistent'});
  assert.equal(commitSha({WORKERS_CI_COMMIT_SHA: 'main'}), 'main');
  assert.equal(commitSha({}), 'unknown');
  assert.equal(warn.mock.callCount(), 2);
  assert.match(warn.mock.calls[0].arguments[0], /^No commit sha, so "main" names this build: git rev-parse HEAD failed \(.+\)$/);
  assert.match(warn.mock.calls[1].arguments[0], /^No commit sha, so "unknown" names this build/);
});

test('with no git, the label is what CI gave: never a throw', (t) => {
  const warn = gitFails(t, {PATH: ''});
  assert.equal(commitSha({WORKERS_CI_COMMIT_SHA: 'main'}), 'main');
  assert.match(warn.mock.calls[0].arguments[0], /git rev-parse HEAD failed \(.*ENOENT/);
});
