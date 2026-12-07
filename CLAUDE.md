# Fuelway

Road-trip fuel planner: route, fuel stops before you drop to your reserve, each station's live price, drive times, and a Google Maps link for the phone. One UI and one planning core serve a desktop app (Electron, Mac and Windows) and a phone app (Capacitor, Android first).

Current phase: project setup (GitHub, CI, Testament, Pi dashboard). Details: `STATUS.json` and `docs/plan.md`.

## Read first

- `README.md`: how it works, commands, sharing, built-in key, removing Send to phone
- `docs/plan.md`: phases and what is next
- `docs/dev-plan-weather-stops.md`: the plan for the weather and stops features, run by an orchestrator session
- testpulse reporting standard (below)

## Commands

```
npm test                 # all 103 tests (screen tests need Google Chrome)
npm run test:unit        # 74 logic tests, no install needed
npm run lint             # ESLint; CI fails on any error
npm start                # run the desktop app
./check-key.sh           # live Google API check (real, billed calls)
mobile/build-android.sh  # Android APK, on the Mac
```

Desktop builds run in a Linux scratch folder, not in this folder (see Gotchas); `sign-mac.sh` must then run on the Mac.

## Rules

- No feature bloat. A feature must finish the job the app already does (plan a trip, then drive it). New features live in their own files so they can be backed out; Send to phone is the model (README, "removable").
- Test suite is capped at 150 tests (103 exist; raised to 100 and then 150 on 2026-12-05 for the weather and stops features). A new test checks something real; check it bites by planting the bug it guards against.
- Keep `src/core/` free of Electron, DOM and Capacitor so it runs in Node tests and both apps. Platform differences go through `window.fuelway` (`src/preload.js` + `src/main.js` on desktop, `mobile/bridge-core.js` on phones).
- The Google API key is never committed. It lives in git-ignored `fuelway-key.txt` and is copied into builds only.
- Ask Bobby before adding a dependency.

## Gotchas

- A cloud chat session cannot delete files in `~/Projects`, and git deletes its own lock files, so git does not work from there. Run git from Claude Code on the Mac.
- A Mac build is ad-hoc signed by a Linux tool and crashes ("Code Signature Invalid") until `./sign-mac.sh` re-signs it on the Mac. Share it only via `./share-mac.sh`; uploading the `.app` folder to Google Drive breaks it.
- Google: Places API **(New)**, not the legacy Places API; Map Tiles API must be enabled and allowed on the key, or the map stays blank.
- The QR library's `margin` is in pixels, not modules; the white border must be 4 modules.
- Node's JUnit reporter names every suite `test`, so testpulse layers come from the module (`core`, `trip`, `ui`), not the suite name.

## Engineering standard

This project conforms to the
[engineering standard, v2](https://github.com/bhelco1/engineering-standard/blob/main/STANDARD.md)
(in a local checkout: `../engineering-standard/STANDARD.md`).
Its profile, floors and exceptions are in that repo's `projects.md`.
A change to CI, test configuration or merge settings is checked against the standard.

## testpulse reporting

This project reports test results to testpulse and conforms to the
[testpulse reporting standard, v1](https://github.com/bhelco1/testpulse/blob/main/docs/reporting-standard.md)
(in a local checkout: `../testpulse/docs/reporting-standard.md`).
Any change to CI test jobs, test frameworks or result output is a reporting change:
follow the standard's Change checklist and update `projects/fuelway.yaml` in testpulse.
