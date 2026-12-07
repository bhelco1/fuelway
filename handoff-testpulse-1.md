# Register Fuelway as a testpulse project

Fuelway (`bhelco1/fuelway`, public) is a new project of Bobby's: a road-trip fuel planner with live per-station prices, shipped as an Electron desktop app and a Capacitor phone app from one shared UI and planning core. Its CI calls testpulse's shared report action from its first run, so the testpulse side should land before Bobby sets the key. It is also the first project to report from Node's built-in test runner (`node:test`), a tool with no fixture yet (standard section 3).

## Evidence

- Workflow: `.github/workflows/ci.yml` (local: `../Fuelway/.github/workflows/ci.yml`). Jobs `test` and `ui`; triggers `push` to `main`, `pull_request`, `workflow_dispatch`, weekly `schedule` (Mondays 06:41 UTC). Job `test` runs a `Lint` step (`npm run lint`, ESLint 10.16) after `npm ci` and before the test steps; it does not report to testpulse. Every test step has `if: ${{ !cancelled() }}`, so the tests still run and report when lint fails, and every report step has `if: always()`.
- Report map (agreed with Bobby 2026-11-27):

  | job | module | platform | format | results | coverage | tests | layer |
  |---|---|---|---|---|---|---|---|
  | `test` | `core` | `node` | junit | `test-results/core.xml` | istanbul `coverage/core/coverage-summary.json` (c8 12 over `src/core/**`, `mobile/bridge-core.js`) | 67 | unit |
  | `test` | `trip` | `node` | junit | `test-results/trip.xml` | none | 12 | integration |
  | `ui` | `ui` | `chrome` | junit | `test-results/ui.xml` | none | 30 | component |

- JUnit producer: Node 24 `node --test --test-reporter=junit`. Checked locally: `testsuites` root with `testcase` children and no nested `testsuite`, `time` plain decimal seconds, and **every testcase has `classname="test"`**. Suite globs therefore can't separate layers; the rules below match on `module`. `(module, suite, name)` is unique within each report (68, 12 and 30 distinct names). The `core` report's 68 are 63 logic tests and the 5 tests of `test/conformance.test.js` (engineering standard rule 9.2), which reads the workflow and test config. A deliberately failing test still writes its file, with a `failure` element.
- The `ui` suite drives the real renderer (`src/renderer`) in Google Chrome through `playwright-core` 1.65 with a fake `window.fuelway` backend, at desktop and phone viewport sizes inside one test file; it is one platform (`chrome`), not several Playwright projects.
- Coverage floors are enforced in CI on `core`: `test:ci:core` runs c8 with `--check-coverage --lines 97 --branches 84`, so the step fails below 97% lines or 84% branches (measured 2026-12-05: 99.23% lines, 86.73% branches). testpulse's `coverage_floors` holds lines only; the branch floor is enforced in CI but has no place there.
- Not in CI: `check-key.sh`, a live check of the Google key against Places API (New), Routes API and Map Tiles API (3 checks, real billed calls), run by hand before a build is shared.
- `TESTPULSE_URL` and `TESTPULSE_TOKEN` are not set on the repo yet.

## What to do in testpulse

1. Required: add `projects/fuelway.yaml` per `docs/reporting-standard.md` section 9.
   - `slug: fuelway`, `name: Fuelway`, `visibility: public`, `default_branch: main`, `expected_cadence_days: 8`, `sort_order`: next free value.
   - Tagline: "Road-trip fuel planner: where to stop, each station's live price, and the drive time." Description from `../Fuelway/README.md`.
   - Dev stack: Desktop: Electron 39, electron-builder 26. Phone: Capacitor 8 (Android). Web: HTML, CSS, JavaScript, Leaflet 1.9. Services: Google Routes API, Places API (New), Map Tiles API. Delivery: GitHub Actions.
   - Test stack: Runners: node:test (Node 24). Browser: playwright-core 1.65 with Google Chrome. Coverage: c8 12 (V8).
   - `layer_rules`: `{ module: trip }` → `integration`; `{ module: ui }` → `component`; `default: unit`.
   - `coverage_floors: { core: 97 }` (the line floor CI enforces).
   - `declared_suites`: `{ name: Live Google API check (check-key.sh), layer: api, count: 3, status: authored_not_executed, note: Real billed calls; run by hand before sharing a build. }`
2. Required: node:test is an unproven tool. Capture real result files into `fixtures/fuelway/junit/` (`core.xml`, `trip.xml`, `ui.xml`) and `fixtures/fuelway/istanbul/core.json`, from the first CI run's workspace or from the local checkout: `cd ../Fuelway && npm ci && npm run test:ci:core && npm run test:ci:trip && npm run test:ci:ui` (the last needs Google Chrome). Scrub local paths from any failure text. Record provenance and the capture command in `fixtures/README.md`. Add parser tests for node:test JUnit and layer-rule tests in `lib/ingest/layer-rules.test.ts` asserting 67 unit, 12 integration and 30 component.
3. Required: merge and run `projects:sync` (testpulse's `prod-ops` skill) so the project exists before Bobby issues the key.
4. Question: is `component` the right layer for screen tests that render the real UI with a faked backend? Bobby chose it over `e2e`; say so if testpulse's definitions disagree.

## What not to do

- Do not run `npm run project:add fuelway`. Bobby issues the key and pipes it into `gh secret set TESTPULSE_TOKEN -R bhelco1/fuelway`.
- Do not mask failures anywhere: no `continue-on-error` on test steps, no `|| true`, no retrying tests to green, no quarantining.
- Do not edit anything in `../Fuelway`, and do not change the standard or the API contract.

## How to verify

- `projects/fuelway.yaml` is synced; the Fuelway page exists on Testament (empty until the first report).
- Layer-rule tests pass against the captured fixtures: 67 unit, 12 integration, 30 component.
- After Bobby sets the key, a `workflow_dispatch` run of Fuelway's CI shows under **All branches** with three reports (`test/core/node`, `test/trip/node`, `ui/ui/chrome`), 110 tests, that pyramid, coverage on `core` drawn against its 97% floor, the declared API suite listed separately, and no testpulse warnings in the job logs.

## Report back

In `handoff-testpulse-1-reply.md` at the root of testpulse (its own repo; this file stays in Fuelway): the testpulse PR and merge commit, the sync confirmation, the fixture files captured and from which run, and any rule Fuelway doesn't meet, named rule by rule.
