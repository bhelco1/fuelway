# Dev plan: weather window and stops along the way

Written 2026-12-05 for a Claude Code CLI session acting as orchestrator. Status of each row lives in the table in section 6; update it as rows close, and mirror phases in `docs/plan.md` and `STATUS.json`.

## 1. What is being built

Two features, each removable, each behind a switch.

**Weather on the trip map** (redesigned 2026-12-05; replaces the departure grid). There is no weather screen. After a trip is planned, the trip screen the driver already has gains: one sentence saying whether to go, with one button to switch to a better departure when there is one; a weather balloon on the map over the start, each stop and the destination, showing the forecast for the time the driver gets there; the bad stretch of road drawn thick in its level's colour; a weather tag on each row of the stop list; and a play button that drives a car along the route at high speed with a weather bubble over it. The driver picks a departure day and time; that sets the trip's clock times.

**Stops along the way.** The driver types what they want ("tacos") and roughly when ("around 12:30"). Fuelway works out where they will be at that time, searches the road ahead of that point, ranks places by rating, review count and added drive time, and adds the chosen place to the trip as a stop. Later times, the total, Send to phone and the printed sheet all include it.

**Reference mockups.** Both are Design-canvas files, not app code: read them, do not import them. Their data is invented and their route is fixed.

- Weather: `docs/mockup-weather-map.dc.html`, the design Bobby chose on 2026-12-05. Treat its layout, wording, colours and behaviour as the starting design. Its map is a simplified drawing; the app draws on the existing Leaflet map.
- Stops: the "Add a stop" box in `docs/mockup-weather-stops.dc.html`. The departure grid and the "hour by hour" list in that file are superseded: do not build them.

**Bobby's constraints** (from `CLAUDE.md`): no feature bloat; each feature in its own files so it can be backed out; very easy to use; robust. Weather is one sentence, balloons on the map and tags on the stop list the app already has, and one play control: no new screen. Stops is one "Add a stop" box. No radar, no forecast pages, no browsing, no favourites, no review text.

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
| D3 | Test cap. Decided 2026-12-05: 100 (was 50, and full), then raised to 150 the same day when the remaining rows were estimated at about 102. "Every test must bite" stays. | decided | 150 |
| D4 | Enable Google **Weather API** on the Fuelway key and add it to the key's API restrictions. Its price and free allowance have not been checked (row B0 does that and reports before any code). | B0 | Decide after B0's report |
| D5 | Where the feature switches live: a file only Bobby edits, or visible in Settings. | B1 | File only (no new UI) |
| D6 | Weather warnings from the US National Weather Service cover the US only. Acceptable? | B4 | Yes |
| D7 | Thresholds in section 5.2 (what counts as "postpone") and ranking weights in 5.4. | B2, C2 | Start with the tables; tune after use |

Record each answer in the Log (section 8) with the date.

## 4. Architecture

### 4.1 Rules that keep the features removable

- New logic goes in new files under `src/core/` (no Electron, DOM or Capacitor, as today). New screen code goes in new files under `src/renderer/`, loaded by their own `<script>` tags and talking to `app.js` only through DOM events, the way `sendtophone.js` does (`fuelway:planned`, `fuelway:cleared`).
- `src/core/features.js` exports the switches: `{ weather: true, weatherDrive: true, stops: true }`, overridable per D5. `weatherDrive` (the play button and car) does nothing unless `weather` is on, and can be turned off or removed alone. With a switch off, the feature's code is not called, its network requests are never made, and its markup stays hidden.
- Existing files change only at named hook points (section 4.3). Any other edit to an existing file is out of scope for every row.
- The README gains a removal list per feature, like "Send to phone (removable)".

### 4.2 New files

| File | Purpose |
|---|---|
| `src/core/features.js` | Feature switches |
| `src/core/timeline.js` | Turns a planned trip plus a departure time into clock times at sample points, fuel stops and extra stops; sunrise/sunset per point |
| `src/core/weather.js` | Fetch hourly forecasts and alerts for sample points (through an injected fetch); normalise to one shape |
| `src/core/weatherscore.js` | Pure scoring: level per point-hour, worst moment per departure, verdict text, nearest better departure |
| `src/core/stops.js` | Where the driver is at a time; search request; ranking; open-at-arrival check |
| `src/renderer/weather.js` | Departure picker, verdict sentence and switch button, balloons and route colouring on the map (in its own Leaflet layer group), weather tags on the stop list |
| `src/renderer/weatherdrive.js` | Play the drive: car marker, its weather bubble, play/pause, speed, slider. Uses what `weather.js` already fetched and scored; makes no requests |
| `src/renderer/stops.js` | Add-a-stop box, results, add/remove |
| `test/weather.test.js`, `test/weatherscore.test.js`, `test/timeline.test.js`, `test/stops.test.js`, `test/flags-off.test.js` | Tests; fakes go in `test/fake-weather.js` and additions to `test/fake-google.js` |

### 4.3 Hook points in existing files (the only permitted edits)

| File | Change |
|---|---|
| `src/core/planner.js` | `planTrip` accepts `extraStops` (see 5.3). A general ability with its own tests; it stays even if Stops is removed, and does nothing when the list is empty. |
| `src/core/trip.js` | Pass `extraStops` and `departure` through; expose what `timeline.js` needs (route points with cumulative miles and seconds). No weather or stop logic here. |
| `src/core/routelink.js` | Include extra stops, in trip order, as waypoints. |
| `src/renderer/app.js` | Render extra-stop rows; show clock times when a departure is set; dispatch one new event, `fuelway:replan`, that feature files use to request a re-plan. Give feature files the Leaflet map and the stop-list rows they may add to (in the `fuelway:planned` detail or an equally small hook); a feature draws only in its own layer group and its own elements, so removing the feature removes everything it drew. |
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
- Candidate departures: 6 am, 9 am, noon, 3 pm, 6 pm (start-point local time) for today and the next four days; candidates in the past are omitted. The driver picks one with two controls (day, time); the default is the first candidate still ahead.
- Better departure: when the chosen departure is not clear, offer the clear candidate nearest in time to it (the earlier one on a tie); if none is clear and the chosen one is "postpone", the nearest "some weather" candidate; otherwise none, and the sentence says no better time is in range. Unknown is never offered.
- Forecast hours beyond what the provider returned score as "unknown", shown as such, never as clear. For a departure four or more days out the sentence adds that a forecast this far ahead is less certain.
- Each point-hour also carries the temperature and the provider's condition word for display. Neither is scored.
- One forecast fetch per sample point serves every candidate departure. Results are cached in memory for 30 minutes per point.
- Failure handling: if forecasts fail for some points, score the rest and say which stretch is missing; if all fail, the trip plan still shows, with a plain message in the weather area. Weather never blocks or delays the fuel plan.

Acceptance (tests named in rows): scoring table boundaries; worst-moment selection; dark escalation; unknown hours; past candidates omitted; nearest-better-departure rule including the tie and the none case; time-zone crossing; partial and total fetch failure; call budget (points ≤ 30, one forecast request chain per point, alerts per D6); nothing fetched with the switch off.

### 5.3 Extra stops in the planner

- `extraStops`: list of `{ id, name, address, lat, lng, minutes, driveMeters, driveSeconds, backMeters, backSeconds, detourMeters, detourSeconds }` where drive/back are Google's leg distances and times from the search origin to the place and from the place onward, and detour is the added drive of 5.4 ((origin→place + place→destination) − (origin→destination)), computed once by `stops.js` (C2). The planner uses only `detourMeters` and `detourSeconds` for fuel and time; drive/back are for display.
- The planner places each stop by projecting it onto the route, charges its detour miles (`detourMeters`) to fuel, adds its minutes and detour time to every later arrival, and keeps the reserve rule intact (a detour may bring a fuel stop earlier).
- `routelink.js` emits waypoints in trip order, fuel and extra stops interleaved, still at most 9 per link.

Acceptance: fuel never drops below reserve with a detour added; totals (miles, gallons, time) include it; ordering with fuel stops correct before, between and after; empty list changes nothing (snapshot of an existing trip result).

### 5.4 Stops search and ranking (initial weights in one table; D7)

- Position at the requested time comes from the timeline. If the driver is not on the road then, say so and search nothing.
- Search window (Bobby, 2026-12-07, issue #44): a window of time, not a stretch of road. Only places the driver would reach between 30 minutes before and 30 minutes after the requested time are offered; the search covers the road from where the driver will be 30 minutes before (or the start, if that is before departure) to where the driver will be 30 minutes after, plus room for detours, with the existing search-along-route call, origin set to the window's start, free-text query as typed. Each result shows its arrival time. Ranking within the window is unchanged. When nothing is in the window, say so plainly, naming the window ("Nothing for "breakfast" between 12:00 and 1:00 pm. Try another time."); no places outside it are shown (Bobby, 2026-12-07).
- Drop a result when: it projects behind the window's start; added drive time exceeds 15 minutes; its listed hours say it is closed at the arrival time (unknown hours are kept and labelled "hours not listed"); it is not operational.
- Added drive time = (origin→place + place→destination) − (origin→destination), from Google's routing data, not straight-line distance.
- Score = Bayesian rating `(rating × n + 4.0 × 50) / (n + 50)` minus `0.03` per added minute. Top score is "Best pick". Show at most 3.
- If a result is within 1 mile of a planned fuel stop, say "one stop instead of two". Moving a fuel stop to suit a food stop is out of scope.
- Adding a result re-plans with it as an extra stop; removing it re-plans without. One search per press of the button; typing does not search.

Acceptance: ranking order on fixed fixtures (many-review 4.6 beats few-review 4.9); each drop rule; off-road message; added-time arithmetic; fuel-stop proximity note; call budget (one search and at most one route request per lookup); nothing fetched with the switch off.

- A time when you'd be stopped at a fuel stop is searched from that stop (Bobby, 2026-12-08, issue #71): every listed "Around" time can be searched, and while stopped, "where you'll be" is the fuel stop, with places near it and the road just past it. "You're not on the road at that time" is left only for times before leaving or after arriving, which the list never offers.

- **An added stop whose time moves is asked about once** (Bobby, 2026-12-09, issue #78; the designer's option 2, canvas page Moved-Stops, v1). Each added stop remembers its arrival just after it was added, and the "Around" time it was picked for.
  - **When it asks:** a leave-time change (the picker, Now, the weather's "Leave … instead") that moves an added stop more than 30 min from that arrival brings up a bottom sheet. It is titled e.g. "Your dinner stop no longer fits its time" and lists each such stop: "In-N-Out Burger · Barstow, CA / Now Tue 5:58 pm, 1h 45m into the trip. / You picked it for around Wed 6:30 pm."
  - **The buttons:** **Keep it here** (or "Keep them here"), **Remove it** ("Remove them"), and a text button "Go back to <old departure>" that restores the old departure and changes nothing else.
  - **Once per stop:** Keep or Remove settles a stop for good; later changes move a kept stop without asking. Changes under 30 min never ask.
  - **Rows:** every added stop's row says "You added this"; a kept stop's row says "You added this · kept for the place".
  - **No row notes** with buttons. No stop is removed or re-searched without the driver.

### 5.5 Screens

Follow the mockups (section 1). Real `<button>`, `<label>`, `<select>` and `<input>` elements; levels are distinguished by lightness, line weight and a word, not hue alone; nothing overflows at phone width (390 px). UI tests run at desktop and phone sizes with a fake bridge, as `test/ui.test.js` does today.

**Weather on the trip map** (`weather.js`):

- Sentence: clear reads "Good to go. Dry roads the whole way." Otherwise it names the worst moment (condition, place, local time, "after dark" when it is) and, when 5.2 offers a better departure, how much earlier or later it is ("Leaving 3 hours earlier misses it."), with one button, "Leave Sat 6:00 am instead", that switches to it.
- Balloons: one over the start, each fuel stop, each extra stop and the destination, with the place, local arrival time, condition word, icon and temperature. When the worst moment is not at one of those, it gets a balloon too. Balloons must not cover each other or run off the map at the default zoom; at phone width a balloon shows the icon and temperature only.
- Route: the stretch at "some weather" or "postpone" is drawn thicker in that level's colour over the normal line.
- Stop list: each existing row gains one weather tag (condition and temperature). No new rows.
- Unknown and failures: a point with no forecast shows "No forecast yet", never clear. Partial and total failures follow 5.2: the fuel plan always shows.
- Google's required line, "Source: Includes weather data from Google", sits beside the weather.

**Play the drive** (`weatherdrive.js`, switch `weatherDrive`):

- A play button, speeds 1x, 2x and 4x (the whole trip in about 16, 8 and 4 seconds), and a slider the driver can drag to any moment. Nothing moves until the driver presses play.
- The car follows the route by trip time and waits at each stop for the stop's length. Its bubble shows the local time, the nearest named place (5.1's naming), the condition, temperature and "after dark".
- While the car is between the start and the end the balloons fade; they return when it arrives or the slider is back at the start.
- Changing the departure keeps the car where it is and updates its bubble.
- With `weatherDrive` off the controls are absent and everything above still works.

- **Leave on / At offers "Now" and every half hour** (Bobby, 2026-12-08, issue #79): "Now" first, then each half hour still ahead, over the same days. The weather's better-time offer ("Leave Wed noon instead") keeps its own candidate list (5.2).

### 5.6 Fill up at a food stop (Bobby, 2026-12-07)

"If we are stopping for food, I am for sure going to fuel up there as well."

- Each extra stop carries `fillUp` (default `true`). The stop row offers "Skip the fill-up" to turn it off and "Fill up here" to turn it back on; each toggle re-plans.
- With `fillUp` on, `trip.js` makes one station search for that stop: the existing fuel search, along the route near the stop's mile. It picks the priced station nearest the place, within 1 mile in a straight line (the same radius as "one stop instead of two"). Call budget: at most one extra station search per filled stop.
- The planner treats that station as a fuel stop at the extra stop's mile: fill to full there, at that station's price; then re-run the reserve rule for the rest of the trip, so later fuel stops move or drop. The fill-up's minutes overlap the meal: the stop lasts the longer of its own minutes and the fuel-stop minutes, not their sum. Its cost and gallons count in the totals, and fuel stops are numbered with it in place.
- A food stop that fills up replaces a fuel stop when it lies just past the reserve point (Bobby, 2026-12-07, issue #61): if the tank would reach the reserve no more than 15 route miles before the filling stop, the planner places no separate fuel stop before it, and the driver arrives slightly under the reserve. The row says so, e.g. "arrive with 7.8 gal (23%, just under your reserve)". Beyond 15 miles the reserve rule holds as before.
- The FUEL STOPS card and the status line count fill-ups at food stops (Bobby, 2026-12-07, issue #60): e.g. "3", with "including 1 at a food stop" under it, and "Trip ready: 3 fuel stops (1 at Pizza Place)." The time note still counts 15 minutes only for separate fuel stops.
- No priced station within 1 mile: the stop row says "No gas within a mile of here", and the plan fuels as if `fillUp` were off.
- On screen the food stop's row shows the fill-up, e.g. "Fill up at Shell (0.3 mi) · $3.29/gal · 12.1 gal · $39.81". The stop's balloon, Send to phone and the printed sheet show one stop, not two.
- With `stops` off, nothing changes.

Acceptance: with `fillUp` on, the plan fills to full at the chosen station and later fuel stops follow from a full tank (an existing later fuel stop disappears when the tank now reaches); with it off, the plan is exactly C1's; no station within 1 mile falls back with the message; the stop's time is the longer of meal and fuel minutes; one extra station search per filled stop and none when off; removing the stop restores the previous plan exactly.

- **A food stop fills up only at half a tank or less** (Bobby, 2026-12-08, issue #77): with fill-up on, a stop where the tank would arrive above half full gets no fill-up. Its row says "Tank still over half full, no fill-up needed" with a **Fill up anyway** button. A stop that replaces a fuel stop (the 15-mile grace) is always at or near the reserve, so it still fills.

### 5.7 Times and time zones (Bobby, 2026-12-08, issue #67)

The airline-ticket rule: every time is the local time where it happens, with the zone shown when it differs from the start's.

- **Leave on / At:** the start's local time.
- **Arrival times** (fuel rows, food-stop rows, "Get there about" in the stops results, the destination, weather balloons, tags and the Play the drive bubble): the local time at that place, with a short zone label (e.g. "PST", "MDT"; Bobby, 2026-12-08) when its zone differs from the start's.
- **"Around" in the stops box:** the clock where you'll be. Each listed time is a local time at the place on the route you'd be then, labelled when its zone differs from the start's. The search window (±30 min) and the "Places you'd reach between …" footnote use the same clock.
- A trip that stays in one zone shows no labels: it looks as before.
- **Where the zones come from:** the weather forecast's zone at each sample point (5.1); a spot on the route takes the zone of the nearest point. A place from the stops search uses its own UTC offset from Google. No new Google service.
- **At a zone line,** a clock time that happens twice or is skipped takes the first moment the local clock reads it, or the next listed time.
- **Without a forecast** (the daily limit, or weather off), times are in the device's zone. The screen says so once: "Times are in this phone's time zone; weather isn't available to work out local times." A stops result with its own offset still shows its local time, labelled.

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
| B2 | `timeline.js` and `weatherscore.js` per 5.1 and 5.2. Pure logic, fixtures only. PR #8 holds the grid-era version: keep its timeline and scoring, replace its best-window rule with 5.2's nearest better departure, and add the display-only temperature to the forecast shape. | those two files and their tests | Acceptance list in 5.2 covered; each test shown to bite | done |
| B3 | `weather.js` (core): forecast fetch with paging, normalisation, 30-minute cache, partial-failure handling, using `http.js` retry rules; `test/fake-weather.js` shaped from B0's notes. Temperature and condition are carried for display. Bridge method on desktop and phone. | `src/core/weather.js`, bridge files, tests | Call-budget and failure tests pass; no real network in tests | done |
| B4 | NWS alerts (D6) folded into scoring; a failure to fetch alerts degrades to forecast-only with a note. | `weather.js`, `weatherscore.js`, tests | Warning and advisory fixtures change the level as 5.2 says | done |
| B5 | `src/renderer/weather.js` per 5.5 "Weather on the trip map": departure picker, sentence and switch button, balloons, route colouring, stop-list tags, unknown and failure messages, Google's source line. | renderer files in 4.3, UI tests | UI tests at desktop and phone sizes; keyboard reachable; no overflow at 390 px; balloons do not overlap on the test trip | done |
| B5b | `src/renderer/weatherdrive.js` per 5.5 "Play the drive", behind `weatherDrive`. Built after B5 so it can be dropped without touching it. Count the tests first: if the suite would pass the cap of 150 (`CLAUDE.md`), stop and tell Bobby. | `weatherdrive.js`, `features.js`, its container and script tag, UI tests | UI tests: play, pause, each speed, slider, wait at a stop; with the switch off the controls are absent and B5's tests still pass | done |
| B6 | Check on a real key (Bobby at the keyboard): extend `check-key.sh` with a Weather API check; one real trip; compare two balloons by hand against the provider's own forecast. README section "Weather on the map (removable)", with a separate removal list for Play the drive. | `check-key.sh`, README | Bobby's go-ahead; removal lists written | done |

### Phase C: stops along the way

| Row | Work | Scope | Done when | Status |
|---|---|---|---|---|
| C1 | Planner `extraStops` per 5.3, and `routelink.js` waypoints. | `planner.js`, `trip.js`, `routelink.js`, tests | Acceptance in 5.3; existing planner tests unchanged and green | done |
| C2 | `stops.js` (core) per 5.4, fake results added to `test/fake-google.js`, bridge method. | `src/core/stops.js`, bridge files, tests | Acceptance in 5.4 | done |
| C3 | `src/renderer/stops.js`: the box, results, add/remove, stop row in the plan, inclusion in Send to phone and the printed sheet. | renderer files, UI tests | UI tests both sizes; removing a stop restores the previous plan exactly | done |
| C4 | Real-key check with Bobby; README "Stops along the way (removable)". | README | Bobby's go-ahead | done |
| C5 | Fill up at a food stop, core, per 5.6: `fillUp`, the station search near the stop, the planner treating it as a fuel stop. | `trip.js`, `planner.js`, `google.js` if needed, tests | Acceptance in 5.6 (core parts) | done |
| C6 | Fill up at a food stop, screen: the row's fill-up line and Skip/Fill toggle, balloon, Send to phone and print. | renderer files, UI tests | Acceptance in 5.6 (screen parts); UI tests both sizes | done |

### Phase D: ship

| Row | Work | Done when | Status |
|---|---|---|---|
| D1r | Rebuild Mac and Windows apps and the Android APK; list open `sev1` issues (rule 14.9); Bobby signs the Mac build (`sign-mac.sh`) and tries both features. | Bobby's release go-ahead | todo |

Rows B2 and C1 do not depend on each other and may run in parallel workers on separate branches. Everything else runs in order.

## 7. Out of scope

Radar, precipitation tiles or any weather map layer beyond 5.5's balloons and route colouring; a grid or calendar of departures; road closures and chain requirements; adjusting MPG or reserve for wind or cold; saved places; reading reviews; any service other than Google Weather, Google Places/Routes and the National Weather Service; iPhone.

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
- 2026-12-05: Weather redesigned with Bobby in the chat session: no weather screen. One sentence, balloons on the existing map and stop list, and a play-the-drive car (sections 1, 4.2, 4.3, 5.2, 5.5; rows B2 to B6, new row B5b; mockup `docs/mockup-weather-map.dc.html`). The departure grid is dropped. Weather rows are unpaused. PR #8's timeline and scoring stand; only its best-window rule changes.
- 2026-12-05: B2 done (PR #8, reworked to the trip-map 5.2; suite at 70). Bobby kept the new sentences as worded (tune after use), hail scored like rain, "less certain" from 4 days out.
- 2026-12-05: Phase C starts after the weather rows (Bobby). B3 started. Orchestrator decisions for B3: the Weather API key goes in the documented `key=` query parameter; `http.js` may gain a small `get` sharing its retry rules (the plan says to use them; `post` unchanged).
- 2026-12-05: Bobby raised the test cap from 100 to 150: the suite is at 70 and the remaining weather and stops rows were estimated at about 32 more tests.
- 2026-12-05: B3 done (PR #14): forecasts fetched per point (key in `key=`), 30-minute cache, at most 10 pages per point, partial and total failure handled; suite at 75. Real cost is higher than B0's estimate: 125 Weather calls on the test trip, up to about 179 for a 30-point trip of about 10 hours (about 55 trips a month inside the free 10,000), which matters for B6's daily quota cap. A worker's planted paging bug grew one test run to 197 GB on Bobby's laptop; the orchestrator killed it, and every worker now runs tests under memory and time limits.
- 2026-12-05: B4 done (PR #15): NWS warnings in scoring; suite at 78. Bobby's decisions: the four named warnings postpone; any other warning or any advisory counts as "some weather"; watches and statements are ignored; a 4xx from NWS means "no alerts here" except 403, which shows the "couldn't check" note. User-Agent `Fuelway (github.com/bhelco1/fuelway)`; the Google key is never sent to NWS.
- 2026-12-05: B5 done (PR #17): the sentence, picker, balloons, route colouring, stop-row tags and times; suite at 83. Bobby's decisions: changing the departure applies on screen only, with no re-plan, because a re-plan repeats billed station searches and the fuel plan does not depend on departure time. Each stop row shows its arrival time from the first load, in that place's own time zone. Open for Phase C: a re-plan for an extra stop resets the picker to the default departure; the orchestrator recommends keeping the driver's choice.
- 2026-12-05: B5b done (PR #21): play the drive behind `weatherDrive`; suite at 87. Bobby accepted that the bubble's "after dark" comes from the nearest weather point, so it can be up to about 25 minutes off near dusk. Fuelway now reports to testpulse: key issued by Bobby, first manual run 47609816354 shown on Testament (87 tests: 58 unit, 7 integration, 22 component).
- 2026-12-05: B6 done (PR #23 and Bobby at the keyboard). The Weather API is enabled on the Fuelway project and allowed on the key; its "Weather API - Forecast Hours · Usage per day" quota is capped at 2,000. `./check-key.sh` printed four OKs. A real LA to New York trip (2,792 mi, four time zones) showed the weather with each balloon in local time. Bobby compared two balloons by hand: Salina, UT matched Google's forecast; Avon, CO matched weather.com (Google search said "Partly cloudy" where Fuelway said "Mostly cloudy", the same level). Found: issue #24, "next day" shown for a two-day trip. Weather rows B0-B6 are done, so Phase C can start.
- 2026-12-05: C1 stopped before code: 5.3's record could not give the detour (it had no origin→destination leg or origin position). Bobby chose to add `detourMeters` and `detourSeconds` to the record, computed by C2 as 5.4's added drive, so the arithmetic lives in one place.
- 2026-12-06: Overnight, Bobby authorised the orchestrator to merge after its review and decide by the plan and mockups, logging each decision here: fakes only (no billed calls); app builds tonight; C4 and trying the builds wait for him.
- 2026-12-06: C1 done (PR #28): extra stops in the planner; suite at 91. Decided for Bobby: at most 20 extra stops per trip (bounds every loop); a stop whose detour alone exceeds a full tank above the reserve is refused; an extra stop's leg time is an estimate (Google times a stretch between fill-ups, split by road miles).
- 2026-12-06: C2 done (PR #29): `stops.js`, `findStops` on both bridges, `docs/stops-api-notes.md`; suite at 96. Decided for Bobby, from the plan and mockup: stop length defaults to 45 minutes (the mockup's row); "about 60 miles" is exactly 60 route miles, capped at the route's end; off-road wording is the mockup's ("You're not on the road at that time with this departure. Pick another time.") for before departure, after arrival and while stopped; hours are judged with `currentOpeningHours` in the place's local time via `utcOffsetMinutes` (a daylight-saving change between search and arrival can be an hour off; not handled); a place adding exactly 15 minutes is kept. The search bills as Text Search Enterprise + Atmosphere (because of `routingSummaries`), plus one Compute Routes Essentials request per lookup. The second leg of each routing summary ends at the searched stretch's end, so the detour is measured to that point (Google's docs, linked in the notes).
- 2026-12-06: UI test runs on the Mac stalled (up to 975 s) while its display slept; under `caffeinate -dims` they take about 22 s. Workers now run UI suites that way.
- 2026-12-06: C3 done (PR #31): the Add a stop box, stop rows, balloons and Play-the-drive waits, Send to phone and print; suite at 101. Decided for Bobby: a re-plan for an added or removed stop keeps the departure chosen in the picker (the open question from B5); "Around" offers the mockup's four times (11:30 am, 12:30 pm, 1:30 pm, 6:30 pm) on each day of the trip, only those inside the trip (else every half hour on the road), default 12:30 pm; the mockup's food chips are left out because 5.4 makes the button the only way to search; stop length is fixed at 45 minutes (no control); pressing an added card's button again removes the stop; results stay through add and remove and clear on a fresh plan, a clear or a departure change; the box sits under the fuel plan and is hidden in print; a place with no rating reads "No rating yet". Found: issue #32 (an added stop can show an arrival before its search time; the timeline anchors on driven miles while the planner places stops by route position; to be measured in C4).
- 2026-12-07: Bobby tried Add a stop on a real trip: he asked for "Around 6:30 pm" and the added stop arrived at 7:51 pm (after the search time, so issue #32's earlier-arrival case did not appear; the gap fits the 60-mile window). His decisions: search from 30 minutes before the requested time as well, and show each result's arrival time on its card. Ranking is unchanged (rating, reviews, added drive time).
- 2026-12-07: Bobby: "if we are stopping for food, I am for sure going to fuel up there as well." New section 5.6 and rows C5 (core) and C6 (screen): fill up at every food stop by default, with "Skip the fill-up" on the row; removed "moving a fuel stop to suit a food stop" from Out of scope. Also approved: removing a stop is instant by reusing the plan from before it (an in-memory cache of recent plans, 30 minutes, keyed on the planner input without the departure), and a design write-up for a live trip mode before any building.
- 2026-12-07: Bobby, after trying the new build (issue #44): asked for breakfast "Around Wed 12:30 pm", he was offered places at 1:05, 1:47 and 2:01 pm. Decision: offer only places reached within 30 minutes either side of the requested time (5.4).
- 2026-12-07: C5 and C6 done and merged together (PR #41, 7f6602e; C6 was built as #43 and folded in). Bobby's wording: a trip with no fuel stops says "Trip ready: no fuel stops; you fill up at …".
- 2026-12-07: Bobby's phone test found a food stop filling up 8 minutes after a fuel stop at the same station (#61), and the FUEL STOPS card not counting the fill-up (#60). Decisions: a filling food stop up to 15 miles past the reserve point replaces the fuel stop before it; fill-ups count in the FUEL STOPS card and status line (5.6).
- 2026-12-07: #61 and #60 fixed (branch `fix/fill-up-stops`; suite at 113). The 15 miles are miles of fuel, detours included (`WEIGHTS.reserveGraceMiles`), and never more than the reserve itself, so the tank cannot go below empty. Decided by the same rule: with every fill at food stops the status line says "Trip ready: 1 fuel stop (at Pizza Place)." (it said "no fuel stops; you fill up at …"); "Up to … mi between stops" is the tank's range above the reserve, or the longest stretch between fills when a food stop just past the reserve point makes one longer; any stop row that arrives under the reserve says so.
- 2026-12-08: Bobby's phone test found the Add a stop box mixing time zones (#67: "Around" in Mountain, "Get there about" in Pacific, unlabelled). Decision: the airline-ticket rule (5.7), with zones from the weather forecast and the device's zone, stated on screen, when there is none. Play the drive stays tied to weather.
- 2026-12-08: 5.7 built (#69). Zone labels are the short names, PST/MST/CST/EST (PDT and so on in summer), not PT/MT (Bobby).
- 2026-12-08: Bobby found "Around" offering a time the search refused, because he'd be stopped at a fuel stop then (#71), and the picker cutting off the time on a phone (#72). Decision: search from the fuel stop you're at (5.4); the picker shows its whole text.
- 2026-12-08: Bobby's LA to New York test found the query field squeezed by the #72 fix (#76), a 5.2-gallon fill-up 43 minutes in (#77), an unexplained added stop (#78, not seen again on re-test) and no way to leave now (#79). Decisions: "Now" plus every half hour (5.5); fill up at food stops only at half a tank or less (5.6). #71 confirmed on a real trip.
- 2026-12-08: Bobby confirmed #76, #77 and #79 on his phone, and found #78's cause: a stop added for one departure stays when the leave time changes, at a new time, with nothing said. Decision: keep it and flag it when it moves outside the window it was found for (5.4).
- 2026-12-09: Bobby asked the designer about #78 (canvas page Moved-Stops). He chose its option 2: a bottom sheet only when a stop moves more than 30 min, asked once per stop, measured from the stop's arrival when added. It replaces the row note (PR #85, reworked).
- 2026-12-18: C4 done. Bobby used Add a stop on real trips with real Google data, desktop and phone: "add a stop works, mark it done". The README section "Stops along the way (removable)" was already in place.
