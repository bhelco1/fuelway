'use strict';
// Screen tests: the real Fuelway UI (src/renderer) in Chrome, with a fake window.fuelway.
// Needs `npm install` (for playwright-core) and Google Chrome. CHROME_PATH overrides where Chrome is.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { planFullTrip } = require('../src/core/trip');
const { weatherFor, createForecastCache } = require('../src/core/weather');
const { formatTime } = require('../src/core/timeline');
const { INPUT, fakeGoogle } = require('./fake-google');
const { fakeWeather } = require('./fake-weather');

let chromium;
try { ({ chromium } = require('playwright-core')); } catch { /* reported below */ }
const PAGE = 'file://' + path.join(__dirname, '..', 'src', 'renderer', 'index.html');
const DESKTOP = { width: 1320, height: 900 }, PHONE = { width: 390, height: 844 };

// Weather fixtures: the real core weatherFor over the fake Weather API, so the screen sees the real result shape.
// Mon 7 Dec 2026, 5:20 am in Provo (the fake's zone is America/Denver): 25 candidates, the first Mon 6:00 am.
const WX_NOW = Date.parse('2026-12-07T12:20:00Z'), ZONE = 'America/Denver';
const between = (v, a, b) => v >= a && v <= b;
// Leaving Mon 6 am: heavy snow 160-210 mi past the first fuel stop (postpone), rain at the second (some weather).
// Leaving Mon 9 am misses both. West of 119° W the forecasts are in Pacific time, like Oregon's.
const STORMY = ({ lng }, i) => (between(lng, -118.2, -117.3) && (i === 7 || i === 8) ? { precipType: 'SNOW', precipPercent: 70, tempF: 29, condition: 'Heavy snow' }
  : between(lng, -119.7, -118.8) && i >= 8 && i <= 10 ? { precipType: 'RAIN', precipPercent: 80, tempF: 38, condition: 'Rain' } : {});
const PACIFIC = 'America/Los_Angeles', zoneAt = lng => (lng < -119 ? PACIFIC : ZONE);
const weatherOver = (trip, opts, { twoZones = false } = {}) => {
  const mountain = fakeWeather({ now: WX_NOW, ...opts }), pacific = fakeWeather({ now: WX_NOW, ...opts, timeZone: PACIFIC });
  const fetchImpl = (url, o) => (twoZones && zoneAt(Number(new URL(url).searchParams.get('location.longitude'))) === PACIFIC ? pacific : mountain).fetchImpl(url, o);
  return weatherFor(trip, { apiKey: 'k', fetchImpl, now: WX_NOW, sleep: async () => {}, cache: createForecastCache() });
};
const WEATHER_ON = { weather: true, stops: true };

let browser, sample, longTrip, noStops, slow, wxStormy, wxPartial, wxTotal, wxSlow;
test.before(async () => {
  if (!chromium) throw new Error('playwright-core is not installed. Run `npm install` in ~/Projects/Fuelway first.');
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  sample = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // a realistic trip result
  longTrip = await planFullTrip({ ...INPUT, tank: 3 }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // many stops
  noStops = await planFullTrip({ ...INPUT, tank: 100 }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // makes it on one tank
  slow = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ mph: 15 }).fetchImpl }); // about two days on the road
  wxStormy = await weatherOver(sample, { weather: STORMY }, { twoZones: true });
  // The second fuel stop's forecast fails (and the sample point at the same spot); warnings can't be checked past mile 700.
  wxPartial = await weatherOver(sample, { fail: ({ lng }) => (between(lng, -119.6, -119.5) ? 500 : null), alertsFail: ({ lng }) => (lng < -123 ? 'network' : null) });
  wxTotal = await weatherOver(sample, { fail: () => 500 });
  wxSlow = await weatherOver(slow, {}, { twoZones: true });
});
test.after(async () => { if (browser) await browser.close(); });

// Opens the UI with a fake window.fuelway. `cfg` controls what the fake returns; calls are recorded in window.__calls.
async function open(cfg, viewport = DESKTOP) {
  const context = await browser.newContext({ viewport, bypassCSP: true });
  await context.route('https://tile.googleapis.com/**', r => r.fulfill({ status: 204 })); // no real map traffic
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(c => {
    window.__calls = { plan: [], mapSession: 0, setKey: [], copy: [], print: [], weather: [] };
    window.print = () => window.__calls.print.push(document.body.className);
    let planCount = 0, weatherCount = 0;
    window.fuelway = {
      getSettings: async () => ({ hasKey: c.hasKey !== false || window.__keySaved === true, builtIn: true, keyHint: '', lastInputs: c.lastInputs || null }),
      setKey: async k => { window.__calls.setKey.push(k); if (k === 'BAD') return { ok: false, error: 'Your Google API key was not accepted.' }; window.__keySaved = true; return { ok: true }; },
      planTrip: async input => {
        window.__calls.plan.push(input);
        if (c.delayMs) await new Promise(res => setTimeout(res, c.delayMs));
        const r = (c.results || [])[planCount++] || c.results[c.results.length - 1];
        return r.error ? { ok: false, error: r.error } : { ok: true, result: r.result };
      },
      getFeatures: async () => c.features || { weather: false, stops: false },
      weatherFor: async trip => {
        window.__calls.weather.push(trip.departure || null);
        if (c.weatherDelayMs) await new Promise(res => setTimeout(res, c.weatherDelayMs));
        const w = (c.weather || [])[weatherCount++] || (c.weather || []).at(-1);
        return !w || w.error ? { ok: false, error: w ? w.error : 'No weather in this test.' } : { ok: true, result: w.result };
      },
      mapSession: async () => { const n = ++window.__calls.mapSession; return n <= (c.mapFailures || 0) ? { ok: false, error: 'Map tiles unavailable. Enable "Map Tiles API".' } : { ok: true, session: 'S', key: 'K' }; },
      onProgress: () => {},
      platform: c.phone ? 'phone' : 'desktop',
      copyText: async t => { window.__calls.copy.push(t); return true; },
    };
    if (c.phone) { delete window.fuelway.copyText; window.fuelway.canPrint = false; window.fuelway.getLocation = async () => ({ ok: true, lat: 40.25, lng: -111.65 }); }
  }, cfg);
  if (cfg.clock) await page.clock.install(); // Play the drive: time flows on its own until a test pauses it and steps it with runFor
  await page.goto(PAGE);
  return { page, context, errors };
}
const fill = async page => { await page.fill('#origin', INPUT.origin); await page.fill('#destination', INPUT.destination); await page.fill('#tank', '21.4'); await page.fill('#mpg', '18'); };
const text = (page, sel) => page.textContent(sel).then(t => t.trim());

test('ui: a planned trip shows distance, total time, stops, prices, leg times and fuel type', async () => {
  const { page, context, errors } = await open({ results: [{ result: sample }], lastInputs: { fuel: 'premium' }, features: { weather: false, stops: false }, weather: [{ result: wxStormy }] });
  assert.equal(await page.isChecked('input[name="fuel"][value="premium"]'), true, 'last fuel choice restored');
  assert.equal(await page.locator('input[name="fuel"]').count(), 4, 'Regular, Mid-grade, Premium, Diesel');
  await fill(page); await page.click('text=Diesel'); await page.click('#submit');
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
  assert.equal((await page.evaluate(() => window.__calls.plan))[0].fuel, 'diesel', 'chosen fuel sent to the planner');
  assert.match(await text(page, '#purchase'), /gallons of diesel/);
  // Switches off (gate 8): the weather is never asked for and nothing of it shows.
  await page.evaluate(() => new Promise(r => setTimeout(r, 100)));
  assert.deepEqual(await page.evaluate(() => window.__calls.weather), [], 'weather off: weatherFor never called');
  assert.equal(await page.isVisible('#weather'), false, 'weather off: its markup stays hidden');
  assert.equal(await page.locator('.wxb, .wxtag, .wx-route').count(), 0, 'weather off: nothing drawn');
  assert.equal(await page.locator('.stop .wxclock').count(), 0, 'weather off: rows have no arrival times');
  assert.deepEqual(errors, [], 'no script errors');
  await context.close();
});

test('ui: location button hidden on desktop; phone shows it, plans from GPS, hides Print', async () => {
  const desk = await open({ results: [{ result: sample }] });
  assert.equal(await desk.page.isVisible('#locate'), false, 'no location button on desktop');
  assert.equal(await desk.page.isVisible('#print'), true);
  await desk.context.close();

  const phone = await open({ phone: true, results: [{ result: sample }] }, PHONE);
  const { page } = phone;
  assert.equal(await page.isVisible('#locate'), true);
  assert.equal(await page.isVisible('#print'), false, 'no Print on phones');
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
  // Print codes: only the codes, trip header and stop lists go to paper.
  assert.equal(await page.isVisible('#printSend'), true);
  await page.click('#printSend');
  assert.deepEqual(await page.evaluate(() => window.__calls.print), ['print-qr'], 'printed once, in codes-only mode');
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.isVisible('#planner'), false, 'trip form not printed');
  assert.equal(await page.isVisible('.stats'), false, 'stats not printed');
  assert.equal(await page.isVisible('#sendLegs .qr svg'), true, 'QR code printed');
  assert.equal(await page.isVisible('#sendLegs .copy'), false, 'no Copy link button on paper');
  assert.equal(await page.isVisible('#closeSend'), false);
  assert.match(await text(page, '#sendPrintHead'), /^Fuelway: .+ → .+ · printed /);
  assert.equal(await page.locator('#sendLegs .legstops li').count(), sample.stops.length, 'every fuel stop listed on paper');
  await page.emulateMedia({ media: 'screen' });
  await page.click('#closeSend'); assert.equal(await page.isVisible('#sendPanel'), false);
  assert.equal(await page.evaluate(() => document.body.classList.contains('print-qr')), false, 'closing ends codes-only print mode');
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
  assert.equal(await page.isVisible('#printSend'), false, 'no printing from the phone app');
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
  const { page, context } = await open({ results: [{ result: sample }], lastInputs: last });
  await page.waitForFunction(() => document.getElementById('destination').value === 'Boise, ID');
  assert.equal(await page.inputValue('#origin'), '', 'a stale GPS position is not reused');
  assert.equal(await page.inputValue('#tank'), '21.4'); assert.equal(await page.inputValue('#mpg'), '18');
  assert.equal(await page.isChecked('input[name="fuel"][value="diesel"]'), true);
  assert.equal(await page.inputValue('#reserve'), '0.35'); assert.equal(await page.inputValue('#startFraction'), '0.5');
  assert.equal(await page.inputValue('#backupPrice'), '4.25'); assert.equal(await page.inputValue('#stopMinutes'), '30');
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
    await page.evaluate(d => document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { departure: d } })), departure);
    await page.waitForFunction(() => document.getElementById('count').textContent === '0');
    const calls = await page.evaluate(() => window.__calls.plan);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { ...calls[0], departure }, 'same inputs plus the departure');
    assert.equal(await page.locator('.stop').count(), 2, 're-rendered with the new result');
    assert.match(await text(page, '#status'), /Trip ready: 0 fuel stops/);
    assert.equal(await page.evaluate(() => window.__planned), 2, 'fuelway:planned fires for the re-plan too');
    assert.equal(await page.inputValue('#destination'), INPUT.destination, 'the form is left as it was');
    assert.deepEqual(errors, [], 'no script errors');
    await context.close();
  }
});

// ---------- weather on the trip map (row B5) ----------
const planWithWeather = async page => { await fill(page); await page.click('#submit'); await page.waitForSelector('#weather[data-state="ready"], #weather[data-state="failed"]'); };
const idle = page => page.evaluate(() => new Promise(r => setTimeout(r, 300)));
// The fuel plan zooms the map to the route with Leaflet's zoom animation; balloons are laid out again when it ends.
const settled = async page => { await idle(page); await page.waitForFunction(() => !document.querySelector('.leaflet-zoom-anim')); };
// Each row's arrival time in its own place's zone, worked out from the trip itself.
const rowClocks = departure => [[0, sample.from.lng], ...sample.stops.map(s => [s.arriveAfterSeconds, s.lng]), [sample.totalSeconds, sample.to.lng]]
  .map(([seconds, lng]) => formatTime(departure + seconds * 1000, zoneAt(lng), { weekday: 'short', hour: 'numeric', minute: '2-digit' }));
const calls = page => page.evaluate(() => ({ plan: window.__calls.plan.length, weather: window.__calls.weather.length }));
const rects = loc => loc.evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }));
const apart = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;

test('ui: weather: rows show each place\'s arrival time from the first load; the switch button changes the departure on screen, with no re-plan and no new weather request', async () => {
  const [first, better] = wxStormy.candidates;
  assert.equal(first.level, 'postpone'); assert.equal(first.better.departure, better.departure);
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, results: [{ result: sample }], weather: [{ result: wxStormy }] }, viewport);
    try {
      await planWithWeather(page);
      assert.equal(await text(page, '#wxSentence'), first.sentence);
      assert.match(first.sentence, /^Snow 160 mi past Gas 8 around 12:35 pm\. Leaving 3 hours later misses it\.$/);
      assert.equal(await text(page, '#wxSwitch'), 'Leave Mon 9:00 am instead');
      assert.match(await text(page, '#wxWhen'), /^LEAVING MON DEC 7 6:00 AM · ARRIVING 5:55 PM$/, 'arriving in Pacific time');
      const before = await page.locator('.stop .wxclock').allTextContents();
      assert.deepEqual(before, rowClocks(first.departure), 'each row\'s arrival time from the first load, in its own zone');
      assert.deepEqual(before, ['Mon 6:00 am', 'Mon 9:48 am', 'Mon 12:51 pm', 'Mon 5:06 pm', 'Mon 5:55 pm'], 'the second fuel stop on is in Pacific time');
      assert.deepEqual(await page.locator('.stop').evaluateAll(rs => rs.map(r => r.querySelectorAll('.wxclock').length)), [1, 1, 1, 1, 1], 'one time per row');
      if (phone) { await page.focus('#wxSwitch'); await page.keyboard.press('Enter'); } else await page.click('#wxSwitch');
      await page.waitForFunction(s => document.getElementById('wxSentence').textContent === s, better.sentence);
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

test('ui: weather: picking a day and time changes the departure on screen, with no re-plan and no new weather request; an arrival the next day says so, judged by the calendar where it arrives', async () => {
  const { page, context, errors } = await open({ features: { ...WEATHER_ON, weatherDrive: true }, results: [{ result: sample }], weather: [{ result: wxStormy }] });
  try {
    await planWithWeather(page);
    assert.equal(await page.locator('label[for="wxDay"]').textContent(), 'Leave on');
    assert.equal(await page.locator('label[for="wxTime"]').textContent(), 'At');
    assert.deepEqual(await page.locator('#wxDay option').allTextContents(), ['Mon Dec 7', 'Tue Dec 8', 'Wed Dec 9', 'Thu Dec 10', 'Fri Dec 11']);
    assert.deepEqual(await page.locator('#wxTime option').allTextContents(), ['6:00 am', '9:00 am', 'Noon', '3:00 pm', '6:00 pm']);
    assert.equal(Number(await page.inputValue('#wxTime')), wxStormy.defaultDeparture, 'the default departure is chosen');
    const wed6 = Date.parse('2026-12-09T13:00:00Z'), wed3 = Date.parse('2026-12-09T22:00:00Z');
    const at = d => wxStormy.candidates.find(c => c.departure === d);
    await page.selectOption('#wxDay', { label: 'Wed Dec 9' });
    await page.waitForFunction(v => document.getElementById('wxTime').value === v, String(wed6));
    assert.equal(await text(page, '#wxSentence'), at(wed6).sentence, 'a new day keeps the time of day');
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(wed6));
    await page.focus('#wxTime');
    await page.selectOption('#wxTime', { label: '3:00 pm' });
    await page.waitForFunction(s => document.getElementById('wxSentence').textContent === s, at(wed3).sentence);
    assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), rowClocks(wed3));
    assert.equal(await page.locator('.stop .wxclock').first().textContent(), 'Wed 3:00 pm');
    const thu = formatTime(wed3 + sample.totalSeconds * 1000, PACIFIC);
    assert.equal(thu, '2:55 am', 'the fixture arrives early on Thursday');
    assert.equal(await text(page, '#wxWhen'), `LEAVING WED DEC 9 3:00 PM · ARRIVING ${thu.toUpperCase()} NEXT DAY`);
    assert.equal(await text(page, '#wxDriveTo'), `${thu} next day · Albany`, 'play the drive\'s end label too');
    // Leaving Wed noon: 11:55 pm in Albany, already past midnight in Provo. Still the same day in Albany's own zone.
    const wed12 = Date.parse('2026-12-09T19:00:00Z'), late = wed12 + sample.totalSeconds * 1000;
    assert.deepEqual([formatTime(late, PACIFIC), formatTime(late, ZONE, { weekday: 'short' })], ['11:55 pm', 'Thu'], 'the fixture crosses midnight only in Provo');
    await page.selectOption('#wxTime', { label: 'Noon' });
    await page.waitForFunction(s => document.getElementById('wxSentence').textContent === s, at(wed12).sentence);
    assert.equal(await text(page, '#wxWhen'), 'LEAVING WED DEC 9 NOON · ARRIVING 11:55 PM', 'the same day where it arrives');
    assert.equal(await text(page, '#wxDriveTo'), '11:55 pm · Albany');
    assert.equal(await page.locator('#wxDay option:checked').textContent(), 'Wed Dec 9', 'the picker keeps the chosen day');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'wxTime', 'focus stays on the control that was used');
    await idle(page);
    assert.deepEqual(await calls(page), { plan: 1, weather: 1 }, 'no re-plan and no new weather request');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: weather: balloons over the start, each fuel stop, the destination and the worst moment; apart, on the map, icon and temperature only on a phone', async () => {
  const pts = wxStormy.candidates[0].points;
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, results: [{ result: sample }], weather: [{ result: wxStormy }] }, viewport);
    try {
      await planWithWeather(page); await settled(page);
      const balloons = page.locator('.wxb');
      assert.equal(await balloons.count(), sample.stops.length + 3, 'start, 3 fuel stops, destination, and the snow 160 mi past Gas 8');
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
      const snow = balloons.filter({ has: page.locator('.wxb-name', { hasText: '160 mi past Gas 8' }) });
      assert.equal(await snow.count(), 1, 'the worst moment gets its own balloon');
      assert.equal(await snow.locator('.wxb-temp').textContent(), '29°F');
      assert.ok(await snow.locator('.wxb-icon svg').count() === 1);
      if (!phone) {
        assert.equal(await start.locator('.wxb-time').textContent(), 'Mon 6:00 am');
        assert.equal(await start.locator('.wxb-cond').textContent(), 'Clear');
        assert.equal(await snow.locator('.wxb-time').textContent(), 'Mon 12:35 pm');
        assert.equal(await snow.locator('.wxb-cond').textContent(), 'Snow');
        assert.deepEqual(await balloons.locator('.wxb-name').allTextContents(), ['Provo · start', 'Gas 8 · fuel', '160 mi past Gas 8', 'Gas 8 · fuel', 'Gas 10 · fuel', 'Albany · arrive']);
        const times = await balloons.locator('.wxb-time').allTextContents();
        assert.deepEqual(await page.locator('.stop .wxclock').allTextContents(), times.filter((_, i) => i !== 2), 'each row\'s time matches its balloon, Pacific ones included');
      } else {
        for (const sel of ['.wxb-name', '.wxb-time', '.wxb-cond']) assert.equal(await page.locator(`.wxb ${sel}:visible`).count(), 0, `${sel} hidden at phone width`);
        assert.equal(await page.locator('.wxb .wxb-icon:visible').count(), 6, 'icon shown');
        assert.equal(await page.locator('.wxb .wxb-temp:visible').count(), 6, 'temperature shown');
      }
      await page.click('#wxSwitch'); // Mon 9 am is clear all the way: no worst-moment balloon
      await page.waitForFunction(n => document.querySelectorAll('.wxb').length === n, sample.stops.length + 2);
      assert.equal(await page.locator('.wx-route').count(), 0, 'and no bad stretch');
      assert.deepEqual(await calls(page), { plan: 1, weather: 1 });
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }
});

test('ui: weather: the bad stretch is drawn thick in its level\'s colour, each stop row gains one tag, Google\'s source line shows, keyboard reaches it all, nothing overflows a phone', async () => {
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]]) {
    const { page, context, errors } = await open({ phone, features: WEATHER_ON, results: [{ result: sample }], weather: [{ result: wxStormy }] }, viewport);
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

test('ui: weather: no forecast shows "No forecast yet", a partial failure names the gap, a total failure says so plainly; the fuel plan always shows first, and clearing removes it all', async () => {
  const { page, context, errors } = await open({
    features: WEATHER_ON, weatherDelayMs: 400,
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
    assert.equal(await page.locator('.stop .wxtag').nth(2).textContent(), 'No forecast yet', 'the fuel stop with no forecast');
    assert.match(await page.locator('.stop .wxtag').nth(2).getAttribute('class'), /\blvl-unknown\b/);
    const gap = page.locator('.wxb', { has: page.locator('.wxb-name', { hasText: 'Gas 8 · fuel' }) }).nth(1);
    assert.equal(await gap.locator('.wxb-cond').textContent(), 'No forecast yet');
    assert.equal(await page.locator('.wxb-cond', { hasText: /^Clear$/ }).count(), sample.stops.length + 1, 'the rest are clear; the gap is never shown as clear');
    assert.equal(await text(page, '#wxNote'), 'No forecast yet at mile 479 and at mile 550. ' + wxPartial.alertsNote);
    assert.match(wxPartial.alertsNote, /couldn't be checked at mile 731, between mile 800 and 880/);
    assert.equal(await text(page, '#wxSentence'), wxPartial.candidates[0].sentence);

    for (const message of [wxTotal.message, 'Weather forecasts are not available for this trip right now.']) {
      await page.click('#submit');
      await page.waitForSelector('#weather[data-state="failed"]');
      assert.equal(await text(page, '#wxMessage'), message, 'one plain message');
      for (const sel of ['#wxPicker', '#wxVerdict', '.wxlegend', '#wxSource']) assert.equal(await page.isVisible(sel), false, `${sel} hidden on a total failure`);
      assert.equal(await page.locator('.wxb, .wxtag, .wxclock, .wx-route').count(), 0, 'nothing drawn');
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

// ---------- play the drive (row B5b) ----------
const DRIVE_ON = { weather: true, weatherDrive: true, stops: true };
// Opens with Playwright's fake clock, plans the stormy trip and stops the clock once the balloons have settled.
async function openDrive(viewport = DESKTOP, extra = {}) {
  const opened = await open({ features: DRIVE_ON, results: [{ result: sample }], weather: [{ result: wxStormy }], clock: true, ...extra }, viewport);
  try {
    await planWithWeather(opened.page); await settled(opened.page);
    await opened.page.waitForSelector('#wxDrive:not([hidden])'); await opened.page.waitForSelector('.wxcar');
    await opened.page.clock.pauseAt(await opened.page.evaluate(() => Date.now()) + 1000);
  } catch (err) { await opened.context.close(); throw err; }
  return opened;
}
const slider = page => page.inputValue('#wxScrub').then(Number);
const playName = page => page.locator('#wxPlay').textContent();
// The car's centre on the map (map-relative, so a page scroll doesn't count as a move).
const carAt = page => page.locator('.wxcar').evaluate(e => { const r = e.getBoundingClientRect(), m = document.getElementById('map').getBoundingClientRect(); return [Math.round(r.left + r.width / 2 - m.left), Math.round(r.top + r.height / 2 - m.top)]; });
const scrub = (page, v) => page.locator('#wxScrub').fill(String(v));
const bubble = page => page.locator('.wxbub').evaluate(b => ({ shown: !b.hidden && b.offsetParent !== null, time: b.querySelector('.wxbub-time').textContent, cond: b.querySelector('.wxbub-cond').textContent,
  temp: b.querySelector('.wxbub-temp').textContent, place: b.querySelector('.wxbub-place').textContent, lvl: b.className.match(/lvl-(\w+)/)[1] }));
const balloonOpacity = page => page.locator('.wxb').evaluateAll(bs => [...new Set(bs.map(b => getComputedStyle(b).opacity))]);
// The bubble's clock for a trip time (seconds) under a departure, in that point's own zone.
const bubbleClock = (departure, seconds, zone) => formatTime(departure + seconds * 1000, zone, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).toUpperCase();
const near = (v, want, slack) => Math.abs(v - want) <= slack;

test('ui: play the drive: nothing moves before play; play and pause; the trip takes about 16, 8 and 4 seconds at 1x, 2x and 4x and stops on arrival', async () => {
  const { page, context, errors } = await openDrive();
  try {
    const start = await carAt(page);
    assert.equal(await playName(page), 'Play the drive');
    assert.deepEqual(await page.locator('#wxDrive [aria-pressed="true"]').allTextContents(), ['1x'], '1x until the driver picks another');
    await page.clock.runFor(20000);
    assert.equal(await slider(page), 0, 'nothing moves until play');
    assert.deepEqual(await carAt(page), start);
    assert.equal((await bubble(page)).shown, false);

    await page.click('#wxPlay');
    assert.equal(await playName(page), 'Pause');
    await page.clock.runFor(8000);
    assert.ok(near(await slider(page), 500, 15), `half way after 8 s at 1x (at ${await slider(page)})`);
    assert.notDeepEqual(await carAt(page), start, 'the car has moved');
    await page.click('#wxPlay');
    assert.equal(await playName(page), 'Play the drive');
    const paused = [await slider(page), await carAt(page)];
    await page.clock.runFor(5000);
    assert.deepEqual([await slider(page), await carAt(page)], paused, 'pause stops it');
    await page.click('#wxPlay'); await page.clock.runFor(7700);
    assert.ok(await slider(page) < 1000, 'still driving just before 16 s');
    await page.clock.runFor(600);
    assert.equal(await slider(page), 1000, 'arrived after about 16 s');
    assert.equal(await playName(page), 'Play again', 'stopped on arrival');
    const end = await carAt(page);
    await page.clock.runFor(3000);
    assert.deepEqual(await carAt(page), end, 'it stays at the end');

    // 2x by mouse, 4x by keyboard; play again starts from the beginning.
    for (const [speed, seconds, keyboard] of [[2, 8, false], [4, 4, true]]) {
      const button = page.locator('#wxDrive button', { hasText: `${speed}x` });
      if (keyboard) { await button.focus(); await page.keyboard.press('Enter'); await page.focus('#wxPlay'); await page.keyboard.press('Space'); }
      else { await button.click(); await page.click('#wxPlay'); }
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#wxDrive [aria-pressed="true"]').count(), 1);
      await page.clock.runFor(seconds * 500);
      assert.ok(near(await slider(page), 500, 15), `half way after ${seconds / 2} s at ${speed}x (at ${await slider(page)})`);
      await page.clock.runFor(seconds * 500 - 300);
      assert.ok(await slider(page) < 1000, `still driving just before ${seconds} s at ${speed}x`);
      await page.clock.runFor(400);
      assert.equal(await slider(page), 1000, `arrived after about ${seconds} s at ${speed}x`);
    }
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: play the drive: the slider moves the car and its bubble (local time in Pacific too, place, condition, temperature, after dark); the car waits at a fuel stop for its minutes; balloons fade mid-trip and return at the end and the start', async () => {
  const { page, context, errors } = await openDrive();
  try {
    const c = wxStormy.candidates[0], total = sample.totalSeconds, at = v => v / 1000 * total;
    const point = place => c.points.find(p => p.place === place);
    assert.deepEqual(await balloonOpacity(page), ['1']);
    const start = await carAt(page);

    const snow = point('160 mi past Gas 8'), vSnow = Math.round(snow.secondsFromStart / total * 1000);
    await scrub(page, vSnow);
    assert.notDeepEqual(await carAt(page), start, 'the slider moves the car');
    assert.deepEqual(await bubble(page), { shown: true, time: bubbleClock(c.departure, at(vSnow), ZONE), cond: 'Snow', temp: '29°F', place: '160 mi past Gas 8', lvl: 'postpone' });
    assert.equal((await bubble(page)).time, 'MON 12:36 PM');
    assert.deepEqual(await balloonOpacity(page), ['0.3'], 'balloons fade while the car is on the road');
    assert.match(await page.getAttribute('#wxScrub', 'aria-valuetext'), /^Mon 12:36 pm, Snow, 29°F, 160 mi past Gas 8$/);

    const dusk = point('221 mi past Gas 8'), vDusk = Math.round(dusk.secondsFromStart / total * 1000);
    assert.equal(dusk.timeZone, PACIFIC); assert.equal(dusk.dark, true);
    await page.focus('#wxScrub');
    for (let v = vSnow; v < vDusk; v++) await page.keyboard.press('ArrowRight');
    assert.equal(await slider(page), vDusk, 'the slider works by keyboard');
    assert.deepEqual(await bubble(page), { shown: true, time: `${bubbleClock(c.departure, at(vDusk), PACIFIC)} · AFTER DARK`, cond: 'Clear', temp: '40°F', place: '221 mi past Gas 8', lvl: 'clear' });
    assert.equal((await bubble(page)).time, 'MON 4:36 PM · AFTER DARK', 'Pacific time, an hour behind Provo');

    // Fuel stop 1: arrive at 13727 s, leave 15 minutes later. 1000 slider steps cover the trip, about 47 s each.
    const stop = sample.stops[0], arrive = Math.ceil(stop.arriveAfterSeconds / total * 1000), leave = Math.floor((stop.arriveAfterSeconds + sample.stopMinutes * 60) / total * 1000);
    assert.ok(leave - arrive >= 18, 'the stop spans many slider steps');
    await scrub(page, arrive); const there = await carAt(page);
    for (const v of [arrive + 9, leave]) { await scrub(page, v); assert.deepEqual(await carAt(page), there, `still at the stop at step ${v}`); }
    assert.equal((await bubble(page)).place, 'Fuel stop 1 · 15 min · Gas 8');
    await scrub(page, leave + 8); assert.notDeepEqual(await carAt(page), there, 'on the road again after the stop\'s 15 minutes');
    await scrub(page, arrive - 8); assert.notDeepEqual(await carAt(page), there, 'not there before it arrives');

    // Playing through a stop waits too: 15 minutes of a 46,506 s trip is about 310 ms at 1x.
    await scrub(page, arrive); await page.click('#wxPlay'); await page.clock.runFor(250); await page.click('#wxPlay');
    assert.deepEqual(await carAt(page), there, 'waiting at the stop while playing');

    await scrub(page, 1000);
    assert.deepEqual(await balloonOpacity(page), ['1'], 'balloons return on arrival');
    assert.equal((await bubble(page)).shown, false);
    await scrub(page, 400); assert.deepEqual(await balloonOpacity(page), ['0.3']);
    await scrub(page, 0);
    assert.deepEqual(await balloonOpacity(page), ['1'], 'and when the slider is back at the start');
    assert.deepEqual(await carAt(page), start);
    assert.deepEqual(await calls(page), { plan: 1, weather: 1 }, 'the drive asks for nothing');
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: play the drive: a departure change keeps the car\'s trip time and updates its bubble; a new plan, no forecast, a weather failure and a clear each leave no car and no running clock', async () => {
  const { page, context, errors } = await openDrive(DESKTOP, { results: [{ result: sample }, { result: sample }, { result: sample }, { error: 'Route failed' }], weather: [{ result: wxStormy }, { result: wxPartial }, { error: 'The weather service did not answer.' }] });
  try {
    await page.evaluate(() => { window.__frames = 0; const raf = window.requestAnimationFrame; window.requestAnimationFrame = f => { window.__frames++; return raf(f); }; });
    const frames = () => page.evaluate(() => window.__frames);
    const [first, better] = wxStormy.candidates, total = sample.totalSeconds;
    const snow = first.points.find(p => p.place === '160 mi past Gas 8'), v = Math.round(snow.secondsFromStart / total * 1000);
    await scrub(page, v);
    const car = await carAt(page);
    assert.equal((await bubble(page)).cond, 'Snow');
    await page.click('#wxSwitch'); // Mon 9 am: three hours later, clear
    await page.waitForFunction(s => document.getElementById('wxSentence').textContent === s, better.sentence);
    assert.equal(await slider(page), v, 'the car keeps its place in the trip');
    assert.deepEqual(await carAt(page), car);
    assert.deepEqual(await bubble(page), { shown: true, time: bubbleClock(better.departure, v / 1000 * total, ZONE), cond: 'Clear', temp: '40°F', place: '160 mi past Gas 8', lvl: 'clear' });
    assert.equal((await bubble(page)).time, 'MON 3:36 PM');
    assert.match(await page.locator('#wxDrive .wxends').textContent(), /^9:00 am · Provo.*8:55 pm · Albany$/, 'the clocks follow the departure');
    assert.deepEqual(await calls(page), { plan: 1, weather: 1 });

    // A new plan while it plays: the car goes back to the start and nothing runs.
    await page.click('#wxPlay'); await page.clock.runFor(500);
    assert.ok(await frames() > 0);
    await page.click('#submit');
    await page.waitForFunction(() => document.getElementById('wxScrub').value === '0' && document.querySelectorAll('.wxcar').length === 1);
    await page.waitForSelector('#weather[data-state="ready"]');
    let before = await frames(); await page.clock.runFor(3000);
    assert.equal(await frames(), before, 'no animation frame runs after a new plan');
    assert.equal(await slider(page), 0); assert.equal(await playName(page), 'Play the drive');
    assert.deepEqual(await balloonOpacity(page), ['1'], 'balloons back to full');

    // No forecast at the second fuel stop: the bubble says so, never clear.
    const gap = sample.stops[1].arriveAfterSeconds + 60;
    await scrub(page, Math.round(gap / total * 1000));
    assert.deepEqual([(await bubble(page)).cond, (await bubble(page)).temp, (await bubble(page)).lvl], ['No forecast yet', '', 'unknown']);
    await page.click('#wxPlay'); await page.clock.runFor(300);

    for (const why of ['a weather failure', 'a clear']) {
      await page.click('#submit');
      await page.waitForSelector(why === 'a clear' ? '#status.error' : '#weather[data-state="failed"]');
      assert.equal(await page.locator('.wxcar, .wxbub').count(), 0, `${why}: no car`);
      assert.equal(await page.isVisible('#wxDrive'), false, `${why}: no controls`);
      assert.equal(await page.locator('#map.wx-faded').count(), 0, `${why}: nothing faded`);
      before = await frames(); await page.clock.runFor(3000);
      assert.equal(await frames(), before, `${why}: no animation frame runs`);
      assert.equal(await slider(page), 0);
    }
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});

test('ui: play the drive: off by its switch (or with weather off) there are no controls and no car, and the weather still works; on a phone it fits and works by keyboard, and a two-day trip gives the arrival\'s weekday', async () => {
  for (const features of [{ weather: true, weatherDrive: false, stops: true }, { weather: false, weatherDrive: true, stops: true }]) {
    const { page, context, errors } = await open({ features, results: [{ result: sample }], weather: [{ result: wxStormy }] });
    try {
      await fill(page); await page.click('#submit'); await page.waitForSelector('.stop .legtime'); await idle(page);
      assert.equal(await page.isVisible('#wxDrive'), false, 'no controls');
      assert.equal(await page.locator('.wxcar, .wxbub, #map.wx-faded').count(), 0, 'nothing drawn');
      assert.equal(await page.isVisible('#weather'), features.weather, 'the weather shows as its own switch says');
      if (features.weather) assert.equal(await page.locator('.wxb').count(), sample.stops.length + 3, 'balloons as before');
      assert.deepEqual(errors, [], 'no script errors');
    } finally { await context.close(); }
  }

  const { page, context, errors } = await openDrive(PHONE, { phone: true, results: [{ result: slow }], weather: [{ result: wxSlow }] });
  try {
    // Leaving Mon 6:00 am in Provo, about 52 hours on the road: two calendar days later in Albany's own zone.
    const arrive = formatTime(wxSlow.defaultDeparture + slow.totalSeconds * 1000, PACIFIC, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    assert.match(arrive, /^Wed /, 'the fixture arrives two days later');
    assert.equal(await text(page, '#wxWhen'), `LEAVING MON DEC 7 6:00 AM · ARRIVING ${arrive.toUpperCase()}`);
    assert.equal(await text(page, '#wxDriveTo'), `${arrive} · Albany`);
    const box = await rects(page.locator('#wxDrive'));
    assert.ok(box[0].r <= PHONE.width && box[0].l >= 0, 'the controls fit the phone width');
    assert.deepEqual(await page.locator('#wxDrive button, #wxDrive input, #wxDrive .wxends').evaluateAll(es => es.filter(e => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > window.innerWidth).map(e => e.id || e.textContent)), [], 'nothing inside them overflows');
    await page.focus('#wxPlay');
    const reached = ['wxPlay'];
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); reached.push(await page.evaluate(() => document.activeElement.id || document.activeElement.textContent)); }
    assert.deepEqual(reached, ['wxPlay', '1x', '2x', '4x', 'wxScrub'], 'Tab reaches play, each speed and the slider in order');
    await page.keyboard.press('End');
    assert.equal(await slider(page), 1000);
    await page.keyboard.press('Home'); await page.keyboard.press('PageUp');
    assert.ok(await slider(page) > 0);
    const [b, map] = await page.evaluate(() => ['.wxbub', '#map'].map(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }));
    assert.ok(b.l >= map.l && b.r <= map.r && b.t >= map.t && b.b <= map.b, `the bubble stays on the map (${JSON.stringify([b, map])})`);
    await page.focus('#wxPlay'); await page.keyboard.press('Enter');
    assert.equal(await playName(page), 'Pause');
    await page.clock.runFor(1000);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `page fits the phone width while it plays (overflow ${overflow}px)`);
    assert.deepEqual(errors, [], 'no script errors');
  } finally { await context.close(); }
});
