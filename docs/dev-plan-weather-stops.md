# Dev plan: weather window and stops along the way

Written 2026-12-05 for a Claude Code CLI session acting as orchestrator. Status of each row lives in the table in section 6; update it as rows close, and mirror phases in `docs/plan.md` and `STATUS.json`.

## 1. What is being built

Two features, each removable, each behind a switch.

**Weather window.** After a trip is planned, Fuelway scores every candidate departure by the worst weather the driver would meet at the time they reach each point, and shows a grid of departures (rows = days, columns = times of day), a one-sentence verdict for the chosen departure, and the weather at each place hour by hour. Choosing a departure sets the trip's clock times.

**Stops along the way.** The driver types what they want ("tacos") and roughly when ("around 12:30"). Fuelway works out where they will be at that time, searches the road ahead of that point, ranks places by rating, review count and added drive time, and adds the chosen place to the trip as a stop. Later times, the total, Send to phone and the printed sheet all include it.

**Reference mockup.** `docs/mockup-weather-stops.dc.html` is the source of the clickable mockup Bobby approved for investigation (layout, wording, colours, behaviour; its data is invented and its route is fixed). Treat its screen layout and copy as the starting design. It is a Design-canvas file, not app code: read it, do not import it.

**Bobby's constraints** (from `CLAUDE.md`): no feature bloat; each feature in its own files so it can be backed out; very easy to use; robust. Weather is one grid plus one verdict line. Stops is one "Add a stop" box. No radar, no forecast pages, no browsing, no favourites, no review text.

## 2. How this plan is run

This project follows the [engineering standard, v2](../../engineering-standard/STANDARD.md). Sections 3, 5, 7, 8 and 14 govern this work. In short:

- **Orchestrator** (the session holding this plan): takes one row at a time, in order. Writes the worker's prompt from the row and the sections it cites. Does not write product code or tests (rule 8.5), except a one- or two-line fix found in review.
- **Worker agent**: one per row. Receives the row, the files in scope, the acceptance criteria and the stop conditions. Never receives the Google API key or any secret (rule 8.4); all tests use the fake Google in `test/fake-google.js` and new fakes beside it. Writes the failing test first (rule 3.2), then the code, runs the checks, and reports real output with counts (rules 3.4, 8.1).
- **Gate** (orchestrator, after each worker reports), all must hold before a PR is opened:
  1. Rerun `npm test` and the lint yourself; cite the counts.
  2. `git diff --stat` shows only files in the row's scope.
  3. No masking: no `.skip`, `.only`, `|| true`, `continue-on-error`, retries, or lint suppressions added.
  4. No test removed or weakened without a named replacement (rule 3.3).
  5. No dependency, CI or test-config change the row did not call for.
  6. Each new test bites: plant the bug it guards against, see it fail, revert. Record which bugs were planted.
  7. Every factual claim in the worker's report about an outside API is backed by a link to the provider's documentation that you opened yourself. A worker that guessed a field name, limit or price is sent back.
  8. With both feature switches off, `test/flags-off.test.js` passes (from row B1 on).
  A failed gate sends the row back to a worker with the reason. The orchestrator does not patch it.
- **PRs**: one branch and one PR per row (`feat/weather-b2-scoring`), conventional commit prefixes, PR description says which worker built it and lists planted bugs. CI green on the head commit. Merge only on Bobby's go-ahead, for the PR or a named series (rule 7.4).
- **Bugs** found outside a row's scope become GitHub issues with the standard labels (section 14), not side fixes.
- **Stop and ask Bobby** (rule 8.3) for anything in section 3 not yet decided, any new dependency, anything with a recurring cost, a case this plan does not cover, or a test that looks wrong.
- If the `agent-pr-loop` skill named by the standard is installed, use it; this section is the fallback when it is not.

## 3. Decisions Bobby must make before the rows that need them

| # | Decision | Needed by | Recommended |
|---|---|---|---|
| D1 | Create `bhelco1/fuelway` (public). It did not exist on 2026-12-05. | A1 | Yes |
| D2 | Add ESLint as a dev dependency (standard rule 4.2 needs a linter; the project has none). | A2 | Yes |
| D3 | Test cap. Decided 2026-12-05: 100 (was 50, and full). The features need about 39 tests; "every test must bite" stays. | decided | 100 |
| D4 | Enable Google **Weather API** on the Fuelway key and add it to the key's API restrictions. Its price and free allowance have not been checked (row B0 does that and reports before any code). | B0 | Decide after B0's report |
| D5 | Where the feature switches live: a file only Bobby edits, or visible in Settings. | B1 | File only (no new UI) |
| D6 | Weather warnings from the US National Weather Service cover the US only. Acceptable? | B4 | Yes |
| D7 | Thresholds in section 5.2 (what counts as "postpone") and ranking weights in 5.4. | B2, C2 | Start with the tables; tune after use |

Record each answer in the Log (section 8) with the date.

## 4. Architecture

### 4.1 Rules that keep the features removable

- New logic goes in new files under `src/core/` (no Electron, DOM or Capacitor, as today). New screen code goes in new files under `src/renderer/`, loaded by their own `<script>` tags and talking to `app.js` only through DOM events, the way `sendtophone.js` does (`fuelway:planned`, `fuelway:cleared`).
- `src/core/features.js` exports the switches: `{ weather: true, stops: true }`, overridable per D5. With a switch off, the feature's code is not called, its network requests are never made, and its markup stays hidden.
- Existing files change only at named hook points (section 4.3). Any other edit to an existing file is out of scope for every row.
- The README gains a removal list per feature, like "Send to phone (removable)".

### 4.2 New files

| File | Purpose |
|---|---|
| `src/core/features.js` | Feature switches |
| `src/core/timeline.js` | Turns a planned trip plus a departure time into clock times at sample points, fuel stops and extra stops; sunrise/sunset per point |
| `src/core/weather.js` | Fetch hourly forecasts and alerts for sample points (through an injected fetch); normalise to one shape |
| `src/core/weatherscore.js` | Pure scoring: level per point-hour, worst moment per departure, verdict text, best window |
| `src/core/stops.js` | Where the driver is at a time; search request; ranking; open-at-arrival check |
| `src/renderer/weather.js` | Departure grid, verdict, weather chips |
| `src/renderer/stops.js` | Add-a-stop box, results, add/remove |
| `test/weather.test.js`, `test/weatherscore.test.js`, `test/timeline.test.js`, `test/stops.test.js`, `test/flags-off.test.js` | Tests; fakes go in `test/fake-weather.js` and additions to `test/fake-google.js` |

### 4.3 Hook points in existing files (the only permitted edits)

| File | Change |
|---|---|
| `src/core/planner.js` | `planTrip` accepts `extraStops` (see 5.3). A general ability with its own tests; it stays even if Stops is removed, and does nothing when the list is empty. |
| `src/core/trip.js` | Pass `extraStops` and `departure` through; expose what `timeline.js` needs (route points with cumulative miles and seconds). No weather or stop logic here. |
| `src/core/routelink.js` | Include extra stops, in trip order, as waypoints. |
| `src/renderer/app.js` | Render extra-stop rows; show clock times when a departure is set; dispatch one new event, `fuelway:replan`, that feature files use to request a re-plan. |
| `src/renderer/index.html`, `styles.css` | One container and one script tag per feature; styles in a clearly marked block. |
| `src/main.js`, `src/preload.js`, `mobile/bridge-core.js` | One bridge method per feature (`weatherFor(...)`, `findStops(...)`), mirroring `planTrip`. The key never reaches the renderer beyond what it does today. |

## 5. Behaviour and acceptance criteria

### 5.1 Timeline

- Sample points: one about every 50 miles along the route, plus every fuel stop, every extra stop and the destination. At most 30 points; on longer routes widen the spacing.
- For a departure time, each point gets an arrival time from the plan's leg times, including time spent at fuel stops and extra stops.
- Times are shown in the local time of the place (the trip can cross time zones). The forecast response for each point is the source of its time zone; do not hard-code zones.
- `dark` is true when the arrival is before sunrise or after sunset at that point, computed from date, latitude and longitude (no service).

### 5.2 Weather scoring (initial thresholds, one table in `weatherscore.js`; D7)

| Level | Any of |
|---|---|
| postpone | snow, ice or freezing rain with probability ≥ 50%; wind gusts ≥ 50 mph; visibility under ¼ mile; an active NWS warning for winter storm, blizzard, ice storm or high wind covering that point at that time; a "some weather" snow/ice condition met after dark |
| some weather | rain with probability ≥ 50%; snow or ice with probability 20–49%; gusts 35–49 mph; visibility under 1 mile; thunderstorm probability ≥ 40%; an active NWS advisory |
| clear | none of the above |

- A departure's level is its worst point-hour. Its "worst moment" names that condition, place and local time, and says "after dark" when it is.
- Candidate departures: 6 am, 9 am, noon, 3 pm, 6 pm (start-point local time) for today and the next four days; candidates in the past are omitted.
- Best window: the earliest "clear" candidate; if none, the earliest "some weather"; if none, say every window in range is poor.
- Forecast hours beyond what the provider returned score as "unknown", shown as such, never as clear. Days 4 and later are drawn faded.
- One forecast fetch per sample point serves every candidate departure. Results are cached in memory for 30 minutes per point.
- Failure handling: if forecasts fail for some points, score the rest and say which stretch is missing; if all fail, the trip plan still shows, with a plain message in the weather area. Weather never blocks or delays the fuel plan.

Acceptance (tests named in rows): scoring table boundaries; worst-moment selection; dark escalation; unknown hours; past candidates omitted; time-zone crossing; partial and total fetch failure; call budget (points ≤ 30, one forecast request chain per point, alerts per D6); nothing fetched with the switch off.

### 5.3 Extra stops in the planner

- `extraStops`: list of `{ id, name, address, lat, lng, minutes, driveMeters, driveSeconds, backMeters, backSeconds }` where drive/back are Google's leg distances and times from the search origin to the place and from the place onward.
- The planner places each stop by projecting it onto the route, charges its detour miles to fuel, adds its minutes and detour time to every later arrival, and keeps the reserve rule intact (a detour may bring a fuel stop earlier).
- `routelink.js` emits waypoints in trip order, fuel and extra stops interleaved, still at most 9 per link.

Acceptance: fuel never drops below reserve with a detour added; totals (miles, gallons, time) include it; ordering with fuel stops correct before, between and after; empty list changes nothing (snapshot of an existing trip result).

### 5.4 Stops search and ranking (initial weights in one table; D7)

- Position at the requested time comes from the timeline. If the driver is not on the road then, say so and search nothing.
- Search the road ahead of that position (about the next 60 miles of route) with the existing search-along-route call, origin set to that position, free-text query as typed.
- Drop a result when: it projects behind the position; added drive time exceeds 15 minutes; its listed hours say it is closed at the arrival time (unknown hours are kept and labelled "hours not listed"); it is not operational.
- Added drive time = (origin→place + place→destination) − (origin→destination), from Google's routing data, not straight-line distance.
- Score = Bayesian rating `(rating × n + 4.0 × 50) / (n + 50)` minus `0.03` per added minute. Top score is "Best pick". Show at most 3.
- If a result is within 1 mile of a planned fuel stop, say "one stop instead of two". Moving a fuel stop to suit a food stop is out of scope.
- Adding a result re-plans with it as an extra stop; removing it re-plans without. One search per press of the button; typing does not search.

Acceptance: ranking order on fixed fixtures (many-review 4.6 beats few-review 4.9); each drop rule; off-road message; added-time arithmetic; fuel-stop proximity note; call budget (one search and at most one route request per lookup); nothing fetched with the switch off.

### 5.5 Screens

Follow the mockup. Real `<button>`, `<label>` and `<input>` elements; levels are distinguished by lightness and a word in each cell, not hue alone; nothing overflows at phone width (390 px); the weather grid scrolls sideways inside its own box on narrow screens. UI tests run at desktop and phone sizes with a fake bridge, as `test/ui.test.js` does today.

## 6. Rows

Status: `todo`, `active`, `review`, `done`, `blocked (reason)`.

### Phase A: foundation (the project must be on GitHub and meet the standard first)

| Row | Work | Scope | Done when | Status |
|---|---|---|---|---|
| A1 | Put the repo on GitHub. Bobby creates `bhelco1/fuelway` (D1). Move `ci.yml` to `.github/workflows/ci.yml`, remove `linktest` and `.github/workflows/probe`, initial commit on `main`, push. Confirm no secret or build output is tracked (`fuelway-key.txt`, `src/bundled-key.txt`, `dist/`, `mobile/www/`). Fix the outdated gotcha in `CLAUDE.md` that says commits are run by Bobby. | repo setup, `CLAUDE.md` | First CI run exists; both jobs' test counts cited (34 + 4, 12) | done |
| A2 | Meet the standard: ESLint with CI step (D2); coverage floors enforced by c8 (measured 2026-11-27: 99.2% lines, 86.6% branches on `src/core` + `mobile/bridge-core.js`; set floors within 3 points below what you measure, never below 80% lines); branch protection on `main` requiring the `test` and `ui` jobs; standard issue labels; add the repo to the shared project board; conformance statement in `CLAUDE.md`. Entry in `../engineering-standard/projects.md` goes by handoff file to that repo, not by editing it. | CI, config, `CLAUDE.md`, `handoff-engineering-standard-1.md` | CI red on a deliberate lint error and on a deliberate coverage drop (both reverted); protection verified with `gh api` | done (board waits on a `gh` scope) |
| A3 | D3 is decided and the cap in `CLAUDE.md` is already 100. Check `handoff-testpulse-1.md` is still accurate and tell Bobby it is waiting for a testpulse session (do not edit testpulse). Update `docs/plan.md` and `STATUS.json`. | docs | Files updated; PR merged | done |

### Phase B: weather window

| Row | Work | Scope | Done when | Status |
|---|---|---|---|---|
| B0 | Research only, no code. From the providers' own documentation, establish and write to `docs/weather-api-notes.md` with links: Google Weather API hourly-forecast request, paging and maximum page size, the exact response fields for precipitation type and probability, thunderstorm probability, wind gust, visibility, time zone, and units; its price and free allowance; whether it can be called with an API key restricted like Fuelway's. National Weather Service: the alerts-by-point request, the fields giving event name, severity, onset and end, and its required request headers and rate guidance. Places API (New): which billing tier `rating`, `userRatingCount` and `regularOpeningHours` fall in for text search. Report to Bobby for D4. | `docs/weather-api-notes.md` | Every statement has a link the orchestrator opened; D4 answered | done |
| B1 | `features.js` (D5) and `test/flags-off.test.js`: with both switches off, a trip plans exactly as before and the fake backends record zero weather or stop requests. Add the `fuelway:replan` hook and departure pass-through in `trip.js`/`app.js` with no visible change. | 4.2, 4.3 files named here | Tests pass; existing 50 untouched and green | done |
| B2 | `timeline.js` and `weatherscore.js` per 5.1 and 5.2. Pure logic, fixtures only. | those two files and their tests | Acceptance list in 5.2 covered; each test shown to bite | blocked (paused by Bobby; PR #8 reviewed, open, unmerged) |
| B3 | `weather.js` (core): forecast fetch with paging, normalisation, 30-minute cache, partial-failure handling, using `http.js` retry rules; `test/fake-weather.js` shaped from B0's notes. Bridge method on desktop and phone. | `src/core/weather.js`, bridge files, tests | Call-budget and failure tests pass; no real network in tests | blocked (paused by Bobby) |
| B4 | NWS alerts (D6) folded into scoring; a failure to fetch alerts degrades to forecast-only with a note. | `weather.js`, `weatherscore.js`, tests | Warning and advisory fixtures change the level as 5.2 says | blocked (paused by Bobby) |
| B5 | `src/renderer/weather.js`: grid, verdict, best-window button, weather chips and clock times in the plan, faded far days, unknown cells, messages for partial/total failure. | renderer files in 4.3, UI tests | UI tests at desktop and phone sizes; keyboard reachable; no overflow at 390 px | blocked (paused by Bobby) |
| B6 | Check on a real key (Bobby at the keyboard): extend `check-key.sh` with a Weather API check; one real trip; compare two cells by hand against the provider's own forecast. README section "Weather window (removable)". | `check-key.sh`, README | Bobby's go-ahead; removal list written | blocked (paused by Bobby) |

### Phase C: stops along the way

| Row | Work | Scope | Done when | Status |
|---|---|---|---|---|
| C1 | Planner `extraStops` per 5.3, and `routelink.js` waypoints. | `planner.js`, `trip.js`, `routelink.js`, tests | Acceptance in 5.3; existing planner tests unchanged and green | todo |
| C2 | `stops.js` (core) per 5.4, fake results added to `test/fake-google.js`, bridge method. | `src/core/stops.js`, bridge files, tests | Acceptance in 5.4 | todo |
| C3 | `src/renderer/stops.js`: the box, results, add/remove, stop row in the plan, inclusion in Send to phone and the printed sheet. | renderer files, UI tests | UI tests both sizes; removing a stop restores the previous plan exactly | todo |
| C4 | Real-key check with Bobby; README "Stops along the way (removable)". | README | Bobby's go-ahead | todo |

### Phase D: ship

| Row | Work | Done when | Status |
|---|---|---|---|
| D1r | Rebuild Mac and Windows apps and the Android APK; list open `sev1` issues (rule 14.9); Bobby signs the Mac build (`sign-mac.sh`) and tries both features. | Bobby's release go-ahead | todo |

Rows B2 and C1 do not depend on each other and may run in parallel workers on separate branches. Everything else runs in order.

## 7. Out of scope

Radar or map weather layers; road closures and chain requirements; adjusting MPG or reserve for wind or cold; moving a fuel stop to suit a food stop; saved places; reading reviews; any service other than Google Weather, Google Places/Routes and the National Weather Service; iPhone.

## 8. Log

- 2026-12-05: Plan written from the investigation and the approved mockup. Repo not yet on GitHub. Decisions D1–D7 open.
- 2026-12-05: D1 done: `bhelco1/fuelway` created and the initial commit pushed; first CI run green (34 + 4 + 12 tests). The rest of row A1 (cleanup of `_to_delete/` and `linktest`, which only Bobby can delete) is his. D3 decided: test cap 100.
- 2026-12-05: A1 checked: CI run 47594715879, `test` 34 + 4 and `ui` 12, all passing; nothing secret or built is tracked; `linktest` and `probe` are out of git (git-ignored on disk). Bobby's decisions: D2 add ESLint; D5 switches in a file only, no new UI; D6 NWS warnings US-only is acceptable. D4 waits on B0; D7 open (needed by B2).
- 2026-12-05: A3 run before A2, because standard rule 9.2 adds a conformance test in A2.
- 2026-12-05: A2 done (PR #3): ESLint 10.16.0 in CI; c8 floors 97% lines, 84% branches (measured 99.23%, 86.73%); `test/conformance.test.js` (5 tests). The orchestrator set branch protection (`test`, `ui`, admins, no force push or delete) and the standard labels. Adding the repo to the project board waits on Bobby's `gh auth refresh -s project`. Red CI on a planted lint error (run 47595728103) and coverage drop (run 47595809190), both reverted.
- 2026-12-05: D7: Bobby: start with the tables in 5.2 and 5.4, tune after use. Leftover `linktest` and `_to_delete/` deleted at his request. B0 started.
- 2026-12-05: B0 done (PR #5, `docs/weather-api-notes.md`); the orchestrator opened each cited page. About 150 Weather calls per trip; 10,000 free a month, then $0.15 per 1,000. A stop lookup bills as Text Search Enterprise + Atmosphere (1,000 free a month shared with fuel searches, then $40 per 1,000). Google requires "Source: Includes weather data from Google" beside the data (B5).
- 2026-12-05: D4: Bobby approved enabling the Weather API on the Fuelway key at the B6 check, with a daily quota cap. B1 started.
- 2026-12-05: B1 done (PR #7). Place names (Bobby, option a): an unnamed weather point is named after the nearest known town behind it, e.g. "40 mi past Boise, ID"; fuel stops go by their town; no new API calls.
- 2026-12-05: B2 built and reviewed (PR #8: 11 tests, suite at 70; the orchestrator's planted hour-boundary bug sent it back once; sun times checked against the USNO API). Not merged.
- 2026-12-05: Bobby paused all weather work: he did not much like the design and is exploring other designs. B2's PR stays open until the new design says whether its scoring logic still fits. Phase C (stops) is not started.
- 2026-12-05: Engineering standard: v2 merged there (#4), Fuelway added to `projects.md` (#5), the Bugs board (github.com/users/bhelco1/projects/1) named in rule 14.2 (#6). Testpulse registration handoff sent.
