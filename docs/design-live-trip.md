# Design: live trip mode (for Bobby to decide on)

Bobby, 2026-12-07: "One thing I have been thinking about is how static this tool is. In a tesla, everything is dynamic and real time."

This is a write-up to read before anything is built. No code has been written for it. Each claim about the code names the file. Each claim about an API, price or policy links to the official page I read on 2026-12-07. Anything I could not check says **unknown**, with how to find out.

## 1. Where Fuelway is now

Fuelway plans once, then stays still. `planFullTrip` (`src/core/trip.js`) geocodes both ends, gets one route, picks the fuel stops and times every leg. The result is fixed until the driver plans again or adds or removes a stop. During a drive the phone shows that fixed plan: the map with the route and stops, the stop rows (price, gallons, cost, planned arrival time), the weather sentence and balloons for the chosen departure, and Play the drive, which animates the *planned* drive rather than the real one (`src/renderer/weatherdrive.js` makes no requests and never reads the GPS). The phone reads the GPS once, when the driver taps **Use my current location** to set the start (`getLocation` in `mobile/bridge-core.js`, `here` in `src/renderer/app.js`). For the drive itself, **Open in Google Maps** hands the route to Google Maps (README, "Send to phone"). So during a drive Fuelway is most likely in the background behind Google Maps, and it does not know where the car is, how much fuel is left, or whether the plan still holds.

## 2. What "live" could mean for Fuelway, piece by piece

Seven pieces, each of which can be chosen on its own. Desktop has no GPS, so every piece is phone-only, and the desktop app stays exactly as it is.

**Effort** is a rough size, judged against the work already done on Weather and Stops:

- **S (small):** one short PR, a few files and a handful of tests; about the size of C4's README and check work, or one worker session.
- **M (medium):** one larger PR or two, with new logic and its own tests; about the size of C1 (extra stops in the planner) or C3 (the Add a stop box).
- **L (large):** several PRs, or anything that can only be proved on a real phone in a real car.

These are estimates, not measurements.

A fact that shapes all of them: Google Maps, which Fuelway already opens, does the turn-by-turn navigation. Fuelway should not copy that. Its live job is the fuel job: where you are against the plan, how much fuel you have, whether the next stop still makes sense, and what it costs.

### 2.1 Live position on the phone

- **What the driver sees:** nothing by itself. It feeds 2.2 to 2.7.
- **What it needs:** two levels.
  - *Foreground only (when Fuelway is on screen):* one fix each time the app comes back to the front, and a position watch while it stays there. `@capacitor/geolocation` is already a dependency (`mobile/package.json`, MIT on npm) and already used by `getLocation`. Its `watchPosition` gives updates; its docs warn that "watching for location changes can consume a large amount of energy" and say nothing about Android background behaviour ([Capacitor Geolocation](https://capacitorjs.com/docs/apis/geolocation)). The manifest already holds the fine and coarse location permissions (`mobile/android/app/src/main/AndroidManifest.xml`). **No new dependency.**
  - *Background (while Google Maps is in front or the screen is off):* this needs a foreground service. On Android 14 and later that service must declare type `location` and the `FOREGROUND_SERVICE_LOCATION` permission, and it cannot be started while the app is in the background unless the app holds `ACCESS_BACKGROUND_LOCATION` ([Android foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types)). Candidate: **`@capacitor-community/background-geolocation`**, MIT ([GitHub](https://github.com/capacitor-community/background-geolocation); npm lists 1.3.2, MIT). Its README says Android must show a notification to keep receiving updates in the background, needs `POST_NOTIFICATIONS` on Android 13+, and needs `android.useLegacyBridge: true` or updates stop after 5 minutes in the background. Its changelog adds Capacitor 8 support (Fuelway is on Capacitor 8). The paid alternative, Transistor Software's plugin, costs $399 to $999 per licence ([shop](https://shop.transistorsoft.com/)); I do not recommend it.
- **Adds a dependency:** foreground no; background yes (the plugin above, for Bobby to approve).
- **Effort:** foreground S; background M, plus a real-phone test that can't be faked.
- **Risks:**
  - *Battery:* a GPS watch drains it. Foreground-only use drains it only while Fuelway is on screen.
  - *Android background limits:* the 5-minute WebView throttle (plugin README above) and the start-from-background rule above.
  - *Google Play:* background location "may only be used when it provides a significant benefit to users". It needs a declaration in Play Console, a video of 30 seconds or less, and a prominent in-app disclosure before the permission prompt. A foreground service whose use "is equivalent to ACCESS_BACKGROUND_LOCATION" falls under the same rules ([Play background location policy](https://support.google.com/googleplay/android-developer/answer/9799150)). Today the APK is shared outside Play (README, "Phone app"), so this bites only if Fuelway goes to Play.

### 2.2 "You are here" on the plan

- **What the driver sees:** a dot on the map, the stretch already driven greyed out, and one line at the top: "Mile 212 of 604 · next fuel: Shell near Elko, 48 mi". If the car is off the route: "You're 3 miles off the planned route."
- **What it needs:** `projectMile(route, [lat, lng])` in `src/core/geo.js` already returns a route mile and the distance off the route. It is pure logic with **no Google calls**, and it lives in a new `src/core/live.js` so it can be tested in Node.
- **Adds a dependency:** no.
- **Effort:** S (core) + S (screen).
- **Risks:** a GPS fix near a parallel road or an interchange can snap to the wrong mile. Use the fix's accuracy and a minimum off-route distance (say 1 mile) before saying "off route".

### 2.3 Re-planning the rest of the trip

- **What the driver sees:** the plan updates from where the car is, with new fuel stops if needed. It keeps the trip on screen while it works, as Stops already does (`fuelway:replan`, `keep` in `src/renderer/app.js`).
- **What it needs:** `planFullTrip` already accepts a GPS start (`originLatLng`), a part-full tank (`startFraction`) and extra stops, so a re-plan is "plan again from here with the tank estimate from 2.5". Three triggers, each a separate choice:
  1. **When asked:** a "Re-plan from here" button.
  2. **When off route:** 2.2 notices, and the app offers the button rather than spending calls on its own.
  3. **On a timer** (every 15, 30 or 60 minutes). This needs background position (2.1) to be useful while Google Maps is in front.
- **Adds a dependency:** no (the timer needs 2.1 background).
- **Effort:** M, mostly deciding which stops are behind the car and keeping added food stops.
- **Risks:** cost (section 3). With the weather switch on, every re-plan also refetches the weather (`fuelway:planned` in `src/renderer/weather.js`). A re-plan can also change the station the driver is already heading to, which is confusing at 70 mph, so it should keep the next stop unless that stop is no longer reachable.

### 2.4 Live arrival times

- **What the driver sees:** each row's arrival time becomes "now + the plan's remaining time from this mile", for example "Elko 2:40 pm (was 2:25)".
- **What it needs:** the plan already has leg times and a time for every mile (`anchorsOf` and `positionAt` in `src/core/timeline.js`). From 2.2's mile it is arithmetic, with **no Google calls**. Traffic-aware times would need a new route call with `TRAFFIC_AWARE`, which Google bills as Compute Routes **Pro** ([Routes SKU details](https://developers.google.com/maps/billing-and-pricing/sku-details/routes), quoted in `docs/stops-api-notes.md`) at $10 per 1,000 after 5,000 free a month ([pricing](https://developers.google.com/maps/billing-and-pricing/pricing)). Google Maps already shows a traffic-aware arrival time while it navigates, so I don't recommend paying for it again.
- **Adds a dependency:** no.
- **Effort:** S.
- **Risks:** without traffic the times can be optimistic. Label them "at planned speed".

### 2.5 Fuel estimated from miles driven, corrected at each fill-up

- **What the driver sees:** a fuel line ("About ½ tank, ~190 mi to reserve"). Two buttons do the correcting: **I filled up**, which sets the tank to full at this mile, and **Tank is at…** (¼, ½, ¾), which the driver taps from the car's gauge.
- **What it needs:** tank = level at the last fill-up − (miles since) ÷ MPG, using 2.2's route miles. This is pure logic in `src/core/live.js`, and the last fill-up is kept in phone storage. Re-plans pass it as `startFraction`.
- **The phone cannot read the car's gauge.** Android does have an official route: the Android for Cars App Library's `CarInfo.addEnergyLevelListener` gives fuel percent and range remaining, with the `com.google.android.gms.permission.CAR_FUEL` permission on Android Auto ([Car hardware APIs](https://developer.android.com/training/cars/apps/library/car-hardware-api), [EnergyLevel](https://developer.android.com/reference/androidx/car/app/hardware/info/EnergyLevel)). But that only works from a native Car App Library app (`androidx.car.app:app-projected`, a `CarAppService` declared in the POI category, which Google defines as including "gas stations" ([set up a car app](https://developer.android.com/training/cars/apps/library/set-up-project))), and Google says "Don't assume that the car's data is available at all times". That would be a second, native app with its own templates and quality review ([Android for Cars](https://developer.android.com/training/cars/apps)), not something Fuelway's WebView can call. It is out of scope (section 6). Which cars actually report fuel level to Android Auto: **unknown**; the way to find out is a test on Bobby's car with the Desktop Head Unit or a sample app.
- **Adds a dependency:** no.
- **Effort:** S (core) + S (screen).
- **Risks:** the estimate drifts with real MPG (wind, hills, speed) and with off-route driving. The reserve absorbs that, and the buttons correct it. Show it as "about".

### 2.6 Refreshed prices and weather for the stops ahead

- **What the driver sees:** "Prices checked 10 min ago" on the stops ahead, a changed price marked, and the weather balloons for the rest of the drive brought up to date.
- **What it needs:**
  - *Prices:* one Place Details call per stop ahead, asking only for `fuelOptions`. That bills as Place Details Enterprise + Atmosphere ([Place Details field SKUs](https://developers.google.com/maps/documentation/places/web-service/place-details)), with 1,000 free a month, then $25 per 1,000 ([pricing](https://developers.google.com/maps/billing-and-pricing/pricing)). That is cheaper than a re-plan's station search at $40 per 1,000. How often Google's listed fuel prices change: **unknown** (not in Google's docs I read). Comparing a station's `updateTime` over a few days would tell.
  - *Weather:* today `weatherFor` fetches enough hours to score departures up to four days out (`lastDeparture` + trip time in `src/core/weather.js`), about 5 pages of 24 hours per point. On the road only the hours until arrival matter, so an en-route fetch needs 1 page per point. Google lets hourly forecasts be cached for one hour ([Service Specific Terms](https://cloud.google.com/maps-platform/terms/maps-service-terms), 22.2.1, "Hourly Forecast values one hour"), so the existing 30-minute cache is allowed. That settles open question 1 in `docs/weather-api-notes.md`. NWS alerts stay free.
- **Adds a dependency:** no.
- **Effort:** M (an en-route weather mode in `weather.js` plus a price refresh).
- **Risks:** cost if it runs on a timer (section 3).

### 2.7 Alerts ("fuel stop in 20 miles", "rain ahead")

- **What the driver sees:**
  - *In-app banner:* only while Fuelway is open. **No new dependency.**
  - *System notification:* while Google Maps is in front. This needs background position (2.1) and a notifications plugin. Candidate: **`@capacitor/local-notifications`**, MIT (npm). Android 13+ needs `POST_NOTIFICATIONS`. Exact timing needs `SCHEDULE_EXACT_ALARM`, and `allowWhileIdle` notifications fire at most once per 9 minutes ([Capacitor Local Notifications](https://capacitorjs.com/docs/apis/local-notifications)). npm's latest is 9.0.0. Which 8.x version matches Fuelway's Capacitor 8: **unknown**; the plugin's own compatibility notes will say.
- **Adds a dependency:** banner no; notifications yes (plus the 2.1 plugin).
- **Effort:** banner S; notifications M.
- **Risks:**
  - *Driver distraction:* alerts must need no tap and be readable in a second. Nothing in live mode should need typing while moving.
  - *Google's terms:* they require compliance with Google's Safety Requirements for apps "intended to be used during real-time driving" ([Service Specific Terms](https://cloud.google.com/maps-platform/terms/maps-service-terms); quoted in the Maps SDK for Android and Large Vehicle Routing sections). Whether that duty, or the general ban on use in apps "embedded in a vehicle", applies to a phone app using Routes, Places and Map Tiles: **unknown**. Find out by reading the general Google Maps Platform Terms and the linked Safety Requirements before building C.

## 3. What it costs

### 3.1 What one re-plan costs in Google calls (from the code)

A re-plan from GPS (`originLatLng` set, `src/core/trip.js`):

| Call | Count | SKU (source) |
|---|---|---|
| Geocode the destination text (`geocode`, `google.js`) | 1 (the start is GPS, so only the destination is geocoded) | Text Search Pro: the field mask is id, name, address, location (`docs/weather-api-notes.md` §4) |
| Route (`computeRoute`) | 1 | Compute Routes Essentials (`docs/stops-api-notes.md` §3) |
| Station search per fuel stop still ahead (`searchStations`) | 1, or 2 when the narrow window finds nothing (`windows` loop, `planner.js`) | Text Search Enterprise + Atmosphere |
| Last-leg timing (`computeRoute`) | 1 if any fuel stop is ahead | Compute Routes Essentials |
| Weather (weather switch on; every plan, `weather.js` renderer) | points × pages: points = start + about one per 50 miles left + stops + destination (`buildTimeline`, at most 30); about 5 pages each (four-day departure window) | Weather Usage (`docs/weather-api-notes.md` §2) |
| Fill-up at food stops (5.6, not built yet) | +1 station search per filled stop ahead | Text Search Enterprise + Atmosphere |

Prices ([Google pricing](https://developers.google.com/maps/billing-and-pricing/pricing)): free per month, then per 1,000.

| SKU | Free a month | Then per 1,000 |
|---|---|---|
| Text Search Pro | 5,000 | $32.00 |
| Text Search Enterprise + Atmosphere (shared with every plan and every Stops search) | 1,000 | $40.00 |
| Compute Routes Essentials | 10,000 | $5.00 |
| Place Details Enterprise + Atmosphere (2.6 price refresh) | 1,000 | $25.00 |
| Weather Usage (plus the 2,000-a-day cap from README step 4) | 10,000 | $0.15 |

### 3.2 A 10-hour drive

These are **assumptions, not measurements**: 600 miles at 60 mph; fuel stops planned at miles 280 and 560 (for example 15 gal × 25 mpg with a 25% reserve); best case one station search per stop ahead (worst case two); weather 5 pages per point; the 30-minute cache reused only for the destination and fuel-stop points (the start and sample points move with the car, so they miss). The counts come from a small script of the rules in 3.1. Re-plans run during the drive, not at the start.

The first plan alone: 1 Pro, 2 Routes, 2 Enterprise + Atmosphere searches, and 15 points × 5 = 75 weather calls.

| Re-plan rule | Re-plans | Text Search Pro | Routes | Station searches (worst) | Weather | Paid price per trip (worst) |
|---|---|---|---|---|---|---|
| Every 15 min | 39 | 39 | 76 | 55 (110) | 1,500 | $4.05 ($6.25) |
| Every 30 min | 19 | 19 | 37 | 27 (54) | 840 | $2.00 ($3.08) |
| Every 60 min | 9 | 9 | 18 | 13 (26) | 400 | $0.96 ($1.48) |
| Off route or asked (assume 3 a trip) | 3 | 3 | 6 | 4 (8) | 133 | $0.31 ($0.47) |

The arithmetic for the 15-minute row, at paid prices: 39 × $0.032 = $1.25; 76 × $0.005 = $0.38; 55 × $0.040 = $2.20 (worst 110 × $0.040 = $4.40); 1,500 × $0.00015 = $0.23. That totals $4.05 (worst $6.25). The other rows use the same rates. The on-request row is 3 × the 60-minute row's average re-plan (1 Pro, 2 Routes, 1.4 searches, 44 weather calls).

**Against the free tiers and the cap.** While the monthly free allowances last, the dollars above are $0. What runs out first is not the money:

- **Weather, 2,000 a day:**

  | Re-plan rule | Weather calls (first plan + re-plans) | Share of the daily cap |
  |---|---|---|
  | Every 15 min | 75 + 1,500 = 1,575 | 79% |
  | Every 30 min | 915 | 46% |
  | Every 60 min | 475 | 24% |
  | Off route or asked | 208 | 10% |

  At 15 minutes, one driver on one trip nearly uses the cap. A friend on the built-in key the same day would hit it, because the cap is per key.
- **Weather, 10,000 a month:** about 6 trips a month at 15 minutes, about 21 at 60 minutes, and about 48 on request (10,000 ÷ 1,575, ÷ 475, ÷ 208).
- **Station searches, 1,000 a month:** this allowance is shared with every first plan and every Stops search. At 15 minutes a trip uses 57 (2 + 55): about 17 trips a month before paying. On request it uses about 6.
- Routes (10,000 a month) and Text Search Pro (5,000) don't come close in any row.

**Ways to cut it, if B or C is built:**

- Reuse the destination's coordinates instead of geocoding it again (−1 Pro per re-plan).
- Fetch en-route weather only (1 page per point instead of 5): the 15-minute row falls from 1,500 to at most 346 weather calls.
- Skip the station search when the next planned stop is still reachable on the estimated tank. Then most re-plans need no billed call at all, only 2.2, 2.4 and 2.5's arithmetic.

## 4. Options

Each option is a new switch, `live`, in `src/core/features.js`, with its code in its own files: `src/core/live.js` (pure: snap to route, times, fuel estimate, off-route test), `src/renderer/live.js` (the screen), and one bridge method beside `getLocation` in `mobile/bridge-core.js`. The README gets a removal list, as Send to phone, Weather and Stops have. With the switch off nothing is read or fetched. On desktop it is always hidden.

### A. "Follow along": no new billing, no new dependency

2.1 foreground only, 2.2, 2.4 at planned speed, 2.5 with the two buttons, and a 2.7 in-app line ("next fuel in 48 mi"). When the driver opens Fuelway mid-drive it shows where they are, the fuel left, and updated arrival times. It makes zero Google calls. The trip on screen must survive the app being closed, so the planned trip is kept in phone storage. How long Google lets a trip's Places content (names, prices) be stored is **unknown**: the Service Specific Terms allow caching place IDs and latitude/longitude for 30 days ([Service Specific Terms](https://cloud.google.com/maps-platform/terms/maps-service-terms), 15.3), and other fields fall under the general terms, which I did not read.

Rows, roughly:

| Row | Work | Done when |
|---|---|---|
| L1 | `live.js` core: snap, off-route, times from mile, fuel estimate | Logic tests, each shown to bite |
| L2 | Keep the planned trip on the phone; bridge position watch while on screen | Bridge tests with a fake GPS |
| L3 | Screen: dot, driven stretch, the top line, I filled up / Tank is at… | UI tests at phone size; switch off shows nothing |
| L4 | Real drive on Bobby's phone; README removal list | Bobby's go-ahead |

About 10 to 14 tests (my estimate). The suite is at 102 of the 150 cap, with C5 and C6 still to add theirs.

### B. "Smart re-plan": A, plus re-plan when off route or asked, plus price refresh

Everything in A, plus 2.3 triggers 1 and 2 (always a button, never automatic) and 2.6 prices for the stops ahead on the same button. On a re-plan the weather uses the en-route fetch. **No new dependency.** It costs about $0.31 a trip at paid rates, and nothing within the free tiers. Rows: A's, plus L5 (re-plan from here, keeping the next stop and the added food stops; en-route weather) and L6 (price refresh), each M. About 8 to 10 more tests.

### C. "Full live": B, plus timed refresh, background tracking and notifications

Everything in B, plus 2.3 trigger 3 on a timer, 2.1 in the background and 2.7 as system notifications. **Two new dependencies** (`@capacitor-community/background-geolocation` and `@capacitor/local-notifications`, both MIT), a persistent notification during the drive, Play's background-location declaration if Fuelway ever goes to Play, and the Google terms question in 2.7. It costs $0.96 to $4.05 a trip at paid rates, and at 15 minutes it nearly fills the 2,000 weather cap with one trip. Rows: B's, plus L7 (background service), L8 (timer with the cuts in 3.2) and L9 (notifications), each M to L. The hardest to test without a real phone in a real car.

### Recommendation: B, built as A first

1. **A is most of the "Tesla" feeling for none of the cost.** It shows where you are, how much fuel is left and when you'll get there, and needs no billed call, no dependency and no new permission.
2. **B adds the one thing only Fuelway can do,** re-plan the fuel when the drive went differently, and only when the driver asks or has left the route. That keeps the cost about $0.31 a trip and far inside the free tiers.
3. **C mostly duplicates Google Maps,** which is already running in front with live position, traffic and alerts. Against that it adds two dependencies, a persistent notification, a Play policy process, a drain on battery and quota, and a terms question. It fails the no-bloat test: it doesn't finish the fuel job any better than B.
4. **Build A only after Phase 5:** the phone app has not been installed and tried yet (`docs/plan.md`). Live mode is untestable until it has been.

## Decision (Bobby, 2026-12-07)

**Saved for the future; no code now.** When it is taken up, build Option A first, then B. Bobby accepted every recommended answer in section 5: fuel from route miles plus the "I filled up" and "Tank is at…" buttons; re-plan by a button only, offered when off route; en-route weather on a re-plan; keep the stop you're heading to unless it can't be reached; arrival times at planned speed, labelled; start after Phase 5's first phone install and C4–C6.

## 5. Open questions for Bobby

1. **Which option?** A first, then B (recommended), or A only, or C.
2. **Fuel tracking:** route miles plus "I filled up" and "Tank is at…" buttons (recommended), or ask for the gauge reading at every stop?
3. **Re-plan trigger:** a button only, offered when off route (recommended), or automatic when off route?
4. **Weather on re-plan:** en-route only, 1 page per point (recommended), or the full four-day window as today?
5. **When a re-plan would change the stop you're heading to:** keep it unless it is no longer reachable (recommended), or always take the cheapest?
6. **Arrival times:** at planned speed, labelled as such (recommended), or traffic-aware at Compute Routes Pro prices?
7. **When to start:** after Phase 5's first phone install and C4/C5/C6 (recommended), or before?

## 6. Out of scope

- Reading the car's fuel gauge, Android Auto or Android Automotive apps. Possible in principle through the Car App Library (2.5), but it is a separate native app.
- Turn-by-turn navigation or voice guidance: Google Maps does it.
- Traffic, closures and construction (already listed under "Future ideas" in `docs/plan.md`).
- Live mode on desktop or iPhone.
- Sharing your live position with others.
- Any server (the "Server backend" idea in `docs/plan.md` stays as decided).
- Logging trips or real MPG history.
- Spoken alerts.

## Sources checked (2026-12-07)

- Google Maps Platform pricing: https://developers.google.com/maps/billing-and-pricing/pricing
- Place Details field SKUs: https://developers.google.com/maps/documentation/places/web-service/place-details
- Google Maps Platform Service Specific Terms (weather caching 22.2.1, Places caching 15.3, Safety Requirements clauses): https://cloud.google.com/maps-platform/terms/maps-service-terms
- Routes SKU details (via `docs/stops-api-notes.md`): https://developers.google.com/maps/billing-and-pricing/sku-details/routes
- Google Play background location policy: https://support.google.com/googleplay/android-developer/answer/9799150
- Android foreground service types: https://developer.android.com/develop/background-work/services/fgs/service-types
- Capacitor Geolocation: https://capacitorjs.com/docs/apis/geolocation
- Capacitor Local Notifications: https://capacitorjs.com/docs/apis/local-notifications
- Capacitor community background geolocation: https://github.com/capacitor-community/background-geolocation
- Transistor Software plugin pricing: https://shop.transistorsoft.com/
- Android for Cars App Library: https://developer.android.com/training/cars/apps
- Car app categories: https://developer.android.com/training/cars/apps/library/set-up-project
- Car hardware APIs: https://developer.android.com/training/cars/apps/library/car-hardware-api
- EnergyLevel reference: https://developer.android.com/reference/androidx/car/app/hardware/info/EnergyLevel
- npm registry entries for `@capacitor/local-notifications`, `@capacitor-community/background-geolocation` and `@capacitor/geolocation` (licence and latest version)
