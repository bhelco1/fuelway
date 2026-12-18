'use strict';
// Screen tests: the real Fuelway UI (src/renderer) in Chrome, with a fake window.fuelway.
// Needs `npm install` (for playwright-core) and Google Chrome. CHROME_PATH overrides where Chrome is.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { planFullTrip } = require('../src/core/trip');
const { weatherFor, createForecastCache } = require('../src/core/weather');
const { findStops } = require('../src/core/stops');
const { formatTime } = require('../src/core/timeline');
const { INPUT, SUGGESTIONS, CONSISTENT_MILES, MIXED_HOURS, daily, fakeGoogle } = require('./fake-google');
const { fakeWeather } = require('./fake-weather');
const { jsonResponse } = require('./helpers');
const { createCarsApi } = require('../src/core/cars');
const { suggestPlaces, pickPlace } = require('../src/core/places');

let chromium;
try { ({ chromium } = require('playwright-core')); } catch { /* reported below */ }
const PAGE = 'file://' + path.join(__dirname, '..', 'src', 'renderer', 'index.html');
const DESKTOP = { width: 1320, height: 900 }, PHONE = { width: 390, height: 844 };

// Weather fixtures: the real core weatherFor over the fake Weather API, so the screen sees the real result shape.
// Mon 7 Dec 2026, 5:20 am in Provo (the fake's zone is America/Denver): 25 candidates, the first Mon 6:00 am.
const WX_NOW = Date.parse('2026-12-07T12:20:00Z'), ZONE = 'America/Denver';
const between = (v, a, b) => v >= a && v <= b;
// Leaving Mon 6 am: heavy snow 160-210 mi past the first fuel stop (postpone), rain at the second (some weather).
// Leaving Mon 9 am misses both. West of 119° W the forecasts are in Pacific time, like Oregon's; from 117° W to 119° W
// they are in America/Boise, another name for Mountain time's offset, so a time there carries no label (plan 5.7).
// (The snow, 174 mi past Gas 8, is in it.)
const STORMY = ({ lng }, i) => (between(lng, -118.2, -117.3) && (i === 7 || i === 8) ? { precipType: 'SNOW', precipPercent: 70, tempF: 29, condition: 'Heavy snow' }
  : between(lng, -119.7, -118.8) && i >= 8 && i <= 10 ? { precipType: 'RAIN', precipPercent: 80, tempF: 38, condition: 'Rain' } : {});
const PACIFIC = 'America/Los_Angeles', BOISE = 'America/Boise', zoneAt = lng => (lng < -119 ? PACIFIC : lng < -117 ? BOISE : ZONE);
// zoneOf: the forecast's zone by a point's longitude (one fake Weather API per zone); NWS requests go to the start's fake.
// cache: a forecast cache to share between calls; requests: a list that gets every request's URL, forecast and alerts.
const weatherOver = (trip, opts, { twoZones = false, zoneOf = twoZones ? zoneAt : () => ZONE, cache = createForecastCache(), requests = [] } = {}) => {
  const fakes = new Map(), fake = z => fakes.get(z) || fakes.set(z, fakeWeather({ now: WX_NOW, ...opts, timeZone: z })).get(z);
  const fetchImpl = (url, o) => { requests.push(url); return fake(zoneOf(Number(new URL(url).searchParams.get('location.longitude')))).fetchImpl(url, o); };
  return weatherFor(trip, { apiKey: 'k', fetchImpl, now: WX_NOW, sleep: async () => {}, cache });
};
// Plan 5.7: a time is labelled with its zone's short name where that differs from the start's (December: standard time).
const LABEL = { [PACIFIC]: 'PST', 'America/Chicago': 'CST', 'America/New_York': 'EST' };
const WEATHER_ON = { weather: true, stops: true };

let browser, sample, longTrip, noStops, slow, wxStormy, wxPartial, wxTotal;
test.before(async () => {
  if (!chromium) throw new Error('playwright-core is not installed. Run `npm install` in ~/Projects/Fuelway first.');
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  sample = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // a realistic trip result
  longTrip = await planFullTrip({ ...INPUT, tank: 3 }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // many stops
  noStops = await planFullTrip({ ...INPUT, tank: 100 }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // makes it on one tank
  slow = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ mph: 15 }).fetchImpl }); // about two days on the road
  wxStormy = await weatherOver(sample, { weather: STORMY }, { twoZones: true });
  // The second fuel stop's forecast fails (and the sample point at the same spot), and the one at mile 650's; warnings can't
  // be checked at mile 600 or past mile 800.
  wxPartial = await weatherOver(sample, { fail: ({ lng }) => (between(lng, -119.6, -119.5) || between(lng, -121.1, -121.0) ? 500 : null), alertsFail: ({ lng }) => (lng < -123 || between(lng, -120.4, -120.2) ? 'network' : null) });
  wxTotal = await weatherOver(sample, { fail: () => 500 });
});
test.after(async () => { if (browser) await browser.close(); });

// Stops fixtures (row C3): the real core findStops and planFullTrip over the fake Google, so the screen sees real shapes.
// Leaving Mon 7 Dec 2026 at 6:00 or 9:00 am in Provo (Mountain time, UTC-7).
const mountain = (h, m) => Date.parse(`2026-12-07T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00-07:00`);
const SIX = mountain(6, 0), NINE = mountain(9, 0), NINE_ISO = new Date(NINE).toISOString();
const STOP_RECORD = ['id', 'name', 'address', 'lat', 'lng', 'minutes', 'driveMeters', 'driveSeconds', 'backMeters', 'backSeconds', 'detourMeters', 'detourSeconds'];
const record = r => Object.fromEntries(STOP_RECORD.map(k => [k, r[k]])); // the extra-stop record of plan 5.3
// Built once, on first use (after test.before has planned `sample`).
let stopsAhead, stopsLunch, stopsLater, withStop, withTwo, withLater, restored, withFill, withSkip, underFill, overHalf, onlyFill, onlyFills, stopStatuses, twoDays, twoDaysNone, stopsBuilt;
const stopFixtures = () => (stopsBuilt = stopsBuilt || (async () => {
  const look = (request, fetchImpl = fakeGoogle().fetchImpl) => findStops(sample, request, { apiKey: 'k', fetchImpl, sleep: async () => {} });
  const plan = (extraStops, fake) => planFullTrip({ ...INPUT, extraStops, departure: NINE_ISO }, { apiKey: 'k', fetchImpl: fakeGoogle(fake).fetchImpl });
  // 1:30 pm leaving at 6:00, 20 minutes before the second fuel stop: a place beside that stop is in the results.
  const fuel2 = sample.stops[1];
  stopsAhead = await look({ query: 'tacos', at: mountain(13, 30), departure: SIX }, fakeGoogle({ nearFuel: [fuel2.lat, fuel2.lng] }).fetchImpl);
  stopsLunch = await look({ query: 'tacos', at: mountain(12, 30), departure: NINE }); // Popular Tacos, Mystery Tacos, Edge BBQ
  withStop = await plan([record(stopsLunch.results[0])]);
  withTwo = await plan([record(stopsLunch.results[0]), record(stopsLunch.results[2])]);
  // 2:30 pm: its Edge BBQ lies past the first fuel stop, so with Popular Tacos from 12:30 one added stop sits between fuel stops.
  stopsLater = await look({ query: 'tacos', at: mountain(14, 30), departure: NINE });
  withLater = await plan([record(stopsLunch.results[0]), record(stopsLater.results[2])]);
  restored = await plan([]);
  // Fill up at a food stop (row C6): priced stations beside Popular Tacos, so it fills up there; and the same trip skipping it.
  const beside = { fillUpNear: [stopsLunch.results[0].lat, stopsLunch.results[0].lng] };
  withFill = await plan([record(stopsLunch.results[0])], beside);
  withSkip = await plan([{ ...record(stopsLunch.results[0]), fillUp: false }], beside);
  // A 38% reserve puts Popular Tacos about 9 miles past the reserve point: it is the fuel stop, arriving just under (#61).
  underFill = await planFullTrip({ ...INPUT, reserve: 0.38, extraStops: [record(stopsLunch.results[0])], departure: NINE_ISO }, { apiKey: 'k', fetchImpl: fakeGoogle(beside).fetchImpl });
  // A 50-gallon tank reaches it above half full: no fill-up there (#77). Filled up anyway, the fill-up there is the trip's
  // only fuel: no fuel stops.
  overHalf = await planFullTrip({ ...INPUT, tank: 50, extraStops: [record(stopsLunch.results[0])], departure: NINE_ISO }, { apiKey: 'k', fetchImpl: fakeGoogle(beside).fetchImpl });
  onlyFill = await planFullTrip({ ...INPUT, tank: 50, extraStops: [{ ...record(stopsLunch.results[0]), fillUp: 'always' }], departure: NINE_ISO }, { apiKey: 'k', fetchImpl: fakeGoogle(beside).fetchImpl });
  // The same with two and with all three places, each filled up anyway, with stations beside it: a gas-station search is
  // answered by the fake whose place it passes, if any.
  onlyFills = [];
  for (const n of [2, 3]) {
    const places = stopsLunch.results.slice(0, n), fakes = places.map(r => fakeGoogle({ fillUpNear: [r.lat, r.lng] }));
    const fetchImpl = async (url, o) => {
      if (JSON.parse(o.body).includedType !== 'gas_station') return fakes[0].fetchImpl(url, o);
      for (const g of fakes) { const r = await g.fetchImpl(url, o); if ((await r.json()).places.some(p => p.id.startsWith('fill-'))) return r; }
      return fakeGoogle().fetchImpl(url, o);
    };
    onlyFills.push(await planFullTrip({ ...INPUT, tank: 50, extraStops: places.map(r => ({ ...record(r), fillUp: 'always' })), departure: NINE_ISO }, { apiKey: 'k', fetchImpl }));
  }
  const noPlaces = fakeGoogle();
  const empty = (url, o) => { const b = JSON.parse(o.body); return b.searchAlongRouteParameters && !b.includedType ? jsonResponse(200, {}) : noPlaces.fetchImpl(url, o); };
  stopStatuses = [
    await look({ query: '  ', at: mountain(12, 30), departure: SIX }),
    await look({ query: 'tacos', at: mountain(5, 30), departure: SIX }),
    await look({ query: 'tacos', at: mountain(12, 30), departure: SIX }, empty),
    await look({ query: 'tacos', at: mountain(12, 30), departure: SIX }, fakeGoogle({ failStops: 500 }).fetchImpl),
  ];
  // About two days on the road; nothing on Tue at 12:30 pm.
  twoDays = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ mph: 15 }).fetchImpl });
  twoDaysNone = await findStops(twoDays, { query: 'tacos', at: Date.parse('2026-12-08T12:30:00-07:00'), departure: SIX }, { apiKey: 'k', fetchImpl: empty, sleep: async () => {} });
})());

// Opens the UI with a fake window.fuelway. `cfg` controls what the fake returns; calls are recorded in window.__calls.
// `realStops` (trip, request) => findStops's result answers every stops search from Node, through the real core; `realWeather`
// trip => weatherFor's result does the same for the weather.
// Saved cars go through the real core (src/core/cars.js) in Node: `cfg.cars` is what the bridge has stored (by default one
// car with INPUT's tank, MPG and fuel; null: nothing stored yet, so cfg.lastInputs may become "My car"). It survives a reload.
const TEST_CARS = { cars: [{ id: 'c1', name: 'Test car', tank: INPUT.tank, mpg: INPUT.mpg, fuel: INPUT.fuel }], chosen: 'c1', note: false };
async function open(cfg, viewport = DESKTOP, { realStops, realWeather, realPlaces } = {}) {
  const context = await browser.newContext({ viewport, bypassCSP: true, ...(cfg.touch && { hasTouch: true }), ...(cfg.timezoneId && { timezoneId: cfg.timezoneId }) });
  await context.route('https://tile.googleapis.com/**', r => r.fulfill({ status: 204 })); // no real map traffic
  const page = await context.newPage();
  let carsStored = cfg.cars === undefined ? TEST_CARS : cfg.cars;
  const cars = createCarsApi({ read: () => carsStored, write: st => { carsStored = st; }, lastInputs: () => cfg.lastInputs || null });
  await page.exposeFunction('__cars', (method, args) => cars[method](...args));
  if (realStops) await page.exposeFunction('__findStops', realStops);
  if (realWeather) await page.exposeFunction('__weatherFor', realWeather);
  if (realPlaces) await page.exposeFunction('__places', realPlaces);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(c => {
    window.__calls = { plan: [], mapSession: 0, setKey: [], copy: [], weather: [], stops: [], places: [] };
    let planCount = 0, weatherCount = 0, stopsCount = 0;
    window.fuelway = {
      getSettings: async () => ({ hasKey: c.hasKey !== false || window.__keySaved === true, builtIn: true, keyHint: '', lastInputs: c.lastInputs || null }),
      setKey: async k => { window.__calls.setKey.push(k); if (k === 'BAD') return { ok: false, error: 'Your Google API key was not accepted.' }; window.__keySaved = true; return { ok: true }; },
      planTrip: async input => {
        window.__calls.plan.push(input);
        const n = planCount++;
        if (c.delayMs) await new Promise(res => setTimeout(res, c.delayMs));
        // holdReplans: each plan and forecast after the first waits until the test calls window.__release() (window.__releaseWeather
        // for a forecast), as a slow Google would.
        if (c.holdReplans && n > 0) await new Promise(res => { window.__release = res; });
        const r = (c.results || [])[n] || c.results[c.results.length - 1];
        return r.error ? { ok: false, error: r.error } : { ok: true, result: r.result };
      },
      getFeatures: async () => c.features || { weather: false, stops: false },
      getCars: () => window.__cars('getCars', []),
      saveCar: (draft, id) => window.__cars('saveCar', [draft, id]),
      deleteCar: id => window.__cars('deleteCar', [id]),
      chooseCar: id => window.__cars('chooseCar', [id]),
      weatherFor: async trip => {
        window.__calls.weather.push(trip.departure || null);
        const n = weatherCount++;
        if (c.weatherDelayMs) await new Promise(res => setTimeout(res, c.weatherDelayMs));
        if (c.holdReplans && n > 0) await new Promise(res => { window.__releaseWeather = res; });
        if (window.__weatherFor) return { ok: true, result: await window.__weatherFor(trip) };
        const w = (c.weather || [])[n] || (c.weather || []).at(-1);
        return !w || w.error ? { ok: false, error: w ? w.error : 'No weather in this test.' } : { ok: true, result: w.result };
      },
      findStops: async (trip, request) => {
        window.__calls.stops.push(request);
        if (window.__findStops) return { ok: true, result: await window.__findStops(trip, request) };
        const s = (c.stops || [])[stopsCount++] || (c.stops || []).at(-1);
        return !s || s.error ? { ok: false, error: s ? s.error : 'No stops in this test.' } : { ok: true, result: s.result };
      },
      // Place picker: answered in Node by the real core over the fake Google when the test passes realPlaces.
      autocomplete: async (text, token) => { window.__calls.places.push(['autocomplete', text, token]); return { ok: true, result: window.__places ? await window.__places('autocomplete', [text, token]) : [] }; },
      placeDetails: async (placeId, token) => { window.__calls.places.push(['details', placeId, token]); return window.__places ? { ok: true, result: await window.__places('details', [placeId, token]) } : { ok: false, error: 'No places in this test.' }; },
      mapSession: async () => { const n = ++window.__calls.mapSession; return n <= (c.mapFailures || 0) ? { ok: false, error: 'Map tiles unavailable. Enable "Map Tiles API".' } : { ok: true, session: 'S', key: 'K' }; },
      onProgress: () => {},
      platform: c.phone ? 'phone' : 'desktop',
      copyText: async t => { window.__calls.copy.push(t); return true; },
    };
    if (c.phone) { delete window.fuelway.copyText; window.fuelway.getLocation = async () => ({ ok: true, lat: 40.25, lng: -111.65 }); }
  }, cfg);
  if (cfg.clock) await page.clock.install(cfg.clock === true ? undefined : { time: cfg.clock }); // time flows on its own; a test can jump it with fastForward
  if (cfg.fixedNow) await page.clock.setFixedTime(cfg.fixedNow); // Stops: the moment a trip is planned, its departure when weather is off
  await page.goto(PAGE);
  return { page, context, errors };
}
const fill = async page => { await page.fill('#origin', INPUT.origin); await page.fill('#destination', INPUT.destination); };
const text = (page, sel) => page.textContent(sel).then(t => t.trim());

test('ui: a planned trip shows distance, total time, stops, prices, leg times and fuel type', async () => {
  // Saved cars: the car chosen last time (premium) is back; switching to the Truck plans with its tank, MPG and fuel.
  const garage = { cars: [{ id: 'c1', name: 'Civic', tank: 12.4, mpg: 34, fuel: 'premium' }, { id: 'c2', name: 'Truck', tank: INPUT.tank, mpg: INPUT.mpg, fuel: 'diesel' }], chosen: 'c1', note: false };
  const { page, context, errors } = await open({ results: [{ result: sample }], cars: garage, features: { weather: false, stops: false }, weather: [{ result: wxStormy }] });
  await page.waitForFunction(() => document.getElementById('carFacts').textContent);
  assert.equal(await text(page, '#carFacts'), '12.4 gal · 34 MPG · Premium', 'last car (and its fuel) restored');
  assert.equal(await page.locator('input[name="carFuel"]').count(), 4, 'Regular, Mid-grade, Premium, Diesel');
  await fill(page); await page.selectOption('#car', { label: 'Truck' });
  await page.waitForFunction(() => /Diesel/.test(document.getElementById('carFacts').textContent));
  await page.click('#submit');
  await page.waitForSelector('.stop .legtime');
  assert.equal(await text(page, '#distance'), Math.round(sample.miles).toLocaleString('en-US') + ' mi');
  assert.match(await text(page, '#totalTime'), /^\d+h( \d+m)?$/);
  assert.equal(await text(page, '#count'), String(sample.stops.length));
  assert.equal(await text(page, '#total'), '$' + sample.pumpCost.toFixed(2));
  assert.equal(await page.locator('.stop').count(), sample.stops.length + 2, 'start + stops + arrival');
  const times = await page.locator('.legtime').allTextContents();
  assert.equal(times.length, sample.stops.length + 1);
  assert.match(times[0], /from start/); assert.match(times.at(-1), /total trip time/);
  assert.equal(await page.locator('.pill.live').count(), sample.stops.length, 'every stop shows a live price');
  assert.match(await text(page, '#status'), /Trip ready: \d+ fuel stops/);
  const sent = (await page.evaluate(() => window.__calls.plan))[0];
  assert.deepEqual([sent.tank, sent.mpg, sent.fuel], [INPUT.tank, INPUT.mpg, 'diesel'], 'chosen car sent to the planner');
  assert.match(await text(page, '#purchase'), /gallons of diesel/);
  // Switches off (gate 8): the weather is never asked for and nothing of it shows.
  await page.evaluate(() => new Promise(r => setTimeout(r, 100)));
  assert.deepEqual(await page.evaluate(() => window.__calls.weather), [], 'weather off: weatherFor never called');
  assert.equal(await page.isVisible('#weather'), false, 'weather off: its markup stays hidden');
  assert.equal(await page.locator('.wxb, .wxtag, .wx-route').count(), 0, 'weather off: nothing drawn');
  assert.equal(await page.locator('.stop .wxclock').count(), 0, 'weather off: rows have no arrival times');
  // Stops off too: no box, nothing drawn, and even a press on its hidden button asks for nothing.
  assert.equal(await page.isVisible('#addStop'), false, 'stops off: no Add a stop box');
  await page.evaluate(() => document.getElementById('stopFind').click());
  await page.evaluate(() => new Promise(r => setTimeout(r, 100)));
  assert.deepEqual(await page.evaluate(() => window.__calls.stops), [], 'stops off: findStops never called');
  assert.equal(await page.locator('.stopcard, .stopremove').count(), 0, 'stops off: nothing drawn');
  assert.deepEqual(errors, [], 'no script errors');
  await context.close();
});

test('ui: location button hidden on desktop; phone shows it, plans from GPS', async () => {
  const desk = await open({ results: [{ result: sample }] });
  assert.equal(await desk.page.isVisible('#locate'), false, 'no location button on desktop');
  await desk.context.close();

  const phone = await open({ phone: true, results: [{ result: sample }] }, PHONE);
  const { page } = phone;
  assert.equal(await page.isVisible('#locate'), true);
  await fill(page); await page.click('#locate');
  assert.equal(await page.inputValue('#origin'), 'Current location');
  await page.click('#submit'); await page.waitForSelector('.stop .legtime');
  const sent = (await page.evaluate(() => window.__calls.plan))[0];
  assert.deepEqual(sent.originLatLng, { lat: 40.25, lng: -111.65 }, 'GPS position sent with the trip');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `page fits the phone width (overflow ${overflow}px)`);
  await phone.context.close();
});

test('ui: a failed plan shows the error and clears the previous results', async () => {
  const { page, context } = await open({ results: [{ result: sample }, { error: 'No gas station could be found between mile 0 and mile 289.' }] });
  await fill(page); await page.click('#submit'); await page.waitForSelector('.stop');
  await page.click('#submit');
  await page.waitForSelector('#status.error');
  assert.match(await text(page, '#status'), /No gas station could be found/);
  assert.equal(await page.locator('.stop').count(), 0, 'old stops removed');
  for (const id of ['#distance', '#totalTime', '#count', '#total']) assert.equal(await text(page, id), '—');
  assert.equal(await page.isEnabled('#submit'), true, 'can try again');
  await context.close();
});

test('ui: first run opens Settings; a bad key explains why, a good key closes it', async () => {
  const { page, context } = await open({ hasKey: false, results: [{ result: sample }] });
  await page.waitForSelector('#settings:not([hidden])');
  assert.match(await text(page, '#keyBadge'), /Add your Google API key/);
  await page.fill('#apiKey', 'BAD'); await page.click('#saveKey');
  await page.waitForFunction(() => /not accepted/.test(document.getElementById('keyState').textContent));
  assert.equal(await page.isVisible('#settings'), true, 'stays open on a bad key');
  assert.equal(await page.isEnabled('#saveKey'), true, 'Save button not stuck');
  await page.fill('#apiKey', 'GOODKEY'); await page.click('#saveKey');
  await page.waitForSelector('#settings', { state: 'hidden' });
  assert.match(await text(page, '#keyBadge'), /Live prices on/);
  await context.close();
});

test('ui: the map retries loading tiles after an earlier failure', async () => {
  const { page, context } = await open({ mapFailures: 1, results: [{ result: sample }] });
  await page.waitForFunction(() => window.__calls.mapSession === 1);
  assert.match(await text(page, '#maplabel'), /Map Tiles API/, 'explains the map problem');
  await fill(page); await page.click('#submit'); await page.waitForSelector('.stop .legtime');
  await page.waitForFunction(() => window.__calls.mapSession === 2);
  await page.waitForSelector('img.leaflet-tile', { state: 'attached' }); // tiles are blank in tests, so never 'visible'
  const src = await page.getAttribute('img.leaflet-tile', 'src');
  assert.match(src, /^https:\/\/tile\.googleapis\.com\/v1\/2dtiles\/\d+\/\d+\/\d+\?session=S&key=K$/);
  await context.close();
});

test('ui: send to phone (desktop) shows a QR code and copies the trip link', async () => {
  const { page, context } = await open({ results: [{ result: sample }, { error: 'Route failed' }] });
  assert.equal(await page.isVisible('#sendPhone'), false, 'hidden until a trip is planned');
  await fill(page); await page.click('#submit'); await page.waitForSelector('#sendPhone:not([hidden])');
  assert.match(await text(page, '#sendPhone'), /Send to phone/);
  await page.click('#sendPhone');
  await page.waitForSelector('#sendPanel:not([hidden])');
  assert.equal(await page.locator('#sendLegs .qr svg').count(), 1, 'one QR code for a short trip');
  // QR standard: a white border 4 squares wide. The first square is drawn at (border, border).
  const [, border, square] = (await page.getAttribute('#sendLegs .qr svg path', 'd')).match(/^M(\d+),\d+l(\d+),0/).map(Number);
  assert.equal(border, 4 * square, `border is ${border}px, should be 4 squares (${4 * square}px)`);
  assert.ok(square >= 3, `squares are ${square}px; smaller is hard to scan`);
  await page.click('#sendLegs .copy');
  await page.waitForFunction(() => window.__calls.copy.length === 1);
  assert.equal((await page.evaluate(() => window.__calls.copy))[0], sample.routeLinks[0].url, 'copies exactly the trip link');
  assert.match(await text(page, '#sendLegs .copied'), /Copied/);
  await page.click('#closeSend'); assert.equal(await page.isVisible('#sendPanel'), false);
  await page.click('#submit'); await page.waitForSelector('#status.error');
  assert.equal(await page.isVisible('#sendPhone'), false, 'no stale route to send after a failed plan');
  await context.close();
});

test('ui: send to phone (phone app) opens Google Maps directly, no QR code', async () => {
  const { page, context } = await open({ phone: true, results: [{ result: sample }] }, PHONE);
  await fill(page); await page.click('#submit'); await page.waitForSelector('#sendPhone:not([hidden])');
  assert.match(await text(page, '#sendPhone'), /Open in Google Maps/);
  await page.click('#sendPhone');
  assert.equal(await page.locator('#sendLegs .qr').count(), 0);
  const a = page.locator('#sendLegs a.open');
  assert.equal(await a.count(), 1);
  assert.equal(await a.getAttribute('href'), sample.routeLinks[0].url);
  assert.equal(await a.getAttribute('target'), '_blank');
  await context.close();
});

test('ui: send to phone splits a long trip into labelled parts', async () => {
  assert.ok(longTrip.routeLinks.length > 1, 'fixture really is long');
  const { page, context } = await open({ results: [{ result: longTrip }] });
  await fill(page); await page.click('#submit'); await page.waitForSelector('#sendPhone:not([hidden])');
  await page.click('#sendPhone');
  assert.equal(await page.locator('#sendLegs .qr svg').count(), longTrip.routeLinks.length);
  assert.deepEqual(await page.locator('#sendLegs h3').allTextContents(), longTrip.routeLinks.map(l => l.label));
  assert.match(await text(page, '#sendHow'), new RegExp(`in ${longTrip.routeLinks.length} parts`));
  // Codes never overflow their card or overlap each other (a scanner needs clear white around each).
  const boxes = await page.locator('#sendLegs .leg').evaluateAll(legs => legs.map(l => {
    const q = l.querySelector('.qr svg').getBoundingClientRect(), c = l.getBoundingClientRect();
    return { q: { l: q.left, r: q.right, t: q.top, b: q.bottom }, inside: q.left >= c.left && q.right <= c.right && q.top >= c.top && q.bottom <= c.bottom };
  }));
  boxes.forEach((b, i) => assert.ok(b.inside, `QR ${i + 1} spills out of its card`));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i].q, b = boxes[j].q;
    assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t, `QR ${i + 1} overlaps QR ${j + 1}`);
  }
  // Each code is fully visible once scrolled to.
  for (const q of await page.locator('#sendLegs .qr svg').all()) {
    await q.scrollIntoViewIfNeeded(); const b = await q.boundingBox();
    assert.ok(b.y >= 0 && b.y + b.height <= DESKTOP.height, 'code fully visible when scrolled to');
  }
  // On a short laptop-height window the panel scrolls, so the last code can still be reached.
  await page.setViewportSize({ width: 1280, height: 420 });
  const sheet = page.locator('#sendPanel .sheet');
  assert.ok(await sheet.evaluate(e => e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY === 'auto'), 'panel scrolls');
  const last = page.locator('#sendLegs .qr svg').last();
  await last.scrollIntoViewIfNeeded();
  const b = await last.boundingBox();
  assert.ok(b.y >= 0 && b.y + b.height <= 420, 'last QR reachable by scrolling');
  await context.close();
});

test('ui: Escape closes Settings and the Send to phone panel', async () => {
  const { page, context } = await open({ results: [{ result: sample }] });
  await page.click('#openSettings'); await page.waitForSelector('#settings:not([hidden])');
  await page.keyboard.press('Escape'); assert.equal(await page.isVisible('#settings'), false);
  await fill(page); await page.click('#submit'); await page.waitForSelector('#sendPhone:not([hidden])');
  await page.click('#sendPhone'); await page.waitForSelector('#sendPanel:not([hidden])');
  await page.keyboard.press('Escape'); assert.equal(await page.isVisible('#sendPanel'), false);
  await context.close();
});

test('ui: last trip\'s settings come back on reopen, except a GPS start', async () => {
  const last = { origin: 'Current location', destination: 'Boise, ID', tank: 21.4, mpg: 18, fuel: 'diesel', reserve: 0.35, startFraction: 0.5, backupPrice: 4.25, stopMinutes: 30 };
  // Saved cars: nothing stored yet, so the last trip's tank, MPG and fuel come back as one car, "My car", chosen (1.5e).
  const { page, context } = await open({ results: [{ result: sample }], lastInputs: last, cars: null });
  await page.waitForFunction(() => document.getElementById('destination').value === 'Boise, ID');
  assert.equal(await page.inputValue('#origin'), '', 'a stale GPS position is not reused');
  await page.waitForFunction(() => document.getElementById('carFacts').textContent);
  assert.deepEqual(await page.$$eval('#car option', os => os.map(o => o.textContent)), ['My car', 'Add new…']);
  assert.equal(await page.$eval('#car', s => s.selectedOptions[0].textContent), 'My car');
  assert.equal(await text(page, '#carFacts'), '21.4 gal · 18 MPG · Diesel');
  assert.equal(await text(page, '#carNote'), 'Your last settings are saved as My car. Edit to rename it.');
  assert.equal(await page.isVisible('#carNote'), true);
  assert.equal(await page.inputValue('#reserve'), '0.35'); assert.equal(await page.inputValue('#startFraction'), '0.5');
  assert.equal(await page.inputValue('#backupPrice'), '4.25'); assert.equal(await page.inputValue('#stopMinutes'), '30');
  await context.close();
});

// ---------- place picker (bug #100): remove the tests whose names start with `ui: place picker` with src/renderer/places.js
const PICKER = { weather: false, stops: false, placePicker: true };
// Place suggestions and details through the real core over the fake Google, in Node. `hold` (text => promise) keeps the
// answer for that text back until the promise resolves, as a slow network would.
function placesOver(fake, hold = new Map()) {
  const opts = { apiKey: 'k', fetchImpl: fake.fetchImpl, features: PICKER };
  return async (method, [a, token]) => {
    if (hold.has(a)) await hold.get(a);
    return method === 'autocomplete' ? suggestPlaces(a, token, opts) : pickPlace(a, token, opts);
  };
}
const optionTexts = (page, list) => page.$$eval(`#${list} li`, lis => lis.map(li => [li.querySelector('.placemain').textContent, li.querySelector('.placesecondary').textContent]));
const typeFast = (page, sel, t) => page.type(sel, t, { delay: 40 }); // well under the 250 ms pause between keys
const SETTLE = 450; // past the 250 ms pause and the answer
const until = async (check, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); } };
const place = id => { const p = SUGGESTIONS.find(s => s.placeId === id); return { name: p.main, address: p.address, lat: p.location.latitude, lng: p.location.longitude, placeId: id }; };
const PLACE_KEYS = ['originPlace', 'destinationPlace', 'destinationLatLng'];

test('ui: place picker: suggestions come 250 ms after typing stops, from 3 characters: one request for fast typing, none for text already asked in that search; main text bold, the rest muted; ↑/↓ and Enter pick, Esc closes, Enter with the list closed plans; a pick ends its session (same token on the details, a new one after) and plans from its place; editing it drops it; an answer for older text never replaces a newer list', async () => {
  const fake = fakeGoogle(), hold = new Map();
  const { page, context, errors } = await open({ features: PICKER, results: [{ result: sample }] }, DESKTOP, { realPlaces: placesOver(fake, hold) });
  await page.waitForSelector('#swapEnds', { state: 'visible' });
  const asked = () => fake.calls.autocomplete.map(c => c.body.input), tokens = () => fake.calls.autocomplete.map(c => c.body.sessionToken);

  await page.click('#origin');
  await typeFast(page, '#origin', 'Pr');
  await page.waitForTimeout(SETTLE);
  assert.deepEqual(asked(), [], 'under 3 characters nothing is asked');
  await typeFast(page, '#origin', 'ovo');
  await page.waitForSelector('#originList li');
  assert.deepEqual(asked(), ['Provo'], 'fast typing: one request, for the text when typing stopped');
  assert.deepEqual([await page.getAttribute('#origin', 'role'), await page.getAttribute('#origin', 'aria-expanded'), await page.getAttribute('#origin', 'aria-controls'), await page.getAttribute('#originList', 'role')],
    ['combobox', 'true', 'originList', 'listbox']);
  assert.deepEqual(await optionTexts(page, 'originList'), [['Provo', 'UT, USA'], ['Los Angeles', 'CA, USA'], ['Las Vegas', 'NV, USA'], ['Las Cruces', 'NM, USA'], ['Albany', 'OR, USA']], 'up to 5, as Google ranks them');
  assert.deepEqual(await page.$eval('#originList li', li => [getComputedStyle(li.querySelector('.placemain')).fontWeight, getComputedStyle(li.querySelector('.placesecondary')).color]), ['700', 'rgb(104, 124, 116)']);
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp']) await page.keyboard.press(key);
  assert.deepEqual(await page.$$eval('#originList li', lis => lis.map(li => li.getAttribute('aria-selected'))), ['true', 'false', 'false', 'false', 'false']);
  assert.equal(await page.getAttribute('#origin', 'aria-activedescendant'), 'originOption0');
  await page.keyboard.press('Enter');
  assert.equal(await page.inputValue('#origin'), 'Provo, UT, USA', 'the field shows the main and secondary text');
  assert.equal(await page.isVisible('#originList'), false);
  await until(() => fake.calls.details.length === 1);
  assert.deepEqual(fake.calls.details[0], { placeId: 'pid-provo', sessionToken: tokens()[0], fields: 'location,formattedAddress', fieldMask: undefined }, 'the details end the same session');

  // Destination: a search's repeated text is not asked again; the mouse picks; after a pick a new search has a new token.
  await page.click('#destination');
  await typeFast(page, '#destination', 'Las V');
  await page.waitForSelector('#destinationList li');
  await typeFast(page, '#destination', 'e');
  await page.waitForTimeout(SETTLE);
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(SETTLE);
  assert.deepEqual(asked(), ['Provo', 'Las V', 'Las Ve'], '"Las V" again is answered from the search\'s own list');
  assert.deepEqual(await optionTexts(page, 'destinationList').then(o => o[0]), ['Las Vegas', 'NV, USA']);
  assert.ok(tokens()[1] !== tokens()[0] && tokens()[2] === tokens()[1], 'one token per field per search');
  await page.click('#destinationList li >> nth=0');
  assert.equal(await page.inputValue('#destination'), 'Las Vegas, NV, USA');
  await until(() => fake.calls.details.length === 2);
  assert.equal(fake.calls.details[1].sessionToken, tokens()[1]);
  await page.press('#destination', 'ControlOrMeta+A');
  await typeFast(page, '#destination', 'Albany');
  await page.waitForSelector('#destinationList li');
  assert.equal(asked()[3], 'Albany');
  assert.ok(![tokens()[0], tokens()[1]].includes(tokens()[3]), 'a search after a pick has a new session token');
  await page.keyboard.press('Enter');
  await until(() => fake.calls.details.length === 3);
  // Editing the picked text drops the pick, even when it is typed back as it was.
  await page.press('#destination', 'End'); await typeFast(page, '#destination', 'x'); await page.keyboard.press('Backspace');
  assert.equal(await page.inputValue('#destination'), 'Albany, OR, USA');
  await page.waitForSelector('#destinationList li');
  await page.keyboard.press('Escape');
  assert.equal(await page.isVisible('#destinationList'), false, 'Esc closes the list');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.stop .legtime');
  const [sent] = await page.evaluate(() => window.__calls.plan);
  assert.deepEqual(sent.originPlace, place('pid-provo'), 'the start is planned from its pick');
  assert.equal(sent.destination, 'Albany, OR, USA');
  assert.equal('destinationPlace' in sent, false, 'the edited destination is planned as typed text');

  // A slow answer for older text arrives after the list for newer text: the newer list stays.
  let release;
  hold.set('Las', new Promise(r => { release = r; }));
  await page.fill('#destination', '');
  await typeFast(page, '#destination', 'Las');
  await page.waitForTimeout(SETTLE);
  await typeFast(page, '#destination', ' C');
  await page.waitForSelector('#destinationList li');
  release();
  await until(() => asked().includes('Las'));
  await page.waitForTimeout(100);
  assert.deepEqual((await optionTexts(page, 'destinationList'))[0], ['Las Cruces', 'NM, USA']);
  // No GPS position at either end: a swap clears the status line, which no longer describes the form.
  assert.match(await text(page, '#status'), /^Trip ready/);
  await page.click('#swapEnds');
  assert.equal(await text(page, '#status'), '');
  assert.deepEqual(errors, []);
  await context.close();
});

test('ui: place picker: on a phone Use my current location stays the first way to set the start, the list fits 390 px and a tap picks; ⇅ swaps the text, the picks and the GPS position, and the trip goes the other way; with the switch off there is no list, no ⇅ and no request, and the trip input is as before', async () => {
  const fake = fakeGoogle();
  const { page, context, errors } = await open({ phone: true, touch: true, features: PICKER, results: [{ result: sample }] }, PHONE, { realPlaces: placesOver(fake) });
  await page.waitForSelector('#swapEnds', { state: 'visible' });
  assert.equal(await page.getAttribute('#swapEnds', 'aria-label'), 'Swap start and destination');
  const [locate, swap, dest] = await Promise.all(['#locate', '#swapEnds', '#destination'].map(s => page.locator(s).boundingBox()));
  assert.ok(locate.y < swap.y && swap.y + swap.height <= dest.y + 1, 'Use my current location sits under the start, ⇅ between the two fields');
  const onTop = await page.evaluate(() => ['locate', 'swapEnds', 'destination'].map(id => {
    const r = document.getElementById(id).getBoundingClientRect(), hit = document.elementFromPoint(r.x + 12, r.y + r.height / 2);
    return hit && hit.closest('#' + id) ? id : hit && (hit.id || hit.tagName);
  }));
  assert.deepEqual(onTop, ['locate', 'swapEnds', 'destination'], 'nothing covers Use my current location, ⇅ or the destination');
  await page.tap('#locate');
  await page.waitForFunction(() => document.getElementById('origin').value === 'Current location');
  await page.tap('#destination');
  await typeFast(page, '#destination', 'Albany');
  await page.waitForSelector('#destinationList li');
  const list = await page.locator('#destinationList').boundingBox();
  assert.ok(list.x >= 0 && list.x + list.width <= PHONE.width, `the list fits the phone (${list.x}, ${list.width})`);
  assert.ok((await page.$$eval('#destinationList li', lis => lis.map(li => li.getBoundingClientRect().height))).every(h => h >= 44), 'rows are 44 px touch targets');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, 'nothing overflows');
  await page.tap('#destinationList li >> nth=0');
  await until(() => fake.calls.details.length === 1);
  assert.equal(await page.inputValue('#destination'), 'Albany, OR, USA');

  const GPS = { lat: 40.25, lng: -111.65 }, ALBANY = place('pid-albany');
  const plan = async n => {
    await page.tap('#submit');
    await page.waitForFunction(k => window.__calls.plan.length === k && !document.getElementById('submit').disabled, n);
    const sent = (await page.evaluate(() => window.__calls.plan))[n - 1];
    return [sent.origin, sent.destination, sent.originLatLng || null, ...PLACE_KEYS.map(k => sent[k] || null)];
  };
  assert.deepEqual(await plan(1), ['Current location', 'Albany, OR, USA', GPS, null, ALBANY, null]);
  assert.match(await text(page, '#status'), /^Trip ready/);
  await page.tap('#swapEnds');
  assert.deepEqual([await page.inputValue('#origin'), await page.inputValue('#destination')], ['Albany, OR, USA', 'Current location']);
  assert.equal(await text(page, '#status'), 'Heading to your current location.', 'the status line follows the GPS position');
  assert.deepEqual(await plan(2), ['Albany, OR, USA', 'Current location', null, ALBANY, null, GPS], 'the pick and the GPS position change ends');
  await page.tap('#swapEnds');
  assert.equal(await text(page, '#status'), 'Starting from your current location.');
  assert.deepEqual(await plan(3), ['Current location', 'Albany, OR, USA', GPS, null, ALBANY, null], 'and back');
  assert.deepEqual(errors, []);
  await context.close();

  const offFake = fakeGoogle();
  const off = await open({ features: { weather: false, stops: false, placePicker: false }, results: [{ result: sample }] }, DESKTOP, { realPlaces: placesOver(offFake) });
  await fill(off.page);
  await typeFast(off.page, '#destination', 'Las Angeles');
  await off.page.waitForTimeout(SETTLE);
  assert.equal(await off.page.isVisible('#destinationList'), false);
  assert.equal(await off.page.isVisible('#swapEnds'), false);
  assert.equal(await off.page.getAttribute('#destination', 'role'), null);
  await off.page.click('#submit');
  await off.page.waitForSelector('.stop .legtime');
  const [sent] = await off.page.evaluate(() => window.__calls.plan);
  assert.deepEqual(PLACE_KEYS.filter(k => k in sent), []);
  assert.deepEqual(await off.page.evaluate(() => window.__calls.places), []);
  assert.deepEqual(offFake.calls.urls, [], 'no request with the switch off');
  await off.context.close();
});

// ---------- saved cars (plan 9.4): remove the tests whose names start with `ui: saved cars` with src/renderer/cars.js
const options = page => page.$$eval('#car option', os => os.map(o => (o.hidden ? '(hidden) ' : '') + o.textContent));
const carErrors = page => page.$$eval('#carForm .carerror:not([hidden])', ps => ps.map(p => {
  const input = document.querySelector(`[aria-describedby="${p.id}"]`);
  return [input && input.id, input && input.getAttribute('aria-invalid'), p.textContent];
}));

test('ui: saved cars: two cars on a phone; Add a car checks each field, Cancel goes back, Save chooses; Edit and Delete; the last car deleted leaves "Add new…"; the choice is kept on reopen', async () => {
  const garage = { cars: [{ id: 'c1', name: 'Truck', tank: 26, mpg: 17, fuel: 'diesel' }, { id: 'c2', name: 'Civic', tank: 12.4, mpg: 34, fuel: 'regular' }], chosen: 'c1', note: false };
  const { page, context, errors } = await open({ phone: true, results: [{ result: sample }], cars: garage }, PHONE);
  await page.waitForFunction(() => document.getElementById('carFacts').textContent);
  assert.deepEqual(await options(page), ['Truck', 'Civic', 'Add new…'], 'cars in the order added, then Add new…');
  assert.equal(await page.inputValue('#car'), 'c1');
  assert.equal(await text(page, '#carFacts'), '26 gal · 17 MPG · Diesel');
  assert.equal(await page.getAttribute('#carEdit', 'aria-label'), 'Edit Truck');
  assert.equal(await page.isVisible('#carNote'), false);
  assert.equal(await page.locator('#planner #tank, #planner #mpg, #planner input[name="fuel"]').count(), 0, 'tank, MPG and fuel are off the form');

  // Add new… opens Add a car: empty, Regular chosen, no Delete. Save checks every field and focuses the first bad one.
  await page.selectOption('#car', 'new');
  await page.waitForSelector('#carSheet:not([hidden])');
  assert.equal(await text(page, '#carTitle'), 'Add a car');
  assert.deepEqual([await page.isVisible('#carWhy'), await page.isVisible('#carDelete'), await page.isChecked('input[name="carFuel"][value="regular"]')], [false, false, true]);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'carName');
  await page.fill('#carName', 'truck'); await page.fill('#carTank', '0'); await page.click('#carSave');
  await page.waitForFunction(() => !document.getElementById('carNameError').hidden);
  assert.deepEqual(await carErrors(page), [['carName', 'true', 'You already have a car called Truck.'], ['carTank', 'true', 'Enter the tank size.'], ['carMpg', 'true', 'Enter the MPG.']]);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'carName');
  await page.fill('#carName', 'Van'); await page.fill('#carTank', '20'); await page.fill('#carMpg', '0'); await page.click('#carSave');
  await page.waitForFunction(() => document.getElementById('carNameError').hidden);
  assert.deepEqual(await carErrors(page), [['carMpg', 'true', 'Enter the MPG.']], 'MPG 0 is refused');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'carMpg');
  assert.equal(await page.getAttribute('#carName', 'aria-invalid'), null);
  // Cancel puts the picker back on the car it was on, and nothing is saved.
  await page.click('#carCancel');
  assert.equal(await page.isVisible('#carSheet'), false);
  assert.deepEqual([await page.inputValue('#car'), await text(page, '#carFacts')], ['c1', '26 gal · 17 MPG · Diesel']);
  assert.deepEqual(await options(page), ['Truck', 'Civic', 'Add new…']);
  // Escape cancels too; then a good car is saved, added last and chosen.
  await page.selectOption('#car', 'new'); await page.keyboard.press('Escape');
  assert.deepEqual([await page.isVisible('#carSheet'), await page.inputValue('#car')], [false, 'c1']);
  await page.selectOption('#car', 'new');
  assert.equal(await page.inputValue('#carName'), '', 'a fresh pop-up each time');
  await page.fill('#carName', 'Van'); await page.fill('#carTank', '22.0'); await page.fill('#carMpg', '19.5');
  await page.click('#carSheet label:has-text("Premium")'); await page.click('#carSave');
  await page.waitForSelector('#carSheet', { state: 'hidden' });
  assert.deepEqual(await options(page), ['Truck', 'Civic', 'Van', 'Add new…']);
  assert.equal(await page.$eval('#car', s => s.selectedOptions[0].textContent), 'Van');
  assert.equal(await text(page, '#carFacts'), '22 gal · 19.5 MPG · Premium');

  // Edit car: filled in, Delete on the left; a rename shows at once. Picking a car changes the line under the picker.
  await page.click('#carEdit');
  assert.equal(await text(page, '#carTitle'), 'Edit car');
  assert.deepEqual([await page.inputValue('#carName'), await page.inputValue('#carTank'), await page.inputValue('#carMpg'), await page.isChecked('input[name="carFuel"][value="premium"]')], ['Van', '22', '19.5', true]);
  assert.deepEqual(await page.$$eval('#carForm .row-end button:not([hidden])', bs => bs.map(b => b.textContent)), ['Delete', 'Cancel', 'Save']);
  await page.fill('#carName', 'Camper'); await page.click('#carSave');
  await page.waitForSelector('#carSheet', { state: 'hidden' });
  assert.deepEqual([await options(page), await page.getAttribute('#carEdit', 'aria-label')], [['Truck', 'Civic', 'Camper', 'Add new…'], 'Edit Camper']);
  await page.selectOption('#car', { label: 'Civic' });
  await page.waitForFunction(() => /^12\.4 gal/.test(document.getElementById('carFacts').textContent));
  // The choice is kept: a reopen (same stored list) opens on Civic.
  await page.reload();
  await page.waitForFunction(() => document.getElementById('carFacts').textContent);
  assert.deepEqual([await page.inputValue('#car'), await text(page, '#carFacts')], ['c2', '12.4 gal · 34 MPG · Regular']);

  // Delete acts at once and chooses the first car left; after the last one only "Add new…" is left.
  await page.click('#carEdit'); await page.click('#carDelete');
  await page.waitForSelector('#carSheet', { state: 'hidden' });
  assert.deepEqual([await options(page), await page.inputValue('#car')], [['Truck', 'Camper', 'Add new…'], 'c1']);
  for (const left of [['Camper', 'Add new…'], ['(hidden) Add new…', 'Add new…']]) {
    await page.click('#carEdit'); await page.click('#carDelete');
    await page.waitForFunction(n => document.querySelectorAll('#car option').length === n, left.length);
    assert.deepEqual(await options(page), left);
  }
  assert.deepEqual([await page.isVisible('#carEdit'), await text(page, '#carFacts'), await page.$eval('#car', s => s.selectedOptions[0].textContent)], [false, 'No car saved yet.', 'Add new…']);
  // With no cars, choosing "Add new…" still opens the pop-up (the hidden placeholder lets it fire a change).
  await page.selectOption('#car', 'new');
  await page.waitForSelector('#carSheet:not([hidden])');
  assert.equal(await text(page, '#carTitle'), 'Add a car');
  await page.click('#carCancel');
  assert.deepEqual([await page.inputValue('#car'), await page.isVisible('#carEdit')], ['', false], 'Cancel goes back to no car');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `page fits the phone width (overflow ${overflow}px)`);
  assert.deepEqual(errors, []);
  await context.close();
});

test('ui: saved cars: a brand-new user who presses Plan my trip is asked to add a car first; Cancel plans nothing, Save adds it and plans at once', async () => {
  const { page, context, errors } = await open({ results: [{ result: sample }], cars: null });
  await page.waitForFunction(() => document.getElementById('carFacts').textContent);
  assert.deepEqual([await options(page), await text(page, '#carFacts'), await page.isVisible('#carEdit')], [['(hidden) Add new…', 'Add new…'], 'No car saved yet.', false]);
  await fill(page); await page.click('#submit');
  await page.waitForSelector('#carSheet:not([hidden])');
  assert.equal(await text(page, '#carTitle'), 'Add your car first');
  assert.equal(await text(page, '#carWhy'), 'Fuelway needs its tank size and MPG to work out where you\'ll need fuel.');
  assert.equal(await page.getAttribute('#carForm', 'aria-describedby'), 'carWhy');
  const width = await page.$eval('#carForm', f => f.getBoundingClientRect().width);
  assert.equal(Math.round(width), 480, 'the centred sheet, like Settings');
  await page.click('#carCancel');
  await page.evaluate(() => new Promise(r => setTimeout(r, 100)));
  assert.deepEqual(await page.evaluate(() => window.__calls.plan), [], 'Cancel plans nothing');
  assert.equal(await page.isEnabled('#submit'), true);
  await page.click('#submit');
  await page.waitForSelector('#carSheet:not([hidden])');
  await page.fill('#carName', 'Truck'); await page.fill('#carTank', '26'); await page.fill('#carMpg', '17');
  await page.click('#carSheet label:has-text("Diesel")'); await page.click('#carSave');
  await page.waitForSelector('.stop .legtime');
  const plans = await page.evaluate(() => window.__calls.plan);
  assert.equal(plans.length, 1, 'one press of Save, one plan');
  assert.deepEqual([plans[0].tank, plans[0].mpg, plans[0].fuel, plans[0].origin], [26, 17, 'diesel', INPUT.origin]);
  assert.deepEqual([await options(page), await text(page, '#carFacts'), await page.isVisible('#carEdit')], [['Truck', 'Add new…'], '26 gal · 17 MPG · Diesel', true]);
  // An Add a car opened from the picker afterwards has its own title and no line on why.
  await page.selectOption('#car', 'new');
  assert.deepEqual([await text(page, '#carTitle'), await page.isVisible('#carWhy')], ['Add a car', false]);
  assert.deepEqual(errors, []);
  await context.close();
});

test('ui: estimated prices are labelled; a one-tank trip says no stops are needed', async () => {
  const est = JSON.parse(JSON.stringify(sample));
  est.stops[0].priceSource = 'nearby'; est.allPricesListed = false;
  const { page, context } = await open({ results: [{ result: est }, { result: noStops }] });
  await fill(page); await page.click('#submit'); await page.waitForSelector('.stop .legtime');
  assert.equal(await page.locator('.pill.est').count(), 1);
  assert.match(await page.locator('.pill.est').textContent(), /^est\. \$/);
  assert.match(await page.locator('.stop').nth(1).textContent(), /nearby average/);
  assert.doesNotMatch(await text(page, '#gallons'), /all live prices/);
  await page.click('#submit'); await page.waitForFunction(() => document.getElementById('count').textContent === '0');
  assert.equal(await page.locator('.stop').count(), 2, 'just start and arrival');
  assert.match(await text(page, '#purchase'), /make it on what's in the tank/);
  assert.match(await text(page, '#timeNote'), /No fuel stops needed/);
  await context.close();
});

test('ui: double-clicking Plan only plans once; controls lock while it runs', async () => {
  const { page, context } = await open({ delayMs: 400, results: [{ result: sample }] });
  await fill(page);
  await page.click('#submit');
  assert.equal(await page.isDisabled('#submit'), true, 'button locked during planning');
  assert.equal(await page.isDisabled('#origin'), true);
  await page.click('#submit', { force: true }).catch(() => {});
  await page.waitForSelector('.stop .legtime');
  assert.equal((await page.evaluate(() => window.__calls.plan)).length, 1, 'only one plan request');
  assert.equal(await page.isEnabled('#submit'), true, 'unlocked afterwards');
  await context.close();
});

test('ui: fuelway:replan re-plans the last trip with the extra detail, and does nothing before a trip is planned', async () => {
  const departure = '2026-12-06T09:00:00-07:00';
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, results: [{ result: sample }, { result: noStops }] }, viewport);
    await page.evaluate(() => { window.__planned = 0; document.addEventListener('fuelway:planned', () => window.__planned++); });
    await page.evaluate(d => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { departure: d } })), departure);
    await fill(page); await page.click('#submit'); await page.waitForSelector('.stop .legtime');
    const first = await page.evaluate(() => window.__calls.plan);
    assert.equal(first.length, 1, 'a replan before any trip asks for nothing');
    assert.equal('departure' in first[0], false);
    await page.evaluate(d => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { departure: d, stopMinutes: 30 } })), departure);
    await page.waitForFunction(() => document.getElementById('count').textContent === '0');
    const calls = await page.evaluate(() => window.__calls.plan);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { ...calls[0], departure, stopMinutes: 30 }, 'same inputs plus the extra detail');
    assert.equal(await page.locator('.stop').count(), 2, 're-rendered with the new result');
    assert.match(await text(page, '#status'), /Trip ready: 0 fuel stops/);
    assert.equal(await page.evaluate(() => window.__planned), 2, 'fuelway:planned fires for the re-plan too');
    assert.equal(await page.inputValue('#destination'), INPUT.destination, 'the form is left as it was');
    assert.deepEqual(errors, [], 'no script errors');
    await context.close();
  }
});

// ---------- what you saved (plan 9.3) ----------
// The line comes from the trip's savings, which the core leaves out when there is no saving to show. It sits in the
// COST AT THE PUMP card under the gallons (Bobby, 2026-12-18), not in the purchase line.
test('ui: what you saved: one line under the gallons in the COST AT THE PUMP card, in whole dollars, at desktop and phone width; none without a saving or after an error', async () => {
  assert.ok(sample.savings && sample.savings.saved >= 1, 'the sample trip has a saving');
  const line = `$${Math.round(sample.savings.saved).toLocaleString('en-US')} less than typical prices near your stops`;
  const saved = page => page.evaluate(() => {
    const s = document.getElementById('saved'), g = document.getElementById('gallons'), card = s.closest('.stat');
    const r = s.getBoundingClientRect(), gr = g.getBoundingClientRect(), cr = card.getBoundingClientRect();
    return { text: s.textContent, hidden: s.hidden, shown: !s.hidden && r.height > 0, primary: card === g.closest('.stat.primary'), below: r.top >= gr.bottom - 1,
      inside: r.left >= cr.left && r.right <= cr.right && r.bottom <= cr.bottom, color: getComputedStyle(s).color, gColor: getComputedStyle(g).color,
      size: getComputedStyle(s).fontSize, gSize: getComputedStyle(g).fontSize };
  });
  for (const viewport of [DESKTOP, PHONE]) {
    const { page, context, errors } = await open({ results: [{ result: sample }, { result: { ...longTrip, savings: null } }, { result: sample }, { error: 'No route found.' }], phone: viewport === PHONE }, viewport);
    await fill(page); await page.click('#submit'); await page.waitForSelector('.stop .legtime');
    const s = await saved(page);
    assert.equal(s.text, line);
    assert.ok(s.shown && s.primary && s.below && s.inside, JSON.stringify(s));
    assert.equal(s.color, s.gColor, 'the same colour as the gallons line'); assert.equal(s.size, s.gSize, 'and the same size');
    const purchase = await text(page, '#purchase');
    assert.match(purchase, /^You'll spend about \$[\d.]+ on [\d.]+ gallons of regular/);
    assert.ok(purchase.endsWith(' at the stops above. The trip burns ' + sample.gallonsUsed.toFixed(1) + ' gallons in all, including what you start with.'), purchase);
    await page.click('#submit'); await page.waitForFunction(n => document.getElementById('count').textContent === n, String(longTrip.stops.length));
    assert.ok((await saved(page)).hidden, 'no saving, no line');
    assert.match(await text(page, '#status'), /^Trip ready/, 'and the trip shows as usual');
    await page.click('#submit'); await page.waitForFunction(() => !document.getElementById('saved').hidden);
    await page.click('#submit'); await page.waitForSelector('#status.error');
    assert.ok((await saved(page)).hidden, 'an error leaves no line');
    assert.deepEqual(errors, [], 'no script errors');
    await context.close();
  }
});

// ---------- stops along the way (row C3) ----------
const STOPS_ON = { weather: false, stops: true };
const MT = 'America/Denver'; // the device's zone in these tests; with weather off the "Around" times are in it
const quiet = page => page.evaluate(() => new Promise(r => setTimeout(r, 300))); // time for a stray search to show up
const planStops = async page => { await fill(page); await page.click('#submit'); await page.waitForSelector('#addStop:not([hidden])'); };
const stopRequests = page => page.evaluate(() => window.__calls.stops);
const active = page => page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.className));
// listing: the Google lines as seen (stars as F, H and E), then the address; spoken: what a screen reader gets from them.
const cards = page => page.locator('.stopcard').evaluateAll(cs => cs.map(c => {
  const t = sel => (c.querySelector(sel) ? c.querySelector(sel).textContent : null);
  const seen = x => (x.matches('.stopstars') ? [...x.children].map(s => s.dataset.star[0].toUpperCase()).join('') : x.matches('svg') ? '♿' : x.textContent);
  const said = x => (x.getAttribute('aria-hidden') === 'true' ? [] : x.matches('svg') ? (x.getAttribute('role') === 'img' ? [x.getAttribute('aria-label')] : []) : [x.textContent]);
  const lines = [...c.querySelectorAll('.stopcard-rating, .stopcard-type')];
  return { name: t('.stopcard-name'), best: t('.stopbest'),
    listing: [...lines.map(l => [...l.children].filter(x => !x.matches('.sr')).map(seen).join(' ')), t('.stopcard-address')],
    spoken: lines.map(l => [...l.children].flatMap(said).join(' ')),
    facts: t('.stopcard-facts'), combo: t('.stopcard-combo'), button: t('.stopadd') };
}));
// Everything the fuel plan shows: stats, rows, the purchase line, the status and what is drawn on the map.
const planOnScreen = page => page.evaluate(() => ({
  stats: document.querySelector('.stats').textContent, rows: document.getElementById('stops').textContent, purchase: document.getElementById('purchase').textContent,
  status: document.getElementById('status').textContent, map: document.getElementById('map').querySelectorAll('.leaflet-interactive').length,
  nums: [...document.querySelectorAll('.stop .num')].map(n => n.textContent),
}));

test('ui: stops: typing never searches and each press makes one search at a time on the road; up to three cards with the mockup\'s text, read like a Google Maps listing with the address, Best pick, hours not listed and one stop instead of two; keyboard reachable; fits a phone', async () => {
  await stopFixtures();
  assert.deepEqual(stopsAhead.results.map(r => r.id), ['popular', 'nearfuel', 'mystery']);
  // The last place is over the Oregon line, in Pacific time, so its time is its own and not the device's (Mountain).
  const ahead = { ...stopsAhead, results: stopsAhead.results.map((r, i) => (i === 2 ? { ...r, utcOffsetMinutes: -480 } : r)) };
  // Weather off: no zone names, so a place whose offset differs from the device's is labelled by its offset (5.7).
  const getThere = ahead.results.map(r => `Get there about ${formatTime(r.arrival, `Etc/GMT+${-r.utcOffsetMinutes / 60}`)}${r.utcOffsetMinutes === -420 ? '' : ' GMT-8'}`);
  assert.deepEqual(stopsAhead.results.map(r => r.utcOffsetMinutes), [-420, -420, -420]);
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: STOPS_ON, timezoneId: MT, fixedNow: SIX, results: [{ result: sample }], stops: [{ result: ahead }] }, viewport);
    try {
      await planStops(page);
      assert.equal(await text(page, '#addStopTitle'), 'Add a stop');
      assert.equal(await text(page, '#addStop > .help'), 'Say what you\'re in the mood for and when. Fuelway works out where you\'ll be.');
      assert.equal(await page.locator('label[for="stopQuery"]').textContent(), 'I\'m in the mood for');
      assert.equal(await page.locator('label[for="stopTime"]').textContent(), 'Around');
      assert.equal(await text(page, '#stopFind'), 'Find a place on my route');
      assert.equal(await text(page, '#stopZone'), `Times are in this ${phone ? 'phone' : 'computer'}'s time zone; weather isn't available to work out local times.`, 'no forecast: said once');
      assert.deepEqual(await page.locator('#addStop :text-matches("time zone", "i")').evaluateAll(es => es.filter(e => e.checkVisibility()).map(e => e.id)), ['stopZone'], 'shown, and only once');
      // Planned at Mon 6:00 am (weather off: that is the departure), arriving 6:55 pm: the mockup's four times are all on the road.
      assert.deepEqual(await page.locator('#stopTime option').allTextContents(), ['11:30 am', '12:30 pm', '1:30 pm', '6:30 pm']);
      assert.equal(await page.locator('#stopTime option:checked').textContent(), '12:30 pm', 'the mockup\'s default');
      await page.click('#stopQuery'); await page.keyboard.type('tacos'); await page.keyboard.press('Enter'); await quiet(page);
      assert.deepEqual(await stopRequests(page), [], 'typing (and Enter) asks for nothing');
      await page.focus('#stopQuery'); await page.keyboard.press('Tab');
      assert.equal(await active(page), 'stopTime');
      await page.selectOption('#stopTime', { label: '1:30 pm' });
      await page.keyboard.press('Tab');
      assert.equal(await active(page), 'stopFind');
      if (phone) await page.keyboard.press('Enter'); else await page.click('#stopFind');
      await page.waitForSelector('#stopResults:not([hidden])');
      assert.deepEqual(await stopRequests(page), [{ query: 'tacos', at: mountain(13, 30), departure: SIX, minutes: 45 }], 'one search: the words as typed, 1:30 pm, the departure, a 45 min stop');
      // Like a Google Maps listing (canvas handoff v2, item 2): rating, stars to the nearest half, reviews and price; type and
      // accessible entrance (words when there is no type; nothing when not accessible); the address without ", USA".
      assert.deepEqual(await cards(page), [
        { name: 'Popular Tacos', best: 'Best pick', listing: ['4.6 FFFFH (1,840) · $10–20', 'Taco restaurant · ♿', '1 Main St, Town popular, ID 83702'],
          spoken: ['Rated 4.6 out of 5, 1,840 reviews. $10–20', 'Taco restaurant Wheelchair-accessible entrance'],
          facts: 'adds 4 min · open when you arrive', combo: null, button: 'Add to trip' },
        { name: 'Pump-side Tacos', best: null, listing: ['4.5 FFFFH (900) · $$', '♿ Accessible entrance', '1 Main St, Town nearfuel, ID 83702'],
          spoken: ['Rated 4.5 out of 5, 900 reviews. $$', 'Wheelchair-accessible entrance'],
          facts: 'adds 3 min · open when you arrive', combo: 'Within a mile of your Gas 8 fill-up: one stop instead of two.', button: 'Add to trip' },
        { name: 'Mystery Tacos', best: null, listing: ['4.4 FFFFH (600)', 'Mexican restaurant', '1 Main St, Town mystery, ID 83702'],
          spoken: ['Rated 4.4 out of 5, 600 reviews.', 'Mexican restaurant'],
          facts: 'adds 1 min · hours not listed', combo: null, button: 'Add to trip' },
      ]);
      // Top to bottom: name and Best pick, rating, type, address, then the trip facts under a hairline, then Add to trip.
      assert.deepEqual(await page.locator('.stopcard').first().evaluate(c => [...c.children].map(x => x.className)),
        ['stopcard-head', 'stopcard-rating', 'stopcard-type', 'stopcard-address', 'stopcard-line', 'stopadd']);
      assert.deepEqual(await page.locator('.stopcard').first().evaluate(c => {
        const css = sel => getComputedStyle(c.querySelector(sel)), fill = sel => css(`.stopstars ${sel}`).fill;
        return [css('.stopcard-line').borderTopWidth, css('.stopcard-line').borderTopColor, fill('[data-star="full"] .base'), fill('[data-star="half"] .left'),
          fill('[data-star="half"] .base'), c.querySelector('.stopstars svg').getAttribute('width'), c.querySelector('.stopcard-type svg').getAttribute('width')];
      }), ['1px', 'rgb(221, 228, 220)', 'rgb(233, 162, 59)', 'rgb(233, 162, 59)', 'rgb(207, 217, 210)', '14', '16']);
      // Each card's trip facts lead with when you'd get there, in bold and in the place's own time; one line on a desktop.
      assert.deepEqual(await page.locator('.stopcard-when').allTextContents(), getThere);
      assert.equal(await page.locator('.stopcard-when').first().evaluate(w => getComputedStyle(w).fontWeight), '700');
      assert.equal(getThere[0], 'Get there about 1:26 pm', 'searched at 1:30 pm: the drive counts from 1:00 pm, where the search starts, and takes 26 min');
      assert.equal(await page.locator('.stopcard-line').first().textContent(), `${getThere[0]} · adds 4 min · open when you arrive`);
      if (!phone) assert.deepEqual(await page.locator('.stopcard-line').evaluateAll(ls => ls.map(l => { const c = getComputedStyle(l); return Math.round((l.getBoundingClientRect().height - parseFloat(c.paddingTop) - parseFloat(c.borderTopWidth)) / parseFloat(c.lineHeight)); })), [1, 1, 1], 'one line each');
      assert.equal(await text(page, '#stopWhere'), `Around 1:30 pm you'll be ${stopsAhead.position.near}. Best matches for "tacos" on the road ahead of there:`);
      assert.equal(stopsAhead.position.near, '249 mi past Gas 8');
      assert.equal(await text(page, '#stopResults .stopfoot'), 'Places you\'d reach between 1:00 and 2:00 pm, ranked by rating, reviews and added drive time.');
      assert.equal(await page.isVisible('#stopMessage'), false, 'no message with results');
      // Keyboard: on from the button to each card's add button, in order.
      await page.focus('#stopFind');
      const reached = [];
      for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); reached.push(await page.evaluate(() => document.activeElement.closest('.stopcard') && document.activeElement.closest('.stopcard').querySelector('.stopcard-name').textContent)); }
      assert.deepEqual(reached, ['Popular Tacos', 'Pump-side Tacos', 'Mystery Tacos']);
      // A second press is one more search, no more.
      await page.click('#stopFind'); await page.waitForFunction(() => window.__calls.stops.length === 2); await quiet(page);
      assert.equal((await stopRequests(page)).length, 2);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `page fits the width (overflow ${overflow}px)`);
      assert.deepEqual(await page.locator('#addStop button, #addStop input, #addStop select, .stopcard').evaluateAll(es => es.filter(e => e.getBoundingClientRect().right > window.innerWidth).map(e => e.id || e.className)), [], 'nothing in the box runs off the screen');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

test('ui: stops: an empty box, off-road, nothing found and a failed search each give one plain message and the fuel plan stays; several stops can be added; a failed re-plan, a fresh plan from the form and a failed plan each clear the stops and the results', async () => {
  await stopFixtures();
  const { page, context, errors } = await open({
    features: STOPS_ON, timezoneId: MT, fixedNow: SIX, results: [{ result: sample }, { result: withStop }, { result: withLater }, { error: 'Route failed' }, { result: sample }, { error: 'Route failed' }],
    stops: [...stopStatuses.map(result => ({ result })), { error: 'The app could not reach Google.' }, { result: stopsLunch }, { result: stopsLater }],
  });
  try {
    await planStops(page);
    assert.deepEqual(stopStatuses.map(r => r.status), ['invalid', 'off-road', 'none', 'error']);
    const messages = [...stopStatuses.map(r => r.message), 'Couldn\'t search for places right now. The app could not reach Google.'];
    messages[2] = 'Nothing for "tacos" between 12:00 and 1:00 pm. Try another time.'; // the screen names the hour in its own clock
    assert.equal(messages[1], 'You\'re not on the road at that time with this departure. Pick another time.');
    for (const [i, message] of messages.entries()) {
      await page.click('#stopFind');
      await page.waitForFunction(([n, m]) => window.__calls.stops.length === n && document.getElementById('stopMessage').textContent === m, [i + 1, message]);
      assert.equal(await page.isVisible('#stopMessage'), true);
      assert.equal(await page.locator('#stopMessage.offroad').count(), i === 1 ? 1 : 0, 'only off-road is in the mockup\'s red');
      assert.equal(await page.isVisible('#stopResults'), false, 'no results');
      assert.equal(await page.locator('.stop').count(), sample.stops.length + 2, 'the fuel plan stays');
      assert.equal(await text(page, '#count'), String(sample.stops.length));
    }
    await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
    assert.equal(await page.isVisible('#stopMessage'), false, 'the old message goes');

    // Two stops, one after the other, the second from a later search: each re-plan sends the whole list.
    await page.locator('.stopadd').first().click();
    await page.waitForFunction(() => document.querySelectorAll('.stopremove').length === 1);
    await page.selectOption('#stopTime', { label: '1:30 pm' }); await page.click('#stopFind');
    await page.waitForFunction(() => window.__calls.stops.length === 7 && !document.getElementById('stopResults').hidden);
    await page.locator('.stopcard', { hasText: 'Edge BBQ' }).locator('.stopadd').click();
    await page.waitForFunction(() => document.querySelectorAll('.stopremove').length === 2);
    const plans = await page.evaluate(() => window.__calls.plan);
    assert.deepEqual(plans.slice(1).map(p => p.extraStops.map(s => s.id)), [['popular'], ['popular', 'edge']]);
    assert.deepEqual(plans[2].extraStops, [record(stopsLunch.results[0]), record(stopsLater.results[2])], 'the 5.3 record of each');
    assert.deepEqual((await planOnScreen(page)).nums, ['A', '+', '1', '+', '2', '3', 'B'], 'fuel stops numbered 1 to 3 around the added stops');
    assert.deepEqual(await page.locator('.stop', { has: page.locator('.stopremove') }).locator('h3').allTextContents(), ['Popular Tacos', 'Edge BBQ']);
    assert.equal(await text(page, '#count'), '3');
    assert.equal(await text(page, '#timeNote'), 'Includes 3 × 15 min fuel stops and 2 other stops (1h 30m)');
    // The later search's first card shares the fake's id 'popular' with the stop already added, so it reads as added too.
    assert.deepEqual((await cards(page)).map(c => c.button), ['Added to your trip', 'Add to trip', 'Added to your trip']);

    // A re-plan that fails keeps the trip on screen, and its box; the plan from the form after it is a fresh trip: no stops,
    // no results, no message.
    await page.locator('.stopremove').first().click(); await page.waitForSelector('#stopMessage:not([hidden])');
    assert.equal(await page.isVisible('#addStop'), true, 'a failed re-plan keeps the trip and its box');
    await page.click('#submit');
    await page.waitForFunction(n => document.querySelectorAll('.stop').length === n && !document.querySelector('.stopremove'), sample.stops.length + 2);
    assert.equal('extraStops' in (await page.evaluate(() => window.__calls.plan))[4], false, 'the form sends no extra stops');
    await page.waitForSelector('#addStop:not([hidden])');
    assert.equal(await page.isVisible('#stopResults'), false, 'results cleared');
    assert.equal(await page.locator('.stopcard').count(), 0);
    assert.equal(await page.isVisible('#stopMessage'), false);
    await page.click('#submit'); await page.waitForSelector('#status.error');
    assert.equal(await page.isVisible('#addStop'), false, 'no trip, no box');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
  // On a two-day trip the hour carries its weekday, as the "Around" times do.
  const two = await open({ features: STOPS_ON, timezoneId: MT, fixedNow: SIX, results: [{ result: twoDays }], stops: [{ result: twoDaysNone }] });
  try {
    await planStops(two.page);
    await two.page.selectOption('#stopTime', { label: 'Tue 12:30 pm' }); await two.page.click('#stopFind');
    await two.page.waitForSelector('#stopMessage:not([hidden])');
    assert.equal(await text(two.page, '#stopMessage'), 'Nothing for "tacos" between Tue 12:00 and 1:00 pm. Try another time.');
    assert.deepEqual(two.errors, [], 'no script errors');
  } finally { await two.context.close(); }
});

test('ui: stops: adding a place re-plans with it as an extra stop: its own row with Remove, not counted or priced as fuel; Send to phone includes it in trip order; Remove restores the previous plan exactly', async () => {
  await stopFixtures();
  const stop = withStop.stops.find(s => s.kind === 'stop'), fuel = withStop.stops.filter(s => s.kind !== 'stop');
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: STOPS_ON, timezoneId: MT, fixedNow: NINE, results: [{ result: sample }, { result: withStop }, { result: restored }], stops: [{ result: stopsLunch }] }, viewport);
    try {
      await planStops(page);
      const before = await planOnScreen(page);
      await page.fill('#stopQuery', 'tacos'); await page.selectOption('#stopTime', { label: '12:30 pm' });
      await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      assert.deepEqual(await stopRequests(page), [{ query: 'tacos', at: mountain(12, 30), departure: NINE, minutes: 45 }]);
      if (phone) { await page.locator('.stopadd').first().focus(); await page.keyboard.press('Enter'); } else await page.locator('.stopadd').first().click();
      await page.waitForSelector('.stopremove');
      const plans = await page.evaluate(() => window.__calls.plan);
      assert.deepEqual(plans[1], { ...plans[0], extraStops: [record(stopsLunch.results[0])], departure: NINE_ISO }, 'the same trip plus the stop, at the departure on screen');
      // The stop's row: before the first fuel stop, as the planner placed it; its length and added driving, no price.
      const row = page.locator('.stop', { has: page.locator('.stopremove') });
      assert.deepEqual((await planOnScreen(page)).nums, ['A', '+', '1', '2', '3', 'B']);
      assert.equal(await row.locator('h3').textContent(), 'Popular Tacos');
      assert.match(await row.locator('.help').textContent(), /^45 min stop · adds 4 min of driving\n1 Main St, Town popular, ID 83702, USA$/);
      assert.equal(await row.locator('.cost').textContent(), '45 minYour stop');
      assert.equal(await row.locator('.pill').count(), 0, 'not priced');
      assert.equal(await row.locator('.legtime').textContent(), `🕑 ~3h 26m from start · 3h 26m into the trip`);
      assert.equal(Math.round(stop.arriveAfterSeconds / 60), 206);
      assert.equal(await row.locator('.stopremove').getAttribute('aria-label'), 'Remove Popular Tacos');
      // No priced station within a mile of it in this fixture: the row says so, and there is no toggle, as on and off plan the same trip.
      assert.deepEqual(stop.fillUp, { status: 'none' });
      assert.equal(await row.locator('.fillup').textContent(), 'No gas within a mile of here');
      assert.equal(await row.locator('.stopfill').count(), 0, 'nothing to skip');
      assert.equal(await text(page, '#count'), String(fuel.length), 'a stop with no fill-up is not a fuel stop');
      assert.equal(await page.locator('#countNote').isVisible(), false);
      assert.equal(await text(page, '#total'), '$' + withStop.pumpCost.toFixed(2));
      assert.equal(await text(page, '#timeNote'), `Includes ${fuel.length} × 15 min fuel stops and a 45 min stop`);
      assert.equal(await text(page, '#status'), `Trip ready: ${fuel.length} fuel stops.`);
      assert.equal(await page.locator('.stopadd').first().textContent(), 'Added to your trip');
      assert.equal(await page.locator('.stopadd').first().getAttribute('aria-pressed'), 'true');
      assert.equal(await active(page), 'stopadd', 'the keyboard is back on the card it pressed');
      assert.equal(await page.locator('#map path.leaflet-interactive[fill="#216451"]').count(), 1, 'the stop on the map');

      // Send to phone: the route link is the re-planned trip's, with the stop in order.
      assert.match(withStop.routeLinks[0].url, new RegExp(`waypoints=${stop.lat.toFixed(5)}%2C${stop.lng.toFixed(5)}%7C`), 'the stop is the first waypoint');
      await page.click('#sendPhone'); await page.waitForSelector('#sendPanel:not([hidden])');
      if (phone) assert.equal(await page.getAttribute('#sendLegs a.open', 'href'), withStop.routeLinks[0].url);
      else {
        await page.click('#sendLegs .copy'); await page.waitForFunction(() => window.__calls.copy.length === 1);
        assert.equal((await page.evaluate(() => window.__calls.copy))[0], withStop.routeLinks[0].url);
      }
      await page.click('#closeSend');

      // Remove: the trip as it was before the stop, on every count.
      if (phone) await row.locator('.stopremove').click(); else { await row.locator('.stopremove').focus(); await page.keyboard.press('Enter'); }
      await page.waitForFunction(() => window.__calls.plan.length === 2 && !document.querySelector('.stopremove') && document.querySelectorAll('.stopcard').length === 3);
      assert.equal((await page.evaluate(() => window.__calls.plan)).length, 2, 'the trip from before the stop comes back with no new planTrip call');
      assert.deepEqual(await planOnScreen(page), before, 'removing the stop restores the previous plan exactly');
      assert.deepEqual((await cards(page)).map(c => c.button), ['Add to trip', 'Add to trip', 'Add to trip']);
      assert.equal(await active(page), 'stopadd', 'the keyboard lands on the card it came from');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `page fits the width (overflow ${overflow}px)`);
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

// ---------- weather on the trip map (row B5) ----------
const planWithWeather = async page => { await fill(page); await page.click('#submit'); await page.waitForSelector('#weather[data-state="ready"], #weather[data-state="failed"]'); };
const idle = page => page.evaluate(() => new Promise(r => setTimeout(r, 300)));
// The fuel plan zooms the map to the route with Leaflet's zoom animation; balloons are laid out again when it ends.
const settled = async page => { await idle(page); await page.waitForFunction(() => !document.querySelector('.leaflet-zoom-anim')); };
// Each row's arrival time in its own place's zone, worked out from the trip itself.
const rowClocks = departure => [[0, sample.from.lng], ...sample.stops.map(s => [s.arriveAfterSeconds, s.lng]), [sample.totalSeconds, sample.to.lng]]
  .map(([seconds, lng]) => formatTime(departure + seconds * 1000, zoneAt(lng), { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + (LABEL[zoneAt(lng)] ? ` ${LABEL[zoneAt(lng)]}` : ''));
const calls = page => page.evaluate(() => ({ plan: window.__calls.plan.length, weather: window.__calls.weather.length }));
const rects = loc => loc.evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }));
const apart = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;

test('ui: weather: rows show each place\'s arrival time from the first load; the switch button changes the departure on screen, with no re-plan and no new weather request', async () => {
  const [first, better] = wxStormy.candidates;
  assert.equal(first.level, 'postpone'); assert.equal(first.better.departure, better.departure);
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, fixedNow: SIX, results: [{ result: sample }], weather: [{ result: wxStormy }] }, viewport);
    try {
      await planWithWeather(page);
      assert.equal(await text(page, '#wxSentence'), first.sentence);
      assert.match(first.sentence, /^Snow 174 mi past Gas 8 around 12:28 pm\. Leaving 3 hours later misses it\.$/);
      assert.equal(await text(page, '#wxSwitch'), 'Leave Mon 9:00 am instead');
      assert.match(await text(page, '#wxWhen'), /^LEAVING MON DEC 7 6:00 AM · ARRIVING 5:55 PM PST$/, 'arriving in Pacific time, labelled');
      const before = await page.locator('.stop .wxclock').allTextContents();
      assert.deepEqual(before, rowClocks(first.departure), 'each row\'s arrival time from the first load, in its own zone');
      assert.deepEqual(before, ['Mon 6:00 am', 'Mon 9:48 am', 'Mon 12:51 pm PST', 'Mon 5:06 pm PST', 'Mon 5:55 pm PST'], 'the second fuel stop on is in Pacific time, labelled; the start\'s zone is not');
      assert.deepEqual(await page.locator('.stop').evaluateAll(rs => rs.map(r => r.querySelectorAll('.wxclock').length)), [1, 1, 1, 1, 1], 'one time per row');
      if (phone) { await page.focus('#wxSwitch'); await page.keyboard.press('Enter'); } else await page.click('#wxSwitch');
      await page.waitForFunction(() => document.getElementById('wxSentence').textContent === 'Good to go. Dry roads the whole way · 40°F');
      assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(better.departure), 'the rows\' times move to the new departure');
      assert.deepEqual([await page.inputValue('#wxDay'), await page.inputValue('#wxTime')], ['2026-12-07', String(better.departure)], 'the picker shows the new departure');
      assert.equal(await page.isVisible('#wxSwitch'), false, 'nothing better than a clear departure');
      if (phone) assert.equal(await page.evaluate(() => document.activeElement.id), 'wxTime', 'the keyboard stays in the picker when the button goes');
      await idle(page);
      assert.deepEqual(await calls(page), { plan: 1, weather: 1 }, 'no re-plan and no new weather request');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

// The picker's half hours from `from` to `to` (ms), as it labels them in `zone`.
const halfHours = (from, to, zone = ZONE) => {
  const out = [];
  for (let t = from; t <= to; t += 30 * 60000) out.push(formatTime(t, zone).replace(/^12:00 pm$/, 'Noon'));
  return out;
};

test('ui: weather: picking a day and time changes the departure on screen, with no re-plan; a candidate asks nothing, any other half hour or Now asks the forecasts already fetched (#79); "Now" is first, the planning moment, the moment of choosing it again, and a stop re-plan keeps it; an arrival the next day says so, judged by the calendar where it arrives', async () => {
  await stopFixtures();
  // The real core over the stormy fake, with one forecast cache, so every Google request is counted.
  const requests = [], cache = createForecastCache();
  const realWeather = trip => weatherOver(trip, { weather: STORMY }, { twoZones: true, cache, requests });
  // The fake planner returns its fixture as it is; the real one copies the departure asked for (6:07 am, below) onto the trip.
  const { page, context, errors } = await open({ features: WEATHER_ON, fixedNow: SIX, results: [{ result: sample }, { result: { ...withStop, departure: new Date(SIX + 7 * 60000).toISOString() } }], stops: [{ result: stopsLunch }] }, DESKTOP, { realWeather });
  try {
    await planWithWeather(page);
    const fetched = requests.length;
    assert.ok(fetched > 0, 'the forecasts are fetched once');
    assert.equal(await page.locator('label[for="wxDay"]').textContent(), 'Leave on');
    assert.equal(await page.locator('label[for="wxTime"]').textContent(), 'At');
    assert.deepEqual(await page.locator('#wxDay option').allTextContents(), ['Mon Dec 7', 'Tue Dec 8', 'Wed Dec 9', 'Thu Dec 10', 'Fri Dec 11']);
    assert.deepEqual(await page.locator('#wxTime option').allTextContents(), ['Now', ...halfHours(SIX + 30 * 60000, mountain(23, 30))], 'Now, then every half hour still ahead today');
    assert.equal(Number(await page.inputValue('#wxTime')), SIX, 'Now is the default: the moment the trip was planned');
    assert.equal(await page.evaluate(() => window.__calls.weather[0]), new Date(SIX).toISOString(), 'and the weather is asked for it');
    assert.equal(SIX, wxStormy.defaultDeparture, 'the fixture: planned at the forecast\'s first candidate');
    const wed6 = Date.parse('2026-12-09T13:00:00Z'), wed3 = Date.parse('2026-12-09T22:00:00Z');
    // The stormy fixture is 40°F wherever it is clear, so a clear departure's sentence ends with that.
    const at = d => wxStormy.candidates.find(c => c.departure === d), shown = d => (at(d).level === 'clear' ? at(d).sentence.replace(/\.$/, ' · 40°F') : at(d).sentence);
    assert.deepEqual([wed6, wed3].map(d => at(d).level), ['clear', 'clear']);
    await page.selectOption('#wxDay', { label: 'Wed Dec 9' });
    await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(wed6));
    assert.equal(await text(page, '#wxSentence'), shown(wed6), 'a new day keeps the time of day');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(wed6));
    await page.focus('#wxTime');
    await page.selectOption('#wxTime', { label: '3:00 pm' });
    await page.waitForFunction(s => document.getElementById('wxSentence').textContent === s, shown(wed3));
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(wed3));
    assert.equal(await page.locator('.stop .wxclock').first().textContent(), 'Wed 3:00 pm');
    const thu = formatTime(wed3 + sample.totalSeconds * 1000, PACIFIC);
    assert.equal(thu, '2:55 am', 'the fixture arrives early on Thursday');
    assert.equal(await text(page, '#wxWhen'), `LEAVING WED DEC 9 3:00 PM · ARRIVING ${thu.toUpperCase()} PST NEXT DAY`);
    // Leaving Wed noon: 11:55 pm in Albany, already past midnight in Provo. Still the same day in Albany's own zone.
    const wed12 = Date.parse('2026-12-09T19:00:00Z'), late = wed12 + sample.totalSeconds * 1000;
    assert.deepEqual([formatTime(late, PACIFIC), formatTime(late, ZONE, { weekday: 'short' })], ['11:55 pm', 'Thu'], 'the fixture crosses midnight only in Provo');
    await page.selectOption('#wxTime', { label: 'Noon' });
    await page.waitForFunction(s => document.getElementById('wxSentence').textContent === s, shown(wed12));
    assert.equal(await text(page, '#wxWhen'), 'LEAVING WED DEC 9 NOON · ARRIVING 11:55 PM PST', 'the same day where it arrives');
    assert.equal(await page.locator('#wxDay option:checked').textContent(), 'Wed Dec 9', 'the picker keeps the chosen day');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'wxTime', 'focus stays on the control that was used');
    await idle(page);
    assert.deepEqual(await calls(page), { plan: 1, weather: 1 }, 'no re-plan and no new weather request for a candidate');

    // #79: every half hour of a later day, to 6 pm on the fifth, where the candidates end.
    const fri = Date.parse('2026-12-11T07:00:00Z'), fri6 = Date.parse('2026-12-12T01:00:00Z');
    await page.selectOption('#wxDay', { label: 'Wed Dec 9' });
    assert.deepEqual(await page.locator('#wxTime option').allTextContents(), halfHours(Date.parse('2026-12-09T07:00:00Z'), Date.parse('2026-12-10T06:30:00Z')), 'all day');
    await page.selectOption('#wxDay', { label: 'Fri Dec 11' });
    assert.deepEqual(await page.locator('#wxTime option').allTextContents(), halfHours(fri, fri6), 'the last day ends at 6:00 pm');
    assert.equal(fri6, wxStormy.candidates.at(-1).departure);
    // A half hour off the candidates: one weatherFor call, answered from the forecasts already fetched, with its own sentence.
    const mon730 = mountain(7, 30), want = (await realWeather({ ...sample, departure: new Date(mon730).toISOString() })).chosen;
    assert.ok(!wxStormy.candidates.some(c => c.departure === mon730), 'not a candidate');
    const fetchedNow = requests.length;
    await page.selectOption('#wxDay', { label: 'Mon Dec 7' });
    await page.selectOption('#wxTime', { label: '7:30 am' });
    await page.waitForFunction(s => document.getElementById('wxSentence').textContent === s, want.sentence);
    assert.match(want.sentence, /^Snow .* Leaving 1 hour 30 minutes later misses it\.$/);
    assert.equal(await text(page, '#wxSwitch'), 'Leave Mon 9:00 am instead', 'the better time is still a candidate');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(mon730));
    assert.equal(await text(page, '#wxWhen'), `LEAVING MON DEC 7 7:30 AM · ARRIVING ${formatTime(mon730 + sample.totalSeconds * 1000, PACIFIC).toUpperCase()} PST`);
    // Now again, 7 minutes later: leaving at that moment.
    const later = SIX + 7 * 60000;
    await page.clock.setFixedTime(later);
    await page.selectOption('#wxTime', { label: 'Now' });
    await page.waitForFunction(v => document.getElementById('wxTime').value === v && document.querySelector('.stop .wxclock').textContent === 'Mon 6:07 am', String(later));
    assert.equal(await page.locator('#wxTime option:checked').textContent(), 'Now');
    assert.equal(await text(page, '#wxSentence'), (await realWeather({ ...sample, departure: new Date(later).toISOString() })).chosen.sentence);
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(later));
    assert.deepEqual(await calls(page), { plan: 1, weather: 3 }, 'one weatherFor for each departure off the candidates');
    assert.deepEqual([requests.length, fetchedNow], [fetched, fetched], 'and not one request to Google, forecast or alerts, since the first');

    // A stop re-plan 20 minutes on keeps that Now: it is not now again.
    await page.clock.setFixedTime(SIX + 20 * 60000);
    await page.fill('#stopQuery', 'tacos'); await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
    await page.click(bestButton);
    await page.waitForFunction(() => window.__calls.weather.length === 4 && document.querySelector('.stopremove') && document.querySelector('#weather[data-state="ready"]'));
    assert.equal((await page.evaluate(() => window.__calls.plan))[1].departure, new Date(later).toISOString(), 'the re-plan carries it');
    assert.deepEqual([await page.inputValue('#wxTime'), await page.locator('#wxTime option:checked').textContent()], [String(later), 'Now']);
    assert.equal(await page.locator('.stop .wxclock').first().textContent(), 'Mon 6:07 am');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: weather: on a stormy trip, balloons over the start, each fuel stop, the destination and the worst moment; apart, on the map, icon and temperature only on a phone; a clear departure is quiet, with no balloons, legend or tags, and a stormy one brings them back', async () => {
  const pts = wxStormy.candidates[0].points;
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, fixedNow: SIX, results: [{ result: sample }], weather: [{ result: wxStormy }] }, viewport);
    try {
      await planWithWeather(page); await settled(page);
      const balloons = page.locator('.wxb');
      assert.equal(await balloons.count(), sample.stops.length + 3, 'start, 3 fuel stops, destination, and the snow 174 mi past Gas 8');
      const boxes = await rects(balloons), map = (await rects(page.locator('#map')))[0];
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        assert.ok(b.l >= map.l && b.r <= map.r && b.t >= map.t && b.b <= map.b, `balloon ${i + 1} runs off the map (${phone ? 'phone' : 'desktop'})`);
        for (let j = i + 1; j < boxes.length; j++) assert.ok(apart(b, boxes[j]), `balloon ${i + 1} overlaps balloon ${j + 1} (${phone ? 'phone' : 'desktop'})`);
      }
      const shown = pts.filter(p => p.kind !== 'sample' || p === pts.find(q => q.level === 'postpone'));
      assert.deepEqual(await page.locator('.wxb .wxb-temp').allTextContents(), shown.map(p => `${p.tempF}°F`), 'each balloon shows its point\'s temperature, along the route');
      assert.deepEqual(shown.map(p => p.tempF), [40, 40, 29, 38, 40, 40]);
      const start = balloons.filter({ hasText: 'Provo · start' });
      const snow = balloons.filter({ has: page.locator('.wxb-name', { hasText: '174 mi past Gas 8' }) });
      assert.equal(await snow.count(), 1, 'the worst moment gets its own balloon');
      assert.equal(await snow.locator('.wxb-temp').textContent(), '29°F');
      assert.ok(await snow.locator('.wxb-icon svg').count() === 1);
      if (!phone) {
        assert.equal(await start.locator('.wxb-time').textContent(), 'Mon 6:00 am');
        assert.equal(await start.locator('.wxb-cond').textContent(), 'Clear');
        assert.equal(await snow.locator('.wxb-time').textContent(), 'Mon 12:28 pm');
        assert.equal(await snow.locator('.wxb-cond').textContent(), 'Snow');
        assert.deepEqual(await balloons.locator('.wxb-name').allTextContents(), ['Provo · start', 'Gas 8 · fuel', '174 mi past Gas 8', 'Gas 8 · fuel', 'Gas 10 · fuel', 'Albany · arrive']);
        const times = await balloons.locator('.wxb-time').allTextContents();
        assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), times.filter((_, i) => i !== 2), 'each row\'s time matches its balloon, Pacific ones included');
      } else {
        for (const sel of ['.wxb-name', '.wxb-time', '.wxb-cond']) assert.equal(await page.locator(`.wxb ${sel}:visible`).count(), 0, `${sel} hidden at phone width`);
        assert.equal(await page.locator('.wxb .wxb-icon:visible').count(), 6, 'icon shown');
        assert.equal(await page.locator('.wxb .wxb-temp:visible').count(), 6, 'temperature shown');
      }
      // Mon 9 am is clear all the way: quiet. The sentence, its when-line and Google's source line stay; no balloons, no
      // legend, no row tags, no bad stretch. The rows keep their times.
      await page.click('#wxSwitch');
      await page.waitForFunction(() => document.querySelectorAll('.wxb').length === 0);
      const quiet = async () => ({
        shown: await Promise.all(['#wxVerdict', '#wxWhen', '#wxSentence', '#wxSource', '.wxlegend'].map(sel => page.isVisible(sel))),
        drawn: await Promise.all(['.wxb', '.stop .wxtag', 'path.wx-route'].map(sel => page.locator(sel).count())), clocks: await page.locator('.stop .wxclock').count(),
      });
      assert.deepEqual(await quiet(), { shown: [true, true, true, true, false], drawn: [0, 0, 0], clocks: sample.stops.length + 2 }, 'a clear trip is quiet');
      assert.equal(await text(page, '#wxSentence'), 'Good to go. Dry roads the whole way · 40°F', 'its temperature, one figure when low and high are the same');
      // Back to Now, Mon 6:00 am: the storm brings it all back.
      await page.selectOption('#wxTime', { label: 'Now' });
      await page.waitForFunction(n => document.querySelectorAll('.wxb').length === n, sample.stops.length + 3);
      assert.deepEqual(await quiet(), { shown: [true, true, true, true, true], drawn: [sample.stops.length + 3, sample.stops.length + 2, 5], clocks: sample.stops.length + 2 }, 'balloons, a tag on every row and both stretches (casing and colour each, and the postpone mark) come back');
      assert.deepEqual(await calls(page), { plan: 1, weather: 1 });
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

test('ui: weather: a clear trip ends its sentence with the low and high temperature at the hours you pass each point, following the departure; none without temperatures', async () => {
  // Clear all the way; hour i of the forecast is 20.4 + 2(i mod 24) °F everywhere, with no temperature in hours 48 to 71
  // (Wed 5 am to Thu 5 am in Provo).
  const MILD = (_, i) => ({ tempF: i >= 48 && i < 72 ? null : 20.4 + 2 * (i % 24) });
  const wxMild = await weatherOver(sample, { weather: MILD });
  const at = d => wxMild.candidates.find(c => c.departure === d);
  const wed9 = Date.parse('2026-12-09T16:00:00Z'), fri12 = Date.parse('2026-12-11T19:00:00Z');
  assert.deepEqual([SIX, NINE, wed9, fri12].map(d => at(d).level), ['clear', 'clear', 'clear', 'clear']);
  // Leaving 6 am the trip runs from forecast hour 1 to 13: 22–46°F, though the forecast at those points runs from 20 to 66.
  const temps = d => at(d).points.map(p => p.tempF);
  assert.deepEqual([Math.min(...temps(SIX)), Math.max(...temps(SIX))], [22.4, 46.4], 'the fixture');
  assert.ok(temps(wed9).every(t => t == null), 'the fixture: no temperatures leaving Wed 9 am');
  assert.equal(at(fri12).sentence, 'Good to go. Dry roads the whole way. A forecast this far ahead is less certain.', 'the fixture: Friday is far ahead');
  const { page, context, errors } = await open({ phone: true, features: WEATHER_ON, fixedNow: SIX, results: [{ result: sample }], weather: [{ result: wxMild }] }, PHONE);
  const sentence = s => page.waitForFunction(x => document.getElementById('wxSentence').textContent === x, s);
  try {
    await planWithWeather(page); await settled(page);
    assert.equal(await text(page, '#wxSentence'), 'Good to go. Dry roads the whole way · 22–46°F');
    await page.selectOption('#wxTime', { label: '9:00 am' });
    await sentence('Good to go. Dry roads the whole way · 28–52°F'); // a later departure, a later range
    await page.selectOption('#wxDay', { label: 'Wed Dec 9' });
    await sentence('Good to go. Dry roads the whole way.'); // no temperature where no forecast has one
    // Far ahead: the range follows "the whole way", before the note.
    await page.selectOption('#wxDay', { label: 'Fri Dec 11' });
    await page.selectOption('#wxTime', { label: 'Noon' });
    await sentence('Good to go. Dry roads the whole way · 34–58°F. A forecast this far ahead is less certain.');
    assert.deepEqual(await calls(page), { plan: 1, weather: 1 });
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: weather: the bad stretch is drawn thick in its level\'s colour, each stop row gains one tag, Google\'s source line shows, keyboard reaches it all, nothing overflows a phone', async () => {
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, fixedNow: SIX, results: [{ result: sample }], weather: [{ result: wxStormy }] }, viewport);
    try {
      await planWithWeather(page);
      const base = await page.locator('path.leaflet-interactive[stroke="#216451"]').getAttribute('stroke-width');
      const stretch = async cls => page.locator(`path.wx-route.${cls}`).evaluateAll(ps => ps.map(p => ({ stroke: p.getAttribute('stroke'), width: Number(p.getAttribute('stroke-width')), dash: p.getAttribute('stroke-dasharray'), d: p.getAttribute('d').length })));
      const postpone = await stretch('wx-postpone'), some = await stretch('wx-some');
      assert.deepEqual(postpone.map(p => [p.stroke, p.width]), [['#7a2e1f', 11]], 'one postpone stretch, dark red');
      assert.deepEqual(some.map(p => [p.stroke, p.width]), [['#e9a23b', 11]], 'one some-weather stretch, amber');
      assert.ok(postpone[0].width > Number(base) && postpone[0].d > 10 && some[0].d > 10, 'thicker than the route line, and really drawn');
      assert.equal(await page.locator('path.wx-route.wx-mark').getAttribute('stroke-dasharray'), '5 7', 'postpone also carries a dashed mark, not hue alone');
      assert.deepEqual(await page.locator('.wxlegend li').allTextContents(), ['Clear when you get there', 'Some weather', 'Bad enough to postpone']);
      const tags = await page.locator('.stop .wxtag').allTextContents();
      assert.equal(await page.locator('.stop').count(), sample.stops.length + 2, 'no new rows');
      assert.deepEqual(tags, ['Clear · 40°F', 'Clear · 40°F', 'Rain · 38°F', 'Clear · 40°F', 'Clear · 40°F'], 'one tag per row: condition and temperature');
      assert.deepEqual(await page.locator('.stop').evaluateAll(rs => rs.map(r => r.querySelectorAll('.wxtag').length)), [1, 1, 1, 1, 1]);
      assert.match(await page.locator('.stop .wxtag').nth(2).getAttribute('class'), /\blvl-some\b/);
      assert.equal(await text(page, '#wxSource'), 'Source: Includes weather data from Google');
      assert.equal(await page.isVisible('#wxSource'), true);
      // Keyboard: Tab from the Plan button reaches the day, the time and the switch button, in that order.
      await page.focus('#submit');
      const reached = [];
      for (let i = 0; i < 8 && !reached.includes('wxSwitch'); i++) { await page.keyboard.press('Tab'); reached.push(await page.evaluate(() => document.activeElement.id)); }
      assert.deepEqual(reached.filter(id => id.startsWith('wx')), ['wxDay', 'wxTime', 'wxSwitch']);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `page fits the width (overflow ${overflow}px)`);
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

test('ui: weather: some weather shows the sentence, the legend, balloons only where it isn\'t clear (the start and the arrival too) and tags only on rows that aren\'t clear', async () => {
  // The stormy trip without its snow: leaving Mon 6 am, rain at the second fuel stop and on the road just before it.
  const RAIN = ({ lng }, i) => (between(lng, -119.7, -118.8) && i >= 8 && i <= 10 ? { precipType: 'RAIN', precipPercent: 80, tempF: 38, condition: 'Rain' } : {});
  const wxSome = await weatherOver(sample, { weather: RAIN }, { twoZones: true }), chosen = wxSome.candidates[0];
  assert.equal(chosen.level, 'some');
  assert.deepEqual(['start', 'destination'].map(k => chosen.points.find(p => p.kind === k).level), ['clear', 'clear'], 'the fixture: the start and the arrival are clear');
  const { page, context, errors } = await open({ features: WEATHER_ON, fixedNow: SIX, results: [{ result: sample }], weather: [{ result: wxSome }] });
  try {
    await planWithWeather(page); await settled(page);
    assert.equal(await text(page, '#wxSentence'), chosen.sentence);
    assert.equal(await text(page, '#wxSwitch'), 'Leave Mon 9:00 am instead');
    for (const sel of ['#wxVerdict', '.wxlegend', '#wxSource']) assert.equal(await page.isVisible(sel), true, `${sel} shown`);
    assert.deepEqual(await page.locator('.wxb .wxb-name').allTextContents(), ['224 mi past Gas 8', 'Gas 8 · fuel'], 'the worst moment and the rainy fuel stop; no clear start, fuel stop or arrival');
    assert.deepEqual(await page.locator('.wxb .wxb-cond').allTextContents(), ['Rain', 'Rain']);
    assert.deepEqual(await page.locator('.stop').evaluateAll(rs => rs.map(r => r.querySelectorAll('.wxtag').length)), [0, 0, 1, 0, 0], 'a tag only on the rainy row');
    assert.equal(await page.locator('.stop .wxtag').textContent(), 'Rain · 38°F');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(chosen.departure), 'every row keeps its time');
    assert.equal(await page.locator('path.wx-route.wx-some').count(), 1, 'the rainy stretch drawn');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: weather: no forecast shows "No forecast yet", a partial failure names the gap, a total failure says so plainly; the fuel plan always shows first, and clearing removes it all', async () => {
  const { page, context, errors } = await open({
    features: WEATHER_ON, fixedNow: SIX, weatherDelayMs: 400,
    results: [{ result: sample }, { result: sample }, { result: sample }, { error: 'Route failed' }],
    weather: [{ result: wxPartial }, { result: wxTotal }, { error: 'The weather service did not answer.' }],
  });
  try {
    // Weather never delays the plan: the rows are there while the weather is still on its way.
    await fill(page); await page.click('#submit');
    await page.waitForSelector('.stop .legtime');
    assert.equal(await page.getAttribute('#weather', 'data-state'), 'loading');
    await page.waitForSelector('#weather[data-state="ready"]');
    assert.equal(wxPartial.candidates[0].level, 'unknown');
    // Not knowing isn't quiet: like some weather, a balloon and a tag wherever it isn't clear, and the legend.
    assert.deepEqual(await page.locator('.stop').evaluateAll(rs => rs.map(r => r.querySelectorAll('.wxtag').length)), [0, 0, 1, 0, 0], 'a tag only on the fuel stop with no forecast');
    assert.equal(await page.locator('.stop .wxtag').textContent(), 'No forecast yet');
    assert.match(await page.locator('.stop .wxtag').getAttribute('class'), /\blvl-unknown\b/);
    const gap = page.locator('.wxb', { has: page.locator('.wxb-name', { hasText: 'Gas 8 · fuel' }) });
    assert.equal(await gap.locator('.wxb-cond').textContent(), 'No forecast yet');
    assert.equal(await page.locator('.wxb-cond', { hasText: /^Clear$/ }).count(), 0, 'no balloon where it is clear; the gap is never shown as clear');
    assert.equal(await page.isVisible('.wxlegend'), true);
    assert.equal(await text(page, '#wxNote'), 'No forecast yet at mile 550 and at mile 650. ' + wxPartial.alertsNote);
    assert.match(wxPartial.alertsNote, /couldn't be checked at mile 600, between mile 800 and 880/);
    assert.equal(await text(page, '#wxSentence'), wxPartial.candidates[0].sentence);

    for (const message of [wxTotal.message, 'Weather forecasts are not available for this trip right now.']) {
      await page.click('#submit');
      await page.waitForSelector('#weather[data-state="failed"]');
      assert.equal(await text(page, '#wxMessage'), message, 'one plain message');
      for (const sel of ['#wxVerdict', '.wxlegend', '#wxSource']) assert.equal(await page.isVisible(sel), false, `${sel} hidden on a total failure`);
      assert.equal(await page.isVisible('#wxPicker'), true, 'the departure stays on a total failure (#65)');
      assert.equal(await page.locator('.wxb, .wxtag, .wx-route').count(), 0, 'no weather drawn');
      assert.equal(await page.locator('.stop .wxclock').count(), sample.stops.length + 2, 'each row keeps its time');
      assert.equal(await page.locator('.stop').count(), sample.stops.length + 2, 'the fuel plan still shows');
      assert.equal(await text(page, '#count'), String(sample.stops.length));
    }
    assert.match(wxTotal.message, /^Weather forecasts are not available for this trip right now\./);

    await page.click('#submit'); await page.waitForSelector('#status.error'); // a failed plan clears the results
    assert.equal(await page.isVisible('#weather'), false);
    assert.equal(await page.locator('.wxb, .wxtag, .wxclock, .wx-route').count(), 0, 'cleared: nothing of the weather is left');
    assert.equal(await page.evaluate(() => window.__calls.weather.length), 3);
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: weather: with the daily weather limit reached, Leave on and At stay, from loading on, and still set the trip\'s times: the rows\' times, the stops search and a stop re-plan follow them (#65)', async () => {
  await stopFixtures();
  // Google's per-day 429, as Bobby hit it on his phone: no forecast at all.
  const quota = async () => jsonResponse(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric \'Weather API - Forecast Hours Usage\' and limit \'Weather API - Forecast Hours Usage per day\' of service \'weather.googleapis.com\' for consumer \'project_number:000000000000\'.' } });
  const wxDaily = await weatherFor(sample, { apiKey: 'k', fetchImpl: quota, now: WX_NOW, sleep: async () => {}, cache: createForecastCache() });
  assert.match(wxDaily.message, /daily limit of weather requests/);
  // Without a forecast the times are in this device's zone, here the start's own.
  const clocks = (trip, departure) => [0, ...trip.stops.map(s => s.arriveAfterSeconds), trip.totalSeconds]
    .map(seconds => formatTime(departure + seconds * 1000, ZONE, { weekday: 'short', hour: 'numeric', minute: '2-digit' }));
  // Planned Mon 10:30 am: Now, then today's half hours from 11:00 am.
  const PLANNED = mountain(10, 30), NOON = mountain(12, 0), MON3 = mountain(15, 0), wed3 = Date.parse('2026-12-09T22:00:00Z'), WED3_ISO = new Date(wed3).toISOString();
  // The planner copies the asked departure onto the trip (trip.js); the fake planner returns its fixture as it is.
  const { page, context, errors } = await open({ phone: true, features: WEATHER_ON, timezoneId: ZONE, fixedNow: PLANNED, weatherDelayMs: 2000, results: [{ result: sample }, { result: { ...withStop, departure: WED3_ISO } }], weather: [{ result: wxDaily }], stops: [{ result: stopsLunch }] }, PHONE);
  try {
    await fill(page); await page.click('#submit');
    await page.waitForSelector('.stop .legtime');
    assert.equal(await page.getAttribute('#weather', 'data-state'), 'loading');
    assert.equal(await page.isVisible('#wxPicker'), true, 'the departure is there while the weather loads');
    assert.deepEqual(await page.locator('#wxDay option').allTextContents(), ['Mon Dec 7', 'Tue Dec 8', 'Wed Dec 9', 'Thu Dec 10', 'Fri Dec 11']);
    assert.deepEqual(await page.locator('#wxTime option').allTextContents(), ['Now', ...halfHours(mountain(11, 0), mountain(23, 30))], 'today\'s past times are not offered');
    assert.equal(Number(await page.inputValue('#wxTime')), PLANNED, 'Now: the moment the trip was planned');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), clocks(sample, PLANNED), 'each row\'s time from the trip itself');
    await page.selectOption('#wxTime', { label: 'Noon' });
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), clocks(sample, NOON), 'another time moves them');
    const search = async n => { await page.click('#stopFind'); await page.waitForFunction(k => window.__calls.stops.length === k, n); return (await stopRequests(page)).at(-1); };
    await page.waitForSelector('#addStop:not([hidden])');
    assert.equal(await page.isVisible('#stopZone'), false, 'while the forecast may still come, no note about this phone\'s zone');
    await page.fill('#stopQuery', 'tacos'); await page.selectOption('#stopTime', String(mountain(12, 30)));
    assert.deepEqual(await search(1), { query: 'tacos', at: mountain(12, 30), departure: NOON, minutes: 45 }, 'the stops search leaves at the time on screen, not when the trip was planned');
    // A time picked while the weather loads survives the failure.
    await page.selectOption('#wxTime', { label: '3:00 pm' });
    await page.waitForFunction(() => document.querySelector('.stop .wxclock').textContent === 'Mon 3:00 pm');
    assert.equal(await page.getAttribute('#weather', 'data-state'), 'loading', 'searched and picked while the weather loads');
    await page.waitForSelector('#weather[data-state="failed"]');
    assert.equal(await page.isVisible('#wxPicker'), true, 'and stays when the weather fails');
    assert.equal(Number(await page.inputValue('#wxTime')), MON3, 'the time picked while loading is kept');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), clocks(sample, MON3), 'and the rows keep its times');
    assert.equal(await text(page, '#wxMessage'), wxDaily.message);
    assert.equal(await text(page, '#stopZone'), 'Times are in this phone\'s time zone; weather isn\'t available to work out local times.', 'the daily limit: said once, in the stops box');
    assert.equal(await page.isVisible('#stopZone'), true);
    assert.equal(await page.evaluate(() => !!(document.getElementById('wxPicker').compareDocumentPosition(document.getElementById('wxMessage')) & Node.DOCUMENT_POSITION_FOLLOWING)), true, 'the limit message is under the picker');
    for (const sel of ['#wxVerdict', '.wxlegend', '#wxSource']) assert.equal(await page.isVisible(sel), false, `${sel} hidden without a forecast`);
    assert.equal(await page.locator('.wxb, .wxtag, .wx-route').count(), 0, 'no weather drawn');

    await page.selectOption('#wxDay', { label: 'Wed Dec 9' });
    await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(wed3));
    assert.deepEqual(await page.locator('#wxTime option').allTextContents(), halfHours(Date.parse('2026-12-09T00:00:00-07:00'), Date.parse('2026-12-09T23:30:00-07:00')), 'every half hour on a later day');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), clocks(sample, wed3), 'a new day keeps the time of day and moves the rows\' times');
    assert.equal(await text(page, '#wxMessage'), wxDaily.message, 'the message stays under the picker');

    // The stops search window follows the departure on screen (#48): leaving Wed 3:00 pm, only Wed 6:30 pm is on the road.
    await page.waitForFunction(() => document.getElementById('stopTime').options.length === 1);
    assert.deepEqual(await page.locator('#stopTime option').allTextContents(), ['Wed 6:30 pm']);
    assert.deepEqual(await search(2), { query: 'tacos', at: Date.parse('2026-12-10T01:30:00Z'), departure: wed3, minutes: 45 }, 'and follows a new one');
    assert.deepEqual(await calls(page), { plan: 1, weather: 1 }, 'no re-plan and no new weather request');

    // A stop re-plan, with the weather still failing, keeps the departure on screen.
    await page.waitForSelector('.stopadd'); await page.locator('.stopadd').first().click();
    await page.waitForFunction(() => window.__calls.weather.length === 2 && document.querySelector('.stopremove') && !document.querySelector('.wxhold') && document.querySelector('#weather[data-state="failed"]'));
    assert.equal((await page.evaluate(() => window.__calls.plan))[1].departure, WED3_ISO, 'the re-plan carries the departure');
    assert.deepEqual(await page.evaluate(() => window.__calls.weather), [new Date(PLANNED).toISOString(), WED3_ISO]);
    assert.equal(Number(await page.inputValue('#wxTime')), wed3, 'the picker keeps Wed 3:00 pm after the re-plan');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), clocks(withStop, wed3), 'the new trip\'s rows at that departure, the stop\'s row included');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: stops: with the weather on, the "Around" times and the search follow the departure picked on screen, a stop re-plan keeps it, and the added stop gets its time, and on a stormy departure its own balloon and weather tag', async () => {
  await stopFixtures();
  const wxWithStop = await weatherOver(withStop, { weather: STORMY }, { twoZones: true });
  const wed9 = Date.parse('2026-12-09T16:00:00Z'); // a new day keeps the time of day
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    // A device far from the trip, so only the forecast's zone can give Mountain times.
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, timezoneId: 'Asia/Tokyo', fixedNow: SIX, results: [{ result: sample }, { result: withStop }], weather: [{ result: wxStormy }, { result: wxWithStop }, { result: wxStormy }, { result: wxWithStop }], stops: [{ result: stopsLunch }] }, viewport);
    try {
      await planWithWeather(page); await page.waitForSelector('#addStop:not([hidden])');
      // The clock where you'll be (5.7). Leaving 6:00 am, the zone line is about 1:31 pm Mountain, 12:31 pm Pacific: 1:30 pm is
      // read twice, in Mountain and an hour later in Pacific, and is its first moment (unlabelled); 6:30 pm Mountain is 5:30 pm
      // where you are, and 6:30 pm Pacific is after you arrive at 5:55 pm, so it is gone.
      await page.waitForFunction(() => document.getElementById('stopTime').options.length === 3);
      assert.deepEqual(await page.locator('#stopTime option').allTextContents(), ['11:30 am', '12:30 pm', '1:30 pm']);
      // At 12:30 pm you'll be in America/Boise: a different name, Mountain's offset, so no label.
      const pts0 = wxStormy.candidates[0].points, at1230 = pts0.reduce((b, p) => (Math.abs(p.secondsFromStart - 6.5 * 3600) < Math.abs(b.secondsFromStart - 6.5 * 3600) ? p : b));
      assert.equal(at1230.localZone, BOISE, 'the fixture puts 12:30 pm in America/Boise');
      assert.equal(await page.isVisible('#stopZone'), false, 'with a forecast, no note about this device\'s zone');
      await page.click('#wxSwitch'); // Mon 9:00 am
      await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(NINE));
      await page.fill('#stopQuery', 'tacos'); await page.selectOption('#stopTime', { label: '12:30 pm' });
      await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      assert.deepEqual(await stopRequests(page), [{ query: 'tacos', at: mountain(12, 30), departure: NINE, minutes: 45 }], 'searched for 12:30 pm Mountain, leaving at the 9:00 am on screen');
      await page.locator('.stopadd').first().click();
      await page.waitForFunction(() => window.__calls.weather.length === 2 && document.querySelector('.stopremove') && document.querySelector('#weather[data-state="ready"]'));
      await settled(page);
      assert.equal((await page.evaluate(() => window.__calls.plan))[1].departure, NINE_ISO, 'the re-plan carries the departure');
      assert.deepEqual(await page.evaluate(() => window.__calls.weather), [new Date(SIX).toISOString(), NINE_ISO], 'the first asks for Now, the moment the trip was planned');
      assert.equal(await page.inputValue('#wxTime'), String(NINE), 'the picker keeps Mon 9:00 am after the re-plan');
      assert.match(await text(page, '#wxWhen'), /^LEAVING MON DEC 7 9:00 AM · /);
      const chosen = wxWithStop.candidates.find(c => c.departure === NINE), sp = chosen.points.find(p => p.kind === 'stop');
      const clock = formatTime(NINE + sp.secondsFromStart * 1000, ZONE, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      assert.equal(clock, 'Mon 12:25 pm');
      const row = page.locator('.stop', { has: page.locator('.stopremove') });
      assert.equal(await row.locator('.wxclock').textContent(), clock, 'the stop\'s row has its arrival time');
      // 9:00 am is clear: quiet, so a time on every row but no tags and no balloons.
      assert.deepEqual(await page.locator('.stop').evaluateAll(rs => rs.map(r => [r.querySelectorAll('.wxclock').length, r.querySelectorAll('.wxtag').length])), withStop.stops.concat([0, 0]).map(() => [1, 0]), 'one time and no tag on every row');
      assert.equal(await page.locator('.wxb').count(), 0, 'no balloons on a clear trip');
      // #78: leaving at 6:00 am (Now) moves it 3 hours: the sheet asks, its time on the clock where it is, as the row's; Escape
      // goes back to 9:00 am.
      assert.equal(await row.locator('.stopmine').textContent(), 'You added this');
      await page.selectOption('#wxTime', { label: 'Now' });
      await page.waitForSelector('#stopSheet[open]');
      assert.equal(await text(page, '#stopSheetTitle'), 'Your lunch stop no longer fits its time');
      assert.deepEqual(await page.locator('.stopsheet-card').evaluateAll(cs => cs.map(c => c.innerText.split(/\n+/))), [['Popular Tacos · Town popular, ID', 'Now 9:25 am, 3h 26m into the trip.', 'You picked it for around 12:30 pm.']], 'one day: no weekdays');
      assert.equal(await row.locator('.wxclock').textContent(), 'Mon 9:25 am', 'the same time as the row\'s');
      await page.keyboard.press('Escape');
      await page.waitForFunction(v => document.getElementById('wxTime').value === v && !document.querySelector('#stopSheet[open]'), String(NINE));
      // Another departure on screen: the times follow it (leaving Wed 3:00 pm, only Wed 6:30 pm is on the road), and the
      // results found for 9:00 am go. Kept when asked, the stop is not asked about again.
      await page.selectOption('#wxDay', { label: 'Wed Dec 9' });
      await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(wed9));
      await page.waitForSelector('#stopSheet[open]');
      assert.deepEqual(await page.locator('.stopsheet-card').evaluateAll(cs => cs.map(c => c.innerText.split(/\n+/))), [['Popular Tacos · Town popular, ID', 'Now Wed 12:25 pm, 3h 26m into the trip.', 'You picked it for around Mon 12:30 pm.']], 'two days: weekdays');
      await page.click('#stopKeep');
      assert.equal(await row.locator('.stopmine').textContent(), 'You added this · kept for the place');
      await page.selectOption('#wxTime', { label: '3:00 pm' });
      await page.waitForFunction(() => document.getElementById('stopTime').options.length === 1);
      assert.deepEqual(await page.locator('#stopTime option').allTextContents(), ['Wed 6:30 pm']);
      assert.equal(await page.isVisible('#stopSheet'), false, 'kept: not asked again');
      assert.equal(await page.isVisible('#stopResults'), false, 'results for another departure are gone');
      assert.deepEqual(await calls(page), { plan: 2, weather: 2 });
      // The weather's "Leave … instead" is a leave-time change too (#78): removed, then added again leaving Mon 6:00 am (Now),
      // the stop moves 3 hours when the button switches to 9:00 am, and the sheet asks; Escape brings back Now.
      await page.locator('.stop .stopremove').click();
      await page.waitForFunction(() => !document.querySelector('.stopremove') && window.__calls.weather.length === 3 && document.querySelector('#weather[data-state="ready"]'));
      await page.selectOption('#wxDay', { label: 'Mon Dec 7' }); await page.selectOption('#wxTime', { label: 'Now' });
      await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(SIX));
      await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      await page.locator('.stopadd').first().click();
      await page.waitForFunction(() => window.__calls.weather.length === 4 && document.querySelector('.stopremove') && document.querySelector('#weather[data-state="ready"]'));
      assert.equal(await page.isVisible('#stopSheet'), false);
      assert.equal(await text(page, '#wxSwitch'), 'Leave Mon 9:00 am instead');
      // Leaving 6:00 am is stormy: the added stop gets its own balloon and tag with the rest.
      await settled(page);
      const at6 = wxWithStop.candidates.find(c => c.departure === SIX), sp6 = at6.points.find(p => p.kind === 'stop');
      assert.equal(at6.level, 'postpone');
      assert.deepEqual(await page.locator('.stop').evaluateAll(rs => rs.map(r => [r.querySelectorAll('.wxclock').length, r.querySelectorAll('.wxtag').length])), withStop.stops.concat([0, 0]).map(() => [1, 1]), 'one time and one tag on every row');
      assert.equal(await row.locator('.wxtag').textContent(), `Clear · ${sp6.tempF}°F`, 'the stop\'s own tag');
      assert.equal(await page.locator('.wxb').count(), withStop.stops.length + 3, 'a balloon for the start, the stop, each fuel stop, the end and the snow');
      const boxes = await rects(page.locator('.wxb'));
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(apart(boxes[i], boxes[j]), `balloon ${i + 1} overlaps balloon ${j + 1}`);
      if (!phone) {
        assert.deepEqual(await page.locator('.wxb .wxb-name').allTextContents(), ['Provo · start', 'Popular Tacos · stop', 'Gas 8 · fuel', '129 mi past Gas 8', 'Gas 8 · fuel', 'Gas 10 · fuel', 'Albany · arrive']);
        assert.equal(await page.locator('.wxb', { hasText: 'Popular Tacos · stop' }).locator('.wxb-time').textContent(), await row.locator('.wxclock').textContent(), 'its own balloon, at its row\'s time');
      }
      await page.click('#wxSwitch');
      await page.waitForSelector('#stopSheet[open]');
      assert.deepEqual(await page.locator('.stopsheet-card').evaluateAll(cs => cs.map(c => c.innerText.split(/\n+/))), [['Popular Tacos · Town popular, ID', 'Now 12:25 pm, 3h 26m into the trip.', 'You picked it for around 12:30 pm.']]);
      await page.keyboard.press('Escape');
      await page.waitForFunction(v => document.getElementById('wxTime').value === v && !document.querySelector('#stopSheet[open]'), String(SIX));
      assert.equal(await page.locator('#wxTime option:checked').textContent(), 'Now', 'back to Now');
      assert.deepEqual(await calls(page), { plan: 2, weather: 4 }, 'from the recent trips; Go back asks nothing');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

// ---------- open when you get there (plan 9.2): it needs the departure picker, so it sits with the weather ----------
test('ui: open when you get there: a fuel stop row with listed hours says open, or closed and when it opens in its own time, for the departure chosen above the map, which changes it with no re-plan; a closed row offers one re-plan for that departure, which finds an open station or says none is nearby; hours not listed and the switch off say nothing', async () => {
  // Planned at 9 am, no departure asked for: Gas 8 (open all day) twice, then Gas 10 (5 am to 10 pm Mountain) about 9 pm.
  // The first stop's hours are taken away, as if not listed.
  const fake = stationHours => fakeGoogle({ stationHours }).fetchImpl, NOON = mountain(12, 0), NOON_ISO = new Date(NOON).toISOString();
  const planned = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fake(MIXED_HOURS), now: NINE });
  assert.deepEqual(planned.stops.map(s => s.name), ['Gas 8', 'Gas 8', 'Gas 10']);
  const trip = { ...planned, stops: planned.stops.map((s, i) => (i ? s : { ...s, currentOpeningHours: undefined, utcOffsetMinutes: undefined })) };
  // Find an open station: re-planned for noon, the planner passes over Gas 10 for a Gas 8 open all day. With every station
  // 5 am to 10 pm there is none to pass to, and Gas 10 stays.
  const openOne = await planFullTrip({ ...INPUT, departure: NOON_ISO }, { apiKey: 'k', fetchImpl: fake(MIXED_HOURS), now: NINE });
  assert.deepEqual(openOne.stops.map(s => s.name), ['Gas 8', 'Gas 8', 'Gas 8']);
  const shut = () => daily(5, 22), stuck = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fake(shut), now: NINE });
  const stuckAgain = await planFullTrip({ ...INPUT, departure: NOON_ISO }, { apiKey: 'k', fetchImpl: fake(shut), now: NINE });
  assert.deepEqual(stuckAgain.stops.map(s => s.name), ['Gas 8', 'Gas 8', 'Gas 10']);
  const lines = page => page.locator('.stop').evaluateAll(rows => rows.map(r => {
    const x = r.querySelector('.openhours'), find = r.querySelector('.openfind');
    const color = getComputedStyle(x || r).color;
    return x && [x.textContent, color === getComputedStyle(r.querySelector('.help')).color ? 'meta line' : color, ...(find ? [find.textContent] : [])];
  }));
  // Open: in the row's meta line style; closed: in the error colour (#a63f26, as #status.error), with its button.
  const OPEN = ['open when you get there', 'meta line'], CLOSED = ['closed when you get there · opens 5:00 am', 'rgb(166, 63, 38)', 'Find an open station'];
  const NONE = ['closed when you get there · opens 5:00 am · no open station nearby', 'rgb(166, 63, 38)'];
  const atNine = await planFullTrip({ ...INPUT, departure: NINE_ISO }, { apiKey: 'k', fetchImpl: fake(MIXED_HOURS), now: NINE });
  assert.deepEqual(atNine.stops.map(s => s.name), ['Gas 8', 'Gas 8', 'Gas 10']);
  const results = [trip, openOne, trip, atNine, stuck, stuckAgain].map(result => ({ result }));
  const { page, context, errors } = await open({ features: { weather: true, stops: false, openHours: true }, fixedNow: NINE, results, weather: [{ error: 'No weather in this test.' }] });
  const plans = () => page.evaluate(() => window.__calls.plan.map(p => p.departure || null));
  try {
    await page.evaluate(() => document.addEventListener('fuelway:planned', e => { window.__shown = e.detail; }));
    await planWithWeather(page);
    assert.deepEqual(await lines(page), [null, null, OPEN, OPEN, null], 'leaving now (9 am): open; hours not listed: nothing');
    await page.selectOption('#wxTime', String(NOON)); // by value: the labels are in this device's zone
    assert.deepEqual(await lines(page), [null, null, OPEN, CLOSED, null], 'leaving at noon, Gas 10 is reached after 10 pm');
    await page.selectOption('#wxTime', { label: 'Now' });
    assert.deepEqual(await lines(page), [null, null, OPEN, OPEN, null]);
    await idle(page);
    assert.deepEqual(await plans(page), [null], 'no re-plan');

    await page.selectOption('#wxTime', String(NOON));
    await page.locator('.openfind').evaluate(b => { b.click(); b.click(); }); // a double click
    await page.waitForFunction(() => window.__calls.plan.length >= 2 && !document.querySelector('#planner button:disabled'));
    await idle(page);
    assert.deepEqual(await plans(page), [null, NOON_ISO], 'one re-plan, for the departure chosen');
    assert.deepEqual(await lines(page), [null, OPEN, OPEN, OPEN, null], 'an open Gas 8 in place of Gas 10');
    assert.equal(await page.inputValue('#wxTime'), String(NOON), 'the departure stays chosen');

    // #106: another departure, then a food stop added and removed (as stops.js asks: { extraStops, departure }). Removing it
    // plans for that departure, not the noon trip from the recent trips; the same departure again reuses its trips.
    await page.selectOption('#wxTime', { label: 'Now' });
    const replan = d => page.evaluate(x => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: x })), d)
      .then(() => page.waitForFunction(() => !document.querySelector('#planner button:disabled'))).then(() => idle(page));
    const shown = () => page.evaluate(() => window.__shown.stops.map(s => s.name));
    const food = [{ id: 'p1', name: 'Taco Place' }];
    await replan({ extraStops: food, departure: NINE_ISO });
    await replan({ extraStops: [], departure: NINE_ISO });
    assert.deepEqual(await plans(page), [null, NOON_ISO, NINE_ISO, NINE_ISO], 'removing the stop plans for the departure now chosen');
    assert.deepEqual(await shown(), ['Gas 8', 'Gas 8', 'Gas 10'], 'the stations for that departure');
    await replan({ extraStops: food, departure: NINE_ISO });
    await replan({ extraStops: [], departure: NINE_ISO });
    assert.equal((await plans(page)).length, 4, 'the same departure: both trips from the recent trips');
    assert.deepEqual(await shown(), ['Gas 8', 'Gas 8', 'Gas 10']);

    await planWithWeather(page);
    await page.selectOption('#wxTime', String(NOON));
    assert.deepEqual(await lines(page), [null, OPEN, OPEN, CLOSED, null]);
    await page.focus('.openfind');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__calls.plan.length >= 6 && !document.querySelector('#planner button:disabled'));
    await idle(page);
    assert.deepEqual((await plans(page)).slice(4), [null, NOON_ISO]);
    assert.deepEqual(await lines(page), [null, OPEN, OPEN, NONE, null], 'no open station nearby: no button that cannot help');
    await page.selectOption('#wxTime', String(mountain(12, 30)));
    assert.deepEqual(await lines(page), [null, OPEN, OPEN, CLOSED, null], 'another departure: the button again');
    assert.equal((await plans(page)).length, 6);
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
  const off = await open({ features: { weather: true, stops: false, openHours: false }, fixedNow: NINE, results: [{ result: trip }], weather: [{ error: 'No weather in this test.' }] });
  try {
    await planWithWeather(off.page);
    await off.page.selectOption('#wxTime', String(mountain(12, 0)));
    await idle(off.page);
    assert.equal(await off.page.locator('.openhours').count(), 0, 'switch off: no line');
  } finally { await off.context.close(); }
});

// ---------- times and time zones (plan 5.7, issue #67: the airline-ticket rule) ----------

// Los Angeles to New York shape on the fake route: a forecast zone by longitude, Pacific at the start, then Mountain, Central
// and Eastern. Leaving Mon 6:00 am Pacific (the first candidate; the fake's clock is 4:20 am Pacific).
const CHICAGO = 'America/Chicago', NEW_YORK = 'America/New_York';
const threeZones = lng => (lng > -115 ? PACIFIC : lng > -118 ? ZONE : lng > -121 ? CHICAGO : NEW_YORK);

test('ui: stops: every "Around" time can be searched; 12:30 pm, inside a fuel stop, is searched from that stop (#71), and a place beside it, added, is that fuel stop: one stop, in the window, counted as a fill-up', async () => {
  // The fake's route as long as its legs (#32), so a filled stop's estimated time matches the search's. Leaving Mon 8:00 am
  // Mountain, the first fuel stop (Gas 10) runs from 12:27 to 12:42 pm.
  const dep = mountain(8, 0), at = mountain(12, 30);
  const pricedAt = new Date().toISOString(); // one instant for every plan here; fresh, since prices over 10 days old are dropped
  const fake = more => fakeGoogle({ updateTime: pricedAt, routeMiles: CONSISTENT_MILES, ...more }).fetchImpl;
  const trip = await planFullTrip({ ...INPUT, departure: new Date(dep).toISOString() }, { apiKey: 'k', fetchImpl: fake() });
  const fuel = trip.stops[0], leave = fuel.arriveAfterSeconds + trip.stopMinutes * 60;
  assert.ok(at > dep + fuel.arriveAfterSeconds * 1000 && at <= dep + leave * 1000, '12:30 pm is while stopped at the first fuel stop');
  const realStops = (t, request) => findStops(t, request, { apiKey: 'k', fetchImpl: fake({ nearFuel: [fuel.lat, fuel.lng] }), sleep: async () => {} });
  const found = await realStops(trip, { query: 'tacos', at, departure: dep, minutes: 45 });
  const pump = found.results.find(r => r.id === 'nearfuel');
  assert.equal(pump.note, 'one stop instead of two');
  const withPump = await planFullTrip({ ...INPUT, departure: new Date(dep).toISOString(), extraStops: [record(pump)] }, { apiKey: 'k', fetchImpl: fake({ fillUpNear: [pump.lat, pump.lng] }) });
  const x = withPump.stops.find(s => s.kind === 'stop'), row = dep + x.arriveAfterSeconds * 1000;
  // The new plan: the food stop at the fuel stop's route mile fills up there and is the fuel stop; no fuel stop near it.
  assert.deepEqual(withPump.stops.map(s => s.kind || 'fuel'), ['stop', 'fuel']);
  assert.ok(Math.abs(x.routeMile - fuel.routeMile) < 0.5, `at the fuel stop: mile ${x.routeMile} vs ${fuel.routeMile}`);
  assert.equal(x.fillUp.status, 'filled');
  assert.ok(withPump.stops[1].routeMile - x.routeMile > 100, 'the next fuel stop is a tank later');
  assert.ok(row >= found.window.from && row <= found.window.to, `the stop's row (${formatTime(row, MT)}) is in the window`);

  const { page, context, errors } = await open({ features: STOPS_ON, timezoneId: MT, fixedNow: dep, results: [{ result: trip }, { result: withPump }] }, DESKTOP, { realStops });
  try {
    await planStops(page);
    const options = await page.locator('#stopTime option').allTextContents();
    assert.deepEqual(options, ['11:30 am', '12:30 pm', '1:30 pm', '6:30 pm']);
    await page.fill('#stopQuery', 'tacos');
    for (const [i, label] of options.entries()) {
      await page.selectOption('#stopTime', { label });
      await page.click('#stopFind');
      await page.waitForFunction(n => window.__calls.stops.length === n && document.getElementById('stopMessage').textContent !== 'Looking along your route…', i + 1);
      assert.equal(await page.locator('#stopMessage.offroad').count(), 0, `${label}: no off-road message`);
      assert.doesNotMatch(await page.textContent('#stopMessage'), /not on the road/, label);
    }
    await page.selectOption('#stopTime', { label: '12:30 pm' });
    await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
    assert.equal(await text(page, '#stopWhere'), 'Around 12:30 pm you\'ll be at Gas 10. Best matches for "tacos" on the road ahead of there:');
    assert.equal(fuel.name, 'Gas 10');
    const card = page.locator('.stopcard', { hasText: 'Pump-side Tacos' });
    assert.equal(await card.locator('.stopcard-combo').textContent(), 'Within a mile of your Gas 10 fill-up: one stop instead of two.');
    await card.locator('.stopadd').click();
    await page.waitForFunction(() => window.__calls.plan.length === 2 && document.querySelector('.stopremove'));
    const plans = await page.evaluate(() => window.__calls.plan);
    assert.deepEqual(plans[1].extraStops, [record(pump)], 'the re-plan carries the place');
    const shown = await planOnScreen(page);
    assert.deepEqual(shown.nums, ['A', '+', '1', 'B'], 'the food stop, then the next fuel stop: no second stop at Gas 10');
    assert.equal(await text(page, '#count'), '2', 'the fill-up and the later fuel stop (#60)');
    assert.equal(await text(page, '#countNote'), 'including 1 at a food stop');
    assert.equal(shown.status, 'Trip ready: 2 fuel stops (1 at Pump-side Tacos).');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: stops: the "Around" picker shows its whole time, weekday and zone label too, and the query field beside it its label on one line and a usable input, at phone and desktop width (#72, #76)', async () => {
  // Two days on the road across three zones: times like "Tue 12:30 pm CST".
  const wx = await weatherOver(slow, {}, { zoneOf: threeZones });
  // The select's width against what Chrome gives a width:auto copy of it, beside it, holding only that option: narrower and
  // the text is cut off.
  const fits = page => page.locator('#stopTime').evaluate(sel => [...sel.options].map(o => {
    const copy = sel.cloneNode(false);
    copy.removeAttribute('id'); copy.append(new Option(o.textContent)); copy.style.cssText = 'width:auto;position:absolute;visibility:hidden';
    sel.after(copy);
    const need = copy.getBoundingClientRect().width;
    copy.remove();
    return { text: o.textContent, need, has: sel.getBoundingClientRect().width };
  }));
  for (const [viewport, phone] of [[PHONE, true], [DESKTOP, false]]) {
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, timezoneId: ZONE, fixedNow: wx.defaultDeparture, results: [{ result: slow }], weather: [{ result: wx }] }, viewport);
    try {
      await planWithWeather(page); await page.waitForSelector('#addStop:not([hidden])');
      await page.waitForFunction(() => [...document.querySelectorAll('#stopTime option')].some(o => / [A-Z]{3}$/.test(o.textContent)));
      const widths = await fits(page);
      const longest = widths.reduce((a, w) => (w.need > a.need ? w : a));
      assert.match(longest.text, /^[A-Z][a-z]{2} \d{1,2}:\d\d [ap]m [A-Z]{3}$/, `a weekday and a zone label: ${longest.text}`);
      for (const w of widths) assert.ok(w.has >= w.need - 0.5, `${phone ? 'phone' : 'desktop'}: "${w.text}" needs ${w.need}px, has ${w.has}px`);
      // And the query field beside it stays usable (#76): its label on one line, and its input at least 200px wide, room for
      // "e.g. tacos" and about 20 typed letters.
      const query = await page.evaluate(() => {
        const text = document.createRange();
        text.selectNodeContents(document.querySelector('label[for="stopQuery"]'));
        return { lines: new Set([...text.getClientRects()].map(r => Math.round(r.top))).size, width: document.getElementById('stopQuery').getBoundingClientRect().width };
      });
      assert.equal(query.lines, 1, `${phone ? 'phone' : 'desktop'}: "I'm in the mood for" on ${query.lines} lines`);
      assert.ok(query.width >= 200, `${phone ? 'phone' : 'desktop'}: the query input is ${query.width}px wide`);
      assert.deepEqual(await page.locator('#addStop input, #addStop select, #addStop button').evaluateAll(es => es.filter(e => e.getBoundingClientRect().right > window.innerWidth).map(e => e.id)), [], 'nothing runs off the screen');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

test('ui: stops: times: a trip across three zones shows each time in its own place\'s clock, labelled where its zone differs from the start\'s; the "Around" times are the clock where you\'ll be, and one the clock skips at a zone line is left out', async () => {
  const wx = await weatherOver(sample, {}, { zoneOf: threeZones });
  const dep = wx.defaultDeparture;
  assert.equal(formatTime(dep, PACIFIC, { weekday: 'short', hour: 'numeric', minute: '2-digit' }), 'Mon 6:00 am');
  const rows = [[0, sample.from.lng], ...sample.stops.map(s => [s.arriveAfterSeconds, s.lng]), [sample.totalSeconds, sample.to.lng]];
  const zones = rows.map(([, lng]) => threeZones(lng));
  assert.deepEqual(zones, [PACIFIC, ZONE, CHICAGO, NEW_YORK, NEW_YORK], 'the start, the three fuel stops and the end');
  const want = rows.map(([seconds], i) => formatTime(dep + seconds * 1000, zones[i], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + (i ? ` ${['', 'MST', 'CST', 'EST', 'EST'][i]}` : ''));
  const { page, context, errors } = await open({ features: WEATHER_ON, timezoneId: 'Asia/Tokyo', fixedNow: dep, results: [{ result: sample }], weather: [{ result: wx }] });
  try {
    await planWithWeather(page); await settled(page);
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), want, 'rows: each in its own zone, labelled; the start\'s zone unlabelled');
    assert.equal(want[0], 'Mon 6:00 am');
    assert.equal(await text(page, '#wxWhen'), `LEAVING MON DEC 7 6:00 AM · ARRIVING ${want.at(-1).slice(4).toUpperCase()}`, 'the arrival in Eastern time, labelled');
    assert.equal(wx.candidates[0].level, 'clear');
    assert.equal(await page.locator('.wxb').count(), 0, 'a clear trip has no balloons; its times still come from the forecast');
    // Around: the zone lines are about 12:08 pm Pacific (1:08 pm Mountain, 2:08 pm Central) and 3:09 pm Pacific (6:09 pm
    // Eastern). 11:30 and 12:30 are read in Mountain; 1:30 pm is skipped at the Mountain-Central line (the clock jumps from
    // 1:08 to 2:08), so it is left out; 6:30 pm is read in Eastern.
    await page.waitForSelector('#addStop:not([hidden])');
    assert.deepEqual(await page.locator('#stopTime option').allTextContents(), ['11:30 am MST', '12:30 pm MST', '6:30 pm EST']);
    assert.deepEqual((await page.locator('#stopTime option').evaluateAll(os => os.map(o => Number(o.value)))).map(t => new Date(t).toISOString()),
      ['2026-12-07T18:30:00.000Z', '2026-12-07T19:30:00.000Z', '2026-12-07T23:30:00.000Z'], 'each the instant that clock reads it');
    assert.equal(await page.locator('#stopTime option:checked').textContent(), '12:30 pm MST', 'the default is still 12:30 pm, where you are');
    assert.equal(await page.isVisible('#stopZone'), false, 'with a forecast, no note about this device\'s zone');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: stops: times: Bobby\'s case (#67), Mountain to Pacific: "Around", the window and "Get there about" are all on the clock where you\'ll be, with the same label, and each place is inside the window', async () => {
  // Leaving Provo Mon 9:00 am Mountain; by 6:30 pm Pacific (7:30 pm Mountain) the driver is in Oregon.
  const at = Date.parse('2026-12-08T02:30:00Z');
  const found = await findStops(sample, { query: 'burgers', at, departure: NINE }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl, sleep: async () => {} });
  assert.equal(found.status, 'ok');
  // Google gives each place its own offset: Pacific west of 119° W, as the forecast's zones are.
  const pacific = { ...found, results: found.results.map(r => ({ ...r, utcOffsetMinutes: zoneAt(r.lng) === PACIFIC ? -480 : -420 })) };
  assert.ok(pacific.results.every(r => r.utcOffsetMinutes === -480), 'every place is in Pacific time');
  const getThere = pacific.results.map(r => `Get there about ${formatTime(r.arrival, PACIFIC)} PST`);
  for (const r of pacific.results) assert.ok(r.arrival >= at - 30 * 60000 && r.arrival <= at + 30 * 60000, `${r.name} arrives inside the window`);
  // The first place added, and its trip's forecast (#78).
  const withPacific = await planFullTrip({ ...INPUT, extraStops: [record(pacific.results[0])], departure: NINE_ISO }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl });
  const wxPacific = await weatherOver(withPacific, { weather: STORMY }, { twoZones: true });
  const m = Math.round(withPacific.stops.find(s => s.kind === 'stop').arriveAfterSeconds / 60), withPacificInto = `${Math.floor(m / 60)}h ${m % 60}m`;
  const { page, context, errors } = await open({ phone: true, features: WEATHER_ON, timezoneId: ZONE, fixedNow: SIX, results: [{ result: sample }, { result: withPacific }], weather: [{ result: wxStormy }, { result: wxPacific }], stops: [{ result: pacific }] }, PHONE);
  try {
    await planWithWeather(page); await page.waitForSelector('#addStop:not([hidden])');
    await page.click('#wxSwitch'); // Mon 9:00 am
    await page.waitForFunction(() => [...document.querySelectorAll('#stopTime option')].some(o => o.textContent === '6:30 pm PST'));
    assert.deepEqual(await page.locator('#stopTime option').allTextContents(), ['11:30 am', '12:30 pm', '1:30 pm', '6:30 pm PST'], 'Mountain times unlabelled; 6:30 pm is where you\'ll be, in Pacific');
    await page.fill('#stopQuery', 'burgers'); await page.selectOption('#stopTime', { label: '6:30 pm PST' });
    await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
    assert.deepEqual(await stopRequests(page), [{ query: 'burgers', at, departure: NINE, minutes: 45 }], 'searched for 6:30 pm Pacific');
    assert.equal(await text(page, '#stopWhere'), `Around 6:30 pm PST you'll be ${pacific.position.near}. Best matches for "burgers" on the road ahead of there:`);
    assert.equal(await text(page, '#stopResults .stopfoot'), 'Places you\'d reach between 6:00 and 7:00 pm PST, ranked by rating, reviews and added drive time.');
    assert.deepEqual(await page.locator('.stopcard-when').allTextContents(), getThere, 'each place on the same clock, with the same label');
    assert.ok(getThere.every(g => /about 6:[0-5]\d pm PST$/.test(g)), `between 6:00 and 7:00 pm PST: ${getThere.join(', ')}`);
    // Added, then leaving at 6:00 am (Now): it arrives three hours earlier, still in Pacific time, and both times carry the
    // label (#78).
    await page.locator('.stopadd').first().click();
    await page.waitForFunction(() => window.__calls.weather.length === 2 && document.querySelector('.stopremove') && document.querySelector('#weather[data-state="ready"]'));
    assert.equal(await page.isVisible('#stopSheet'), false, 'not asked when added');
    await page.selectOption('#wxTime', { label: 'Now' });
    await page.waitForSelector('#stopSheet[open]');
    const early = formatTime(SIX + withPacific.stops.find(s => s.kind === 'stop').arriveAfterSeconds * 1000, PACIFIC);
    assert.equal(await text(page, '#stopSheetTitle'), 'Your dinner stop no longer fits its time');
    assert.equal(await text(page, '.stopsheet-now'), `Now ${early} PST, ${withPacificInto} into the trip.`);
    assert.equal(await text(page, '.stopsheet-was'), 'You picked it for around 6:30 pm PST.');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: stops: a leave-time change that moves an added stop more than 30 minutes asks once, in a bottom sheet (#78): not when added near its window\'s edge, not for 30 minutes; two stops in one sheet; Go back, Escape and the back gesture restore the departure; Remove them in one re-plan; Keep it here asks nothing of Google, says so in the row and is not asked again; phone and desktop', async () => {
  await stopFixtures();
  // Without a forecast, times are in the device's zone, Mountain. Popular Tacos with its fill-up is 3h 55m 51s in (withFill);
  // with Edge BBQ added it is 3h 25m 58s in and Edge BBQ 4h 58m 33s (withTwo).
  const PLANNED = mountain(10, 30), WED = h => Date.parse(`2026-12-09T${h}:00-07:00`), iso = t => new Date(t).toISOString();
  const into = (t, id) => t.stops.find(s => s.kind === 'stop' && s.id === id).arriveAfterSeconds;
  assert.deepEqual([into(withFill, 'popular'), into(withTwo, 'popular'), into(withTwo, 'edge')].map(Math.round), [14151, 12358, 17913]);
  for (const [viewport, phone] of [[PHONE, true], [DESKTOP, false]]) {
    const results = [sample, { ...withFill, departure: iso(WED('15:30')) }, { ...withTwo, departure: iso(WED('16:00')) }];
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, timezoneId: ZONE, fixedNow: PLANNED, results: results.map(result => ({ result })), weather: [{ result: wxTotal }], stops: [{ result: stopsLunch }] }, viewport);
    const sheet = '#stopSheet[open]', rows = page.locator('.stop', { has: page.locator('.stopremove') });
    const asked = () => page.evaluate(() => ({ plan: window.__calls.plan.length, weather: window.__calls.weather.length, stops: window.__calls.stops.length }));
    const leave = async (day, time) => {
      if (day) await page.selectOption('#wxDay', { label: day });
      if (time) await page.selectOption('#wxTime', { label: time });
    };
    const at = async t => { await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(t)); };
    const cards = () => page.locator('.stopsheet-card').evaluateAll(cs => cs.map(c => c.innerText.split(/\n+/)));
    const addFirstOr = async (n, plans) => {
      await page.fill('#stopQuery', 'dinner'); await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      await page.locator('.stopadd').nth(n).click();
      await page.waitForFunction(k => window.__calls.plan.length === k && document.querySelector('.stopremove') && document.querySelector('#weather[data-state="failed"]'), plans);
    };
    try {
      await fill(page); await page.click('#submit');
      await page.waitForSelector('#weather[data-state="failed"]'); await page.waitForSelector('#addStop:not([hidden])');
      await leave('Wed Dec 9', '3:30 pm'); await at(WED('15:30'));
      // Added around Wed 6:30 pm, it lands at 7:25 pm, 55 minutes past that: it is not asked about (the time it had when added counts).
      await addFirstOr(0, 2);
      assert.equal(await rows.locator('.wxclock').textContent(), 'Wed 7:25 pm');
      assert.equal(await rows.locator('.stopmine').textContent(), 'You added this');
      assert.equal(await page.isVisible('#stopSheet'), false, 'not asked when added');
      // 30 minutes later is not asked about.
      await leave(null, '4:00 pm'); await at(WED('16:00'));
      assert.equal(await rows.locator('.wxclock').textContent(), 'Wed 7:55 pm');
      assert.equal(await page.isVisible('#stopSheet'), false, '30 minutes: not asked');
      // An hour later is: one stop, its card, the three buttons; the keyboard is in the sheet.
      await page.focus('#wxTime'); await leave(null, '4:30 pm');
      await page.waitForSelector(sheet);
      assert.equal(await text(page, '#stopSheetTitle'), 'Your dinner stop no longer fits its time');
      assert.deepEqual(await cards(), [['Popular Tacos · Town popular, ID', 'Now Wed 8:25 pm, 3h 56m into the trip.', 'You picked it for around Wed 6:30 pm.']]);
      assert.deepEqual(await page.locator('.stopsheet-buttons button').allTextContents(), ['Keep it here', 'Remove it', 'Go back to Wed 4:00 pm']);
      assert.equal(await page.evaluate(() => document.getElementById('stopSheet').contains(document.activeElement)), true, 'focus moves into the sheet');
      const box = await page.locator('#stopSheet').boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 0.5 && Math.abs(box.y + box.height - viewport.height) <= 1, `a sheet at the bottom of the screen: ${JSON.stringify(box)}`);
      // Escape is Go back: the departure before, exactly, and the keyboard back where it was.
      await page.keyboard.press('Escape');
      await at(WED('16:00'));
      assert.equal(await page.isVisible('#stopSheet'), false);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'wxTime', 'focus returns');
      assert.equal(await rows.locator('.wxclock').textContent(), 'Wed 7:55 pm');
      // A second stop; leaving Mon moves both: one sheet lists both.
      await addFirstOr(2, 3);
      assert.deepEqual(await rows.locator('.stopmine').allTextContents(), ['You added this', 'You added this']);
      await leave('Mon Dec 7'); await page.waitForSelector(sheet);
      assert.equal(await text(page, '#stopSheetTitle'), '2 of your stops no longer fit their times');
      assert.deepEqual(await cards(), [
        ['Popular Tacos · Town popular, ID', 'Now Mon 7:25 pm, 3h 26m into the trip.', 'You picked it for around Wed 6:30 pm.'],
        ['Edge BBQ · Town edge, ID', 'Now Mon 8:58 pm, 4h 59m into the trip.', 'You picked it for around Wed 6:30 pm.']]);
      assert.deepEqual(await page.locator('.stopsheet-buttons button').allTextContents(), ['Keep them here', 'Remove them', 'Go back to Wed 4:00 pm']);
      await page.click('#stopBack');
      await at(WED('16:00'));
      assert.equal(await page.isVisible('#stopSheet'), false, 'Go back');
      assert.equal(await page.inputValue('#wxDay'), '2026-12-09');
      // The back gesture is Go back too.
      await leave('Mon Dec 7'); await page.waitForSelector(sheet);
      await page.goBack();
      await at(WED('16:00'));
      assert.equal(await page.isVisible('#stopSheet'), false, 'back gesture');
      // Remove them: one re-plan without both, here the trip from before them, from the recent trips.
      await leave('Mon Dec 7'); await page.waitForSelector(sheet);
      await page.click('#stopDrop');
      await page.waitForFunction(() => !document.querySelector('.stopremove'));
      assert.equal(await page.isVisible('#stopSheet'), false);
      assert.equal(await page.locator('.stop').count(), sample.stops.length + 2, 'the trip without them');
      assert.equal((await asked()).plan, 3, 'one re-plan, from the recent trips');
      assert.equal(Number(await page.inputValue('#wxTime')), mountain(16, 0), 'the new departure stays');
      // Bobby's steps: leave Wed 3:00 pm, add a stop around Wed 6:30 pm, change Leave on to Mon.
      await leave('Wed Dec 9', '3:00 pm'); await at(WED('15:00'));
      await addFirstOr(0, 3); // the same trip as the first add's, from the recent trips
      const pageHistory = () => page.evaluate(() => ({ length: history.length, state: history.state }));
      const historyBefore = await pageHistory();
      await leave('Mon Dec 7'); await page.waitForSelector(sheet);
      assert.deepEqual(await cards(), [['Popular Tacos · Town popular, ID', 'Now Mon 6:55 pm, 3h 56m into the trip.', 'You picked it for around Wed 6:30 pm.']]);
      assert.deepEqual(await page.evaluate(() => history.state), { fuelwaySheet: true }, 'the sheet has its own history entry, for the back gesture');
      // Keep it here: nothing planned or asked; the row says why it is there, and later changes move it without asking.
      const before = await asked();
      await page.click('#stopKeep');
      assert.equal(await page.isVisible('#stopSheet'), false);
      // Closed by a button, the sheet's entry is taken away: the page is back on the entry it was on, so a back gesture leaves
      // the page as it would have. (A browser keeps an entry it went back from as a forward entry, and the earlier sheets here
      // left one: each new sheet replaces it, so history.length is as it was.)
      await page.waitForFunction(s => JSON.stringify(history.state) === s, JSON.stringify(historyBefore.state));
      assert.deepEqual(await pageHistory(), historyBefore, 'history as before the sheet opened');
      assert.deepEqual(await asked(), before, 'no re-plan, no weather or stops request');
      assert.equal(await rows.locator('.stopmine').textContent(), 'You added this · kept for the place');
      await leave(null, 'Now'); await at(PLANNED);
      await leave('Wed Dec 9'); await leave(null, '3:00 pm'); await at(WED('15:00'));
      await leave('Fri Dec 11');
      assert.equal(await page.isVisible('#stopSheet'), false, 'kept: not asked again');
      assert.deepEqual(await asked(), before, 'still nothing asked');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

// ---------- a stop re-plan keeps the trip on screen (Bobby: "pick someplace to eat and make sure the UI doesn't go blank") ----------
// Everything a person sees of the trip, the stops box included, and where the page is.
const tripOnScreen = page => page.evaluate(() => {
  const q = s => document.querySelector(s), shown = e => !!e && !e.closest('[hidden]') && e.getClientRects().length > 0;
  return {
    stats: [...document.querySelectorAll('.stats .stat')].map(s => s.textContent),
    rows: [...document.querySelectorAll('#stops .stop')].map(r => { const c = r.cloneNode(true); c.querySelectorAll('.stopremove, .stopfill').forEach(b => b.remove()); return c.textContent; }), purchase: q('#purchase').textContent,
    map: q('#map').querySelectorAll('.leaflet-interactive').length, mapLabel: q('#maplabel').textContent,
    weather: shown(q('#weather')) && q('#weather').dataset.state, when: q('#wxWhen').textContent, sentence: q('#wxSentence').textContent,
    balloons: document.querySelectorAll('.wxb').length,
    box: shown(q('#addStop')), results: shown(q('#stopResults')), where: q('#stopWhere').textContent,
    cards: [...document.querySelectorAll('.stopcard-name')].map(n => n.textContent),
  };
});
const pageAt = (page, sel) => page.evaluate(s => ({ y: Math.round(scrollY), height: document.documentElement.scrollHeight, top: Math.round(document.querySelector(s).getBoundingClientRect().top) }), sel);
const center = (page, sel) => page.locator(sel).first().evaluate(e => e.scrollIntoView({ block: 'center' })).then(() => idle(page));
const bestButton = '.stopcard.best .stopadd';
// Nothing jumps: either the page stays where it was (unless a removed row leaves it too short to stay there: then it ends
// at the bottom, as any page must) or the card holds still on screen (Chrome's scroll anchoring does that when it can), and
// the focused card is in view. `was` is null when focus moved away from where the person pressed.
const inPlace = async (page, was, why) => {
  const now = await pageAt(page, bestButton), seen = await page.locator(bestButton).evaluate(b => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  const want = was && Math.min(was.y, now.height - (await page.evaluate(() => innerHeight)));
  assert.ok((!was || Math.abs(now.y - want) <= 2 || Math.abs(now.top - was.top) <= 2) && seen, `${why}: the page stays where it was and the card is in view (${JSON.stringify([was, now, seen])})`);
};

test('ui: stops: while a stop is added or removed the trip stays on screen, nothing goes blank or jumps, the pressed control says it is busy and takes one press; a failed re-plan keeps the trip and says so once', async () => {
  await stopFixtures();
  const wxWithStop = await weatherOver(withStop, { weather: STORMY }, { twoZones: true });
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({
      // The page's clock starts at Mon 6:00 am, the forecast's first departure. The fixture's prices carry the time it was
      // built, later than that, so they stay "updated under an hour ago" through the two half-hour jumps below.
      phone, features: WEATHER_ON, holdReplans: true, clock: SIX, stops: [{ result: stopsLunch }],
      results: [{ result: sample }, { result: withStop }, { result: restored }, { result: withStop }, { result: restored }, { error: 'Route failed' }],
      weather: [{ result: wxStormy }, { result: wxWithStop }, { result: wxStormy }, { result: wxWithStop }, { result: wxStormy }],
    }, viewport);
    try {
      await planWithWeather(page);
      await page.click('#wxSwitch'); // Mon 9:00 am, the departure the re-planned fixtures carry
      await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(NINE));
      await page.fill('#stopQuery', 'tacos'); await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      await settled(page);
      const plain = await tripOnScreen(page);
      assert.equal(plain.weather, 'ready'); assert.ok(plain.balloons === 0 && plain.map > 0, 'weather and the route are drawn; 9:00 am is clear, so no balloons');

      // Holds a re-plan open after `press`, checks the screen against `shown` while it waits, then lets it finish.
      const whilePending = async (press, busy, shown, watch, why) => {
        const calls = (await page.evaluate(() => window.__calls.plan)).length;
        await center(page, watch);
        const at = await pageAt(page, watch);
        await press();
        await page.waitForFunction(n => window.__calls.plan.length === n + 1 && window.__release, calls);
        await idle(page);
        const now = await tripOnScreen(page);
        assert.deepEqual(now, shown, `${why}: the trip, weather, map and results stay as they were`);
        assert.ok(!now.stats.some(s => s.includes('—')), `${why}: no stat goes back to —`);
        assert.notEqual(now.mapLabel, 'Planning your route…');
        const during = await pageAt(page, watch);
        assert.ok(Math.abs(during.y - at.y) <= 2 && Math.abs(during.top - at.top) <= 2, `${why}: the page does not scroll (${JSON.stringify([at, during])})`);
        assert.ok(during.height >= at.height - 4, `${why}: the page does not shrink (${at.height} -> ${during.height}px)`);
        assert.deepEqual(await page.locator(busy).evaluateAll(bs => bs.map(b => [b.textContent, b.disabled, b.closest('[aria-busy]') && b.closest('[aria-busy]').getAttribute('aria-busy')])),
          busy.split(', ').map(() => [why.startsWith('add') ? 'Adding…' : 'Removing…', true, 'true']), `${why}: the pressed control (and the stop's other control) says it is busy`);
        await page.locator(busy).first().click({ force: true, timeout: 2000 }).catch(() => {});
        await page.locator(busy).first().press('Enter', { timeout: 2000 }).catch(() => {});
        await idle(page);
        assert.equal((await page.evaluate(() => window.__calls.plan)).length, calls + 1, `${why}: a second press sends no second re-plan`);
        await page.evaluate(() => { const r = window.__release; window.__release = null; r(); });
        return at;
      };
      // The new trip lands at once; its forecast follows, and until then the last one stays (balloons, sentence).
      const afterwards = async (why, wantCount, shown, at) => {
        await page.waitForFunction(n => document.querySelectorAll('#stops .stop').length === n && window.__releaseWeather, wantCount);
        await idle(page);
        await inPlace(page, at, `${why}, the trip swapped in`);
        assert.equal(await page.locator('.stop').evaluateAll(rs => rs.filter(r => r.querySelectorAll('.wxclock').length !== 1 || r.querySelectorAll('.wxtag').length !== 0).length), 0, `${why}: each row keeps the room of its time, and none for a tag on a clear trip`);
        const weatherAndBox = o => Object.fromEntries(['weather', 'when', 'sentence', 'balloons', 'box', 'results', 'where'].map(k => [k, o[k]]));
        assert.deepEqual(weatherAndBox(await tripOnScreen(page)), weatherAndBox(shown), `${why}: the weather and the stops box stay while the new forecast loads`);
        await page.evaluate(() => { const r = window.__releaseWeather; window.__releaseWeather = null; r(); });
        await page.waitForFunction(() => document.querySelector('#weather[data-state="ready"]') && !window.__releaseWeather);
        await settled(page);
        await inPlace(page, at, `${why}, the forecast drawn`);
        assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.matches('.stopcard.best .stopadd')), true, `${why}: the keyboard is on the card's button`);
        assert.equal(await page.locator(bestButton).isEnabled(), true);
      };

      // Add the best pick.
      const added = await whilePending(() => page.click(bestButton), bestButton, plain, bestButton, 'adding');
      await afterwards('adding', sample.stops.length + 3, plain, added);
      const withRow = await tripOnScreen(page);
      assert.equal(await page.locator('.stop', { has: page.locator('.stopremove') }).locator('h3').textContent(), 'Popular Tacos');
      assert.equal(await text(page, '#count'), String(withStop.stops.filter(s => s.kind !== 'stop').length));
      assert.equal(await text(page, '#timeNote'), 'Includes 3 × 15 min fuel stops and a 45 min stop', 'the stats are the new trip\'s');
      assert.equal(await page.textContent(bestButton), 'Added to your trip');
      assert.equal((await page.evaluate(() => window.__calls.plan)).length, 2, 'one re-plan for the add');

      // Remove it from its row, then (after adding it again) from the card.
      // Half an hour on, the trip from before the stop is too old to reuse, so each removal here really re-plans.
      const rowRemove = '.stop .stopremove';
      await page.clock.fastForward('31:00');
      await whilePending(() => page.click(rowRemove), rowRemove, withRow, rowRemove, 'removing from the row');
      await afterwards('removing from the row', sample.stops.length + 2, withRow, null); // the row went: focus goes to the card, in view
      assert.deepEqual(await tripOnScreen(page), plain, 'the trip is the one before the stop');
      const again = await whilePending(() => page.click(bestButton), bestButton, plain, bestButton, 'adding again');
      await afterwards('adding again', sample.stops.length + 3, plain, again);
      await page.clock.fastForward('31:00');
      const toggled = await whilePending(() => page.click(bestButton), `${bestButton}, ${rowRemove}`, withRow, bestButton, 'removing from the card');
      await afterwards('removing from the card', sample.stops.length + 2, withRow, toggled);
      assert.deepEqual(await tripOnScreen(page), plain, 'the trip is the one before the stop');

      // A re-plan that fails: the trip stays exactly as it was, the stop is not added, and one plain message says why.
      await whilePending(() => page.click(bestButton), bestButton, plain, bestButton, 'adding (fails)');
      await page.waitForFunction(() => !document.getElementById('submit').disabled); await idle(page); // the re-plan is over
      assert.deepEqual(await tripOnScreen(page), plain, 'a failed re-plan keeps the trip on screen');
      assert.equal(await text(page, '#stopMessage'), 'Couldn\'t add Popular Tacos to your trip. Route failed');
      assert.equal(await page.locator('#status.error, #wxMessage.error').count(), 0, 'one message, by the stops box');
      assert.match(await text(page, '#status'), /^Trip ready: 3 fuel stops\.$/);
      assert.equal(await page.textContent(bestButton), 'Add to trip'); assert.equal(await page.getAttribute(bestButton, 'aria-pressed'), 'false');
      assert.equal(await page.locator('[aria-busy="true"]').count(), 0);
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.matches('.stopcard.best .stopadd')), true, 'the keyboard is on the card\'s button');
      assert.equal((await page.evaluate(() => window.__calls.plan)).length, 6, 'one plan, then one re-plan per press');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

test('ui: stops: removing the stop just added brings back the trip from before it at once, with no planTrip call and nothing busy, at the departure on screen; not after 30 minutes, nor for another input or a new plan', async () => {
  await stopFixtures();
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({
      phone, features: STOPS_ON, timezoneId: MT, clock: true, stops: [{ result: stopsLunch }],
      results: [{ result: sample }, { result: withStop }, { result: withTwo }, { result: withStop }, { result: restored }, { result: sample }, { result: sample }, { result: sample }],
    }, viewport);
    try {
      await page.evaluate(() => {
        window.__trips = []; window.__asked = []; window.__seen = [];
        document.addEventListener('fuelway:planned', e => window.__trips.push(e.detail));
        document.addEventListener('fuelway:replan', e => window.__asked.push(e.detail.departure));
        // Everything that ever shows, even for a moment: busy marks, button words and status lines.
        new MutationObserver(ms => ms.forEach(m => {
          const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
          if (t.getAttribute('aria-busy') === 'true') window.__seen.push('aria-busy');
          if (/Adding…|Removing…|Updating your trip…/.test(t.textContent)) window.__seen.push(t.textContent);
        })).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy'] });
      });
      const planCalls = () => page.evaluate(() => window.__calls.plan.length);
      await planStops(page);
      const before = await planOnScreen(page);
      await page.fill('#stopQuery', 'tacos'); await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      const press = name => page.locator('.stopcard', { hasText: name }).locator('.stopadd').click();
      await press('Popular Tacos'); await page.waitForSelector('.stopremove');
      const withRow = await planOnScreen(page);
      assert.equal(await planCalls(), 2);

      // Remove it: the trip from before, drawn at once (by the time the click returns), with no request and no busy state.
      await page.evaluate(() => { window.__seen = []; });
      await press('Popular Tacos');
      assert.equal(await page.locator('.stopremove').count(), 0, 'gone as soon as it is pressed');
      await page.waitForFunction(() => document.activeElement && document.activeElement.matches('.stopcard.best .stopadd'));
      assert.equal(await planCalls(), 2, 'add then remove: one planTrip call in all');
      assert.deepEqual(await planOnScreen(page), before, 'the trip from before the stop, exactly');
      assert.deepEqual(await page.evaluate(() => window.__seen), [], 'nothing busy, no "Updating your trip…"');
      const [asked, shown] = await page.evaluate(() => [window.__asked.at(-1), window.__trips.at(-1).departure]);
      assert.ok(asked && !('departure' in sample), 'the trip from the form had no departure');
      assert.equal(shown, asked, 'the trip brought back has the departure on screen now');
      // Adding it back is the trip just made with it: also at once.
      await press('Popular Tacos'); await page.waitForSelector('.stopremove');
      assert.equal(await planCalls(), 2);
      assert.deepEqual(await planOnScreen(page), withRow);

      // Another stop set is another trip: it re-plans.
      await press('Edge BBQ'); await page.waitForFunction(() => document.querySelectorAll('.stopremove').length === 2);
      assert.equal(await planCalls(), 3, 'a different set of stops re-plans');
      // Half an hour on, prices may have moved: removing re-plans, back to the trip with one stop, then none.
      await page.clock.fastForward('31:00');
      await press('Edge BBQ'); await page.waitForFunction(() => document.querySelectorAll('.stopremove').length === 1);
      assert.equal(await planCalls(), 4, 'after 30 minutes the trip with one stop is planned again');
      await press('Popular Tacos'); await page.waitForFunction(() => !document.querySelector('.stopremove'));
      assert.equal(await planCalls(), 5, 'after 30 minutes the trip from the form is planned again');
      assert.deepEqual(await planOnScreen(page), before);
      // Another fuel type is another trip, even with everything else the same.
      await page.evaluate(() => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { fuel: 'premium' } })));
      await page.waitForFunction(() => !document.getElementById('submit').disabled); await idle(page);
      assert.equal(await planCalls(), 6, 'another fuel type re-plans');
      assert.equal((await page.evaluate(() => window.__calls.plan))[5].fuel, 'premium');
      // A plan from the form starts afresh: the premium trip just made is not reused after it.
      await page.click('#submit'); await page.waitForFunction(() => window.__calls.plan.length === 7);
      await page.waitForSelector('#addStop:not([hidden])');
      await page.evaluate(() => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { fuel: 'premium', extraStops: [] } })));
      await page.waitForFunction(() => !document.getElementById('submit').disabled); await idle(page);
      assert.equal(await planCalls(), 8, 'a plan from the form empties the recent trips');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

// ---------- fill up at a food stop (row C6; Bobby: "if we are stopping for food, I am for sure going to fuel up there as well") ----------
test('ui: stops: a food stop fills up: its row shows the fill-up, the FUEL STOPS card and status line count it, and the totals and purchase include it; just past the reserve point it is the fuel stop and its row says it arrives under the reserve; above half a tank it says no fill-up is needed and Fill up anyway fills it (#77); Skip the fill-up re-plans to the trip without it, keeping the screen; Fill up here brings it back from the recent trips; one stop in Send to phone', async () => {
  await stopFixtures();
  const stop = withFill.stops.find(s => s.kind === 'stop'), fuel = withFill.stops.filter(s => s.kind !== 'stop'), f = stop.fillUp;
  const skipFuel = withSkip.stops.filter(s => s.kind !== 'stop');
  assert.equal(f.status, 'filled'); assert.equal(f.station.name, 'Near Gas');
  assert.deepEqual([fuel.length, skipFuel.length], [2, 3], 'the fixture: skipping brings back a later fuel stop');
  const fuelCost = fuel.reduce((a, s) => a + s.cost, 0), fuelGallons = fuel.reduce((a, s) => a + s.gallons, 0);
  const usd = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  const line = `Fill up at Near Gas (0.6 mi) · $3.49/gal · ${f.gallons.toFixed(1)} gal · ${usd(f.cost)}`;
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({
      phone, features: STOPS_ON, timezoneId: MT, clock: true, holdReplans: true, stops: [{ result: stopsLunch }],
      results: [{ result: sample }, { result: withFill }, { result: withSkip }, { result: withSkip }, { result: withFill }, { result: underFill }, { result: sample }, { result: overHalf }, { result: onlyFill }, ...onlyFills.map(result => ({ result }))],
    }, viewport);
    try {
      const planCalls = () => page.evaluate(() => window.__calls.plan.length);
      const release = () => page.evaluate(() => { const r = window.__release; window.__release = null; r(); });
      const row = page.locator('.stop', { has: page.locator('.stopremove') }), toggle = row.locator('.stopfill');
      await planStops(page);
      await page.fill('#stopQuery', 'tacos'); await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      await page.click(bestButton);
      await page.waitForFunction(() => window.__release); await release();
      await page.waitForSelector('.stop .stopfill');

      // Filled: one line on the stop's row; the fuel rows, totals and the purchase line are the core's, fill-up included.
      assert.equal(await row.locator('.fillup').textContent(), line);
      assert.equal(await toggle.textContent(), 'Skip the fill-up');
      assert.equal(await toggle.getAttribute('aria-label'), 'Skip the fill-up at Popular Tacos');
      const filled = await planOnScreen(page);
      assert.deepEqual(filled.nums, ['A', '+', '1', '2', 'B']);
      assert.equal(await text(page, '#count'), '3', 'two fuel stops and the fill-up (#60)');
      assert.equal(await text(page, '#countNote'), 'including 1 at a food stop');
      assert.equal(await page.locator('#countNote').isVisible(), true);
      assert.equal(await text(page, '#range'), `Up to ${Math.floor(withFill.rangeMi - withFill.reserveMi)} mi between stops`);
      assert.equal(await text(page, '#timeNote'), 'Includes 2 × 15 min fuel stops and a 45 min stop', '15 minutes only for the separate fuel stops');
      assert.match(await row.locator('.help').textContent(), /^45 min stop · adds 4 min of driving\n/, 'above the reserve: no arrival note');
      assert.ok(Math.abs(withFill.pumpCost - (fuelCost + f.cost)) < 1e-9 && Math.abs(withFill.gallonsBought - (fuelGallons + f.gallons)) < 1e-9);
      assert.equal(await text(page, '#total'), usd(fuelCost + f.cost), 'the cost at the pump includes the fill-up');
      assert.match(await text(page, '#gallons'), new RegExp(`^${(fuelGallons + f.gallons).toFixed(1)} gal bought`));
      assert.equal(filled.purchase, `You'll spend about ${usd(fuelCost + f.cost)} on ${(fuelGallons + f.gallons).toFixed(1)} gallons of regular at the stops above. The trip burns ${withFill.gallonsUsed.toFixed(1)} gallons in all, including what you start with.`);
      assert.equal(filled.status, 'Trip ready: 3 fuel stops (1 at Popular Tacos).');
      // One stop at the place: one marker for it and none for the station; one waypoint for it in the link, none for the station.
      assert.equal(await page.locator('#map path.leaflet-interactive[fill="#216451"]').count(), 1);
      assert.equal(await page.locator('#map path.leaflet-interactive[fill="#d4893f"]').count(), fuel.length);
      const url = withFill.routeLinks[0].url, ll = p => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
      assert.deepEqual(new URL(url).searchParams.get('waypoints').split('|'), withFill.stops.map(ll), 'one waypoint per row, the stop at the place');
      assert.ok(!url.includes(ll(f.station).replace(',', '%2C')), 'not the station');
      await page.click('#sendPhone'); await page.waitForSelector('#sendPanel:not([hidden])');
      if (phone) assert.equal(await page.getAttribute('#sendLegs a.open', 'href'), url);
      else {
        await page.click('#sendLegs .copy'); await page.waitForFunction(() => window.__calls.copy.length === 1);
        assert.equal((await page.evaluate(() => window.__calls.copy))[0], url);
      }
      await page.click('#closeSend');

      // Skip the fill-up: while it re-plans the trip stays as it was and only the pressed button is busy; then it is the trip
      // planned with fillUp false.
      await toggle.evaluate(b => b.scrollIntoView({ block: 'center' })); await idle(page);
      const at = await pageAt(page, '.stop .stopfill'), shown = await tripOnScreen(page);
      if (phone) { await toggle.focus(); await page.keyboard.press('Enter'); } else await toggle.click();
      await page.waitForFunction(() => window.__calls.plan.length === 3 && window.__release);
      await idle(page);
      assert.deepEqual(await tripOnScreen(page), shown, 'nothing goes blank while it re-plans');
      assert.deepEqual(await pageAt(page, '.stop .stopfill'), at, 'nothing moves');
      assert.deepEqual([await toggle.textContent(), await toggle.isDisabled(), await row.getAttribute('aria-busy')], ['Updating…', true, 'true']);
      assert.equal(await row.locator('.stopremove').isDisabled(), false);
      await toggle.click({ force: true, timeout: 2000 }).catch(() => {}); await idle(page);
      assert.equal(await planCalls(), 3, 'a second press sends no second re-plan');
      const plans = await page.evaluate(() => window.__calls.plan);
      assert.deepEqual(plans[2].extraStops, [{ ...record(stopsLunch.results[0]), fillUp: false }], 'the same stop, fillUp false');
      assert.deepEqual({ ...plans[2], extraStops: 0, departure: 0 }, { ...plans[1], extraStops: 0, departure: 0 }, 'and the same trip');
      await release();
      await page.waitForFunction(() => document.querySelector('.stop .stopfill') && document.querySelector('.stop .stopfill').textContent === 'Fill up here');
      assert.equal(await row.locator('.fillup').count(), 0, 'the fill-up line goes');
      assert.equal(await toggle.getAttribute('aria-label'), 'Fill up here at Popular Tacos');
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.className), 'stopfill', 'the keyboard stays on the toggle');
      assert.equal(await page.locator('[aria-busy="true"]').count(), 0);
      const skipped = await planOnScreen(page);
      assert.deepEqual(skipped.nums, ['A', '+', '1', '2', '3', 'B'], 'the later fuel stop comes back');
      assert.equal(await text(page, '#total'), usd(withSkip.pumpCost));
      assert.equal(skipped.status, 'Trip ready: 3 fuel stops.');
      assert.equal(await text(page, '#count'), '3');
      assert.equal(await page.locator('#countNote').isVisible(), false, 'no fill-up, no note');
      assert.ok(skipFuel.every(s => skipped.rows.includes(s.name)));

      // Fill up here: the filled trip from a moment ago, at once, with no planTrip call; after 30 minutes it re-plans.
      await toggle.click();
      assert.equal(await row.locator('.fillup').textContent(), line, 'back as soon as it is pressed');
      assert.equal(await planCalls(), 3, 'from the recent trips');
      assert.deepEqual(await planOnScreen(page), filled);
      await page.waitForFunction(() => document.activeElement && document.activeElement.className === 'stopfill');
      await page.clock.fastForward('31:00');
      await toggle.click(); await page.waitForFunction(() => window.__release); await release();
      await page.waitForFunction(() => document.querySelector('.stop .stopfill').textContent === 'Fill up here');
      await toggle.click(); await page.waitForFunction(() => window.__release); await release();
      await page.waitForFunction(() => document.querySelector('.stop .fillup'));
      assert.equal(await planCalls(), 5, 'after 30 minutes each toggle re-plans');

      // Just past the reserve point (#61): no fuel stop before the place, and its row says it arrives under the reserve. The
      // stretch to it is longer than the tank's range above the reserve, and the card says so.
      const under = underFill.stops[0];
      assert.deepEqual([under.kind, under.fillUp.status, underFill.stops.filter(s => s.kind !== 'stop').length], ['stop', 'filled', 2], 'the fixture: the place fills up first');
      assert.ok(under.arrivalFraction < 0.38 && under.mile > underFill.rangeMi - underFill.reserveMi, 'the fixture: past the reserve point');
      await page.evaluate(() => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { reserve: 0.38 } })));
      await page.waitForFunction(() => window.__release); await release();
      await page.waitForFunction(() => document.getElementById('stops').textContent.includes('just under your reserve'));
      assert.deepEqual((await planOnScreen(page)).nums, ['A', '+', '1', '2', 'B']);
      assert.equal(await row.locator('.help').textContent(), `45 min stop · adds 4 min of driving · arrive with ${under.arrivalGallons.toFixed(1)} gal (${Math.round(under.arrivalFraction * 100)}%, just under your reserve)\n1 Main St, Town popular, ID 83702, USA`);
      assert.equal(await text(page, '#range'), `Up to ${Math.floor(under.mile)} mi between stops`);
      assert.equal(await text(page, '#count'), '3');
      assert.equal(await text(page, '#status'), 'Trip ready: 3 fuel stops (1 at Popular Tacos).');

      // A bigger tank reaches the place above half full (#77): no fill-up there. Its row says why and offers Fill up anyway; the
      // FUEL STOPS card, the status line and the totals count only the real fill.
      const over = overHalf.stops.find(s => s.kind === 'stop'), overFuel = overHalf.stops.filter(s => s.kind !== 'stop');
      assert.deepEqual([over.fillUp, over.arrivalFraction > 0.5, overFuel.length], [{ status: 'over-half' }, true, 1], 'the fixture: above half, one fuel stop');
      // A fresh plan from the form with the bigger tank (the fake answers with its next trip), and the place added again.
      await page.click('#carEdit'); await page.fill('#carTank', '50'); await page.click('#carSave');
      await page.waitForSelector('#carSheet', { state: 'hidden' }); await page.click('#submit');
      await page.waitForFunction(() => window.__release); await release();
      await page.waitForSelector('#addStop:not([hidden])');
      await page.fill('#stopQuery', 'tacos'); await page.click('#stopFind'); await page.waitForSelector('#stopResults:not([hidden])');
      await page.click(bestButton);
      await page.waitForFunction(() => window.__release); await release();
      await page.waitForFunction(() => document.querySelectorAll('#stops .stop').length === 4 && document.querySelector('.stop .stopfill'));
      assert.equal(await row.locator('.fillup').textContent(), 'Tank still over half full, no fill-up needed');
      assert.deepEqual([await toggle.textContent(), await toggle.getAttribute('aria-label')], ['Fill up anyway', 'Fill up anyway at Popular Tacos']);
      const notFilled = await planOnScreen(page);
      assert.deepEqual(notFilled.nums, ['A', '+', '1', 'B']);
      assert.deepEqual([await text(page, '#count'), await page.locator('#countNote').isVisible()], ['1', false], 'the fuel stop only');
      assert.equal(notFilled.status, 'Trip ready: 1 fuel stop.');
      assert.equal(await text(page, '#timeNote'), 'Includes 1 × 15 min fuel stop and a 45 min stop');
      assert.equal(await text(page, '#total'), usd(overFuel[0].cost), 'nothing bought at the place');
      if (!phone) {
        await page.click('#sendPhone'); await page.waitForSelector('#sendPanel:not([hidden])');
        assert.doesNotMatch(await text(page, '#sendPanel'), /fill/i, 'Send to phone claims no fill-up');
        await page.click('#closeSend');
      }
      // Fill up anyway: a re-plan with the stop's fillUp 'always'.
      await toggle.click(); await page.waitForFunction(() => window.__release);
      const anyway = (await page.evaluate(() => window.__calls.plan)).at(-1);
      assert.deepEqual([anyway.extraStops, anyway.tank], [[{ ...record(stopsLunch.results[0]), fillUp: 'always' }], 50], 'the same stop, filled up anyway');
      await release();

      // A trip whose only fuel is that fill-up: nothing else is bought, but that is, and the screen says so.
      const only = onlyFill.stops.find(s => s.kind === 'stop').fillUp;
      assert.deepEqual([onlyFill.stops.length, only.status], [1, 'filled'], 'the fixture: no fuel stops, one fill-up');
      assert.ok(Math.abs(onlyFill.pumpCost - only.cost) < 1e-9 && Math.abs(onlyFill.gallonsBought - only.gallons) < 1e-9);
      await page.waitForFunction(() => document.querySelectorAll('#stops .stop').length === 3 && document.querySelector('.stop .stopfill'));
      assert.equal(await toggle.textContent(), 'Skip the fill-up', 'filled anyway: it can be skipped again');
      assert.deepEqual((await planOnScreen(page)).nums, ['A', '+', 'B']);
      assert.equal(await text(page, '#count'), '1', 'the fill-up is the trip\'s one fuel stop');
      assert.equal(await text(page, '#countNote'), 'including 1 at a food stop');
      assert.match(await text(page, '#gallons'), new RegExp(`^${only.gallons.toFixed(1)} gal bought`), 'the fill-up\'s gallons, not "No fuel stops needed"');
      assert.equal(await text(page, '#total'), usd(only.cost));
      assert.equal(await text(page, '#purchase'), `You'll spend about ${usd(only.cost)} on ${only.gallons.toFixed(1)} gallons of regular at the stops above. The trip burns ${onlyFill.gallonsUsed.toFixed(1)} gallons in all, including what you start with.`);
      assert.equal(await text(page, '#timeNote'), 'Includes a 45 min stop');
      assert.equal(await text(page, '#status'), 'Trip ready: 1 fuel stop (at Popular Tacos).', 'by the food stop\'s name, not the station\'s');
      for (const [t, want] of [[onlyFills[0], 'Popular Tacos and Mystery Tacos'], [onlyFills[1], 'Popular Tacos, Mystery Tacos and Edge BBQ']]) {
        const stops = t.stops.filter(s => s.kind === 'stop');
        assert.deepEqual([t.stops.length, stops.map(s => s.fillUp.status)], [stops.length, stops.map(() => 'filled')], 'the fixture: no fuel stops, every place fills up');
        const calls = await planCalls();
        // The fake answers in order whatever the input; a new stop list keeps the recent trips from answering instead.
        await page.evaluate(n => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { tank: 50, extraStops: n } })), stops.map(s => ({ id: s.id, name: s.name })));
        await page.waitForFunction(() => window.__release); await release();
        await page.waitForFunction(n => document.querySelectorAll('#stops .stop').length === n, stops.length + 2);
        assert.equal(await planCalls(), calls + 1);
        assert.equal(await text(page, '#status'), `Trip ready: ${stops.length} fuel stops (at ${want}).`);
        assert.deepEqual([await text(page, '#count'), await text(page, '#countNote')], [String(stops.length), `including ${stops.length} at food stops`]);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `page fits the width (overflow ${overflow}px)`);
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});
