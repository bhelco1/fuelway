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
| 8 | Stops along the way (food by craving and time, fill up where you eat) | done (2026-12-18): Bobby tried it with real data (C4) |
| 9 | For drivers who wing it: open at arrival, what you saved, saved cars, quiet weather | done (2026-12-18); Bobby tried it on desktop and phone |
| 10 | Places you can trust: pick places as you type, swap start and destination | done (2026-12-18); Bobby to try it with real Google |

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

## Phase 9: for drivers who wing it

From a review on 2026-12-17 in which Claude played a driver who doesn't plan trips and asked what would make Fuelway a must-have. Bobby approved these four. Each lives in its own files so it can be backed out, and each needs its design settled (and any data cost checked) before code.

- **9.1 Gas-desert warnings:** moved to Future ideas on 2026-12-17; it needs more paid searches (see there).
- [x] **9.2 Open when you get there.** (#96) Show whether each fuel stop is open at its arrival time, and avoid closed ones (a 1 am stop at a station that closed at 10 pm). Add a stop already reads `currentOpeningHours`; the fuel station search does not ask for it today. Cost checked 2026-12-17: no change. Google bills a Text Search once, at the highest tier among its fields ("Field mask billing", developers.google.com/maps/billing-and-pricing/sku-details/places.md.txt), and the station search already pays Enterprise + Atmosphere for `fuelOptions` and `routingSummaries`; opening hours are Enterprise.
- [x] **9.3 What you saved.** (#92) One line comparing the plan's cost with filling up at typical prices nearby, e.g. "$11 less than stopping wherever the light comes on." The planner already computes a median of nearby prices for estimates. Open question: the fair comparison (median of each stop's searched stations is the first candidate).
- [x] **9.4 Saved cars.** (#94) Save several vehicles (name, tank size, MPG, fuel type), e.g. "Pickup" and "Civic", and pick one at the top of the form; the last one used is remembered. Stored where the last trip's inputs are kept today (`src/main.js` on desktop, `mobile/bridge-core.js` on phones), so each device has its own list until the Server backend exists. Picking a car by year, make and model was the original idea; it is left out for now, as it would need a source of vehicle data (a dependency or API).
- [x] **9.5 Quiet weather** (#95; Bobby, 2026-12-17, instead of a "Show weather" checkbox). A clear trip shows only the weather sentence and its source line; some weather adds the legend and balloons and row tags only where it isn't clear (a stretch with no forecast counts as some weather); bad enough to postpone shows everything, as before.
- [x] **Place cards like Google Maps** (#93; Bobby, 2026-12-17). Add a stop's results read like a Google Maps listing: rating with stars and review count, price, place type, a wheelchair icon, and the address; the trip facts follow. Design: canvas handoff v2, item 2.

Decided overnight on 2026-12-17/18 under Bobby's authority (each in its PR): 9.3 compares with the median listed price of the stations each stop's search found, shows only when the plan saves $1 or more and every stop has at least 3 priced stations, never "you'd pay more"; 9.2 passes over a station known to be closed on arrival only while another in that search remains, never fails a plan over hours, and the row updates with the chosen departure without a re-plan; saved cars follow the canvas design (handoff v2, item 1) plus a 5th message, "Keep the name to 30 characters."

Answered by Bobby on 2026-12-18:
- "What you saved" moved under COST AT THE PUMP (#98).
- A fuel stop closed when you get there gets a "Find an open station" button that re-plans for the chosen departure (#99). A food stop's fill-up gets none: its station is chosen without hours.
- He tried all of Phase 9 on the Mac app and his Pixel with real Google data: "they look good".

Still open: a food stop's fill-up picks the nearest priced station, not the cheapest, so trips with one often show no "What you saved" line. Known gap: app.js's recent-trip cache leaves the departure out of its key, so with opening hours on, a cached re-plan can return a trip planned for another departure.

Also decided on 2026-12-17: remove Play the drive and printing (Print plan, and Print codes in Send to phone), which this kind of driver never uses.

## Phase 10: places you can trust

Bug #100 showed a typed place is resolved silently: "Las Angeles" became the Griffith Observatory.

- [x] **10.1 Pick places as you type, and swap start and destination** (#103) (Bobby, 2026-12-18; built in the app's style, no design round). Suggestions under Starting location and Destination as you type, like Google Maps; a picked place is planned exactly, unpicked text plans as today. A ⇅ button swaps the two, including a phone's current location. Billing: Autocomplete (New) with a session token ending in Place Details (New) asking only `location,formattedAddress` (Essentials): the first 12 suggestion requests of a search are billed (10,000 free a month), then free; the details call is 10,000 free a month. Never ask details for `displayName` (Pro, and the session then bills at Enterprise + Atmosphere).
- [x] **Temperatures on a clear trip** (#104; Bobby, 2026-12-18, after he read quiet weather as "the weather isn't showing up"). A clear trip's sentence ends with the low and high temperature at the hours you'd be at each point: "Good to go. Dry roads the whole way · 22–46°F"; before the far-ahead note when there is one.
- [x] **Bugs fixed:** #105 (status line after a swap, caught in review, fixed in #103) and #106 (a re-plan could reuse a trip planned for another departure; #107).

Not yet tried against real Google (fakes only): the place suggestions and their details call. Enter with the list open picks the first suggestion (worker's choice). Known limits: picks aren't restored on relaunch (the text plans as typed), and a swap made while a pick's details call is pending drops that pick.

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
- **Gas-desert warnings** (was 9.1; Bobby, 2026-12-17: document it and revisit later). Warn where there's no gas for a long way, e.g. "No gas for 94 miles after mile 312." Investigated 2026-12-17:
  - *Today's searches can't see deserts.* Each fuel stop searches one window of at most 80 miles ending at the furthest point the tank reaches (`planner.js:115`), with at most 20 stations per search (`google.js:41`); stations not picked aren't kept. On a simulated 600- or 900-mile trip that covers about 27% of the road, and a full result of 20 can hide a gap.
  - *Smallest design that works:* also search every stretch the planner skips, in pieces of up to 80 miles. Simulated: about 7 extra searches on a 600-mile trip (9 instead of 2) and 11 on a 900-mile trip (14 instead of 3), all billed as Text Search Enterprise + Atmosphere, the SKU with the smallest free allowance (1,000/month per README). That's about 70 such trips a month inside the allowance instead of about 330.
  - *Who it helps:* not a driver who follows the plan (no stretch is longer than the usable range already), but one who leaves it: fills early elsewhere, skips a stop, or drives to the low-fuel light. So the warning belongs to the place (the last station before the gap, on the map and timeline), not to a planned stop.
  - *Recommended if built:* warn at a gap of 60 miles or more between operational stations within 5 miles of the route, priced or not; behind a feature switch because of the cost. Rejected: inferring deserts from today's searches, one long search per leg (the 20-station cap hides gaps), and tying the gap to the reserve setting.
- **Add a stop without picking a time.** From the 2026-12-17 review: a driver who wings it doesn't know at home they'll want tacos around 12:30 pm; they decide when they're hungry. Instead of the "Around" picker, one tap: "Food at my next gas stop" or "Food in the next hour". Fill-up where you eat stays. Bobby, 2026-12-17: not sure; kept here for later; his Phase 8 trial (C4) is done (2026-12-18). Fits best with Live trip mode.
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
- 2026-12-17: Review as a driver who wings it. Bobby approved Phase 9 (gas deserts, open at arrival, what you saved, saved cars) and removing Play the drive and printing; Add a stop without a time kept as a future idea.
- 2026-12-17, night: Play the drive and printing removed (#90). Opening hours checked to cost nothing extra (9.2 goes ahead). Gas-desert warnings investigated and moved to Future ideas: they need 3–4 times the station searches (Bobby: revisit later).
- 2026-12-18, overnight: Phase 9 done: What you saved (#92), place cards like Google Maps (#93), saved cars (#94), quiet weather (#95), open when you get there (#96); 127 tests. Apps built from 4a4295a (Mac signed and zipped, Windows zip, APK).
- 2026-12-18: #98 (what you saved in the cost card) and #99 (find an open station) merged; Bobby tried Phase 9 on desktop and phone. Bug #100 (weather checked only every 50 mi, so nearly the same trip can get opposite verdicts) filed and left for later (Bobby). Phase 10 started: 10.1 place typeahead and swap.
- 2026-12-18: Phase 8 done: Bobby confirmed Add a stop works on real trips (C4).
- 2026-12-18, evening: Phase 10 done: place typeahead and swap (#103), temperatures on a clear trip (#104), bug #106 fixed (#107); 132 tests. Apps built from a6775fc (Mac signed and zipped, Windows zip, APK).
