# khepri-f2f

Infinity N5 face-to-face dice calculator. Static React/Vite app; the dice run
in a web worker on khepri's engine compiled to WebAssembly (engine-rs/, Rust on
the icepool-rs crate, built by `yarn build:engine` into src/engine/wasm/, which is
committed). There is no Python: the WASM must match engine.golden.json, the
results of the Python engine it replaced (kept as a fixed reference), and the
dice rules are tested in engine-rs/tests (`cargo test`). Layout and dependency
rules are in README.md ("How it's put together").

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

## Code quality rules

@AGENTS.md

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
