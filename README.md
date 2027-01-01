# Infinity Face Off
### an Infinity the Game N4 expected wounds calculator

[Infinity Face Off](https://infinitythecalculator.com) is small web app that allows
players of Infinity the Game to quickly calculate the expected outcome
of a face to face roll. It is intended to be used to evaluate profiles
and for new players to get of feel of the often unintuitive face 2 face
roll probabilities. 

It's a static, single page application written in Javascript using react. 
The site does not require any backend other than a webserver to serve the files.
The actual die probability rolls are done using the incredible
[icepool](https://github.com/HighDiceRoller/icepool) library: in the browser,
through [icepool-rs](https://github.com/alexrecarey/icepool-rs), its Rust port
compiled to WebAssembly, which gives exactly the same results as Python
icepool.

# Installing

I use [volta](https://volta.sh/) to sync versions of node and yarn. Once
that is installed, a simple `yarn` command should get you running.

# How it's put together

```
src/army/      Army data and how to read it: ids, traits, weapon rows, loadouts
               (army.json, names.es.json: the tests' fixture)
src/rules/     N5 rules: ranges, MODs, saves and Immunity, default weapon;
               deriveInputs (matchup.js: a matchup -> calculator params, each
               number as the lines it adds up to: attack.js, evade.js, hit.js,
               lines.js) and the ledger that lays those lines out ("How the
               dice were built", ledger.js)
src/engine/    the dice: params.js (the calculator params every mode builds),
               calculate.js (calculator params -> engine input -> result rows),
               the WASM engine (wasm/, built from engine-rs/) and the worker that
               runs it; engine.golden.json, the reference results it must match
               (from the Python engine it replaced)
engine-rs/     the engine's Rust source (on icepool-rs) and its tests (`cargo
               test`); `yarn build:engine` builds it into src/engine/wasm/
               (engine-rs/README.md)
src/state/     the state document: schema, pure reducer, store, URL / history /
               storage sync, and the views: matchupView (what the Matchup
               screen shows), pickerView (what the picker shows of a unit),
               armyVersion (which army data version loads, its name, and the
               one a saved roll records)
src/results/   the engine's result as the card shows it: summary.js (wounds per
               order, the bars, the wound shades), headline.js (the big number);
               pure, read by the UI and by the Worker's share card
src/matchup/   share-link params for a matchup (matchupParams.js)
src/share/     the share card a matchup link unfurls into (card.js): worked out by
               the Worker from the app's address (worker/setupCard.js, the same
               view, engine and headline as the app, on the link's army data
               version: worker/linkCards.js) and drawn by worker/card.js;
               a zone rule (scripts/cloudflare/) sends only link-preview bots there
src/search/    trooper search: the index, built from the army data at build time
               (indexes.js, not committed), and the typo-tolerant matcher;
               `yarn search-eval` scores it (docs/plans/search.md)
src/i18n/      the app's copy per language (en.js, es.js) and t(); the rules
               word their notes and ledger lines as message descriptors
               (message.js) that the view renders with it (docs/i18n.md)
src/data/      loads the army data chunk (useVersion: once per version and
               language, retried after a failure; a link's version for the
               visit, else the one chosen in Settings, an older one fetched
               as files; what shows while it
               loads, pure in lazyState.js), and armyInvariants (invariants.js): every
               check a new Army release must pass, run by every build (the
               checks live in army/, rules/ and data/, by what they read);
               src/lib/ small shared helpers (clamp,
               the other side, parse.js: the valibot parse policy) that more
               than one layer needs
src/pipeline/  buildArmy: the Army API's raw files -> army.json and the names
               files, checked (data/invariants.js); snapshot.js: the raw
               files as stored; armyApi.js: their download; changelog.js:
               what changed between two army.json; pure, so the build,
               fetch-army and the updater Worker run the same code; nothing
               in the app imports it
src/ui/        the app's screens: shell, Matchup, Classic, trooper picker,
               results card and sheet (design: docs/design-canvas/mobile-ux-redesign);
               styles in src/ui/styles, design tokens in tokens.css
updater/       the army updater, a Worker of its own: checks the Army API
               daily, snapshots and checks a new release, mails a report;
               makes one that passes live and rebuilds production, while
               auto-live is on (see "The army updater")
```

Dependencies point one way: `ui -> state -> rules -> army`, and everything that
builds calculator params uses `engine/params.js`. Nothing outside `src/ui/`
imports from it (`src/layering.test.mjs` checks). What comes in from outside
(a share link, localStorage, a `?card=`) is defined by a valibot schema next
to the data it describes (`engine/params.js` ParamsSchema, `state/schema.js`
SelectionSchema / MatchupSchema / PersistedSchema, `share/card.js`
CardSchema), both the parser and the type; `src/lib/parse.js` holds the
policy (never throw; a bad field falls back, the rest is kept). Game rules live in
`src/rules/` and `src/engine/calculate.js`; the engine only rolls dice: it gets
final success values, bursts, save values and Saving Rolls per hit (see the top
of engine-rs/src/engine.rs) and returns the chance of each (winner, wounds).

`yarn test` runs the type check (`yarn typecheck`: `tsc` over the JSDoc, strict;
the tests under `tsconfig.tests.json`, without `noImplicitAny`),
the JS tests (`node --test`) and the engine tests (`cargo test` in engine-rs/,
which needs [rustup](https://rustup.rs)). CI runs all three on every PR.

# Deploying

Workers Builds, Cloudflare's builder, deploys from this repository: a push
to `main` deploys production (infinitythecalculator.com), a push to any
other branch deploys that branch's preview at
`https://<branch>-khepri-f2f.alex-985.workers.dev` (`/` becomes `-`), and
`scripts/preview-url.sh` prints that URL once the pushed commit is built.
main's deploy hook rebuilds production without a push (after an Army data
release). A push to `main` that changes what the army updater bundles
deploys it too, its own Worker (below). The settings, what each command
does, the link-preview rule and how to roll back: docs/workers-builds.md.

# Updating the Army data

The app's army data is built by every build, from a snapshot of Corvus
Belli's Army files (`src/pipeline/snapshot.js`): the files as they came,
never edited. `src/army/army.json` and `names.es.json` are the tests'
fixture: a frozen copy, updated only on purpose, never by a release. When
Corvus Belli publishes a new Army release:

```
yarn fetch-army
```

The script downloads every army, in every language, as a new snapshot into
`.cache/army/raw/<id>/`, and hands it to `buildArmy`
(`src/pipeline/buildArmy.js`, a pure function the build and the updater
Worker run too), which reads the Spanish files only once English has
passed. It fixes the data's known quirks (misspelt names, joined ammo, the
Saving Roll columns, "BS=12" loadout skills; see `src/army/normalize.js`) and checks the army invariants
(`src/data/invariants.js`): every value the rules read is one they understand
(`src/rules/validateArmy.js`), and every shape and bound the code assumes holds
(at most one ammo extra on a loadout weapon, ARM inputs within `LIMITS`, an
army data chunk small enough to precache for offline use...).
Anything new stops the script with a list to look at: teach the rules about
it, or mark it as known. A check that throws on a release (a shape it doesn't
expect) is listed apart, by name: fix the check. When it passes,
`.cache/army/live.json` names the snapshot, `yarn fetch-army --offline`
checks it again after a code change without hitting the API, and
`ARMY_DATA=.cache/army yarn build` (or `yarn dev`) builds the app from it.
`--fixture` also writes its army.json and names files to `src/army/`.

While auto-live is on, the army updater (below) releases one that passes
by itself, and one whose checks failed once its code has changed and it
passes then. Any snapshot R2 keeps, a release that was held or an older one
(a rollback), goes live with "Make live" on its row of the updater's
status page, which checks it again with the updater's code first (below).
By hand, the fallback when the updater can't build it, from a checkout of
main (`git fetch && git switch --detach origin/main`: main's code is what
builds production, so `--publish` refuses any other commit unless given
`--force-branch`). `--offline <id>` reads the snapshot from `.cache/army`,
so it works only where fetch-army downloaded it: one only the updater
downloaded is in R2 alone, and no script copies a snapshot from R2 to
`.cache/army` yet (a build from R2 copies the ones it ships, to
`.cache/army-r2`). For the release Corvus Belli serves now, `--publish`
on a new download has the same files:

```
yarn fetch-army --offline <id> --publish   # or --publish on a new download
curl -fsS -X POST "$DEPLOY_HOOK"           # production rebuilds from it (main's deploy hook, or the updater's "Rebuild now")
gh workflow run crests.yml                 # its new unit crests to R2 now (see below)
npx wrangler@4.149.0 r2 object get khepri-army/live.json --pipe --remote
```

`yarn crests` syncs the crests of the army data a build reads: R2's live
snapshot when the environment has its read key, or what `ARMY_DATA` names
(`ARMY_DATA=fixture yarn crests --dry-run` for the tests' fixture). The
crests workflow (`.github/workflows/crests.yml`) runs it on R2's live
snapshot every day, from 05:45 UTC (GitHub may start it hours late), so a
release's new units have their crests within a day without that step; until
then they show their faction's. 05:45 is after the army updater's 05:23
check (below), which makes a release live while auto-live is on. Mondays it
also asks Corvus Belli whether any crest changed (`--check-changes`).

`--publish` uploads the snapshot to the R2 bucket `khepri-army` and makes it
live (`live.json`), with wrangler as whoever is logged in; the last line
shows what is live. Snapshots never change: `--publish` refuses a snapshot
whose id R2 already holds with other files. Rolling back by hand is
publishing an older snapshot again, which only moves `live.json`, then
deploying: `yarn fetch-army --offline <old id> --publish` (the snapshot
must be in `.cache/army`). The next build then ships that snapshot and
the older ones as its versions (below), not the one rolled back. The
updater's next check logs a publish by hand (`updater/live-log.json`,
`by: hand`). Auto-live makes a snapshot
live only if it is newer than every one made live before, and logs a
flip as soon as `live.json` names it, before it asks for a build: so a
release rolled back, with "Make live" or by hand, is never made live
again by itself, even one whose check was stopped before its report
(below). A newer release still goes live by itself: "Make live" of an
older snapshot pauses auto-live, and by hand, press Pause first to hold
that one too. The bucket is private: never turn on its public access or
r2.dev URL.

`wrangler dev` and `wrangler deploy` need a build first (locally,
`ARMY_DATA=fixture yarn build`): the Worker
bundles the `dist-worker/army.json` the build writes.

Where a build takes its data (`ARMY_DATA`, `scripts/army/source.mjs`): the
live snapshot in R2 when the environment has the bucket's read key (copied
to `.cache/army-r2`, so `ARMY_DATA=.cache/army-r2` builds it again offline;
not to `.cache/army`, whose `live.json` stays the one fetch-army checked), a
folder of snapshots (`ARMY_DATA=<folder>`), or the fixture
(`ARMY_DATA=fixture`). With none of them, `yarn dev` and PR previews
(`PREVIEW=1`) take the fixture, with a warning, and any other build stops:
locally, `ARMY_DATA=fixture yarn build`. Production (`yarn build:production`)
asks for R2 and fails without it. The data's date (About) is
the snapshot's fetch time, which is also army.json's `generatedAt`: the
same snapshot always builds the same app.

A build also ships older versions of the army data, which a player can
choose in Settings for the Matchup side (the Latest by default; with one
version the choice is hidden, `src/state/armyVersion.js`): the whole
snapshots before the live one, in the same place (R2, or the `ARMY_DATA` folder), newest first,
one for each set of files. Production ships the last 12 that build, the
live one included; a preview (`PREVIEW=1`) the live one and the one before
it; `yarn dev` and the fixture no older one (`VERSION_CAP`,
`scripts/army/source.mjs`). A build builds twice that many snapshots at
most, the live one and those that fail included (24 for production, 4 for
a preview: `VERSION_TRIES`), so a run of broken ones can't make it much
slower; a manifest that can't be read costs no build and isn't counted.
A preview and `yarn dev` add the test copy past the cap (below).
Each is copied (from R2, into `.cache/army-r2` too) and built by
the build, with its code and its checks, as the live one is, and written
as minified JSON under `dist/army/<id>/`, each file named by its content
(`scripts/army/versions.mjs`); `virtual:army-versions` lists them, with
their files and what names each, from its built army (Corvus Belli's
version and the time it was fetched, `releaseOf`), and says how many it
left out (About); the build stops if one it lists isn't in its output.
The app fetches an older version's files when it is chosen
(`src/data/army.js`), and a load that fails, offline say, offers Try
again and the way back: the Latest, or from a link's version the one
chosen. A build also writes its list as
`/army-versions.json`: when the next build's service worker takes over a
page still running this one, the page reads it and fetches the chosen
version's files under their new names, so that the version still works
offline on the next visit (`src/data/keepPinned.js`). A Matchup
address names the version on screen when it isn't the Latest
(`army=<id>`, `src/state/url.js`), so a share link opens on it for
whoever opens it, for that visit only, over their own choice, which
stays; a link with troopers and no `army=` opens on the Latest. A
snapshot's id is thus public, in links people keep: a folder under `raw/`
is never renamed. A link's preview card is worked out on its version
too: the Latest's army is the Worker's own copy, an older one's is read
from these files (core and English names), one older version at a time
per isolate; a version the build doesn't list unfurls as the site does
(`worker/linkCards.js`). The Worker answers for `/army/*`, so that a path that isn't a file is a 404
rather than index.html, and the service worker keeps only a JSON answer
(`worker/armyFiles.js`). The live one's files are the build's chunks, as
before. An older snapshot that doesn't build (a file missing, or not the
one its manifest names, a failed check), or whose manifest can't be read,
is left out: the build log says why, and the record the deploy reads
(`dist-worker/army-source.json`) has it in `dropped`. The live one failing
stops the build, and so does R2 failing to answer at any step (out of
reach, or an error still after the retries, `scripts/army/r2.mjs`): that
is no fault of the snapshot. A folder under `raw/` not named as a
snapshot's id is not one, and isn't read. Each older version added
5.5-7.2 s to a local build (a laptop, the seed snapshot and an edited
copy of it: PR #151's measurements) and adds 4.2 MB to dist/ (460 kB
gzipped), uploaded once, when its files are new. To build two versions
locally, make a folder holding a snapshot and an edited copy of it (an
older id, one file changed, its manifest made again with `makeManifest`,
with `fetchedAt` the id's time, `snapshotTime(id)`), and build with
`ARMY_DATA=<that folder>`.

A preview (`PREVIEW=1`) and `yarn dev` list one more version, after the
real ones and past the cap: the test copy (`scripts/army/testCopy.mjs`),
so that choosing a version can be tried before R2 holds two snapshots
(plan question V8 a, Alex, 2026-12-25). It is the live data without Shock
Army of Acontecimento (faction 102, and the 7 units no other army fields)
and with the Fusiliers' BS 3 higher (12 to 15). It is made from the live
one's files as the build built them (from R2, a folder or the fixture),
not built again, then split, indexed and written under
`dist/army/test-copy/` as an older version is. In `virtual:army-versions`
it carries `testCopy: true`, and its id, `test-copy`, is no snapshot's.
The record the deploy reads says whether a build has it (`testCopy`), and
production refuses one that has. `yarn build:production` empties
`PREVIEW`, so a `PREVIEW=1` in its environment doesn't make one; a build
for production made another way with `PREVIEW=1` would stop there. The
army checks aren't run on it again (4.5 s): live passed them, and
`scripts/army/testCopy.test.mjs` runs them on the fixture's copy. A
release that no longer has that faction, or that unit outside it, leaves
it out as an older version would be (`dropped`, flagged `testCopy`, and
"test copy dropped" in the deploy's message), and the error says where to
pick others. It adds 1.3 s to a local build and 4.1 MB to dist/. So
`PREVIEW=1 ARMY_DATA=fixture yarn build` gives two versions with no
snapshot at all. `yarn dev` lists it without building it: its files are
named by the server's start, not by their content, and built on the first
request for one. Any other path under `/army/` gets a 404 without building
anything, and a method but GET or HEAD a 405, as from the Worker, never
index.html (`armyModules` in vite.config.js). When the copy can't be made,
each of its files gets a 500 that says why, as text, the log says why
once, and the next request tries again.

The Spanish files give `names.es.json`: the
same ids with Spanish names (`src/pipeline/localNames.js`). The rules only ever
read the English data; names are display. The app ships the army as a
language-neutral core plus the names of the player's language
(`src/army/localize.js`; the English names are split out of army.json at
build time), and one search index per language, also built at build time
(`src/search/indexes.js`, `virtual:search-index-<lang>` in vite.config.js).
The language follows the browser unless picked in Settings, and so does the
rest of the copy (`src/i18n`, docs/i18n.md).

# The army updater

`khepri-army-updater` (`updater/`, a Worker of its own) watches for a new
Army release, so nobody has to. Once a day (05:23 UTC) and whenever its
status page's "Check now" is pressed, it runs `updater/check.js`:

1. It writes its state, `updater/state.json`, as running (`checking`),
   only over the state it read (R2's `onlyIf` on its ETag, or on there
   being none yet), then asks the Army API for each of the 94 files, one at a time, and
   compares each with the newest whole snapshot in R2. Only a language's
   metadata answers `If-None-Match` with 304; an army's file comes back
   whole whatever is sent (`src/pipeline/armyApi.js`), so a day with
   nothing new downloads every army: 22 MB, 3 MB on the wire (gzip), and
   three writes of the state. No cheaper signal is reliable: an army's
   version is in its first bytes, but a Range request gets the whole file
   too, and the metadata holds no army's units.
2. When something is new, the download becomes a new snapshot `raw/<id>/`,
   written as `yarn fetch-army` writes one, by the same code: the changed
   files from the API, the others copied, the manifest last. A file the
   API fails on, or one that isn't an Army file, stops it before the
   manifest: no whole snapshot. The files it had downloaded stay in
   `raw/<id>/` with no manifest, which no check or build reads; delete
   such a folder by hand if you like. A baseline file that isn't the one
   its manifest names, or is gone from R2, counts as changed, so the new
   snapshot holds it whole.
3. It says so in its state (`building`), builds the snapshot and runs the
   army invariants, as a production build does (`buildSnapshot`), then
   says `checking` again: `building` covers the build only.
4. It makes the snapshot live, or holds it (`updater/release.js`, below).
5. It writes a report, `reports/<id>.json`: the release's version, whether
   the checks pass and their problems, what changed since the live
   snapshot (`src/pipeline/changelog.js`: units, profiles and loadouts
   added or removed, points, SWC, weapons...), whether it was made live
   or which rule held it, and the email it sends.
6. When nothing is new, and the updater's code has changed since the
   newest snapshot's checks failed, it builds and checks that snapshot
   again, then makes it live or holds it, as for a release (below).

Auto-live: a release is made live only if its checks pass (warnings, such
as names kept in English, don't hold it: no other gate, Alex, 2026-12-23),
what changed since the live snapshot was worked out (tried 3 times, so a
read R2 drops once doesn't hold it; with no `live.json` or a diff that
still fails, it is held, not failed: Alex, 2026-12-25), its
snapshot is newer than `live.json`'s and than every one the log says was
made live (so a rollback sticks), the switch is on and the Worker has its
deploy hook. Then the check writes `updater/live-log.json` saying a flip
is pending, writes `live.json` only over the ETag it read (a publish by
hand meanwhile wins), logs the flip at once, still pending (from then on a
publish by hand is a rollback), asks main's deploy hook for a production
build (up to 3 times, recorded in `updater/deploy.json`; a record R2
refuses is logged, and the check goes on), mails "live in R2, production
build <id> started" (or why none started), then clears `pending`. A check
stopped in the middle, or one R2 refuses a write, leaves the flip pending:
the next check rebuilds its report, diffed against what was live before,
and goes by what `live.json` names. The new snapshot: it finishes the flip
(logging it, if the check was stopped before) and asks for the build
unless one was. Anything else, once the flip was logged: a publish by hand
since, which stays; the release is held (`older`), the publish logged, and
the email says it was live in R2 until then. Anything else, before the
flip was logged (`live.json` was never written, or a check was stopped,
or R2 refused the log's write, between that write and the log's; it
asked for no build): it decides
again, as for a new release, so a Pause pressed since, checks that fail
with its code or a publish by hand meanwhile hold the release and clear
the flip. A flip left pending that no check's state owes a report (the
state lost) is logged as made if it got as far as `live.json`, with a
console line and no email. While the last flip's build didn't start (the
hook answered an error), each check asks for it again first. Every check
logs a publish by hand (`by: hand`) when `live.json` names what the log
doesn't; the first logs the seed that way.

The switch is `updater/switch.json`, written by the status page's Pause
and Resume (`POST /pause`, `POST /resume`, refused as `POST /check` is).
No key means off, so no deploy turns auto-live on: it is on only once
Resume is pressed (Alex, 2026-12-23). Off, a release is reported and held,
and goes live with "Make live" (below), or by hand, as above (`yarn
fetch-army --publish` from main, then "Rebuild now"; that download has the
same files, so the next check finds nothing new). A snapshot that fails
the checks is kept: it is what the API serves, and the next check
compares with it rather than report the same release again.

Checked again once the code changed (`updater/recheck.js`; D8 b, Alex,
2026-12-23): a release can fail because the updater's code didn't handle
something new in it. Once that is fixed and merged (the merge deploys
the updater: docs/workers-builds.md "The army updater"), the first check
that finds nothing new builds and checks the newest snapshot again with
its code, diffs it against the live one, and makes it live or
holds it by the rules above (the switch, newer than every snapshot made
live, the hook): no step by hand. The code is the Worker's version, the
id of its `CF_VERSION_METADATA` binding (`version_metadata` in
`updater/wrangler.jsonc`, which `wrangler deploy` binds: nothing to set
up), new with each deploy and each `wrangler secret put`; `wrangler
rollback` brings back an older version, whose id is not the one that
tried it last, so it checks it once more too. Each report a build makes
says the version that built it (`code`), and the state says the last
snapshot checked again and with which version (`recheck`). So a new
version that runs the same code checks it once more, to the same
verdict and errors, and mails nothing (Alex, 2026-12-27). A Worker deployed without
the binding checks nothing again. It is checked again only when:

- it is the newest whole snapshot (the check found nothing new: Corvus
  Belli still serves it) and its own report says its checks ran and
  failed. One with no report (published by hand), or whose check was
  stopped while it built ("checks did not finish"), was never built
  here, and is left (D8 b's "skip snapshots never built", read as both:
  Alex, 2026-12-27);
- it was never made live, and is newer than every snapshot that was: a
  release rolled back from, with "Make live" or by hand, is never made
  live again by itself, whatever the version;
- this version hasn't tried it. The state says so before the build, so
  a check the runtime stops while it builds it (out of memory) is
  reported by the next, mailed once, and no check of that version builds
  it again; a newer version does. One whose re-check passed was made
  live, or held as a release that passes is (paused, no hook): no version
  checks it again, and "Make live" releases it (Alex, 2026-12-27);
- the check began less than 10 minutes ago (`RECHECK_BY_MS`), so a slow
  API's day leaves the build 5 of its 15 minutes; later, the next check
  that finds nothing new tries it (Alex, 2026-12-27).

Its report (`outcome: recheck`) has the check's id: the snapshot's own
report still says how it was found, and its row on the status page says
both; "Last check" says the last re-check. It is mailed when the verdict
changed (D8 b): checks that pass now, made live or held. Checks that
still fail are mailed only when their errors are not the ones the reader
last heard of, some new or some no longer reported, so that a fix that
only half works is news; the email says it is checked again with new
code and still fails, lists the errors new and those no longer reported
(25 of each at most), then all of them, and what to do. With the same
errors it is reported with no email, as the release's email (or the last
re-check's) gave them (Alex, 2026-12-27, amending D8 b). The errors last
heard of are those of the snapshot's last re-check that set its own
against them (its report's `errorsSince`), else (the first re-check,
after one that was stopped, or one from before `errorsSince`) of its own
report: the newest only, so errors that come back after a fix are mailed
again (Alex, 2026-12-27). They are compared
by their problems, as the report keeps them (`problemLines`: one line
each, not the headings that count them), as a set: their order, and a
problem twice, don't count. The checks' problems hold no time, run id or
timing; an error the build stopped with is the error's own text, and one
from R2 may name its request, so such a break is new, and mailed, each
time. When the snapshot was checked again before, that is one R2 read
more, before the build (the last re-check's report: up to 1.4 MB, for a
release with every file changed; only its errors are kept); R2 failing
there fails the check, untried, mailed as a failed check, as when it
refuses the state. A build
that throws, or a check that does, is a verdict all the same: checks that
fail with an error that says so ("The build stopped: ...", "check ...
could not run"), mailed by the same rule once that error is new, and not
again when a newer version stops the same way (Alex, 2026-12-27). A
re-check stopped anywhere (by the runtime, or R2 failing) is never built
again to finish it, as a release's is: the next check finishes its flip
if it got as far as `live.json` (logged as auto-live's, its build asked
for), then mails its report, made live or not, and only a newer version
checks it again (Alex, 2026-12-27). It is
part of the check, under its lock: a check or a "Make live" meanwhile
waits, as for any check.

`GET /` shows first whether all is well, and what needs the owner, in
this order, each with the button that sees to it where the page has one
(`updater/page/glance.js`): the newest snapshot isn't live and is newer
than every snapshot made live (auto-live's own rule), whatever its checks
said, unless the check or the "Make live" handling it still runs;
auto-live is off or its switch can't be read; the last build asked for
failed, was canceled or didn't start, and no later production build
succeeded (Alex, 2027-01-02); the
last check failed or was stopped, or the daily one didn't begin; a
"Make live" was stopped; R2 has no `live.json`, or it can't be read;
`updater/live-log.json`,
`updater/state.json` or
`updater/deploy.json` is there but can't be read; there is no deploy
hook; an email is unsent. Then what is live and how
it got there (the log's last entry, a flip pending, a "Make live"
running), auto-live, the last check (and the last snapshot checked
again) and report, emails not sent yet, the last build, and the
snapshots (below). Each page is one response, with no script and nothing
from another host (its fonts are inlined: `updater/page/fonts.js`, made
by `scripts/updater/fonts.mjs`), and a Content-Security-Policy that says
so;
`GET /reports/<id>.json` a report. "Check now" (`POST /check`) puts a
message on the queue `khepri-army-checks` and answers at once; the check
runs as the queue's consumer, with a Queue consumer's 15 minutes (work a
request leaves running is cancelled 30 s after the answer, too soon for a
release). It is refused from another site's page, without a token Access
signed for the application (`updater/access.js`), and within 10 minutes of
the last check's start. A GET writes nothing.

"Rebuild now" (`POST /rebuild`, `updater/deploy.js`) POSTs to main's deploy
hook, once: Workers Builds builds main with the snapshot `live.json` names
and deploys it, as a push to main does. It is refused as `POST /check` is
(another site's page, no Access token), but not while a check runs: it
writes `updater/deploy.json` (the snapshot, the build's id, when, how the
hook answered and its status code), never the check's state, only over
the record it read (a check writes it too; the record of the later ask is
kept, even a press that failed after a build started, so the page says
so), then sends
the browser back to the status page (a 303), which shows that record, so a
reload asks for no second build. The record is written even if the tab
is closed while the hook answers (`ctx.waitUntil`). A build of main still
queued is handed back rather than a second one started, and the page says
so. A hook that answers an error, or doesn't answer in 20 s (it may have
started one all the same: the dashboard says), is not retried: press it
again. With no hook, or no `live.json` it can read (that build would stop
before it deploys), nothing is asked for: a 502 that says why. The hook's
URL is its credential, the secret `DEPLOY_HOOK`, which the Worker never
writes to R2, mails, shows or logs
(a failed fetch's message can name it, so only the status code is kept);
its traces, which record each fetch's URL, are off (`updater/wrangler.jsonc`).

"Make live" (`POST /live`, `updater/make.js`) makes any snapshot R2 keeps
live, an older one (a rollback) or a newer one (back again), with no
terminal: nothing deletes a snapshot, so every one made is there to go
back to (Alex, 2026-12-23). The status page lists every whole snapshot,
newest first, 20 a page (`/?from=<id>` for the next): when it was
downloaded, Corvus Belli's version and what its check said when it was
found (its report; "unknown" with none: one published by hand, or one
whose check was stopped, which the next reported under its own id), and
a "Make live" button on each but the live one (and on the first screen,
for the newest when it needs the owner, its checks didn't fail and the
Worker has its hook; "Check now" in its place while "Make live" is
refused or a check left that snapshot),
which asks for a second tap (Confirm make live), with what it does:
"goes forward" for one newer than the live snapshot, "rolls back, and
pauses auto-live" for an older one. One whose manifest can't be read is listed
with why, and hides none older. The button is refused as `POST /check`
is (another site's page, no Access token), and with a 409 while a check
or another make runs (with until when), or while a make that was stopped
is still to be reported; there is no 10-minute gap, as it never asks the
API. It puts `{make: <id>, at: <when it was pressed>, live: <what
live.json named then>, tries: 0}` on `khepri-army-checks`, and the make
runs as the queue's consumer (one message a batch, so a check and a make
never share an invocation's CPU and wall time), under the check's lock:
the state, written only over the one it read, says a make runs
(`making`), the rest of it still the last check's. When a check holds
the lock (the cron began meanwhile), or R2 fails as the make reads or
writes the state, the make puts itself on the
queue again 2 minutes later, 10 times at most (20 minutes, past the 15 a
check can run), then mails that it gave up, and why the last try failed;
a message the queue doesn't take is mailed too, never dropped. A cron
check that begins while a make runs does nothing: that day's check is
skipped. Under the lock the make first finishes what a stopped check or
make left of a flip and logs a publish by hand, as a check does; a
release's flip left for the next check to report holds the make (one
flip at a time), and so does a flip by "Make live" or by hand since the
press, which a press that waited for the lock never undoes (a publish by
hand that this make is the first to log counts as one since, unless it is
of what `live.json` named at the press, which the page read). Then it
builds and checks the snapshot again with the updater's code and diffs
it against the live one, as a release's check does (about as much memory
and CPU: measured below). One that fails is not made live. One that
passes is made live as a release is (`release.js` `makeLive`, `by:
owner`: pending, `live.json` over its ETag, logged, its build asked for,
mailed, pending cleared), with neither the switch nor "newer than every
snapshot made live" asked. It is held when `live.json` names what it
didn't as the make began, diffed or not, so a publish by hand while it
built is never undone. Nor does it need what changed to be known: with
no `live.json`, one that names no snapshot it can read, one whose
snapshot can't be read, or a diff that failed, there is nothing to
compare it with, and it goes live all the same; its email says so
(Alex, 2026-12-26). One older than
`live.json`'s turns auto-live off first (D5 a, Alex, 2026-12-23), and
so does one over a `live.json` whose snapshot can't be known, taken as a
rollback (Alex, 2026-12-26), so Corvus
Belli's next release waits for Resume; a make held or stopped after that
leaves it off, and its email says so. Auto-live never makes a snapshot
made live before live again by itself, so a rollback sticks; once
resumed, it takes Corvus Belli's next release. Its report
(`reports/<id>.json`, the id the time it began) and its email say how it
went, and the state names it as the newest report (its email kept to send
again if it didn't go). R2 failing in a make is mailed at once. Before
its flip, its report says nothing was made live, and the lock is let go;
after it, too, as it writes its report (mailed all the same, saying R2
didn't take it); as it lets go of the lock, the email says the next
check will. In the flip itself, which may have left `live.json` naming it
or not, the lock stays, as in a make the runtime stops anywhere (out of
memory, say), which can say nothing: both leave `making` in the state,
and the next check finishes the flip if it got as far as `live.json`
(logged as the owner's, its build asked for), then mails the make's
report, made live or not (whether it turned auto-live off included);
until then "Make live" is refused. A held or
stopped make's email gives the fallback by hand, `yarn fetch-army
--offline <id> --publish` from main whose `.cache/army` holds the
snapshot, then "Rebuild now" (D6 a, "Updating the Army data").

How a build the updater asked for ended (a release's, or "Rebuild
now"'s) comes from Workers Builds' events (`updater/events.js`): an Event
Subscription puts the outcome of each of khepri-f2f's builds (succeeded,
failed, canceled) on the queue `khepri-army-builds`, which the updater
consumes. Only the build `updater/deploy.json` names, matched by its id,
is the updater's: its outcome is written onto that record, never the
check's state, and the status page shows it. Of every other build, a
production build (main's) that succeeded and was created after the last
ask (the event's `createdAt` against the ask's time) is written beside
it: it read `live.json` after the ask, so production is built, and the
page no longer lists the build asked for if that one failed, was canceled
or didn't start. Every other (a preview's, one created before the last
ask, one that failed or was canceled, a push to main's too) is ignored,
and logged with both ids. The updater's own that failed or was canceled
is mailed, once however often its event comes: its id, the snapshot it
was to build, and how to build it again ("Rebuild now") or roll back
(`--publish` the snapshot live
before it, named when it is older, then "Rebuild now", Pause first:
"Updating the Army data"). Production still serves what it last deployed,
and while `live.json` names a snapshot main's code rejects, every
production and preview build fails too. An email that isn't sent is
recorded with why (the page says so), and the event delivered again, 5
minutes later and 5 times at most, each trying it again; so is one R2
fails. After that the queue deletes it, and the page still says the email
wasn't sent. That an event's `build-<uuid>` is the hook's `build_uuid` is
what Cloudflare's examples suggest, not what they say
(docs/workers-builds.md): the setup below checks it.

A check can be stopped anywhere (out of memory or CPU time, or past its 15
minutes: a slow API's 94 requests can take longer) with no chance to
report, and its state then still says it runs. A state that says so for
less than 15 minutes is a check still running: another (the cron during a
manual check, "Check now" twice) writes and sends nothing; of two begun at
once, the one whose state R2 takes second does nothing. Older, the next
check finishes what it left before it asks the API: the email of the report
it wrote; else the report on the snapshot it made, built and checked, or,
if the build is where it stopped, reported without one ("checks did not
finish"); else, if it left neither a whole snapshot nor a report (its
state names the snapshot it was making from when it asks the API), a
failed report under its id that says so, mailed with the emails not sent,
before the next asks the API itself. That is a check stopped while it
asked the API, or one whose last write R2 refused: the state that says
nothing is new, or the report of a failure (an API error); R2 can't tell
which. A check that fails while it finishes one (R2 doesn't answer) mails
its failure, and its state still names what it left, for the next check to
finish. If that is a check that left neither a whole snapshot nor a
report, the failure's report, newer, stays the one the state names when the
next writes the older check's. An email that couldn't be sent is named by
the state (`unsent`) until it is: each check sends those again, oldest
first, before it asks the API, however many newer reports came meanwhile,
and its state says at once which went. Each costs every check one R2 read
and one email, so while email fails the state keeps the newest 30
(`UNSENT_MAX`, a month of daily reports): a check then tries 30 of each at
most, and an older one is dropped (logged; its report stays in R2). So is
one whose report is gone from R2; one R2 doesn't read is kept, for the
next check. The queue never retries a stopped check (`max_retries` 0): the
next one, the cron or "Check now", finishes what it left.

Measured on 2026-12-25 in workerd (`node scripts/updater/measure.mjs`:
wrangler dev, its local R2, a fake Army API that answers as CB's does
and a stub deploy hook, with auto-live on, serving the 2026-12-17
snapshot, then that snapshot with every file changed): a day with nothing
new takes 0.7 to 0.9 s of CPU, a 24 MB heap, 3 MB from the API and 94 +
104 subrequests (API, R2; the first check also writes the auto-live log).
A release takes 7 to 8.5 s of CPU, 94 + 448 subrequests and one to the
hook (543 in all): it is made live in the local R2. It passes with V8's
heap held to 128 MB (peaks of 82 to 102 MB; 108 to 138 MB uncapped: V8
collects late when it has room), and did even at 64 MB on 2026-12-23,
before auto-live (a 61 MB peak, 9.4 s of CPU). "Make live" of the
2026-12-17 snapshot after that release went live (a rollback: the
snapshot built and checked again, and diffed against the release, with
nothing downloaded) takes 5 to 6 s of CPU, 162 R2 subrequests and one to
the hook, and passes with the heap held to 128 MB (peaks of 83 to
103 MB; 108 to 170 MB uncapped). On 2026-12-26, with the re-check: a day
with nothing new reads one key more (the newest snapshot's report: 94 +
105 subrequests), and one that checks a failed snapshot again (a copy of
the 2026-12-17 snapshot, an hour newer, whose report says an earlier
updater failed its checks; made live) takes 6.2 to 6.6 s of CPU, 94 +
259 subrequests and one to the hook, and passes with the heap held to
128 MB (peaks of 82 to 98 MB; 122 to 142 MB uncapped). On 2026-12-27,
with its errors set against those last heard of: the same (peaks of 82
to 105 MB capped, 124 to 138 MB uncapped, 5.6 to 6 s of CPU), and a
second re-check of that snapshot, after one by an older version, whose
report and the snapshot's are each a release's with every file changed
(1.4 MB), reads that report too (94 + 260 subrequests) and passes with
the heap held to 128 MB (peaks of 82 MB; 137 to 138 MB uncapped; 5.6 to
6.5 s).
A Worker's limits are 128 MB of memory and the CPU time in its config
(`cpu_ms`: 60 s). Run `node scripts/updater/measure.mjs` on a PR that
changes what the updater runs, before the merge: the merge deploys it,
and nothing measures it after.

Setting it up, once, on the zone infinitythecalculator.com, on Workers
Paid (Free allows 10 ms of CPU and 50 subrequests; a release's check
needs about 8 s and 540). From then on Workers Builds deploys it from
main (docs/workers-builds.md "The army updater"):

1. A Cloudflare Access application on `army-updater.infinitythecalculator.com`,
   allowing only the owner, before the first deploy. Its AUD tag and the
   team's domain (`<name>.cloudflareaccess.com`) are `ACCESS_AUD` and
   `ACCESS_TEAM` in `updater/wrangler.jsonc`, filled in for the
   application made 2026-12-23. A new application means new values there;
   empty, "Check now" is refused.
2. Email Routing on the zone, with the address the reports go to as a
   verified destination. The sender is `REPORT_FROM` in
   `updater/wrangler.jsonc`.
3. The address, as a secret (never in the repo):
   `npx wrangler@4.149.0 secret put REPORT_TO --config updater/wrangler.jsonc`
4. The queue "Check now" and "Make live" use:
   `npx wrangler@4.149.0 queues create khepri-army-checks`
5. The queue Workers Builds' events come on, before the deploy that
   consumes it: `npx wrangler@4.149.0 queues create khepri-army-builds`.
   On it, an Event Subscription (Queues > khepri-army-builds >
   Subscriptions > Subscribe to events): the source Workers Builds, the
   Worker `khepri-f2f`, and the events build succeeded, failed and
   canceled (`cf.workersBuilds.worker.build.succeeded`, `.failed`,
   `.canceled`). Or: `npx wrangler@4.149.0 queues subscription create
   khepri-army-builds --source workersBuilds.worker --worker-name
   khepri-f2f --events build.succeeded,build.failed,build.canceled`.
   Wrangler's help lists that `--source`, and says `--events` takes the
   short names (for `artifacts.repo`, "pushed, not
   cf.artifacts.repo.pushed"); that Workers Builds' are these is the same
   reading, not yet tried: the dashboard is the sure way.
6. Main's deploy hook ("Rebuild now"; docs/workers-builds.md), as a secret
   piped from where its URL is kept, never typed on a command line or in
   the repo:
   `npx wrangler@4.149.0 secret put DEPLOY_HOOK --config updater/wrangler.jsonc`.
   Without it "Rebuild now" answers that there is no hook, and auto-live
   holds every release.
7. The first deploy, by hand from a checkout of main:
   `npx wrangler@4.149.0 deploy --config updater/wrangler.jsonc`. Then
   connect it to Workers Builds (docs/workers-builds.md "The army
   updater"), which runs that same command for each push to main that
   changes it; by hand, from a checkout of main, it is the fallback when
   Builds can't. A deploy never deletes a secret, so neither kind loses
   `REPORT_TO` or `DEPLOY_HOOK`.
   `npx wrangler@4.149.0 tail --config updater/wrangler.jsonc` follows its
   logs. Then, once: press "Rebuild now", and the status page shows that
   build succeeded once it has (the events match the hook's builds);
   press it again and cancel that build in Workers Builds' dashboard, and
   it is mailed. If neither shows, the console's `khepri-army-builds:`
   lines show the ids the events had.
8. Auto-live, once: Resume on the status page.

It reads and writes the R2 bucket `khepri-army` (binding `ARMY`), but
writes only `raw/`, `reports/`, `updater/state.json` (a check's, and a
"Make live"'s, which takes its lock), `updater/live-log.json` (a check's
and a make's), `updater/deploy.json` (a check's, a make's, "Rebuild
now"'s and Workers Builds' events'), `updater/switch.json` (Pause and
Resume, and a make of an older snapshot) and `live.json` (a check that
makes a release live, and a make).

# Contributing

Pull requests and contributions are welcome, but I do have a vision for this
project and I suggest you write in first.

Before a PR, read AGENTS.md (the rules; CLAUDE.md is a link to it) and
STYLE.md (how they look in practice, and the checklist to run on your diff).
The PR template asks for the rest.


# Contact

My OTM is khepri and I can be found in the IGL Discord or the Infinity forums.
You can also write to me at `<my github account>@gmail.com`.
