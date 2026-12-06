# Fuelway plan

Phases as worked through with Bobby. Status here is mirrored by `STATUS.json`.

| # | Phase | Status |
|---|---|---|
| 1 | Reliable planner with live per-station prices (Google Routes, Places (New), Map Tiles) | done |
| 2 | Desktop apps: Mac and Windows, built-in key, sharing with friends | done |
| 3 | Trip times, fuel type, Send to phone (on trial, removable) | done |
| 4 | Project setup: GitHub repo, CI, Testament reporting, Pi dashboard | active |
| 5 | Android app (Capacitor): first build and on-phone test | todo (project built; first build is Bobby's) |
| 6 | iPhone app | not started; needs an Apple Developer membership ($99/yr), Bobby's call |
| 7 | Weather on the trip map (go-or-wait sentence, balloons at each stop, play the drive) | planned: new design chosen 2026-12-05 (dev plan, Phase B) |
| 8 | Stops along the way (food by craving and time) | planned: `docs/dev-plan-weather-stops.md`, Phase C |

## Phase 4: project setup

- [x] CI workflow (`.github/workflows/ci.yml`) with weekly schedule; reports `test/core/node`, `test/trip/node`, `ui/ui/chrome`
- [x] `CLAUDE.md` with testpulse conformance statement; `STATUS.json`; Pi dashboard registry entry
- [x] Bobby: create and push `bhelco1/fuelway` (public); first CI run green
- [ ] testpulse side: `projects/fuelway.yaml`, fixtures, layer-rule tests (`handoff-testpulse-1.md`)
- [ ] Bobby: `project:add fuelway`, set `TESTPULSE_TOKEN` secret and `TESTPULSE_URL` variable
- [ ] Verify: `workflow_dispatch` run shows on Testament with 3 reports; deliberate red run records as failed

## Phase 5: Android

- [x] Capacitor project in `mobile/`, shared UI, GPS start, native HTTP
- [ ] Bobby: first `mobile/push-android.sh` build and install; test trip, map, location, Send to phone

## Phases 7 and 8

Run from `docs/dev-plan-weather-stops.md` by an orchestrator session in Claude Code. Its Phase A finishes phase 4 here (repo on GitHub, engineering standard) before any feature work.

## Future ideas

Not planned and not researched. Each needs Bobby's go-ahead and a check against the no-feature-bloat rule before it becomes a phase.

- **Prepaid fuel.** A fuel brand (BP, Chevron or another) sells you the trip's fuel ahead of time. At each stop you pull up, scan the app, and the fuel is already paid for. Open questions: whether any brand offers a way for an outside app to do this, and how it fits with picking the cheapest station.
- **Shipping cost estimates.** Transporters use the same plan (route, fuel stops, live prices, drive time) to estimate what a haul will cost in fuel before quoting it. Diesel is already a fuel choice. Open questions: what a transporter needs beyond fuel cost and time (truck-legal routes, large tanks, required rest stops, a cost per mile), and whether that stays inside the no-feature-bloat rule or is a separate product.
- **Construction and closures.** Show road work and closed roads on the trip, and let them (and weather that closes a road) change the route. Known today: Fuelway asks Google for routes with `TRAFFIC_UNAWARE`, which Google documents as possibly including temporarily closed roads; `TRAFFIC_AWARE` and `TRAFFIC_AWARE_OPTIMAL` use current conditions. Open questions: whether Google reports construction as something the app can show (not checked); what the traffic-aware options cost; how useful live conditions are for a departure days away; and where forecast closures (a pass expected to shut) would come from, since the dev plan lists road closures and chain requirements as out of scope.

## Log

- 2026-11-27: Rebuilt ChatGPT's Fuelway page as Electron app on Google APIs; 50 tests; Send to phone at 9 stops per link (Android Maps app showed all 9); project setup started.
- 2026-11-28: Print codes added to Send to phone.
- 2026-12-05: Weather work paused while Bobby explores other designs; scoring logic (B2) built and reviewed, not merged.
- 2026-12-05: Engineering standard met (lint, coverage floors, conformance test, branch protection); 55 tests.
- 2026-12-05: Repo on GitHub; decisions D1–D3, D5, D6 made (see dev plan log); test cap raised to 100.
- 2026-12-05: Weather window and stops investigated; clickable mockup approved for planning; dev plan written (`docs/dev-plan-weather-stops.md`).
