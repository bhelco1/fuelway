# Fuelway plan

Phases as worked through with Bobby. Status here is mirrored by `STATUS.json`.

| # | Phase | Status |
|---|---|---|
| 1 | Reliable planner with live per-station prices (Google Routes, Places (New), Map Tiles) | done |
| 2 | Desktop apps: Mac and Windows, built-in key, sharing with friends | done |
| 3 | Trip times, fuel type, Send to phone (on trial, removable) | done |
| 4 | Project setup: GitHub repo, CI, Testament reporting, Pi dashboard | active |
| 5 | Android app (Capacitor): first build and on-phone test | done (2026-12-07) |
| 6 | iPhone app | not started; needs an Apple Developer membership ($99/yr), Bobby's call |
| 7 | Weather on the trip map (go-or-wait sentence, balloons at each stop, play the drive) | done (dev plan, Phase B) |
| 8 | Stops along the way (food by craving and time, fill up where you eat) | active: built; Bobby trying it with a real key (C4) |

## Phase 4: project setup

- [x] CI workflow (`.github/workflows/ci.yml`) with weekly schedule; reports `test/core/node`, `test/trip/node`, `ui/ui/chrome`
- [x] `CLAUDE.md` with testpulse conformance statement; `STATUS.json`; Pi dashboard registry entry
- [x] Bobby: create and push `bhelco1/fuelway` (public); first CI run green
- [x] testpulse side: `projects/fuelway.yaml`, fixtures, layer-rule tests (`handoff-testpulse-1.md`)
- [x] Bobby: `project:add fuelway`, set `TESTPULSE_TOKEN` secret and `TESTPULSE_URL` variable
- [ ] Verify: `workflow_dispatch` run shows on Testament with 3 reports; deliberate red run records as failed

## Phase 5: Android

- [x] Capacitor project in `mobile/`, shared UI, GPS start, native HTTP
- [x] Bobby: install and test on his phone: trip from current location, map, a food stop with its fill-up, Send to phone (2026-12-07, build e154d77)

## Phases 7 and 8

Run from `docs/dev-plan-weather-stops.md` by an orchestrator session in Claude Code. Its Phase A finishes phase 4 here (repo on GitHub, engineering standard) before any feature work.

## Future ideas

Not planned and not researched. Each needs Bobby's go-ahead and a check against the no-feature-bloat rule before it becomes a phase.

- **Prepaid fuel.** A fuel brand (BP, Chevron or another) sells you the trip's fuel ahead of time. At each stop you pull up, scan the app, and the fuel is already paid for. Open questions: whether any brand offers a way for an outside app to do this, and how it fits with picking the cheapest station.
- **Selling it: fleets, transporters and other niche markets.** Bobby sees this becoming a product sold to fleets and transporters; for the next few months it is for him and friends, and beyond that is undecided (2026-12-05). The cheapest test is a conversation before any code: watch one transporter or fleet person try to price a haul with what exists. Open question that could change the business case: whether Google's Maps terms allow reselling a product built on their routes and fuel prices to commercial fleets, and what that costs at volume (not checked).
- **Markets to sell into (Bobby, 2026-12-07: "places that you might sell into, uber, rental cars, etc.").** Candidates, each with how Fuelway might fit; none researched or checked with anyone in that market:
  - *Rideshare and delivery drivers (Uber, Lyft, DoorDash).* Drivers pay for their own fuel, so the cheapest station near where they are matters. Their trips are short and in town, unlike a road trip, so the fit is fuel cost rather than fuel stops. Open question: whether a driver would use a separate app beside the driver app.
  - *Rental cars (Hertz, Enterprise, Avis).* Renters drive unfamiliar roads, and most must return the car full: "the cheapest station on the way back to the drop-off" is a close fit. Could be sold to the company (in its app or at the counter) or to renters.
  - *RV rentals (Cruise America, Outdoorsy).* Big tanks, poor mileage and long trips make fuel planning matter more, and range is easy to misjudge.
  - *Moving trucks (U-Haul, Penske, Budget).* One-way long hauls in an unfamiliar vehicle; often diesel. Overlaps with "Shipping cost estimates".
  - *Auto clubs and travel apps (AAA, trip planners).* Road-trip planning already, so Fuelway would be a feature inside them rather than its own app.
  
  The cheapest test is the same as for fleets: show the app to one person in a market and watch them plan with it. The Server backend below is required before any of these.
- **Shipping cost estimates.** Transporters use the same plan (route, fuel stops, live prices, drive time) to estimate what a haul will cost in fuel before quoting it. Diesel is already a fuel choice. Open questions: what a transporter needs beyond fuel cost and time (truck-legal routes, large tanks, required rest stops, a cost per mile), and whether that stays inside the no-feature-bloat rule or is a separate product.
- **Construction and closures.** Show road work and closed roads on the trip, and let them (and weather that closes a road) change the route. Known today: Fuelway asks Google for routes with `TRAFFIC_UNAWARE`, which Google documents as possibly including temporarily closed roads; `TRAFFIC_AWARE` and `TRAFFIC_AWARE_OPTIMAL` use current conditions. Open questions: whether Google reports construction as something the app can show (not checked); what the traffic-aware options cost; how useful live conditions are for a departure days away; and where forecast closures (a pass expected to shut) would come from, since the dev plan lists road closures and chain requirements as out of scope.
- **Hotels for sleeping.** On a trip too long for one day, the plan includes where to stop for the night. Open questions: how the driver says when to stop (a time of night, or a limit on hours driven); whether this is the planned Stops feature searching for a hotel with an overnight stay, or more than that; and whether Fuelway only finds the hotel or also shows prices or books it (not researched).
- **Live trip mode.** Make Fuelway follow the drive on the phone, like a Tesla: where you are against the plan, fuel left, updated arrival times, and a "Re-plan from here" button. Designed in `docs/design-live-trip.md`. Decision 2026-12-07: saved for the future, no code now; when taken up, Option A then B, with the recommended answers, after Phase 5's first phone install.
- **Server backend.** A friend's suggestion: the desktop app and the phone app call one server, which runs the planning core and holds the Google key. Gains: the key leaves the apps (today it ships in every copy and can be extracted); usage can be capped and watched per person; a logic fix reaches every app without rebuilding. Costs: something to host, keep running, secure and pay for; the apps stop working when it is down; each app must prove it may use the server. The move is small when wanted: a server is a third implementation of the `window.fuelway` bridge, with `src/core/` running on it unchanged. Decision 2026-12-05: not now. Build it when the app goes to people Bobby does not know or is sold; it is required before any sale (shared key, accounts, billing).

Until then, in this order: run the app on a phone (Phase 5); put a daily quota cap on the Google key; leave the bridge as the seam.

## Log

- 2026-11-27: Rebuilt ChatGPT's Fuelway page as Electron app on Google APIs; 50 tests; Send to phone at 9 stops per link (Android Maps app showed all 9); project setup started.
- 2026-11-28: Print codes added to Send to phone.
- 2026-12-05: Weather work paused while Bobby explores other designs; scoring logic (B2) built and reviewed, not merged.
- 2026-12-05: Engineering standard met (lint, coverage floors, conformance test, branch protection); 55 tests.
- 2026-12-05: Repo on GitHub; decisions D1–D3, D5, D6 made (see dev plan log); test cap raised to 100.
- 2026-12-05: Weather window and stops investigated; clickable mockup approved for planning; dev plan written (`docs/dev-plan-weather-stops.md`).
- 2026-12-07: Live trip mode designed (`docs/design-live-trip.md`); Bobby chose Option A then B with the recommended answers, saved for the future with no code now.
- 2026-12-07: Phase 5 done: Bobby installed the Android build (e154d77) on his phone; a trip from his current location, the map, a food stop with its fill-up and Send to phone all worked.
