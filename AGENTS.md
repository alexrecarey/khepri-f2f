# khepri-f2f

Infinity N5 face-to-face dice calculator. Static React/Vite app; the dice run
in a web worker on khepri's engine compiled to WebAssembly (engine-rs/, Rust on
the icepool-rs crate, built by `yarn build:engine` into src/engine/wasm/, which is
committed). There is no Python: the WASM must match engine.golden.json, the
results of the Python engine it replaced (kept as a fixed reference), and the
dice rules are tested in engine-rs/tests (`cargo test`). Layout and dependency
rules are in README.md ("How it's put together").

CLAUDE.md is a symlink to this file, so every agent reads the same text:
edit AGENTS.md, never replace the link with a copy.

## Commands

- Node 24 LTS (`.nvmrc`, Volta pin); `yarn` installs (yarn 3.3.0; packages come from the registry, `.yarn/cache` is not committed)
- `yarn test` — type check + JS tests (`node --test` over src/ and worker/, including the WASM engine against
  engine.golden.json) + engine tests (`cargo test` in engine-rs/; needs rustup)
- `yarn typecheck` / `yarn test:js` / `yarn test:engine` — one part only (`typecheck` = `tsc --noEmit` over src/ and worker/, strict, JSDoc-typed; `tsconfig.json`).
  The tests run under `tsconfig.tests.json`, strict but without `noImplicitAny`: fixtures pass the minimum a function reads (Alex, 2026-10-24)
- `yarn build` — production build (CI runs this too)
- `yarn build:engine` — rebuild src/engine/wasm/ from engine-rs/ (rustup + wasm-pack); commit the output.
  Only needed when engine-rs/ changes; a test fails if it changed without a rebuild
- `yarn dev` — dev server

## Working conventions

- One branch per feature off `dev`; its PR goes into `dev`
  (`gh pr create --base dev`: GitHub's default branch is still `main`).
  PRs are rebase-merged.
- `main` is production (infinitythecalculator.com). Alex merges `dev` into
  `main` by hand, and that merge is the release. Never commit to `main` or
  `dev` directly.
- Keep the short "why" comments when refactoring.
- `scripts/fetch-army.mjs` needs network access to api.corvusbelli.com.

## Every change gets a preview URL

Alex tests on Cloudflare preview deploys, not on a local machine. So for any
change, without being asked:

1. Work on a feature branch off `dev` (never commit to `main` or `dev`),
   commit and push.
2. Open a PR into `dev` (a draft is fine) if the branch has none; previews
   are only built for PRs, whatever their base (`.github/workflows/deploy.yml`).
   A push to `dev` deploys nothing; a push to `main` deploys production.
3. Run `scripts/preview-url.sh` after each push. It waits for the preview of
   the pushed commit and prints the URL.
4. End your reply with that URL and the short commit hash it was built from.
   The URL is stable per PR (`https://pr-<PR#>-khepri-f2f.alex-985.workers.dev`)
   but only shows your change once the script succeeds for that commit.
   If the build fails, say so and link the workflow run instead.

# Code quality rules

Rules for anyone (human or agent) changing this repo. They come from the
calculator-redesign review (PR #42); each one guards against a bug or a cost
that review found. Layout: README.md; commands: above.

## Layering
- Dependencies point one way: `ui -> state -> rules -> army`, with
  `engine/params.js` as the contract for calculator params. `rules/`, `army/`,
  `search/`, `engine/`, `results/`, `lib/` and `i18n/` never import from `ui/`
  or `state/`; `state/` never imports from `ui/` or `search/`; `engine/` never
  imports from `rules/`; nothing outside `ui/` imports from `ui/` (the Worker
  reads `results/`, not components). `src/layering.test.mjs` fails on a
  violation: fix it by moving code, not by exempting the import.
- Rules logic is pure and lives in `src/rules/` (or `state/matchupView.js` /
  `state/classicView.js` for what a screen shows). Components render; they
  don't decide which MODs apply, which inputs show, or which weapon is default.
- Small shared helpers (short unit name, Lieutenant, non-lethal weapon...) are
  written once, next to the data they read (`src/army/`), and imported.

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
- Numbers from the rules or the engine are named constants (`MOD_CAP`,
  `LIMITS`, `COVER_BS_MOD`...), never typed again elsewhere.
- Never classify things by their display label (`label.startsWith(...)`).
- State stores what the player chose, not what can be derived (default
  weapons, summaries, results).
- What crosses a boundary from outside (URL, localStorage, `?card=`) is
  defined once as a valibot schema next to its data (`engine/params.js`,
  `state/schema.js`, `share/card.js`); `types.js` infers the typedef from it
  and `lib/parse.js` `parseOr` is the one parse policy (never throw; a bad
  field falls back to its default, the rest is kept). No hand-written check
  beside a schema.
- Write the rule in GAME_RULES.md when Alex rules on it.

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
  under the PWA precache limit.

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
  used them. Don't keep "maybe later" code paths.
- Dev and preview-only tools (fixtures, debug overlays) are gated on
  `import.meta.env.DEV || __PREVIEW__` and never write to the user's storage.

## Tests
- Pure logic gets `node --test` tests next to it. Property tests are good, but
  every rule interaction that matters (ARM=0 x Dodge, MOD cap, immunities...)
  also gets a deterministic case.
- Bug fixes come with a test that fails without the fix.
- Generated files (`src/search/index.json`, `src/army/army.json`) are checked
  in CI against their sources.
- `yarn test:js` and `yarn build` pass before every commit.

## Comments
- Short files, short "why" comments. Keep them when refactoring; adapt the
  wording, don't drop the reason.

# Reference

## Hosting

Cloudflare Workers (`wrangler.jsonc`, `worker/index.js`): the build as static
assets plus the unit crests from the R2 bucket `khepri-crests` at
`/crests/<slug>` (SVG, or a lossless WebP for the few over 60 KB). `yarn
crests` keeps R2 in step with army.json (`scripts/crests/sync.mjs`; needs
`wrangler login` and ImageMagick). `infinitythecalculator.com` is a custom
domain on that Worker; `www` 301s to the apex (a redirect rule on the
Cloudflare zone). `n4.infinitythecalculator.com` is the frozen N4 edition: the separate static
Worker `khepri-f2f-n4`, deployed by hand from branch `n4` (`cloudflare/`).
DNS is on Cloudflare; nothing is on Netlify any more. Link previews: a URL
rewrite rule on the zone sends link-preview bots asking for `/?<setup>` to
`/s`, where the Worker works out the matchup's card
(`scripts/cloudflare/preview-rule.mjs`, applied by the deploy workflow on
main; it doesn't exist on workers.dev previews, so test those at
`/s?<setup>`).

## Claude cloud sessions

`scripts/claude-cloud-setup.sh` runs on SessionStart when
`CLAUDE_CODE_REMOTE=true` and installs yarn deps, the engine's Rust toolchain and crates (for `cargo test`),
and pinned wasm-pack and binaryen builds (for `yarn build:engine`; the wasm-pack version is the one
src/engine/wasm/BUILD.json records).
