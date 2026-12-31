# khepri-f2f

Infinity N5 face-to-face dice calculator. Static React/Vite app; the dice run
in a web worker on khepri's engine compiled to WebAssembly (engine-rs/, Rust on
the icepool-rs crate, built by `yarn build:engine` into src/engine/wasm/, which is
committed). There is no Python: the WASM must match engine.golden.json, the
results of the Python engine it replaced (kept as a fixed reference), and the
dice rules are tested in engine-rs/tests (`cargo test`). Layout and dependency
rules are in README.md ("How it's put together").

This file is for anyone (human or agent) changing the repo. CLAUDE.md is a
symlink to it, so every agent reads the same text: edit AGENTS.md, never
replace the link with a copy. How we write code here, with examples and the
checklist to run before a PR: STYLE.md. The game rulings the code relies on:
GAME_RULES.md.

## Commands

- Node 24 LTS (`.nvmrc`, Volta pin); `yarn` installs (yarn 3.3.0; packages come from the registry, `.yarn/cache` is not committed)
- `yarn test` — type check + JS tests (`node --test` over src/, worker/ and updater/, including the WASM engine against
  engine.golden.json) + engine tests (`cargo test` in engine-rs/; needs rustup)
- `yarn typecheck` / `yarn test:js` / `yarn test:engine` — one part only (`typecheck` = `tsc --noEmit` over src/, worker/ and updater/, strict, JSDoc-typed, `noUnusedLocals`; `tsconfig.json`).
  The tests run under `tsconfig.tests.json`, strict but without `noImplicitAny`: fixtures pass the minimum a function reads (Alex, 2026-10-24).
  It also turns `noUnusedLocals` off, for now, for the tests, scripts/, the skills' scripts and vite.config.js (34 unused names to clean up first)
- `yarn build` — production build (CI runs this too). It needs to be told
  its army data: the R2 key, or `ARMY_DATA` (`ARMY_DATA=fixture yarn build`
  for the tests' data); `yarn dev` falls back to the fixture by itself
- `yarn build:production` / `yarn build:preview`, then `yarn deploy:production` /
  `yarn deploy:preview` — what Workers Builds runs for main and for every other
  branch (docs/workers-builds.md); the production build reads only R2
- `yarn build:engine` — rebuild src/engine/wasm/ from engine-rs/ (rustup + wasm-pack); commit the output.
  Only needed when engine-rs/ changes; a test fails if it changed without a rebuild
- `yarn dev` — dev server
- `yarn fetch-army` — download the Army files as a snapshot and check it
  (README "Updating the Army data"; `--offline`, `--publish`, `--fixture`).
  Needs network access to api.corvusbelli.com. `yarn crests` is a separate
  step: it uploads the live data's new unit crests to R2, and the crests
  workflow runs it daily.
- `node scripts/updater/measure.mjs` — the army updater's check, and a
  "Make live", in workerd (wrangler dev and its local R2, no account) on
  `.cache/army`'s snapshot:
  peak heap, CPU, peak RSS, subrequests and bytes downloaded, against a
  Worker's limits. Run it on a PR that changes what the updater runs
  (`updater/`, `src/pipeline/`, the invariants), before the merge: the
  merge deploys the updater, and nothing measures it after. Edit none of
  those files while it runs (wrangler reloads)
- The app's army data is built from a snapshot of the Army files: the live
  one in the R2 bucket khepri-army when the environment has its read key
  (`ARMY_R2_ACCESS_KEY_ID`, `ARMY_R2_SECRET_ACCESS_KEY`,
  `CLOUDFLARE_ACCOUNT_ID`), or the one `ARMY_DATA` names
  (`scripts/army/source.mjs`); `ARMY_DATA=fixture` builds from the tests'
  fixture `src/army/army.json`, which changes only on purpose
  (`yarn fetch-army --fixture`). Without either, only `yarn dev` and PR
  previews (`PREVIEW=1`) fall back to the fixture; any other build stops.
  Production always builds from R2.

## Branches, pull requests and history

- One branch per feature.
- `main` is production (infinitythecalculator.com). Alex merges each PR, and
  that merge is the release. Never commit to `main` directly. An Army data
  release is not a merge: the army updater (`updater/`) looks for one
  daily, mails Alex a report and, while auto-live is on (Resume on its
  status page), makes one that passes every check live in R2 and asks
  main's deploy hook for the production build that ships it; one whose
  checks failed is checked again once the updater's code changed (a
  redeploy), on a day with nothing new. "Make live"
  on its status page makes any snapshot R2 keeps live again, checked
  with today's code first, which is how a release goes out while
  auto-live is paused, and how to roll one back (an older one pauses
  auto-live). Alex can still publish a snapshot by hand (`yarn fetch-army
  --publish`, from a checkout of main, then "Rebuild now"), the fallback
  when the updater can't. The crests workflow uploads any new crests
  within a day.
- One change per PR. Everything in the diff is in the description; an
  unrelated fix or feature is its own PR. Product changes (what the picker
  lists, how it sorts) are agreed with Alex before the PR.
- Fill every section of the PR template (`.github/pull_request_template.md`),
  including which screens the change reaches.
- Every commit is a good tree: no file added in one commit and deleted in
  the next, no caches or binaries (`.yarn/cache`). Squash fixups before
  review: with rebase-merge, every commit lands on `main`.
- Alex merges; never merge your own PR, and never as a merge commit.
  PRs are rebase-merged, with one exception: when a contributor's PR needs
  changes, the maintainer (or an agent working for him) pushes commits onto
  that PR's branch (never a force-push) and squash-merges it. No replacement
  PR.

### Before opening a PR

Run STYLE.md "Before you open a PR" over `git diff main...` and fix what it
finds, then `gh pr create`.

### Reviewing a contributor's PR

Read the diff against this file and STYLE.md's checklist; grep for every new
condition, helper and constant to see whether it already existed. Report
each finding with file:line, the rule it breaks and what it should be, split
into behaviour fixes and cleanups (as #117 and #118 were). Check that the
description covers the whole diff and every new ruling is flagged for Alex
(see "Rulings" below).

### Every change gets a preview URL

Alex tests on Cloudflare preview deploys, not on a local machine. So for any
change, without being asked:

1. Work on a feature branch (never commit to `main`), commit and push.
2. Open a PR (a draft is fine) if the branch has none. Workers Builds builds
   a preview of every branch pushed to this repo (not a fork's) and comments
   it on the PR; a push to `main` deploys production (docs/workers-builds.md).
3. Run `scripts/preview-url.sh` after each push. It waits for the preview of
   the pushed commit and prints the URL.
4. End your reply with that URL and the short commit hash it was built from.
   The URL is stable per branch
   (`https://<branch>-khepri-f2f.alex-985.workers.dev`, `/` as `-`) but only
   shows your change once the script succeeds for that commit. If the build
   fails, say so and give the link the script prints (the build's log in
   the Cloudflare dashboard).

# Code quality rules

Each rule guards against a bug or a cost a review found: the
calculator-redesign review (PR #42) and the review of the October-November
contributor PRs (#117, #118).

## Before you write
- Search before you write a condition, helper or constant: grep the kind
  check (`kind === 'dodge'`), the number, the skill or the word. Most review
  findings are a second copy of something that already existed
  (`isEvasion`, `TEAM_SIZE.HARIS`, `saveAttribute`, `extraNumbers`).
- A feature reaches every way into and out of a roll:
  Matchup, Classic, share card, saved roll, Settings, Worker card
  (the card the Worker works out from a setup, `worker/setupCard.js`, tested
  at `/s?<setup>`). Every caller of a function you change passes what you
  added. Say in the PR which ones it doesn't touch and why.
- A change that widens `engine/params.js` (a new AMMO key, a bigger LIMIT)
  or `state/schema.js` (a new field) changes the URL and saved rolls: say
  so in the PR.

## Layering
- Dependencies point one way: `ui -> state -> rules -> army`, with
  `engine/params.js` as the contract for calculator params. `rules/`, `army/`,
  `search/`, `engine/`, `results/`, `lib/` and `i18n/` never import from `ui/`
  or `state/`; `state/` never imports from `ui/` or `search/`; `engine/` never
  imports from `rules/`; nothing outside `ui/` imports from `ui/` (the Worker
  reads `results/`, not components); `state/` and every layer below it never
  import from `data/`, which checks the army with them. `src/pipeline/` (the
  army data's build) is run only by `scripts/` and `updater/` (the army
  updater Worker): the app and the site's Worker (`worker/`) never import
  it, and nothing in `src/` or `worker/` imports `updater/` (only its
  measuring script in `scripts/updater/` does).
  `src/layering.test.mjs` fails on a
  violation: fix it by moving code, not by exempting the import.
- Rules logic is pure and lives in `src/rules/` (or `state/matchupView.js` /
  `state/classicView.js` for what a screen shows). Components render; they
  don't decide which MODs apply, which inputs show, or which weapon is default.
- Small shared helpers (short unit name, Lieutenant, non-lethal weapon...) are
  written once, next to the data they read (`src/army/`), and imported.
- Code that only `scripts/` uses (and its own test) lives in `scripts/`;
  `src/` holds what the app, the Workers and the tests run.

## Functional at the boundary
- A function never writes to its inputs (the army, the state, a side, a
  weapon): it returns a new value (`{...x, weapon}`).
  `src/state/purity.test.mjs` runs on deep-frozen inputs; a new pure entry
  point (a view, a `results/` function) is added there.
- Build a value in one go; don't patch it after it's built (a loop that
  rewrites `inputs.arm` at the end is the rule written twice). Builders
  return their lines; nothing is pushed into a shared list.
- Local `let`, loops and Map building inside a function are fine.

## One source of truth
- Each game rule is one function or constant in `src/rules/`. The engine input
  (`deriveInputs`) and the "How the dice were built" ledger both call it; the
  ledger never re-implements a rule. A new rule = a helper + both call sites.
- A chip (or any option offered only when it matters) has one `...Helps`
  in `src/rules/` that says when it can change the pick; the view shows the
  chip from it and the MOD is built on it. Never restate the condition beside
  it (`immAChip: kind === 'dodge'`): the chip and the roll would drift apart.
- Bracketed values (`Silent (-6)`, `Dodge (+3)`, `BS Attack (-3)`) are read
  with `extraNumbers` (`src/army/traits.js`), never with a hand-written loop.
- Numbers and names from the rules or the engine are named constants
  (`MOD_CAP`, `LIMITS`, `COVER_BS_MOD`, `TEAM_SIZE`, `SKILL_NAME`...), never
  typed again elsewhere. Export the table rather than copy a value from it.
- A weapon is named only by `weaponName` (`src/army/names.js`; the rules'
  notes by `weaponNameMsg`; a loadout's weapon before it is fired, in the
  picker and the "not rolled" warning, by `loadoutWeaponName` /
  `loadoutWeaponNameMsg`): the
  loadout's ammo, the chart's name and the fire mode (the word its mode
  button says), in the language's order. Nothing else reads a weapon's
  `name` / `en` to show it (`src/army/names.test.mjs` checks).
- Never classify things by their display label (`label.startsWith(...)`,
  `hit.parent` as "is Team-Ops", two rendered strings compared): carry a
  flag or a key.
- State stores what the player chose, not what can be derived (default
  weapons, summaries, results).
- What crosses a boundary from outside (URL, localStorage, `?card=`) is
  defined once as a valibot schema next to its data (`engine/params.js`,
  `state/schema.js`, `share/card.js`); `types.js` infers the typedef from it
  and `lib/parse.js` `parseOr` is the one parse policy (never throw; a bad
  field falls back to its default, the rest is kept). No hand-written check
  beside a schema. The exception is what a build reads to make the app's
  data: the Army snapshot's `live.json`, manifest and files
  (`src/pipeline/snapshot.js`, beside the keys). Their schemas throw with
  the key and what is wrong, and the build stops: a default in place of
  the data would ship.

## Rulings
- Every game rule the code relies on is a line in GAME_RULES.md. A ruling
  (a reading where the wiki is unclear or silent) says who made it and when:
  Alex's read `(Alex, <date>)`, in GAME_RULES.md and in the code comment
  that states the rule.
- A contributor may add or change a ruling, flagged on its line and in the
  code comment as `(proposed by <name>, <date>, awaiting Alex)`, and ticks
  the rulings box in the PR template. Alex replaces the flag with
  `(Alex, <date>)` when he confirms. Never record a ruling under your own
  name alone: rulings have gone wrong that way before.

## Async and data loading
- A cached lazy promise (`x ??= import(...)`) resets on rejection so the next
  use retries, and the UI shows an error instead of loading forever.
- Engine replies are matched to the latest request before they touch state;
  older replies are dropped. Don't run the engine for an incomplete setup.
- Code that needs the army data handles it not being loaded yet.

## Performance
- Selectors return slices or primitives; derive with `useMemo` on slices.
- Derive once per screen and pass the result down; keep hover/drag state in
  the smallest component that needs it.
- No linear `find` over all units/rows per rendered row: build a Map once.
- Long lists are capped (or virtualised).
- Watch the main chunk (`yarn build`): don't ship disabled SDKs, whole icon
  packs, or dependencies nothing imports. Big data stays in lazy chunks and
  under the PWA precache limit (`src/lib/precache.js`; a release's army
  chunk is held to it by `army/invariants.js` `armyChunkProblems`).

## Components and CSS
- Components stay under ~200 lines; behaviour goes in hooks, repeated JSX in
  small shared components.
- Colours, sizes that must agree, and z-layers are CSS custom properties in
  src/ui/styles/tokens.css; no hex values in JSX or rules. Styles live in
  one file per area under src/ui/styles, imported by app.css in cascade
  order. Styles go in CSS, not `style={{}}`
  (only for values computed at runtime).
- Interactive things are `<button>`s (or have role + keyboard handlers);
  dialogs move focus in and give it back; lists driven by the keyboard scroll
  the active row into view.
- Gesture code handles cancel and multi-touch and clears its timers.

## Dead code and dev tools
- Delete code, files, tests and dependencies together with the feature that
  used them. Don't keep "maybe later" code paths, fallbacks that can't be
  reached, or lookups only a test uses. `yarn typecheck` (`noUnusedLocals`)
  fails on an unused variable or import in src/, worker/ and updater/ (not yet in the
  tests, scripts/ or vite.config.js: `tsconfig.tests.json`).
- Dev and preview-only tools (fixtures, debug overlays) are gated on
  `import.meta.env.DEV || __PREVIEW__` and never write to the user's storage.

## Tests
- Pure logic gets `node --test` tests next to it. Property tests are good, but
  every rule interaction that matters (ARM=0 x Dodge, MOD cap, immunities...)
  also gets a deterministic case. A new chip or State gets a case with each
  existing chip that touches the same roll (No LoF x Smoke zone).
- A rule that reads army data, or a bound it must fit (`LIMITS`), gets a
  sweep over army.json that checks the invariant: a pure `...Problems(army)`
  check in the `invariants.js` of the layer it needs (army/, rules/, data/),
  listed in `data/invariants.js` CHECKS (fetch-army and every build run them
  all, before the data is used), and a test that runs it on army.json (the
  tests' fixture) and on a broken copy it must report. The line: a sweep is a check when some change
  to the data can make it fail (the broken copy shows one); a sweep only a
  code change can fail (two code paths that agree by construction, pinned
  values) stays a test.
- A search change adds its queries, and the ones it could make worse, to
  `src/search/eval/hard-cases.json`.
- Bug fixes come with a test that fails without the fix.
- A refactor pins the behaviour first (a "Tests: pin ..." commit that passes
  before and after) and shows in the PR that nothing changed.
- What the build can make from the army data is made by the build, not
  committed (army.json and the names from a snapshot of the Army files,
  the search indexes: `vite.config.js` `armyModules`, `scripts/army/source.mjs`,
  `src/search/indexes.js`), so it can't go stale. A generated file that is
  committed has a CI check in `.github/workflows/test.yml` that validates it
  (the tests' fixture `src/army/army.json`: `src/army/pipeline.test.mjs`).
  A PR that adds a generated file adds its check.
- `yarn test:js` and `ARMY_DATA=fixture yarn build` pass before every commit.

## Comments
- Short files, short "why" comments. Keep them when refactoring; adapt the
  wording, don't drop the reason.
- When code changes, the comments above it change with it (a file's header
  too).

# Reference

## Hosting

Cloudflare Workers (`wrangler.jsonc`, `worker/index.js`), deployed by
Workers Builds from main, and to a Preview from every other branch
(docs/workers-builds.md: its settings, the deploy hook, rollback): the
build as static assets (the older army versions' files under `/army/`
through the Worker, so that a missing one is a 404: `worker/armyFiles.js`;
a path the assets don't have goes to the Worker, which answers index.html,
or under `/assets/` a 404: `worker/fallback.js`)
plus the unit crests from the R2 bucket `khepri-crests` at
`/crests/<slug>` (SVG, or a lossless WebP for the few over 60 KB). `yarn
crests` keeps R2 in step with the army data a build reads, R2's live
snapshot (`scripts/crests/sync.mjs`; needs `wrangler login`, the army data's
read key or `ARMY_DATA`, and ImageMagick); `.github/workflows/crests.yml`
runs it daily. `infinitythecalculator.com` is a custom
domain on that Worker; `www` 301s to the apex (a redirect rule on the
Cloudflare zone). `n4.infinitythecalculator.com` is the frozen N4 edition: the separate static
Worker `khepri-f2f-n4`, deployed by hand from branch `n4` (`cloudflare/`).
DNS is on Cloudflare; nothing is on Netlify any more. Link previews: a URL
rewrite rule on the zone sends link-preview bots asking for `/?<setup>` to
`/s`, where the Worker works out the matchup's card
(`scripts/cloudflare/preview-rule.mjs`, applied by hand after a change to
`preview-rule.json`; it doesn't exist on workers.dev previews, so test those at
`/s?<setup>`).

The army updater is a Worker of its own, `khepri-army-updater`
(`updater/wrangler.jsonc`): a daily Cron Trigger, the R2 bucket
`khepri-army` (it writes `raw/`, `reports/`, `updater/state.json`,
`updater/live-log.json`, `updater/deploy.json`, `updater/switch.json`,
and `live.json` when it makes a release, or a snapshot "Make live"
names, live), Email Routing for its reports (the recipient is the secret
`REPORT_TO`), the queue `khepri-army-checks` its "Check now" and "Make
live" run on, the queue
`khepri-army-builds` an Event Subscription puts Workers Builds' events of
the site's builds on (a build it asked for that fails or is canceled is
mailed), main's deploy hook that a
check making a release live, "Make live" and "Rebuild now" POST to (the secret
`DEPLOY_HOOK`), and a status page on
`army-updater.infinitythecalculator.com` behind Cloudflare Access (whose
token the Worker checks too). On Workers Paid; Workers Builds deploys it
from main, on a push that changes what it bundles, never from another
branch (its own connection: docs/workers-builds.md "The army updater");
by hand is the fallback (README "The army updater").

## Claude cloud sessions

`scripts/claude-cloud-setup.sh` runs on SessionStart when
`CLAUDE_CODE_REMOTE=true` and installs yarn deps, the engine's Rust toolchain and crates (for `cargo test`),
and pinned wasm-pack and binaryen builds (for `yarn build:engine`; the wasm-pack version is the one
src/engine/wasm/BUILD.json records).
