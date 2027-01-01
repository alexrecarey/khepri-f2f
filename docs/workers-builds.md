# Deploys: Workers Builds

Cloudflare's own builder, Workers Builds, deploys the site and the army
updater from this repository. Before it, GitHub Actions deployed the site
(`.github/workflows/deploy.yml`, deleted with the move; git has it). The
tests stay in GitHub Actions (`test.yml`).

| A push to | Workers Builds runs | What it deploys |
| --- | --- | --- |
| `main`, or main's deploy hook | `yarn build:production`, then `yarn deploy:production` | production, infinitythecalculator.com |
| any other branch of this repo | `yarn build:preview`, then `yarn deploy:preview` | the branch's Preview, `https://<branch>-khepri-f2f.alex-985.workers.dev` (`/` becomes `-`) |
| `main`, when it changes what the army updater bundles | no build, then `npx wrangler@4.149.0 deploy --config updater/wrangler.jsonc` | the army updater, khepri-army-updater ("The army updater", below) |

A fork's branches aren't built: no preview, as before. Each build is a
check run on its commit, "Workers Builds: khepri-f2f" (the name as
observed), and a comment on its PR; `scripts/preview-url.sh` waits for the
check run and prints the URL.

The site's Worker is khepri-f2f: its commands run at the root, where
wrangler reads `wrangler.jsonc`. The army updater is a Worker of its own
(`updater/wrangler.jsonc`) with a Builds connection of its own, on the
same repository ("The army updater", below).

- `build:production` sets `ARMY_DATA=r2`: R2's live snapshot or nothing.
  It empties `PREVIEW` too, so a `PREVIEW=1` in its environment makes no
  preview's build (with the test copy, which the deploy would refuse).
  Without the key the build stops and the site stays as it was
  (`scripts/army/source.mjs`). It also builds older snapshots as versions
  of the army data (README "Updating the Army data"): the last 11 that
  build, building 23 at most, each one listed and read with the same key
  (Object Read lists too). Each took 5.5-7.2 s in a local build (PR #151);
  Workers Builds hasn't built one yet, as R2 had none to build. An older
  one that doesn't build is left out; the live one failing stops the
  build, and so does R2 failing to answer.
- `build:preview` sets `PREVIEW=1`: the dev tools, and R2's data with the
  key (the live snapshot and the one before it), else the tests' fixture
  with a warning, and the test copy of the live data as one more version
  (README "Updating the Army data").
- `deploy:production` / `deploy:preview` run `wrangler deploy` / `wrangler
  preview` (the version `scripts/crests/config.mjs` pins) with the message
  `<sha7> army <snapshot>`, plus ` +<n> older`, ` +test copy`, `, <m>
  dropped` and `, test copy dropped` when the build made older versions
  or the test copy, or left some out: the commit from
  `scripts/commit.mjs`, which About shows too, and the army data from the
  record each build writes of the data it built
  (`dist-worker/army-source.json`, `scripts/army/source.mjs` `BUILT_FROM`;
  `dropped` there says why each was left out). Production refuses a build
  that record doesn't name as R2's snapshot, the fixture or a folder
  included, and one with the test copy (`scripts/cloudflare/deploy.mjs`).

## Settings

They live in Cloudflare (Worker khepri-f2f > Settings > Build), not in the
repo. This is what they must be; `cf builds workers get <worker tag>` shows
them, secrets left out.

| Setting | Production | Previews (Previews Base) |
| --- | --- | --- |
| Repository, branch | alexrecarey/khepri-f2f, `main` | every other branch: preview builds on |
| Build command | `yarn build:production` | `yarn build:preview` |
| Deploy / Preview command | `yarn deploy:production` | `yarn deploy:preview` |
| Root directory | `/` | `/` |
| Build variables | `CLOUDFLARE_ACCOUNT_ID`; secrets `ARMY_R2_ACCESS_KEY_ID`, `ARMY_R2_SECRET_ACCESS_KEY` (the read-only key on khepri-army the GitHub secrets hold, which also lists raw/ for the older versions) | the same three, so previews show the live data as before, and the version before it |
| Build watch paths | include `*`, exclude nothing: every commit gets a build, which preview-url.sh waits for | the same |
| Build cache, API token | on; the generated build token | the same |
| Deploy hook | one on `main`; its URL is a secret, the owner's and the army updater's (`DEPLOY_HOOK`, which a check POSTs to once it makes a release live, and "Rebuild now" too; README "The army updater") | none |

Each Preview keeps its own copy of the Previews settings, taken when it
was made: a later change (a command, a variable, a rotated R2 key) reaches
only new Previews, unless it is sent through the Builds API with
`?patch_existing_previews=true`. For an existing branch, either patch that
way or delete the branch, so its Preview goes, and push it again.

Node comes from `.nvmrc` (24.21.0) and yarn from `packageManager` in
package.json (3.3.0; the image's default is yarn 4). Builds installs the
packages with it before the build command.

New army data ships by itself while the army updater's auto-live is on: a
check that makes a release live in R2 POSTs to main's hook, and the build
reads it; so does "Make live" on its status page (any kept snapshot, a
rollback included). After `yarn fetch-army --publish` (by hand, the
fallback): `curl -fsS -X POST "$DEPLOY_HOOK"` (main's hook), or "Rebuild
now" on the army updater's status page, rebuilds production from the live
snapshot. How a build the updater asked for ended reaches it as Builds'
events, through an Event Subscription on the queue `khepri-army-builds`
(a Queues setting, not a Builds one: README "The army updater"); one that
failed or was canceled is mailed.
The link-preview rule on the zone is applied by hand after a change to
`scripts/cloudflare/preview-rule.json`: `CLOUDFLARE_API_TOKEN=<a zone token>
node scripts/cloudflare/preview-rule.mjs` (`--check` prints it). Neither
build token can edit the zone's rules, and the rule almost never changes.

## The army updater

The army updater (`updater/`, the Worker khepri-army-updater) has its own
Builds connection: a push to `main` that changes what it bundles deploys
it, with nothing built first. Its settings (Worker khepri-army-updater >
Settings > Build; `cf builds workers get <its tag>`):

| Setting | Value |
| --- | --- |
| Repository, branch | alexrecarey/khepri-f2f, `main` |
| Preview builds | off: a branch's code never runs it, and it has no Previews (`preview_urls: false`, no `previews` block) |
| Build command | none |
| Deploy command | `npx wrangler@4.149.0 deploy --config updater/wrangler.jsonc` (the wrangler `scripts/crests/config.mjs` pins: bump both together) |
| Root directory | `/`, where the site's `wrangler.jsonc` is too (below) |
| Build variables | none: `REPORT_TO` and `DEPLOY_HOOK` are the Worker's secrets, not the build's |
| Build watch paths | include `updater/*`, `src/*`, `package.json`, `yarn.lock`; exclude `src/ui/*`, `*.test.mjs` |
| Build cache | on |
| API token | its own, "khepri-army-updater deploy" (below) |
| Deploy hook | none |

What it bundles, which the watch paths follow: `npx wrangler@4.149.0
deploy --dry-run --metafile` (2027-01-01) lists 92 files: the 23 modules
of `updater/` (its status page's in `updater/page/`), 68 under `src/`
(`army/`, `data/`, `engine/`, `i18n/`, `lib/`, `pipeline/`, `results/`,
`rules/`, `search/`, `state/`; no JSON, and not the engine's WASM) and
valibot, whose version `package.json` and `yarn.lock` hold.
`src/layering.test.mjs` keeps it so: `updater/index.js` loads no `ui/`
module, and no package but valibot (and the runtime's
`cloudflare:email`). Naming those ten folders would be narrower, but the
first import of an eleventh would then deploy nothing, and nothing would
say so. So a push that changes only `src/ui/`, tests or docs deploys
nothing; one that changes `src/share/`, `src/matchup/`, the WASM or the
tests' fixture deploys the same code again, harmless (below). A push with
no file changed, 3000 or more, or 20 commits or more builds all the same
(Builds' rule).

The token: a user token made for it, "khepri-army-updater deploy (Workers
Builds)" (My Profile > API Tokens; Builds takes no account-owned token),
with what the deploys by hand had: Workers Scripts Edit, Queues Edit,
Workers R2 Storage Read and Account Settings Read on the account, and
Workers Routes Edit, DNS Edit and Zone Read on the zone
infinitythecalculator.com alone. Not the one Builds generates, which
reaches every zone and more of the account. Cloudflare says a token that
was edited, deleted or rolled can go stale, and a build then fails with
"has been deleted or rolled": a new token with these permissions,
selected under Settings > Build, fixes it
([troubleshooting](https://developers.cloudflare.com/workers/ci-cd/builds/troubleshoot/#stale-api-token)).

What a deploy does (wrangler 4.149.0, read in its code):

- It lists the queues first: a token that can't read them stops it
  there, with nothing changed. Then it uploads the new version and makes
  it the deployment (`Uploaded khepri-army-updater`), and only then sets
  the triggers: workers.dev off, then the custom domain, the cron and the
  queue consumers, and prints `Current Version ID` last. A failure after
  `Uploaded` (a trigger, "only partially updated", or the queue lookup
  before the consumers) fails the build with the new version live and
  what failed as it was, which is what the config asks unless this push
  changed it in `updater/wrangler.jsonc`: fix the token and retry the
  build.
- It keeps the secrets: a deploy never deletes one. It replaces the
  `vars` with `updater/wrangler.jsonc`'s, so one set in the dashboard is
  lost: they go in that file.
- It makes a new version, so a new `CF_VERSION_METADATA` id: the first
  check after it that finds nothing new checks a failed newest snapshot
  again (README "The army updater"), about 6 s of CPU, and mails only a
  verdict or errors that changed. A deploy of the same code costs that
  one re-check, no more.
- A check or a "Make live" running when it lands goes on with the code
  it began with: Cloudflare says an invocation that has started keeps
  its version. Its report names that version (`code`), so a release
  the old code failed is checked again by the new one on the next day
  with nothing new. If the runtime stops it all the same, the queue
  doesn't retry it (`max_retries` 0) and the next check finishes what
  it left, as for any check stopped (README "The army updater").
- For the minutes between a merge and its deploy, the updater runs main's
  code from before the merge, and the site's build of that merge runs on
  its own: a check meanwhile checks with the older code.

The root directory holds the site's `wrangler.jsonc` (`name:
khepri-f2f`). Cloudflare says the `name` in the root directory's Wrangler
file must match the connected Worker or the build fails, and that Builds
opens a pull request rewriting `name` on a mismatch
([Builds](https://developers.cloudflare.com/workers/ci-cd/builds/),
[automatic pull requests](https://developers.cloudflare.com/workers/ci-cd/builds/automatic-prs/),
[changelog](https://developers.cloudflare.com/changelog/post/2025-02-20-builds-name-conflict/)).
wrangler's own check reads the `--config` file, whose name matches
(4.149.0's `WRANGLER_CI_OVERRIDE_NAME` and `WRANGLER_CI_MATCH_TAG`
checks); whether Builds reads the root's file too is not said, but its
first build (2026-12-31) passed. A pull request from Cloudflare's app that
renames the Worker in `wrangler.jsonc` is closed unmerged: it would point
the site's config at the updater.

Its builds post a check run on main's commits, "Workers Builds:
khepri-army-updater"; `scripts/preview-url.mjs` reads only khepri-f2f's.
They put no event on `khepri-army-builds`, whose Event Subscription names
khepri-f2f alone, and it must stay so: `updater/events.js` reads no
Worker's name, so one of theirs that succeeded on main after a failed ask
would be read as a production build. Nothing measures the
Worker in Builds: `node scripts/updater/measure.mjs` runs on the PR,
before the merge (AGENTS.md).

By hand, the fallback when Builds can't (from a checkout of main, `git
fetch && git switch --detach origin/main`, with `wrangler login` or a
token with the permissions above): `npx wrangler@4.149.0 deploy --config
updater/wrangler.jsonc`. Never from another branch: the updater would run
code main doesn't have until main's next deploy of it. A bad deploy:
roll back to the version id you name, with Rollback on it in the
dashboard's Deployments, or `npx wrangler@4.149.0 rollback <version id>
--message "<why>" --config updater/wrangler.jsonc` (with no id it takes
the version uploaded before the latest, which after a retried build is
not the one that ran before; `--message` skips its prompts). Then fix or
revert on main, as the next push that changes it deploys main again.
Settings > Build > Disconnect stops Builds' deploys; the Worker, its
triggers and its secrets stay as they are, and deploys are by hand again.

## What Cloudflare's docs say (read 2026-12-22)

- Production and previews have their own build command, deploy command and
  variables (`production_settings`, `previews_base_config`):
  [Builds API](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/),
  [configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/).
  Builds sets `WORKERS_CI_COMMIT_SHA` and `WORKERS_CI_BRANCH`. Not
  documented, observed 2026-12-23: a build the deploy hook starts sets
  `WORKERS_CI_COMMIT_SHA` to the branch, `main`, not the commit (a push's
  build sets the sha). `scripts/commit.mjs` uses it only when it is a sha,
  and asks git otherwise. Documented: Builds clones the repository, and
  git is in the image. Not yet observed: `git rev-parse HEAD` answering in
  a hook's build. If it doesn't, the label is `main` and the deploy goes
  ahead, with a warning in the build log.
- Node from `.nvmrc` or `NODE_VERSION`; yarn from `packageManager` or
  `YARN_VERSION`, default 4.18.1; Ubuntu 24.04, no ImageMagick (the crests
  stay in GitHub Actions):
  [build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/).
- A preview build runs `wrangler preview` (4.135.0 or later): a Preview per
  branch, named after it, at `<preview>-<worker>.<subdomain>.workers.dev`,
  always its latest deploy, plus a URL per deploy. Previews don't inherit
  production bindings, and wrangler stops without a `previews` block
  (wrangler.jsonc has one). Each Preview copies `previews_base_config` when
  it is made; changes reach existing ones only with
  `?patch_existing_previews=true` ([Builds API](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/)):
  [Previews](https://developers.cloudflare.com/workers/previews/),
  [configuration](https://developers.cloudflare.com/workers/previews/configuration/).
- On Workers Paid, this account's plan: 500 Previews per Worker, past that
  the least recently deployed goes; 6 builds at once across the account,
  the rest queued. A queued build can outlast `preview-url.sh`'s 10-minute
  wait: it then gives up with `(Workers Builds: queued)`; run it again later:
  [limits](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/).
- Each build posts a check run and a PR comment with the deploy's URL; a
  build that watch paths skip posts neither. Logs are in the dashboard only:
  [GitHub integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/).
  Not documented, observed in December 2026: the check run is named
  "Workers Builds: <worker>" and its details link is the build in the
  dashboard, `.../previews/<preview>/builds/<id>` for a Preview, which
  `scripts/preview-url.mjs` reads the Preview's name from.
- A deploy hook is a URL that builds one branch on a POST, with no other
  credential; at most 10 builds a minute; a POST while one is queued returns
  that build: [deploy hooks](https://developers.cloudflare.com/workers/ci-cd/builds/deploy-hooks/).
  Its answer's `result.build_uuid` is a bare uuid in the example; a hook's
  build is recorded with `build_trigger_source: "deploy_hook"`.
- Read 2026-12-25: an Event Subscription sends a Worker's builds' events to
  a queue, as `{type, source, payload, metadata}`: the types
  `cf.workersBuilds.worker.build.started`, `.succeeded`, `.failed` and
  `.canceled`, the source `{type: "workersBuilds.worker", workerName}`, and
  `payload.buildUuid` (`build-<uuid>` in the examples),
  `payload.buildTriggerMetadata.branch` and `.buildTriggerSource`. No field
  says production or preview; previews' builds are the same Worker's.
  Read 2027-01-01: each example's payload also has `createdAt`,
  `initializingAt`, `runningAt` and `stoppedAt`, ISO times (`stoppedAt`
  null in `build.started`'s); the page describes no field of a payload.
  For a build it didn't ask for that succeeded, the updater reads
  `branch`, `createdAt` and, to show it, `stoppedAt`
  (`updater/events.js`). No real event's have been seen: the updater
  logged only an event's id and outcome. It now logs why it doesn't count
  such a build, what it read included.
  That `build-<uuid>` is the hook's `build_uuid` is not said, only what the
  two examples suggest. The wrangler command is `queues subscription create
  <queue> --source <type> --events <types> --worker-name <worker>`; its
  help (4.149.0) lists `workersBuilds.worker` among `--source`'s values and
  says `--events` takes short names ("pushed, not cf.artifacts.repo.pushed"),
  so `build.failed` for Workers Builds, not yet tried:
  [event schemas](https://developers.cloudflare.com/queues/event-subscriptions/events-schemas/),
  [managing subscriptions](https://developers.cloudflare.com/queues/event-subscriptions/manage-event-subscriptions/),
  [wrangler](https://developers.cloudflare.com/queues/reference/wrangler-commands/).
  A queue delivers at least once, rarely twice, in best-effort order; a
  message retried past `max_retries` with no dead letter queue is deleted:
  [delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/),
  [batching and retries](https://developers.cloudflare.com/queues/configuration/batching-retries/).
- The build cache keeps the package manager's global cache; yarn 3 keeps
  packages in the project (`.yarn/cache`), so each build downloads them:
  [build caching](https://developers.cloudflare.com/workers/ci-cd/builds/build-caching/).
  A build has 20 minutes; builds and logs are kept 90 days.

Read 2026-12-31, for the army updater's connection:

- Watch paths: a push's paths that match an exclude are dropped, and it
  builds if any left matches an include; `*` matches zero or more
  characters, at a rule's start or end. A push of no files, 3000 files or
  more, or 20 commits or more builds whatever its paths:
  [build watch paths](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/).
  Preview builds are a checkbox, "Enable Preview Builds", under Branch
  control: [build branches](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/).
- The build command is optional, and Builds installs the packages itself
  (`SKIP_DEPENDENCY_INSTALL` turns that off):
  [configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/),
  [build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/#skip-dependency-install).
  That it installs them with no build command is not said; the first
  build's log (2026-12-31) shows it does.
- Only user tokens are supported, and the generated one's permissions:
  [API token](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#api-token).
  The API reference accepts Workers Scripts Edit (or Queues Edit) to
  update a queue consumer, and Workers Scripts Edit to attach a custom
  domain: [consumers](https://developers.cloudflare.com/api/resources/queues/subresources/consumers/methods/update/),
  [domains](https://developers.cloudflare.com/api/resources/workers/subresources/domains/methods/update/).
  wrangler sets a custom domain through
  `/workers/scripts/<name>/domains/records`, which the reference doesn't
  list; that it takes the same is not said. Permission names:
  [API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/).
- "Secrets are never deleted by a deployment", and a deploy replaces the
  `vars` unless `--keep-vars`:
  [wrangler deploy](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy),
  [source of truth](https://developers.cloudflare.com/workers/wrangler/configuration/#source-of-truth).
- "Requests already executing can continue running the version that
  accepted them. Deploying new code does not update code in an
  invocation that has already started":
  [in-flight requests](https://developers.cloudflare.com/workers/versions-and-deployments/deployment-management/#in-flight-requests).

Read 2026-12-31, for a path the assets don't have (`worker/fallback.js`):

- With `single-page-application` and `run_worker_first` as a list, such a
  path gets index.html without the Worker (wrangler 4.149.0's router:
  `canFetch` keeps the fallback under `has_static_routing`), and under
  `/assets/` `_headers`' year: a page of another version asking for its
  files kept that as the file ([version skew](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)).
  With no `not_found_handling`, a file is served without the Worker and
  any other path goes to it, whatever the method: [Worker script](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/).
  Only those are billed Worker requests: [billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/).
- `env.ASSETS.fetch()` answers as the assets do, `_headers` rules included
  (the 4.149.0 asset worker attaches them to every answer); the docs exempt
  only "responses generated by your Worker code":
  [headers](https://developers.cloudflare.com/workers/static-assets/headers/).

## Cutover (once; delete this section after it)

Never both systems deploying main, and production never down. Until this
PR merges, main has no `build:production` script: a Builds production build
of main fails at that command and deploys nothing, while deploy.yml keeps
deploying main. After the merge, main has no deploy.yml. Merge no other PR
between steps 1 and 3, and never start a production build of another
branch (`cf builds create --branch <not main>` deploys it to production).

1. **Connect.** Install Cloudflare's GitHub app with access to this repo,
   then connect the Worker with the settings above, no deploy hook yet.
   *Passes when* `cf builds workers get <tag>` shows the commands above and
   `previews_enabled: true`, and any build of main so far failed and
   deployed nothing (at the install, on yarn 4, or at `yarn
   build:production`, which main doesn't have yet). Other PRs' branches fail
   their preview build the same way until they are rebased: expected.
2. **Preview.** Push this PR's head to a scratch branch: `git push origin
   <head sha>:refs/heads/builds-smoke`. *Passes when* its check run is green;
   the log shows `yarn@3.3.0` and `nodejs@24.21.0`, `Army data: snapshot
   <id>` and the message `<sha7> army <id>`; `scripts/preview-url.sh` at
   that commit prints `https://builds-smoke-khepri-f2f.alex-985.workers.dev`;
   there the app loads, About shows the commit and the live data's date,
   `?debug=touch` works, `/crests/<slug>` is an image and `/s?<setup>` is
   the card. If a setting was wrong: fix it, then delete the branch
   (`git push origin :builds-smoke`, which deletes its Preview, made with
   the old settings) and push it again, or patch the Preview through the
   Builds API with `?patch_existing_previews=true` (Settings above).
   Otherwise keep the branch until step 4: it holds the PR's head commit,
   so `preview-url.sh` on the PR's branch may pick its build, whose URL
   answers 404 once the branch and its Preview are deleted. Delete it
   after step 4.
3. **Merge** this PR (rebase). *Passes when* the push to main runs `test`
   and no `deploy` in Actions, and Builds starts a production build.
4. **Production.** *Passes when* that build is green; the Worker's newest
   deployment (dashboard > Deployments) has the message `<main sha7> army
   <id>`, the id `npx wrangler@4.149.0 r2 object get khepri-army/live.json
   --pipe --remote` names; infinitythecalculator.com shows the commit in
   About, no dev tools, crests, and link previews. *If the build fails*,
   nothing was deployed: the site still runs deploy.yml's last version.
   Fix the setting the log points at and retry the build from its page
   in the dashboard. Roll back to GitHub Actions (below) only if it can't
   be fixed.
5. **Deploy hook.** Create it: Settings > Builds > Deploy Hooks, branch
   `main` (or `cf builds deploy-hooks create`); keep its URL as a secret.
   POST to it once. *Passes when* the answer has a `build_uuid`, the build
   list says it came from the hook, and it deploys main again, same message.
6. **Next PR.** *Passes when* `scripts/preview-url.sh` on its branch prints
   its Preview URL.

The GitHub secrets stay: the crests workflow and the rollback use them. The
old `pr-<N>` preview aliases stay on old versions, harmless.

## Rollback

- Before the merge: disconnect Builds (Settings > Build > Disconnect).
  Nothing else changed: deploy.yml still deploys main.
- A bad production deploy: dashboard > Deployments > Rollback to the
  previous version (or `npx wrangler@4.149.0 rollback`). No build needed.
- Back to GitHub Actions: disconnect Builds first, so the two never both
  deploy main. Then revert this PR's commits on a branch (deploy.yml and
  the old preview-url.sh come back) and merge it: the push to main runs
  deploy.yml, which deploys main with the repo secrets. *Passes when* that
  run is green and the newest deployment's message is its `<sha7> army <id>`.
