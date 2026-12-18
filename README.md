# Fuelway

Road trip fuel planner. Enter where you're starting and where you're going (pick each from Google's suggestions as you type, and swap them with ⇅), and pick your car (its tank size, MPG and fuel type are saved with it). Fuelway finds the driving route, picks real gas stations along it before you drop to your reserve, and totals the trip using each station's **current listed price** from Google Maps.

Runs as a standalone desktop app on macOS and Windows. Needs an internet connection and a Google Maps Platform API key.

## Get a Google API key (one time)

1. In the Google Cloud console, create a project and turn on billing.
2. Enable **Places API (New)**, **Routes API**, **Map Tiles API** and **Weather API** for the project.
3. Create an API key. It's a good idea to restrict it to those four APIs: on the key's page in **Google Maps Platform > Keys & Credentials**, pick them in **Select API restrictions**. Selecting an API there doesn't enable it; step 2 does that.
4. Cap the Weather API at about **2,000 requests a day**: in **Google Maps Platform**, open **Quotas** in the left menu and set the API dropdown at the top to **Weather API**. Tick the row **"Weather API - Forecast Hours" · Usage per day** (Fuelway uses only Forecast Hours) and click **Edit quota**. Untick **Unlimited**, enter 2000, click **Done**, tick **"I understand that this request will remove any overrides."** and click **Submit request**. The row's Value then shows 2,000.
5. Open Fuelway → **Settings** → paste the key → **Save & test key**.

The key is stored only on that computer (encrypted with the OS keychain where available).

### What it costs

Google gives each API a monthly free allowance. A typical trip makes about 2 place lookups, 1 route request, and 1–2 station searches per fuel stop, plus one per stop along the way that fills up. The station search, with fuel prices, is billed as "Places API Text Search Enterprise + Atmosphere", which has the smallest free allowance (1,000/month at the time of writing). Personal use for a few people should stay inside it.

The place picker's suggestions use Places Autocomplete (New) and Place Details (New), billed per session: each field's search has its own session token, and picking a suggestion ends it with one Place Details call that asks only for the place's location and address ("Place Details Essentials", 10,000 free a month). In such a session the first 12 suggestion requests are billed as "Autocomplete Requests" (10,000 free a month) and the rest are free; a search abandoned without a pick bills its requests the same way. Suggestions are asked for only from 3 characters, a quarter of a second after typing stops, and never twice for the same text in one search. A picked place is not looked up again when the trip is planned, so it replaces one of the 2 place lookups above. Asking Place Details for any other field (even the place's name) would bill the pick, and its whole session, at a higher tier, so the name shown comes from the suggestion.

The weather on the map uses the Weather API: one call per forecast page of 24 hours, several pages for each of up to 30 places along the route. Measured over the test fakes, a trip costs about 15 calls for 100 miles, 75–90 for 600 miles, 110–130 for 900 miles, and at most about 210 for the longest trips (30 places, 7 pages each). Forecasts are kept for 30 minutes: in that time, re-planning the same route or adding or removing a stop usually asks only for places not fetched yet, about 6 calls each. The first 10,000 calls a month are free, about 80 trips of 900 miles; after that it's $0.15 per 1,000 at the time of writing. The 2,000-a-day cap in step 4 (about 15 trips of 900 miles) stops a runaway bug from spending more than that in a day. Check current pricing on Google's site, and consider setting quotas or budget alerts in the Cloud console.

## How stops are chosen

- Usable range = tank × MPG minus the reserve you pick (15–35%).
- For each stop, Fuelway searches the last stretch of road you can safely reach. It uses Google's real driving distance to each station, detour included.
- Among stations in the last ~30 miles of that reach, it picks the **cheapest** listed price for your fuel type.
- A station known to be closed when you'd get there (from the departure you asked for, else now) is passed over while another in that search is open or doesn't list its hours; if every one is closed, it picks as if hours didn't count. Hours never stop a plan (see "Open when you get there").
- If a station has no listed price (or it's older than 10 days), Fuelway uses the median of nearby stations' prices, then your backup price, and labels it as an estimate.
- In the COST AT THE PUMP card, one line says what the plan saves against typical prices near your stops (see "What you saved").
- If no station can be reached safely, it tells you, rather than producing a plan you can't drive.

## Project layout

```
src/main.js          Electron main process (settings, API calls)
src/preload.js       Safe bridge to the UI
src/core/            All planning logic, no dependencies (tested)
  polyline.js        Google polyline encode/decode
  geo.js             Distances, route slicing, projection
  prices.js          Fuel price parsing / freshness
  http.js            Google client: timeouts, retries, clear errors
  google.js          Routes API + Places API (New) calls
  planner.js         Fuel stop selection and cost math
  trip.js            Glue for one full trip
  features.js        Feature switches (weather, stops, savings, openHours, placePicker)
  savings.js         What you saved: typical prices near each stop against the plan
  hours.js           Opening hours: open at a time, in the place's own time zone
  timeline.js        Sample points, clock times and time zones along a trip
  weatherscore.js    Weather levels, worst moment, better departure, the sentence
  weather.js         Weather API forecasts + NWS alerts for a trip
  stops.js           Stops along the way: where you'll be, one search ahead, ranking
  cars.js            Saved cars: the list, the chosen car, checks, "My car" from the last trip
  places.js          Place picker: suggestions as you type, the place picked, a picked end in a trip
src/renderer/        The Fuelway UI (Leaflet map, bundled)
  weather.js         Weather on the map: sentence, balloons, tags
  stops.js           Stops along the way: the Add a stop box, results, add and remove
  cars.js            Saved cars: the Car picker, Add a car and Edit car
  openhours.js       Open when you get there: the line on each fuel stop row
  places.js          Place picker: the suggestion lists and the ⇅ swap button
test/                132 tests (node:test, no network): 88 logic + 5 conformance + 39 screen tests
```

## Commands

```
npm install          # once: needed for the screen tests and to run/build the app
npm test             # all 132 tests (screen tests use your installed Google Chrome)
npm run test:unit    # the 88 logic and 5 conformance tests (no install needed)
npm run test:ui      # just the 39 screen tests
npm run lint         # ESLint
npm start            # run in development
npm run dist:mac     # build dist/mac-arm64/Fuelway.app (copies in the built-in key first)
npm run dist:win     # build dist/Fuelway-1.0.0-win.zip (copies in the built-in key first)
```

## Tests

- **Logic (88):** route math, price handling, Google request/response formats, retries, the fuel planner (fill-ups at food stops only at half a tank or less; what the plan saves against each stop's typical nearby price; stations closed when you'd get there passed over, in their own time zone), whole trips against a fake Google (fuel, money and time all add up; API-call budget; no fuel stop closed when you get there; with the feature switches off, the same plan, the same station fields and no other service asked), map tile sessions, weather forecasts against a fake Weather API (paging, units, call budget, cache, failures), US Weather Service warnings against a fake NWS (which alerts count, when, degrading when they can't be checked), stops along the way against a fake Places search (position at a time, drop rules, added drive time, ranking, call budget, each card's Google Maps facts and their missing-data rules), time zones along a route and their labels, saved cars (the checks on a car, its summary line, "My car" made once from the last trip), the place picker against a fake Places API (the suggestion request with its session token and US region, the details asking only location and address with the same token, a trip from a picked place with no lookup for that end, a GPS destination, swapped ends planning the other way, the switch off), the phone bridge (keys, GPS permissions, weather, stops, place suggestions, saved cars kept between launches), and the desktop build's key step.
- **Screens (38):** the real UI in Chrome with fake data, at desktop and phone sizes: results, errors, what you saved, open when you get there (following the departure chosen, and Find an open station), saved cars (the Car picker, Add a car and Edit car with their messages, Delete, a brand-new user asked for a car first, a returning user's "My car"), the place picker (suggestions after a pause from 3 characters, one request for fast typing, none for text already asked, an older answer never replacing a newer list, keyboard, mouse and touch picks, a new session after a pick, editing dropping the pick, the list on a phone, ⇅ swapping text, picks and the GPS position, and the switch off), first-run Settings, phone-only controls, map retry, re-planning on a feature's request, weather on the trip map (departure picker with Now and every half hour, sentence and switch button, balloons, bad stretch, stop tags, failures, the departure kept when the weather can't load), stops along the way (the Add a stop box, results and each card's listing, each message, adding and removing a stop, its row, balloon and place in Send to phone), and times across time zones (labels, the "Around" times where you'll be, the note without a forecast); every "Around" time can be searched, one inside a fuel stop from that stop, a leave-time change that moves an added stop more than 30 minutes asks once in a bottom sheet, and the picker shows the whole time beside a query field still wide enough to type in.
- **CI:** GitHub Actions (`.github/workflows/ci.yml`) runs all three groups on every push, pull request and weekly, and reports them to [Testament](https://testament.helcolabs.com) as `core` (unit), `trip` (integration) and `ui` (component).
- **Live check:** `./check-key.sh` makes real Google calls, one to each of the four APIs (costs a few requests; the Weather API check asks for one hour at one place). Run it before handing out a new build.

## Built-in key (so friends don't need one)

Put your key, alone on one line, in `fuelway-key.txt` in this folder before building. `npm run dist:mac` and `npm run dist:win` first run `scripts/bundle-key.js` (as `predist:mac` and `predist:win`), which writes the key, without surrounding spaces or blank lines, to `src/bundled-key.txt`; electron-builder then packs it into the app with the rest of `src/`. The script never prints the key. If `fuelway-key.txt` is missing or empty, it warns "fuelway-key.txt is missing or empty: the app will ask for a key in Settings", deletes any `src/bundled-key.txt` left from an earlier build, and the build carries on without a built-in key, for a friend who brings their own. Running `electron-builder` directly skips this step. Both files are git-ignored. A key saved in Settings always takes priority over the built-in one; clearing it in Settings falls back to the built-in key.

Builds keep the built-in key (Bobby, 2026-12-07); friends who want to stop using it follow [docs/get-your-own-key.md](docs/get-your-own-key.md), a step-by-step guide to their own key, and paste it in Settings.

Anyone with a copy of the app can extract a built-in key, and everything it's used for is billed to your account. Restrict the key to Places API (New), Routes API, Map Tiles API and Weather API, and cap usage in the Cloud console.

## Sharing with friends (Windows)

Send them `Fuelway-<version>-win.zip`. They unzip it anywhere and run `Fuelway.exe`. Because the app isn't code-signed, Windows SmartScreen will warn the first time: click **More info → Run anyway**. With a built-in key they don't need to enter anything.

## Phone app (Android, Capacitor)

`mobile/` wraps the same screens and planning code (`src/`) as a phone app. On phones there's also **Use my current location**.

Build the Android app on the Mac (needs Node and Android Studio; the script finds Android Studio's Java and `~/Library/Android/sdk`):

```
~/Projects/Fuelway/mobile/build-android.sh
```

Output: `dist/Fuelway.apk`, with the built-in key from `fuelway-key.txt`. It's a debug-signed APK: friends install it by opening the file on their phone and allowing "install unknown apps" for whatever app opened it (Files, Gmail, etc.). Updates must be built on the same Mac, since the debug signing key lives in `~/.android/`.

iPhone needs `npx cap add ios` plus Xcode, and an Apple Developer membership to put it on other people's phones.

## Send to phone (removable)

After a trip is planned, **📱 Send to phone** (desktop) shows a QR code of a Google Maps link with the fuel stops as stops on the route: scan it with the phone's camera. **Copy link** puts the same link on the clipboard. In the phone app the button is **Open in Google Maps**. Each link holds up to 9 stops (Google's documented maximum; the Google Maps app on Android showed all 9 when tested). Longer trips are split into chained parts.

To remove the feature entirely:
1. Delete `src/core/routelink.js`, `src/renderer/sendtophone.js`, `src/renderer/vendor/qrcode.js`, and `test/routelink.test.js`.
2. In `src/core/trip.js`, delete the `buildRouteLinks` require line and the `, routeLinks: …` at the end of the return.
3. In `src/renderer/index.html`, delete the `#sendPhone` button and the block marked `Send to phone`.
4. In `test/ui.test.js`, delete the tests whose names start with `ui: send to phone`.
5. Optional leftovers (harmless): `copyText`/`clipboard:write` in `preload.js`/`main.js`, the `.titleactions`/`#sendLegs` styles.

## Weather on the map (removable)

After a trip is planned, one sentence above the map says whether the weather on the way is fine for the chosen departure, and offers a better time when there is one. Bad stretches of road are drawn thicker, and each stop row gets its local arrival time. The rest is quiet when the weather is, going by the worst weather on the trip:

- **Clear all the way:** just the sentence, ending with the lowest and highest temperature where you'll be when you get there ("Good to go. Dry roads the whole way · 18–41°F"; one figure when they're the same, none when no forecast has one). No balloons on the map, no legend, no weather tags on the rows.
- **Some weather** (or no forecast yet somewhere): the sentence and the legend, and balloons on the map and weather tags on the rows only where it isn't clear. That goes for the start and the arrival too: each gets a balloon only if its own weather isn't clear.
- **Bad enough to postpone:** everything. A balloon over the start, each stop and the arrival, and over the worst moment when it is somewhere else, showing the forecast where you'll be when you get there; a weather tag on every row.

Choosing another departure redraws it for that departure's weather. Every time is the local time where it happens, with its zone's short name ("PST", "MST", "CST", "EST"; outside the US the offset, e.g. "GMT+9") when that differs from the start's zone, like an airline ticket; a trip in one zone shows no labels. Zones come from the forecast at each point; a spot between points takes the nearest point's. The **Leave on** day and **At** time above the sentence set the whole trip's times, the stop rows' times and the Add a stop times included. They offer **Now** first, the default (the moment you planned the trip, or the moment you choose Now again; adding a stop keeps it), then every half hour from then to 6:00 pm on the fifth day, where the forecast fetched for the trip ends. Any of them is scored from that one forecast, with no new requests to Google. The better-time button still suggests only 6 am, 9 am, noon, 3 pm or 6 pm. They stay while the weather loads and when it can't load (for example, once the daily limit is reached): then the message shows under them, the times are in this device's time zone, and the rows get their times but no weather. Forecasts come from Google's Weather API; US warnings and advisories come from the National Weather Service, which needs no key.

The switch is `weather` in `src/core/features.js`. Set it to `false` and the weather is gone, with no other change: its code isn't called, nothing is fetched, and its markup stays hidden.

Google requires the line "Source: Includes weather data from Google" beside the weather; it sits at the bottom of the weather box. Requests to the Weather Service carry the User-Agent `Fuelway (github.com/bhelco1/fuelway)`, and never the Google key.

To remove the weather entirely:
1. Delete `src/core/weather.js`, `src/core/weatherscore.js`, `src/renderer/weather.js`, `test/weather.test.js`, `test/weatherscore.test.js` and `test/fake-weather.js`. Keep `src/core/timeline.js` and `test/timeline.test.js`: Stops along the way uses them.
2. In `src/core/features.js`, delete `weather: true,` from the switches.
3. In `src/main.js`, delete the `weatherFor` require line and the `weather:for` handler with its comment. In `src/preload.js`, delete the `weatherFor:` line.
4. In `mobile/bridge-core.js`, delete `weatherFor` from `createBridge`'s parameters and the `async weatherFor(trip)` method with its comment. In `mobile/bridge.js`, delete the `weatherFor` import and `weatherFor` from the `createBridge` call.
5. In `src/core/http.js`, delete the `get` function with its comment, change `return { post, get };` to `return { post };`, and drop ", and GET for the Weather API" from the first comment.
6. In `src/renderer/index.html`, delete the block marked `Weather on the trip map` (`#weather`) and the `weather.js` script tag; in the Settings help text, delete `, and <b>Weather API</b> for the weather on the map`.
7. In `src/renderer/styles.css`, delete everything from the `Weather on the trip map` block marker to the end of the file.
8. In `package.json`, delete `test/weatherscore.test.js test/weather.test.js` from `test:unit` and `test:ci:core`.
9. In `test/ui.test.js`:
   - delete the requires of `../src/core/weather`, `../src/core/timeline` and `./fake-weather`;
   - delete the weather fixtures, from `// Weather fixtures` through `const WEATHER_ON`;
   - delete `slow` and `wxStormy, wxPartial, wxTotal` from the `let` line and the lines (and their comments) that set them in `test.before`;
   - in `open`: delete `realWeather` from its parameters with its comment line and the `__weatherFor` `page.exposeFunction` line, `weather: []` from `window.__calls`, `weatherCount`, the fake `weatherFor` and the `if (cfg.clock)` line; make `getFeatures`' default `{ stops: false }`;
   - in the first test: make the options `features: { stops: false }` with no `weather:`, and delete the lines from `// Switches off (gate 8)` through the `weather off: rows have no arrival times` check (the `// Stops off too` lines after them stay);
   - delete everything from `// ---------- weather on the trip map (row B5)` to the end of the file (this takes the `ui: stops:` tests after that marker with it, and `ui: open when you get there…`, which needs the departure picker).
10. In `test/flags-off.test.js`: delete the `weatherFor` require; make `OFF` `{ stops: false, savings: false, openHours: false }`; in the refused-switch check use `stops: 'false'` and `/Feature switch "stops" must be true or false/`; in the second test, delete the `weatherFor` call, the two `weather` asserts and the `api.weather.gov` assert.
11. In `check-key.sh`, delete the Weather API check (its `echo` and `curl` lines) and say "three" Google APIs in the first comment.
12. Docs: take the Weather API out of "Get a Google API key", "What it costs", "Built-in key", "Project layout" and "Tests" above, delete this section, and update the test counts here and in `CLAUDE.md`. `docs/weather-api-notes.md`, the `docs/mockup-weather-*.dc.html` mockups and the dev plan are planning records and can stay. Removing tests changes what CI reports to testpulse (see `CLAUDE.md`).
13. Leftovers that stay on purpose: the `fuelway:planned` view (map and rows), `fuelway:replan` and `fuelway:replan-failed` in `app.js`, `departure` in `trip.js`, and `getFeatures` / `features:get` in the bridges. Stops along the way uses them too. `src/renderer/stops.js` keeps its listeners for `fuelway:departure` and `fuelway:weather-cleared` (and its `fuelway:set-departure` request, which nothing then hears; without a picker it is never sent); with nothing sending them, it uses the trip's departure or the moment the trip was planned, and this device's time zone, with its note saying so. The time-zone helpers in `src/core/timeline.js` stay with it.

Removal leaves 98 tests (77 logic and conformance, 21 screen). Open when you get there keeps working without it, from the trip's departure or the moment it was planned.

## Stops along the way (removable)

After a trip is planned, the **Add a stop** box under the fuel plan asks what you're in the mood for ("tacos") and roughly when. **Find a place on my route** works out where you'll be then and shows up to three places on the road ahead, ranked by rating, number of reviews and added drive time, with "Best pick" on the first. Each card reads like a Google Maps listing: the name; the rating, five stars rounded to the nearest half, the number of reviews and the price ("4.7 ★★★★½ (329) · $10–20"); the kind of place, with a wheelchair icon when the entrance is accessible ("American restaurant · ♿"); and the address. A price shows as Google's range, or its level ($ to $$$$, or "Free") when there is no range; a range with no top reads "$50+"; prices in other currencies, and missing ones, are left out with their dot. A place with no type but an accessible entrance says "Accessible entrance" beside the icon; one with neither has no such line; accessibility not listed shows nothing. A place with no rating says "No reviews yet". Screen readers hear "Rated 4.7 out of 5, 329 reviews." instead of the stars. Under a line come Fuelway's facts: when you'd get there, in bold, in the place's own local time, labelled with its zone when that differs from the start's, then the added drive time and whether it's open when you arrive. Price, type and accessibility come in the same search and cost nothing extra: it is already billed at its highest tier. **Add to trip** re-plans the trip with that place as a stop (45 minutes): it gets its own row in the plan, a weather balloon and tag, and a place in Send to phone; its **Remove** button re-plans without it. While it re-plans, the trip stays on screen until the new one is ready; if the re-plan fails, the trip stays as it was and the box says why. Removing a stop you added in the last 30 minutes brings back the trip from before it at once, with no new Google calls. Typing never searches: each press of the button is one Places search (billed as Text Search Enterprise + Atmosphere) and at most one route request. The "Around" times are 11:30 am, 12:30 pm, 1:30 pm and 6:30 pm on each day of the trip, only those while you're on the road, on the clock where you'll be then: each is the local time at the place on the route you'd be at, labelled with its zone when that differs from the start's ("6:30 pm PST" on a trip from Utah). At a zone line, a time the clock reads twice means its first moment, and a time the clock skips is left out. A time when you'd be stopped at a fuel stop (or at a stop you added) is searched from that stop: "Around 12:30 pm you'll be at Maverik, Cedar City, UT." The search window and "Places you'd reach between …" use the same clock and label. Without a forecast (weather off, or not available, for example at the daily limit) the times are in this device's time zone and the box says so once, under the fields: "Times are in this phone's time zone; weather isn't available to work out local times." ("this computer's" on the desktop). A place still shows its own local time from Google's UTC offset, labelled by the offset (e.g. "GMT-8") when it differs from the device's. The "Around" times follow the departure chosen above the map, and adding or removing a stop keeps that departure. Each stop you add remembers when it would arrive just after you added it, and the "Around" time you picked it for. Changing the departure doesn't re-plan: the stop stays on the route and its time moves with the departure. A change of the departure (Leave on, At, Now, or the weather's "Leave … instead") that moves a stop more than 30 minutes from when it would arrive when you added it brings up a sheet at the bottom of the screen, e.g. "Your dinner stop no longer fits its time", with a card for each such stop ("In-N-Out Burger · Barstow, CA / Now Tue 5:58 pm, 1h 45m into the trip. / You picked it for around Wed 6:30 pm."; several stops share one sheet, "2 of your stops no longer fit their times"). **Keep it here** (or **Keep them here**) keeps them, with no re-plan and no Google calls; **Remove it** (**Remove them**) re-plans once without them; **Go back to …** (or Escape, or the back gesture) puts the departure back as it was and changes nothing else. Each stop is asked about once: after Keep, later changes move it without asking. Changes of 30 minutes or less never ask. Every added stop's row says "You added this", and a kept one "You added this · kept for the place". Send to phone is unchanged: it has the stop at its place.

Each stop is also a fill-up when the tank would arrive at half full or less: Fuelway makes one more gas-station search there and picks the station with a listed price for your fuel nearest the place, within a mile in a straight line. The tank is filled to full there at that price, the rest of the trip is planned from the full tank (later fuel stops can move or drop), and the gallons and cost count in the totals. The stop lasts the longer of its own time and a fuel stop's, not both. A stop that fills up no more than 15 miles of fuel past the point where the tank would reach your reserve is the fuel stop: Fuelway puts no separate fuel stop just before it, and you arrive a little under the reserve (never past empty; with a reserve under 15 miles, only that far). Farther past, the reserve rule holds as before and a fuel stop comes first. Such a stop always fills, whatever the tank. A stop the tank reaches more than half full gets no fill-up: its row says "Tank still over half full, no fill-up needed" and the trip fuels as if there were no fill-up. With no priced station within a mile, the stop's row says "No gas within a mile of here" and the trip fuels as if there were no fill-up. A stop with `fillUp: false` skips all of this, search included; one with `fillUp: 'always'` fills up however full the tank is.

On screen the stop's row says where and for how much, e.g. "Fill up at Shell (0.3 mi) · $3.29/gal · 12.1 gal · $39.81", and the cost at the pump and the purchase line include it. When it arrives under the reserve the row says so, e.g. "arrive with 7.8 gal (23%, just under your reserve)". The FUEL STOPS card counts every place you buy fuel, with "including 1 at a food stop" under the number, and the status line names them, e.g. "Trip ready: 3 fuel stops (1 at Pizza Place).", or "Trip ready: 1 fuel stop (at Pizza Place)." when every fill is at a food stop. "Up to … mi between stops" is the tank's range above the reserve, or the longest stretch between fills when a food stop just past the reserve point makes one longer. The total time's note counts 15 minutes only for the separate fuel stops. **Skip the fill-up** re-plans the trip without it (the row's button then says **Fill up here**, which turns it back on); a stop above half a tank has **Fill up anyway** instead, which re-plans with the fill-up whatever the tank; like adding and removing, the trip stays on screen while it re-plans, and switching back within 30 minutes is instant. A row with no gas near it has no button, as both ways plan the same trip. The fill-up is part of the stop, not a stop of its own: one marker on the map and one waypoint in Send to phone, at the place.

The switch is `stops` in `src/core/features.js`. Set it to `false` and the box is gone, nothing is searched, and the planner ignores extra stops.

To remove the feature entirely:
1. Delete `src/core/stops.js`, `src/renderer/stops.js` and `test/stops.test.js`.
2. In `src/core/planner.js`, replace the line `const { WEIGHTS } = require('./stops');` with `const WEIGHTS = { reserveGraceMiles: 15 };`. In `src/core/trip.js`, delete the `fillUpStation` require line and the fill-up block, from `// Fill up at a food stop (plan 5.6)` through the `}));` that ends `planned`, and change `extraStops: planned` to `extraStops`.
3. In `src/main.js`, delete the `findStops` require line and the `stops:find` handler with its comment. In `src/preload.js`, delete the `findStops:` line.
4. In `mobile/bridge-core.js`, delete `findStops` from `createBridge`'s parameters and the `async findStops(trip, request)` method with its comment. In `mobile/bridge.js`, delete the `findStops` import and `findStops` from the `createBridge` call.
5. In `src/renderer/index.html`, delete the block marked `Stops along the way` (`#addStop`) and the `stops.js` script tag.
6. In `src/renderer/styles.css`, delete the `Stops along the way` block, from its marker up to the `Weather on the trip map` marker.
7. In `src/renderer/weather.js`, delete the four comment lines starting `// Hook for Stops along the way`, and the second such hook: its two comment lines and the `fuelway:set-departure` listener after them.
8. In `package.json`, delete `test/stops.test.js` from `test:unit` and `test:ci:core`.
9. In `test/trip.test.js`, delete the `findStops` require, the `timeline` require, the `node:crypto` require and `METERS_PER_MILE` from the `geo` require, the test `trip: search for a stop, add the best pick, re-plan…`, and everything from `// Fill up at a food stop (plan 5.6)` to the end of the file.
10. In `test/flags-off.test.js`, delete the `findStops` require and the two lines of the `findStops` call and its assert.
11. In `test/ui.test.js`:
    - delete the requires of `../src/core/stops` and `./helpers`, and `CONSISTENT_MILES` from the `./fake-google` require;
    - delete the stops fixtures, from `// Stops fixtures (row C3)` through the line `})());` that ends them;
    - in `open`: delete `realStops` from its parameters with its comment, the `__findStops` `page.exposeFunction` line, `, ...(cfg.timezoneId && { timezoneId: cfg.timezoneId })`, `stops: []` from `window.__calls`, `stopsCount` and the fake `findStops` (keep the `if (cfg.fixedNow)` line: the weather tests use it);
    - in the test `ui: weather: picking a day and time…`, delete `await stopFixtures();`, the comment line `// The fake planner returns its fixture as it is…`, the second entry of `results` and `stops: [{ result: stopsLunch }]` from the options, and the lines from `// A stop re-plan 20 minutes on keeps that Now` through the `Mon 6:07 am` check after them;
    - in the first test, delete the `// Stops off too` lines;
    - delete everything from `// ---------- stops along the way (row C3)` up to `// ---------- weather on the trip map (row B5)`, the two other tests whose names start with `ui: stops:` before it, the test `ui: weather: with the daily weather limit reached…` (it needs the stops fake and the fixed clock), and everything from `// ---------- times and time zones (plan 5.7` to the end of the file.
12. Docs: take Stops out of "Project layout" and "Tests" above, delete this section, and update the test counts here, in `CLAUDE.md` and in `handoff-testpulse-1.md`. `docs/stops-api-notes.md`, the mockup and the dev plan are planning records and can stay. Removing tests changes what CI reports to testpulse (see `CLAUDE.md`).
13. Leftovers that stay on purpose: the kept re-plan (`fuelway:replan` keeps the trip on screen, `fuelway:replan-failed`) in `app.js`, the recent-trips cache in `app.js` (it serves any re-plan back to a trip made in the last 30 minutes; with Open when you get there on, only one for the same departure), the kept forecast in `weather.js` and the `fuelway:departure` event it sends (with the forecast's `zones`), and `holdReplans` in `test/ui.test.js`'s `open`; extra stops in the planner (`extraStops` in `planner.js` and `trip.js`, still behind the `stops` switch, with the planner's fill-ups at them, the `fillUp` check in `trip.js` and the last leg timed from a fill-up), in `routelink.js` and `timeline.js` (with `stoppedAt`); the extra-stop rows in `app.js` (with their fill-up line and under-the-reserve note, and fill-ups counted in the cost and gallons lines, the FUEL STOPS card, its `#countNote` and the status line); extra stops in `weather.js`; the stops search and the fill-up stations in `test/fake-google.js`. Each does nothing when a trip has no extra stops.

Removal leaves 106 tests (81 logic and conformance, 25 screen).

## What you saved (removable)

In the COST AT THE PUMP card, under the gallons bought, one small line says how the plan compares with filling up at typical prices near your stops, e.g. "$11 less than typical prices near your stops", in whole dollars. For each place you buy fuel (each fuel stop, and each fill-up at a food stop), the typical price is the median listed price of the stations that stop's own search found, counting only prices 10 days old or less (the same rule as the plan's prices). The typical cost is each place's gallons at its median; the saving is that less the cost at the pump. The line shows only when the saving is $1.00 or more and every place you buy fuel has a median from at least 3 priced stations; otherwise there is no line, never a "you'd pay more" and never a guess. It makes no requests: it uses the stations the plan already searched.

The switch is `savings` in `src/core/features.js`. Set it to `false` and the line is gone: the trip has no `savings`, and the plan is otherwise the same.

To remove the feature entirely:
1. Delete `src/core/savings.js`.
2. In `src/core/features.js`, delete `savings: true` from the switches.
3. In `src/core/planner.js`, delete the `nearbyPrices` require line, `, nearbyMedian = null, nearbyCount = 0` from the fill-up's fields and `, nearbyMedian, nearbyCount` after `cost: gallons * price` in its `fillUp`, and `, ...nearbyPrices(searched, fuel, now)` from the fuel stop. In `src/core/stops.js`, delete the `nearbyPrices` require line and make `fillUpStation` end `return best;`. In `src/core/trip.js`, delete the `savings` require line and the `...(features.savings && …)` line in the return.
4. In `src/renderer/app.js`, delete the comment marked `What you saved` and the two `$('saved')` lines after it (under the gallons line), and the `$('saved')` line in `clearResults`. In `src/renderer/index.html`, delete `<small id="saved" hidden></small>` from the COST AT THE PUMP card; in `src/renderer/styles.css`, delete the `.stat #saved` line.
5. In `test/planner.test.js`, delete the `savings` require, `'nearbyMedian', 'nearbyCount'` from the fill-up's keys and the test `planner: savings: …` with its comment. In `test/trip.test.js`, delete `, savings: true` from `OFF_STOPS`, `'savings'` and `'nearbyMedian', 'nearbyCount'` from the key lists, the What you saved comment and the three lines after it in the fill-up test, and `'nearbyMedian', 'nearbyCount', 'savings'` from the snapshot's left-out keys (and its comment). In `test/flags-off.test.js`, delete `, savings: false` from `OFF`, make the first plan `const shipped = await …`, and delete the two asserts about `savings`.
6. In `test/ui.test.js`, delete everything from `// ---------- what you saved (plan 9.3)` up to `// ---------- stops along the way (row C3)`.
7. Docs: delete the "What you saved" line under "How stops are chosen", `savings.js` from "Project layout", "what the plan saves…" and "what you saved" from "Tests", and this section; update the test counts here and in `CLAUDE.md`. Removing tests changes what CI reports to testpulse (see `CLAUDE.md`).

Removal leaves 129 tests (92 logic and conformance, 37 screen).

## Open when you get there (removable)

Each fuel stop row says whether the station is open when you'd get there: "open when you get there", or, in the error colour, "closed when you get there · opens 5:00 am" (when it next opens, in the station's own time, with the weekday when that is a day or more away). A food stop's row says the same of its fill-up station. A station that doesn't list its hours gets no line. The time is the departure chosen above the map (Leave on, At) plus the row's time into the trip, so changing the departure changes the lines at once, with no re-plan; with the weather off it is the trip's departure, or the moment it was planned.

A fuel stop row that is closed when you get there also has a **Find an open station** button. It re-plans the trip once, for the departure chosen, keeping the trip on screen while it plans, and the planner then passes over stations closed when you'd get there (below). If no open station is near enough, the row stays closed and says so, "closed when you get there · opens 5:00 am · no open station nearby", with no button; choosing another departure brings the button back where a row is closed. A food stop's fill-up gets no button: its station is chosen by price and distance, not hours, so a re-plan would pick it again. With this switch on, a re-plan reuses a recent trip (app.js keeps the last few for 30 minutes) only when it was planned for the same departure, since the stations chosen depend on it.

When choosing a fuel stop, the planner passes over a station known to be closed when you'd get there while another in that search is open or doesn't list its hours; if every one is closed it chooses as before, so hours never stop a plan. "When you'd get there" is the departure you asked for (else now) plus the drive at the route's average speed and the minutes at the stops before. Hours come from Google's `currentOpeningHours` and `utcOffsetMinutes` (the same as Add a stop's), compared in the station's own time zone.

Cost: none. The station search adds those two fields, and Google bills a Text Search once, at the highest tier among its fields; the search is already billed at Enterprise + Atmosphere (for fuel prices and routing summaries) and opening hours are Enterprise.

The switch is `openHours` in `src/core/features.js`. Set it to `false` and the station search asks for the same fields as before, nothing is passed over, the rows have no line, and the plan is the same as before the feature.

To remove the feature entirely:
1. Delete `src/renderer/openhours.js`. Keep `src/core/hours.js`: Add a stop uses it.
2. In `src/core/features.js`, delete `openHours: true` from the switches.
3. In `src/core/google.js`, delete the `hours` require line, the two comment lines about `hours` above `searchStations`, its `{ hours = false } = {}` parameter, the `hours ? … :` in front of `STATION_FIELDS` in the request, and the `...(hours && hoursOf(p)),` line.
4. In `src/core/planner.js`, delete the `hours` require line, the `o.openHours` lines of the comment, the block marked `Open when you get there` (from its comment through `openOnes`), the line `const pool = openOnes(candidates);`, `pool` back to `candidates` in the two lines after it, and the `...(oh && hoursOf(picked)),` line. In `src/core/trip.js`, delete `, { hours: features.openHours }`, the `openHours` block with its comment, and `, ...(openHours && { openHours })`. In `src/core/stops.js`, delete `, ...hoursOf(s)` and `hoursOf` from the `hours` require.
5. In `src/renderer/index.html`, delete the `openhours.js` script tag with its comment; in `src/renderer/styles.css`, the `Open when you get there` block.
6. In `test/planner.test.js`, delete the test `planner: open when you get there…`. In `test/trip.test.js`, delete the test `trip: open when you get there…`, the `hours` require, `MIXED_HOURS, MOUNTAIN, ALL_DAY, daily` from the `./fake-google` require, and in the fill-up test the `Open when you get there` comment, `, stationHours: () => ALL_DAY` and the `for its row` assert. In `test/flags-off.test.js`, delete `, openHours: false` from `OFF`, `STATION_MASK` with its comment, `MIXED_HOURS` from the require, and the lines from `// Open when you get there off` through the field mask assert. In `test/ui.test.js`, delete `MIXED_HOURS, daily` from the require and the `// ---------- open when you get there (plan 9.2)` test. In `test/fake-google.js`, delete `stationHours` and `stationMasks` with their comment lines and uses, and `ALL_DAY` and `MIXED_HOURS` (keep `daily` and `MOUNTAIN`: Add a stop's fixtures use them).
7. Docs: delete the hours line under "How stops are chosen", `openhours.js` from "Project layout", the hours items from "Tests", and this section; update the test counts here and in `CLAUDE.md`. Removing tests changes what CI reports to testpulse (see `CLAUDE.md`).
8. Leftovers that stay on purpose: the `now` option of `planFullTrip` in `trip.js` (the planning moment, also used for prices' age), and the departure in the recent trips' key in `app.js` (`byDeparture`, read from the `openHours` switch; with the switch gone it is left out, as before the feature).

Removal leaves 128 tests (91 logic and conformance, 37 screen).

## Saved cars (removable)

Under YOUR VEHICLE, **Car** picks one of your saved cars (in the order you added them, then **Add new…**), with **Edit** beside it and a line saying what the car is, e.g. "26 gal · 17 MPG · Diesel". **Add a car** and **Edit car** ask for a name (up to 30 characters, not one you already use), the tank size (1–500 US gal), the MPG (1–150) and the fuel type, and say under each field what is wrong. **Delete** in Edit car removes the car at once and chooses the first car left. The chosen car is remembered between launches. A plan sends the chosen car's `tank`, `mpg` and `fuel`, exactly as the form's own fields did before, so the planner and every other feature are unchanged.

The list is kept by each device's bridge beside the last trip's inputs (`cars` in the desktop config, `fuelway.cars` in the phone's storage), through `getCars`, `saveCar`, `deleteCar` and `chooseCar` on `window.fuelway`; the rules are in `src/core/cars.js`. On first launch with this feature, someone who has planned before gets their last tank, MPG and fuel as one car, "My car", chosen, with the line "Your last settings are saved as My car. Edit to rename it." until they edit, add or delete a car. A brand-new user sees only "Add new…"; pressing **Plan my trip** opens **Add your car first**, and Save adds the car and plans the trip.

To remove the feature entirely:
1. Delete `src/core/cars.js` and `src/renderer/cars.js`.
2. In `src/main.js`, delete the `createCarsApi` require line and the block from `// Saved cars (plan 9.4)` through the `cars:choose` handler. In `src/preload.js`, delete the `getCars`, `saveCar`, `deleteCar` and `chooseCar` lines.
3. In `mobile/bridge-core.js`, delete the `createCarsApi` require line, the `// Saved cars` comment and the `const cars = …` line after it, and the `getCars`, `saveCar`, `deleteCar` and `chooseCar` methods (the `json` helper can stay).
4. In `src/renderer/index.html`, replace the block marked `Saved cars` (the `Car` label to `#carNote`) with the Tank size, Mileage · MPG and Fuel type fields as they were before this feature (`git log -S carFacts` finds the commit), and delete the `#carSheet` block and the `cars.js` script tag.
5. In `src/renderer/app.js`, put `'tank', 'mpg', 'fuel'` back in `FIELDS` with the fuel radio handling in `getField`/`setField`, delete the three `Saved cars` lines in the `#planner` submit handler and the `Object.assign(input, car)` line, and convert `tank` and `mpg` with `Number` again (the same commit shows the old lines).
6. In `src/renderer/styles.css`, delete the `Saved cars` block, from its marker up to the `Stops along the way` marker.
7. In `test/core.test.js` and `test/mobile.test.js`, delete the tests after the `Saved cars (plan 9.4)` comments.
8. In `test/ui.test.js`: delete the `../src/core/cars` require, `TEST_CARS` and its comment, the `carsStored`/`createCarsApi`/`__cars` lines in `open` and the four car methods of the fake `window.fuelway`; delete everything from `// ---------- saved cars (plan 9.4)` through the second test whose name starts with `ui: saved cars`; give `fill` back its `#tank` 21.4 and `#mpg` 18; and restore the old form checks in the first test, `ui: last trip's settings come back…` and the fill-up test (`#tank` 50), from the same commit.
9. Docs: take Saved cars out of the opening line, "Project layout" and "Tests" above, delete this section, and update the test counts here and in `CLAUDE.md`. Removing tests changes what CI reports to testpulse (see `CLAUDE.md`).

Removal leaves 127 tests (86 logic and 5 conformance, 36 screen).

## Place picker (removable)

Bug #100 showed that typed places were resolved silently: the trip took Google's top Text Search hit, so a typo such as "Las Angeles" planned a trip to Griffith Observatory. Now, under **Starting location** and **Destination**, up to 5 of Google's suggestions appear as you type, as in Google Maps: the place's name in bold, the rest (e.g. "CA, USA") muted. Click or tap one, or pick it with ↑/↓ and Enter; Esc closes the list, and Enter with the list closed plans the trip as before. Picking sets the field to the suggestion's text (e.g. "Los Angeles, CA, USA") and the trip is planned from that place, with no Text Search for that end; the Google Maps link carries its place ID. Editing the text afterwards drops the pick, and the text is then looked up as typed, as before. Text never picked is planned exactly as before. On phones, **Use my current location** stays under the start, the first way to set it.

The **⇅** button between the two fields (labelled "Swap start and destination") swaps the two ends: their text, their picks and the GPS position, so a start at your current location becomes a destination at your current location (the field says "Current location") and back.

Billing is in "What it costs" above. In short: each field's search has its own session token, ended by the pick's one Place Details call, which asks only `location,formattedAddress` (never `displayName` or any other field: that would bill the pick and its session at a higher tier); a new token after a pick or once the field is cleared; suggestions only from 3 characters, 250 ms after typing stops, never twice for the same text in one search; an answer for older text is ignored once newer text is typed.

The switch is `placePicker` in `src/core/features.js`. Off, there are no suggestions, no ⇅ button and no requests, and the trip ignores any picked place or GPS destination: it plans as before. The ⇅ button belongs to this feature: it is turned off and removed with it.

To remove the feature entirely:
1. Delete `src/core/places.js` and `src/renderer/places.js`.
2. In `src/core/features.js`, delete `placePicker: true`. In `src/core/trip.js`, delete the `pickedPlace` require line, and put back the start and destination lookup as it was before this feature (`git log -S pickedPlace` finds the commit): the GPS start or `geocode(client, input.origin)`, and `geocode(client, input.destination)`.
3. In `src/main.js`, delete the `places` require line and the two `places:` handlers with their comment. In `src/preload.js`, delete the `autocomplete` and `placeDetails` lines.
4. In `mobile/bridge-core.js`, delete `suggestPlaces, pickPlace` from `createBridge`'s parameters and the `autocomplete` and `placeDetails` methods with their comment; in `mobile/bridge.js`, the `places` import and `suggestPlaces, pickPlace` in the `createBridge` call.
5. In `src/renderer/index.html`, delete the `Place picker` comment, the two `<ul class="placelist">` lists, the `swapRow` line and the `places.js` script tag. In `src/renderer/styles.css`, delete the `Place picker` block, from its marker up to the `Saved cars` marker.
6. In `src/renderer/app.js`, delete the line marked `Place picker` in the `#planner` submit handler and the `window.fuelwayHere` line. (The check that skips a restored `Current location` destination can stay.)
7. Tests: in `test/google.test.js` and `test/trip.test.js`, delete the tests after the `Place picker (bug #100)` comments and the requires only they use (`places` and `fakeGoogle` in the first, `FEATURES` and `END` in the second); in `test/mobile.test.js`, the `suggestPlaces`/`pickPlace` fakes and the four place picker lines at the end of the first bridge test; in `test/flags-off.test.js`, `placePicker: false` in `OFF`; in `test/fake-google.js`, the place picker branches of `fetchImpl` (details and autocomplete), the reversed route (`back`), `SUGGESTIONS`, `DETAILS`, `suggestionsFor`, the `autocomplete`/`details` lists in `calls` and the `SUGGESTIONS` export; in `test/ui.test.js`, the `places` require, `SUGGESTIONS` in the fake-google require, `realPlaces`, `cfg.touch` and the `__places` line in `open`, `places: []` in `window.__calls` and the fake `autocomplete` and `placeDetails`, and everything from `// ---------- place picker (bug #100)` up to `// ---------- saved cars (plan 9.4)`.
8. Docs: take the place picker out of the opening line, "What it costs", "Project layout" and "Tests" above, delete this section, and update the test counts here and in `CLAUDE.md`. Removing tests changes what CI reports to testpulse (see `CLAUDE.md`).

Removal leaves 127 tests (86 logic and 5 conformance, 36 screen).
