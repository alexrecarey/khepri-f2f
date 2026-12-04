<!-- Base: dev (`gh pr create --base dev`), never main. Alex merges; don't
     merge your own PR. Run STYLE.md "Before you open a PR" on your diff first. -->

## What changes for the player
<!-- One or two sentences. A behaviour change: a before/after figure
     ("Immobilize-A 22.6% -> 19.7%"). A refactor: "nothing on screen" and
     how you checked. -->

## Items
<!-- One bullet or section per change. Anything in the diff that isn't
     here doesn't belong in this PR. -->

## Screens this reaches
<!-- Tick what this touches; say why for anything it should touch but doesn't. -->
- [ ] Matchup
- [ ] Classic
- [ ] Share card
- [ ] Saved roll
- [ ] Settings
- [ ] Worker card (`/s?<setup>`)
- [ ] URL or saved-state schema (`engine/params.js`, `state/schema.js`)

## Rulings
- [ ] This PR adds or changes a ruling in GAME_RULES.md (flagged
      `(proposed by <name>, <date>, awaiting Alex)`)
<!-- List each new or changed ruling, and Alex's rulings this relies on,
     with their dates. -->

## Data and generated files
<!-- New or regenerated files, and the CI check that covers each. -->

## Checks
- [ ] `yarn typecheck`
- [ ] `yarn test:js` (layering with no new exemption)
- [ ] `yarn test:engine` (if engine-rs/ changed)
- [ ] `yarn build`
- [ ] Commits squashed: no caches, binaries or add-then-delete files
- [ ] Preview: <!-- URL and short hash from scripts/preview-url.sh -->

## Worth a hard look
