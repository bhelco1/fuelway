# Fuelway

Road trip fuel planner. Enter where you're starting, where you're going, your tank size and MPG. Fuelway finds the driving route, picks real gas stations along it before you drop to your reserve, and totals the trip using each station's **current listed price** from Google Maps.

Runs as a standalone desktop app on macOS and Windows. Needs an internet connection and a Google Maps Platform API key.

## Get a Google API key (one time)

1. In the Google Cloud console, create a project and turn on billing.
2. Enable **Places API (New)** and **Routes API** and **Map Tiles API** for the project.
3. Create an API key. It's a good idea to restrict it to those three APIs.
4. Open Fuelway → **Settings** → paste the key → **Save & test key**.

The key is stored only on that computer (encrypted with the OS keychain where available).

### What it costs

Google gives each API a monthly free allowance. A typical trip makes about 2 place lookups, 1 route request, and 1–2 station searches per fuel stop. The station search, with fuel prices, is billed as "Places API Text Search Enterprise + Atmosphere", which has the smallest free allowance (1,000/month at the time of writing). Personal use for a few people should stay inside it. Check current pricing on Google's site, and consider setting quotas or budget alerts in the Cloud console.

## How stops are chosen

- Usable range = tank × MPG minus the reserve you pick (15–35%).
- For each stop, Fuelway searches the last stretch of road you can safely reach. It uses Google's real driving distance to each station, detour included.
- Among stations in the last ~30 miles of that reach, it picks the **cheapest** listed price for your fuel type.
- If a station has no listed price (or it's older than 10 days), Fuelway uses the median of nearby stations' prices, then your backup price, and labels it as an estimate.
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
src/renderer/        The Fuelway UI (Leaflet map, bundled)
test/                87 tests (node:test, no network): 60 logic + 5 conformance + 22 screen tests
```

## Commands

```
npm install          # once: needed for the screen tests and to run/build the app
npm test             # all 87 tests (screen tests use your installed Google Chrome)
npm run test:unit    # the 60 logic and 5 conformance tests (no install needed)
npm run test:ui      # just the 22 screen tests
npm run lint         # ESLint
npm start            # run in development
npm run dist:mac     # build dist/mac-arm64/Fuelway.app
npm run dist:win     # build dist/Fuelway-1.0.0-win.zip
```

## Tests

- **Logic (60):** route math, price handling, Google request/response formats, retries, the fuel planner, whole trips against a fake Google (fuel, money and time all add up; API-call budget; with the feature switches off, the same plan and no other service asked), map tile sessions, weather forecasts against a fake Weather API (paging, units, call budget, cache, failures), US Weather Service warnings against a fake NWS (which alerts count, when, degrading when they can't be checked), and the phone bridge (keys, GPS permissions, weather).
- **Screens (22):** the real UI in Chrome with fake data, at desktop and phone sizes: results, errors, first-run Settings, phone-only controls, map retry, re-planning on a feature's request, and weather on the trip map (departure picker, sentence and switch button, balloons, bad stretch, stop tags, failures) and Play the drive (play, pause, speeds, slider, the car's bubble, stops, fading, switch off).
- **CI:** GitHub Actions (`.github/workflows/ci.yml`) runs all three groups on every push, pull request and weekly, and reports them to [Testament](https://testament.helcolabs.com) as `core` (unit), `trip` (integration) and `ui` (component).
- **Live check:** `./check-key.sh` makes real Google calls (costs a few requests). Run it before handing out a new build.

## Built-in key (so friends don't need one)

Put your key, alone on one line, in `fuelway-key.txt` in this folder before building. The build copies it into the app as `src/bundled-key.txt`. Both files are git-ignored. A key saved in Settings always takes priority over the built-in one; clearing it in Settings falls back to the built-in key.

Anyone with a copy of the app can extract a built-in key, and everything it's used for is billed to your account. Restrict the key to Places API (New) + Routes API, and cap usage in the Cloud console.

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

After a trip is planned, **📱 Send to phone** (desktop) shows a QR code of a Google Maps link with the fuel stops as stops on the route: scan it with the phone's camera. **Copy link** puts the same link on the clipboard. **Print codes** (desktop) prints just the codes, the trip, and the stations each code covers, numbered as in the fuel plan, to carry in the car and scan the next part when you get there. In the phone app the button is **Open in Google Maps**. Each link holds up to 9 stops (Google's documented maximum; the Google Maps app on Android showed all 9 when tested). Longer trips are split into chained parts.

To remove the feature entirely:
1. Delete `src/core/routelink.js`, `src/renderer/sendtophone.js`, `src/renderer/vendor/qrcode.js`, and `test/routelink.test.js`.
2. In `src/core/trip.js`, delete the `buildRouteLinks` require line and the `, routeLinks: …` at the end of the return.
3. In `src/renderer/index.html`, delete the `#sendPhone` button and the block marked `Send to phone`.
4. In `test/ui.test.js`, delete the tests whose names start with `ui: send to phone`.
5. Optional leftovers (harmless): `copyText`/`clipboard:write` in `preload.js`/`main.js`, the `.titleactions`/`#sendLegs`/`.print-only`/`body.print-qr` styles.
