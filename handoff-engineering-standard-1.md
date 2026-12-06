# Add Fuelway to the engineering standard's projects

Fuelway (`bhelco1/fuelway`, public) is a road-trip fuel planner shipped as an Electron desktop app and a Capacitor phone app from one shared UI and planning core. It is registered in testpulse (see `handoff-testpulse-1.md`) and so is in scope of the engineering standard (section 1). Row A2 of its dev plan (`docs/dev-plan-weather-stops.md`) brought it to v2: a linter in CI, coverage floors, a conformance test and the conformance statement. It now needs its row in `projects.md`.

## Evidence

Paths are in the Fuelway repo (local checkout: `../Fuelway/`).

- Conformance statement, v2, verbatim from STANDARD.md section 11: `CLAUDE.md`, section "Engineering standard".
- CI: `.github/workflows/ci.yml`. Triggers `push` to `main`, `pull_request`, `workflow_dispatch` and a weekly `schedule` (rule 4.1). Jobs `test` (lint, logic tests with coverage, whole-trip tests) and `ui` (screen tests in Google Chrome).
- Linter (rule 4.2): ESLint 10.16.0 with `@eslint/js` 10.0.1 recommended rules, `eslint.config.js`, run as `npm run lint` in the `Lint` step of the `test` job. Plain JavaScript, no type checker.
- Coverage floors (rules 4.3, 4.3a): `package.json` script `test:ci:core` runs c8 12 with `--check-coverage --lines 97 --branches 84` over `src/core/**` and `mobile/bridge-core.js`. Measured 2026-12-05: 99.23% lines (516/520), 86.73% branches (242/279). Each floor is the lowest whole number within 3 points of its measured value.
- Conformance test (rule 9.2): `test/conformance.test.js`, run in CI by `test:ci:core`. Five tests, one each for 4.1, 4.3 (with the floors 97 and 84 recorded as constants), 5.1, 5.2 and 5.4. Each was seen failing on a planted violation (listed in the row A2 PR).
- Pins (rule 4.5): Node 24 via `actions/setup-node`; ESLint, `@eslint/js` and `globals` pinned exactly; c8, playwright-core and electron are caret ranges fixed by `package-lock.json` and `npm ci`. `ubuntu-latest` is not pinned (a SHOULD).
- Branch protection (rule 7.2): on `main`, set by the orchestrator in row A2; verify with `gh api repos/bhelco1/fuelway/branches/main/protection`.
- The row A2 pull request: CI runs red on a deliberate lint error and on a deliberate coverage drop, both reverted.

## What to do in engineering-standard

1. Required: add Fuelway to the table in `projects.md`:

   | Project | Repo | Visibility | unit-testable | domain core | Coverage floor | Mutation floor |
   |---|---|---|---|---|---|---|
   | Fuelway | bhelco1/fuelway | public | yes | no (none declared; Bobby's call to revisit) | 97% lines, 84% branches (`src/core`, `mobile/bridge-core.js`) | — |

   Profile: all, unit-testable, public. No domain core is declared. `src/core/planner.js` (fuel stop choice and cost math) is the closest candidate; whether to declare it, which would bring in rule 4.4 and a mutation floor, is Bobby's decision, not this handoff's.
2. Required: exceptions: none. Add nothing to the Exceptions section for Fuelway.
3. Question: `projects.md` lists only line floors for the other projects except routeserve. Say if Fuelway's branch floor should be written differently.

## What not to do

- Do not edit anything in `../Fuelway`.
- Do not change STANDARD.md or move Fuelway to a version other than v2.
- Do not declare a domain core for Fuelway.

## How to verify

- `projects.md` has the Fuelway row above, with floors matching `test:ci:core` in Fuelway's `package.json`.
- Fuelway's `CLAUDE.md` names v2, and `test/conformance.test.js` passes in the latest CI run on `main`.

## Report back

In `handoff-engineering-standard-1-reply.md` at the root of engineering-standard (its own repo; this file stays in Fuelway): the PR and merge commit, the row as written, and any rule Fuelway does not meet, named rule by rule.
