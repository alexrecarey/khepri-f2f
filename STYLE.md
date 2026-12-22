# How we write code here (khepri-f2f)

AGENTS.md has the rules; this file shows how they look in practice, with
examples from real reviews (#117, #118). Read it before your first PR, and
run the checklist at the end before every PR.

## The flow of a roll

```
selection (state/, what the player chose)
  -> resolveSelection (rules/trooper.js: the trooper, its weapons, a default)
  -> matchupView / classicView (state/: what the screen shows: chips, buttons)
  -> deriveInputs (rules/matchup.js: params, each number as ledger lines)
  -> calculate (engine/: the dice)
  -> summarize, headline (results/: what the card says)
  -> ui/ renders; the Worker draws the share card from the same results/
```

Each decision lives at one step and is read downstream. If you find
yourself deciding a rule in `ui/`, or in `state/` beside a rules helper, it
belongs one step earlier.

## Names

| Name | Means |
|---|---|
| `x`, `y` | the side being worked out, the other side (`ResolvedSide`) |
| `incoming` | the other side's pick (`Choice`) |
| `s` / `side`, `o` | a side letter `'A' \| 'B'`, the other one (`lib/side.js other`) |
| `ctx` | what `deriveInputs` threads to the builders |
| `reactive`, `inZoc` | booleans about x, passed explicitly |

Helpers say what they return:

| Shape | Returns | Examples |
|---|---|---|
| `...Helps(x, incoming, reactive, inZoc)` | can the chip change the roll | `noLofHelps`, `fireteamChipHelps` |
| `...Mods` | MOD values | `noLofDodgeMods`, `opposingMods` |
| `...Lines` | ledger lines | `burstLines`, `sdLines` |
| `...Inputs` | engine inputs for a side | `attackInputs`, `evadeInputs` |
| `...Choices` | the keys still allowed, or `null` | `noLofChoices` |
| `with...(x)` | a copy of x with something applied | `withNoLofPick`, `withWeapon` |
| verb / `is` / `has` | a boolean | `rolls`, `evades`, `isEvasion`, `hasSkill` |

Constants carry their unit or kind: `ZOC_CM`, `NO_LOF_DODGE_MOD`,
`COVER_BS_MOD`, `FIRETEAM_MAX`. Ranges are in cm, as army.json writes them.

## Where things live (look here before writing a helper)

| You need | It's in |
|---|---|
| A weapon's kind, ammo, State caused, Dodge/Reset/none | `army/weapons.js` (`isEvasion`, `isPseudo`, `rolls`, `stateCaused`, `saveAttribute`) |
| A weapon's name, on any screen or in a note | `army/names.js` (`weaponName`, `weaponNameMsg` for the rules, `loadoutWeaponName` / `loadoutWeaponNameMsg` for a loadout's weapon before it is fired), never `row.name` |
| A skill or equipment, its bracketed values | `army/traits.js` (`hasSkill`, `hasEquip`, `extraNumbers`, `skillExtras`), ids and names in `army/ids.js` (`SKILL`, `SKILL_NAME`) |
| Fireteam sizes | `army/fireteams.js` (`TEAM_SIZE`), `rules/modifiers.js` (`FIRETEAM_MAX`, `fireteamBonuses`) |
| Ranges, ZoC | `rules/ranges.js` (`rangeOf`, `ZOC_CM`), `rules/noLof.js attackerInZoc` |
| Burst, SD, BS bonuses of a shot | `rules/modifiers.js` (`attackBonuses`, `shotBurst`) |
| Whether a side evades, is opposed | `rules/modifiers.js evades`, `rules/opposed.js notOpposed` |
| Engine limits, AMMO keys | `engine/params.js` (`LIMITS`, `AMMO_KEYS`) |
| What a result says | `results/summary.js`, `results/headline.js` (`winShown`), `results/unopposed.js` |

## Comments

- The file header states the rule as played, its sources and rulings, then
  what isn't modelled (`rules/noLof.js`):
  ```js
  // No LoF (a chip; Alex, 2026-10-31 and 2026-11-22): the attacker is outside
  // the trooper's LoF (wiki: ARO, Dodge, Template Weapons, Traits).
  // - In ARO it can react only to an attacker inside its ZoC, ...
  // A Deployable's -3 (Mines) isn't modelled.
  ```
- A ruling not yet confirmed carries its flag in the comment too, as in
  GAME_RULES.md (AGENTS.md, "Rulings").
- The "why" goes in `//` lines above a function; the types go in their own
  `/** @param */` block. Typedef aliases sit at the top of the file.
- Present tense, short sentences. Use the game's capitalised terms: Dodge,
  Burst, ARO, Face to Face, Saving Roll.
- When the code changes, its comment changes in the same commit. A header
  that still describes the code before your feature is a review finding.

## Functions and data

- Use an arrow `const` for one expression, `function` for anything with
  statements.
- Return new values; never write to an argument. `deepFreeze` in
  `state/purity.test.mjs` makes a write throw.
- Build in one go. Wrong (#90, before the fix):
  ```js
  const inputs = {...};
  for (const s of SIDES) if (inputs[`arm${s}`] < 0) inputs[`arm${s}`] = 0; // rule written again, after the fact
  ```
  Right: one helper (`hit.js armAgainst`), called where the input is built
  and where the ledger line is.
- Use a table for an open-ended set; keep a chain of ternaries for two or
  three fixed cases (`army/weapons.js`):
  ```js
  const STATE_CAUSED = [[isolates, 'Isolated'], [stuns, 'Stunned'], [paralyses, 'Immobilized-A']];
  ```
- `null` means "doesn't apply" (`noLofChoices` with nothing to limit).
- Rules never translate. They return `msg(key, vars)` descriptors; only
  `rules/ledger.js` and the UI render them.

## A chip, end to end

Use No LoF (`rules/noLof.js`) as the model:

1. **One effect function** with the rule's conditions, written once
   (`noLofEffect`). It works out what the chip would do, whether or not it
   is on.
2. **`...Helps`** is derived from it: the chip shows only when it can change
   the roll.
3. **The MODs and choices** are derived from the same function
   (`noLofDodgeMods`, `noLofChoices`).
4. **The view** (`state/matchupView.js`) shows the chip from `...Helps`
   alone, with no `&&` or `||` beside it.
5. **The ledger line** comes from the same MOD function as the engine
   input.
6. **GAME_RULES.md** gets the rule, with Alex's ruling and its date, or
   flagged as AGENTS.md "Rulings" says until he confirms.
7. **Tests:**
   - a deterministic case for each interaction with the existing chips
     (Fireteam of 5, Sixth Sense, zones)
   - a case for Classic if the chip's param reaches it

## Written once: before and after (from #118)

| Before | After |
|---|---|
| `kind === 'dodge' \|\| kind === 'reset'` in 8 places | `army/weapons.js isEvasion(w)` |
| `evades(x, incoming) && incoming?.kind !== 'smoke'` in `evade.js` | `evades` decides Smoke; `evadeInputs` reads `evades` alone |
| `export const TEAM_OPS_FIRETEAM = 3` in `rules/modifiers.js` | `TEAM_SIZE.HARIS`, exported from `army/fireteams.js` |
| `{..., name: 'Marksmanship'}` | `SKILL_NAME[SKILL.MARKSMANSHIP]` |
| `(w.row.burst ?? 1) + attackBonuses(r).burst` in the chip | `shotBurst(x)`, also drawn by `burstLines` |
| `hit.parent ? ... : ...` to tell a Team-Ops trooper | a `teamOps` flag the search sets |
| `Unopposed.jsx` compares two rendered State labels | `results/unopposed.js` compares State keys |
| `selected === g.w.key && g.w.kind === 'dodge' && dodgeToggles.length` | `dodgeToggles.length` (the view only gives toggles to a Dodge) |
| `summarize(result, targets)` in two of four callers | every caller passes `params` |

## Components

- A component reads a view and dispatches actions. Every condition in a
  `.jsx` comes from the view (`view.noLofChip`, `view.supportwareOn`).
- `style={{}}` only for values computed at runtime (a bar's width).
- Colours come from `tokens.css` variables.

## Tests

- **Files and names.**
  - Group tests by game topic (`dodge.test.mjs`, `zones.test.mjs`), not one
    per module.
  - A new test file starts with a one-line header and
    `// Run with: yarn test:js`, as most do.
  - A test name is a sentence that states the rule: `'Dodge (-3): the
    attacker takes -3 while the user Dodges; not its own Dodge'`.
  - Put the arithmetic in a comment on the assertion: `// BS 12 +3 range -3`.
- **Fixtures.** Use `rules/testFixtures.mjs` (`profile`, `option`, `derive`)
  and `rules/testMatchups.mjs` (`side`, `combi`, `duel`) rather than
  building sides by hand.
- **Real-data sweeps.** An invariant over army.json catches what a fixture
  can't: every ARM input within `LIMITS.arm`, Enhanced Reaction offered
  exactly when it changes the Burst. One that some change to the data can
  make fail is a `...Problems(army)` check (`rules/invariants.js
  armLimitProblems`), run by fetch-army too; its test runs it on army.json
  and on that broken copy. One only a code change can fail stays a test.
- **Refactors.** Start with a "Tests: pin ..." commit that passes before and
  after. In the PR, report a before/after comparison over many setups.
- **Bug fixes.** The test fails without the fix; say so in the PR ("fails
  on c164852").

## Commits

- Subject: `Area: what changes, in plain words`, about 60 characters, no
  `feat:` prefixes. For example:
  - `Evasions: one isEvasion; Smoke decided once in evades`
  - `PARA save: ARM input up to 15, so PH 17 in cover saves on 14`
- Body: why, in a few lines or bullets.
- One subject per commit, and each commit leaves `yarn test:js` and
  `ARMY_DATA=fixture yarn build` passing. Squash fixups before review.

## Pull requests

- Alex merges, by rebase. When your PR needs changes, he (or an
  agent working for him) may push commits onto your branch and squash-merge
  it; pull before you push again, and never force-push over them.
- The template (`.github/pull_request_template.md`) asks for:
  - What changes for the player, with a before/after figure for a behaviour
    change ("Immobilize-A goes from 22.6% to 19.7%").
  - One section per item, each with its ruling: `(Alex, <date>)`, or the
    flag from AGENTS.md "Rulings".
  - The screens it reaches, and those it doesn't:
    Matchup, Classic, share card, saved roll, Settings, Worker card.
  - Checks: typecheck, test:js, test:engine, build, layering with no new
    exemption.
  - Worth a hard look: the parts you are least sure of.
- If the diff has something the description doesn't mention, it is either
  missing from the description or doesn't belong in the PR.

## Before you open a PR

Go through this on `git diff main...` and fix what you find. Reviewers use
the same list.

1. For each new condition, helper, number or skill name: grep for it.
   Does it already exist? Is it now in two places?
2. Each new chip: one `...Helps`, read by the view with nothing beside it,
   and its MODs built from the same function.
3. Each `.jsx` change: does a component now decide something (a kind check,
   a computed "is on", a comparison of labels)? Move it to the view.
4. Anything classified by a name or a label? Carry a flag or a key instead.
5. Each function whose signature you changed: did every caller change
   (Matchup, Classic, share card, saved roll, Settings, Worker card)?
6. Comments: does every header and "why" above changed code still say what
   the code does?
7. Dead code: fallbacks that can't happen, lookups only a test uses,
   unused variables (`yarn typecheck` reports them in src/, worker/ and updater/;
   check tests and scripts/ by eye).
8. Tests:
   - each new interaction has a case
   - a bug fix's test fails without the fix
   - a new bound, or a rule a data change can break, has a `...Problems(army)`
     check with a broken copy (AGENTS.md "Tests")
   - a search change has hard cases
9. Generated or data files: each has a CI check.
10. Commits: no binaries, caches or throwaway files; nothing added then
    deleted.
11. Rulings: every rule you read yourself is flagged
    `(proposed by <name>, <date>, awaiting Alex)` in GAME_RULES.md and the
    code comment, and the PR's rulings box is ticked. Nothing under your
    own name alone.
12. Scope: is everything in the diff in the description, and is it one
    change?
