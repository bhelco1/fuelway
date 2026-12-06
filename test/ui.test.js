'use strict';
// Screen tests: the real Fuelway UI (src/renderer) in Chrome, with a fake window.fuelway.
// Needs `npm install` (for playwright-core) and Google Chrome. CHROME_PATH overrides where Chrome is.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { planFullTrip } = require('../src/core/trip');
const { INPUT, fakeGoogle } = require('./fake-google');

let chromium;
try { ({ chromium } = require('playwright-core')); } catch { /* reported below */ }
const PAGE = 'file://' + path.join(__dirname, '..', 'src', 'renderer', 'index.html');
const DESKTOP = { width: 1320, height: 900 }, PHONE = { width: 390, height: 844 };

let browser, sample, longTrip, noStops;
test.before(async () => {
  if (!chromium) throw new Error('playwright-core is not installed. Run `npm install` in ~/Projects/Fuelway first.');
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  sample = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // a realistic trip result
  longTrip = await planFullTrip({ ...INPUT, tank: 3 }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // many stops
  noStops = await planFullTrip({ ...INPUT, tank: 100 }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl }); // makes it on one tank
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
    window.__calls = { plan: [], mapSession: 0, setKey: [], copy: [], print: [] };
    window.print = () => window.__calls.print.push(document.body.className);
    let planCount = 0;
    window.fuelway = {
      getSettings: async () => ({ hasKey: c.hasKey !== false || window.__keySaved === true, builtIn: true, keyHint: '', lastInputs: c.lastInputs || null }),
      setKey: async k => { window.__calls.setKey.push(k); if (k === 'BAD') return { ok: false, error: 'Your Google API key was not accepted.' }; window.__keySaved = true; return { ok: true }; },
      planTrip: async input => {
        window.__calls.plan.push(input);
        if (c.delayMs) await new Promise(res => setTimeout(res, c.delayMs));
        const r = (c.results || [])[planCount++] || c.results[c.results.length - 1];
        return r.error ? { ok: false, error: r.error } : { ok: true, result: r.result };
      },
      mapSession: async () => { const n = ++window.__calls.mapSession; return n <= (c.mapFailures || 0) ? { ok: false, error: 'Map tiles unavailable. Enable "Map Tiles API".' } : { ok: true, session: 'S', key: 'K' }; },
      onProgress: () => {},
      platform: c.phone ? 'phone' : 'desktop',
      copyText: async t => { window.__calls.copy.push(t); return true; },
    };
    if (c.phone) { delete window.fuelway.copyText; window.fuelway.canPrint = false; window.fuelway.getLocation = async () => ({ ok: true, lat: 40.25, lng: -111.65 }); }
  }, cfg);
  await page.goto(PAGE);
  return { page, context, errors };
}
const fill = async page => { await page.fill('#origin', INPUT.origin); await page.fill('#destination', INPUT.destination); await page.fill('#tank', '21.4'); await page.fill('#mpg', '18'); };
const text = (page, sel) => page.textContent(sel).then(t => t.trim());

test('ui: a planned trip shows distance, total time, stops, prices, leg times and fuel type', async () => {
  const { page, context, errors } = await open({ results: [{ result: sample }], lastInputs: { fuel: 'premium' } });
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
