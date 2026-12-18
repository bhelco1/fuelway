'use strict';
// Weather forecasts for a trip (plan 5.1, 5.2; row B3): paging, normalisation, call budget, cache, failures, switch, bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('../src/core/http');
const { fetchForecast, weatherFor, createForecastCache } = require('../src/core/weather');
const { planFullTrip } = require('../src/core/trip');
const { buildTimeline } = require('../src/core/timeline');
const { createBridge } = require('../mobile/bridge-core');
const { INPUT, PTS, fakeGoogle } = require('./fake-google');
const { fakeWeather, pagesAt, nwsAlert } = require('./fake-weather');
const { jsonResponse } = require('./helpers');

const HOUR = 3600000, MIN = 60000;
// Mon 7 Dec 2026, 5:20 am in Denver (MST, UTC-7). The last candidate departure is Fri 11 Dec, 6 pm MST = 12 Dec 01:00 UTC.
const NOW = Date.parse('2026-12-07T12:20:00Z');
const LAST_DEPARTURE = Date.parse('2026-12-12T01:00:00Z');
// Price timestamps: one fixed instant per run, so re-plans compare exactly; fresh, since prices over 10 days old are dropped.
const PRICED_AT = new Date().toISOString();
const START = { lat: 40.23, lng: -111.66 }; // fake-google's start, rounded to 0.01°
const noSleep = async () => {};
const tripOnce = planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime: PRICED_AT }).fetchImpl });
// Each test gets its own copy, so one test's changes can't hide another's.
const planned = async () => structuredClone(await tripOnce);
const run = (trip, fake, opts = {}) => weatherFor(trip, { apiKey: 'KEY', fetchImpl: fake.fetchImpl, now: NOW, sleep: noSleep, cache: createForecastCache(), ...opts });
const locations = calls => [...new Set(calls.pages.map(p => `${p.lat},${p.lng}`))];
const nwsPoints = calls => calls.nws.map(c => new URL(c.url).searchParams.get('point'));
const USER_AGENT = 'Fuelway (github.com/bhelco1/fuelway)';
const nudge = (trip, d) => {
  const move = o => ({ ...o, lat: o.lat + d, lng: o.lng + d });
  return { ...trip, from: move(trip.from), to: move(trip.to), stops: trip.stops.map(move), points: trip.points.map(([a, b]) => [a + d, b + d]) };
};

test('weather: follows nextPageToken 24 hours a page, sends key= and IMPERIAL, keeps timeZone, converts metric replies', async () => {
  const stormy = (_p, i) => (i === 49 ? { gustMph: 50, visibilityMiles: 0.25, tempF: 32, condition: 'Windy', precipType: 'SNOW', precipPercent: 60, thunderPercent: 5 } : {});
  const fake = fakeWeather({ now: NOW, timeZone: 'America/Boise', weather: stormy });
  const fc = await fetchForecast(createClient({ apiKey: 'KEY', fetchImpl: fake.fetchImpl }), { lat: 43.6, lng: -116.2 }, { hours: 50 });
  assert.deepEqual(fake.calls.pages.map(p => [p.page, p.hours, p.pageSize, p.units]), [[0, 50, 24, 'IMPERIAL'], [1, 50, 24, 'IMPERIAL'], [2, 50, 24, 'IMPERIAL']]);
  fake.calls.urls.forEach((url, i) => {
    const q = new URL(url).searchParams;
    assert.equal(q.get('key'), 'KEY');
    assert.equal(q.has('pageToken'), i > 0, 'page 1 has no token; later pages carry the one they were given');
  });
  assert.ok(fake.calls.headers.every(h => !Object.keys(h).some(k => /api-key/i.test(k))), 'the key goes in the query only');
  assert.equal(fc.timeZone, 'America/Boise');
  const from = Math.floor(NOW / HOUR) * HOUR;
  assert.deepEqual(fc.hours.map(h => Date.parse(h.start)), Array.from({ length: 50 }, (_, i) => from + i * HOUR));
  assert.deepEqual(fc.hours[49], { start: new Date(from + 49 * HOUR).toISOString(), end: new Date(from + 50 * HOUR).toISOString(),
    precipType: 'SNOW', precipPercent: 60, thunderPercent: 5, gustMph: 50, visibilityMiles: 0.25, condition: 'Windy', tempF: 32 });

  const metric = fakeWeather({ now: NOW, metric: true, weather: stormy });
  const m = await fetchForecast(createClient({ apiKey: 'KEY', fetchImpl: metric.fetchImpl }), { lat: 43.6, lng: -116.2 }, { hours: 50 });
  assert.deepEqual([m.hours[49].gustMph, m.hours[49].visibilityMiles, m.hours[49].tempF], [50, 0.25, 32], 'km/h, km and °C come back as mph, miles and °F');
  assert.deepEqual([m.hours[0].gustMph, m.hours[0].visibilityMiles, m.hours[0].tempF], [10, 10, 40]);

  const broken = fakeWeather({ now: NOW, endless: true });
  await assert.rejects(fetchForecast(createClient({ apiKey: 'KEY', fetchImpl: broken.fetchImpl }), { lat: 43.6, lng: -116.2 }, { hours: 240 }), /more forecast pages/);
  assert.equal(broken.calls.pages.length, 10, 'a server that never stops offering pages is cut off at the API\'s 10');
});

test('weather: call budget: ≤ 30 points, one chain per point, ≤ 6 at a time, pages for the computed hours; cached for 30 minutes', async () => {
  const trip = await planned();
  const points = buildTimeline(trip);
  assert.ok(points.length <= 30);
  const fake = fakeWeather({ now: NOW });
  const cache = createForecastCache();
  const result = await run(trip, fake, { cache });
  assert.equal(result.status, 'ok');
  assert.equal(result.points.length, points.length);
  assert.ok(result.points.every(p => p.forecast && p.forecast.timeZone === 'America/Denver'), 'every point has its forecast');
  assert.equal(result.candidates.length, 25, 'one fetch serves all 25 candidate departures (5:20 am: all of today is ahead)');

  // The start goes first: its zone fixes the last candidate. Before that is known, it asks for the most the start can
  // need: 4 days + 18 h from local midnight, plus the hour holding that instant = 115 hours, asked as its 5 whole pages.
  const chains = locations(fake.calls);
  assert.ok(chains.length <= points.length);
  assert.equal(chains[0], `${START.lat},${START.lng}`);
  const startPages = pagesAt(fake.calls, START);
  assert.deepEqual(startPages.map(p => p.page), [0, 1, 2, 3, 4]);
  assert.ok(startPages.every(p => p.hours === 120));
  // Every other point: the hours from the start of this hour that reach the last departure plus the whole trip, as whole pages.
  assert.equal(Math.floor((LAST_DEPARTURE + trip.totalSeconds * 1000 - Date.parse('2026-12-07T12:00:00Z')) / HOUR) + 1, 122);
  const hours = 144;
  for (const key of chains.slice(1)) {
    const [lat, lng] = key.split(',').map(Number);
    assert.deepEqual(pagesAt(fake.calls, { lat, lng }).map(p => [p.page, p.hours]), [[0, hours], [1, hours], [2, hours], [3, hours], [4, hours], [5, hours]], key);
  }
  assert.equal(fake.calls.urls.length, 5 + (chains.length - 1) * 6);
  assert.equal(fake.calls.urls.length, 125, 'a first plan costs what it did before #52');
  assert.ok(fake.calls.maxInFlight <= 6, `${fake.calls.maxInFlight} requests at once`);

  // #79: the driver may leave "Now" or at any half hour up to the last candidate. Each is scored from the forecasts already
  // fetched: changing the departure asks nothing, forecast or alert.
  const pick = fakeWeather({ now: NOW });
  for (const at of [NOW, Date.parse('2026-12-07T14:30:00Z'), LAST_DEPARTURE - 30 * MIN, LAST_DEPARTURE]) {
    const chosen = (await run({ ...trip, departure: new Date(at).toISOString() }, pick, { cache })).chosen;
    assert.deepEqual([chosen.departure, chosen.points.at(-1).arrival], [at, at + trip.totalSeconds * 1000], new Date(at).toISOString());
  }
  assert.deepEqual([pick.calls.urls.length, pick.calls.nws.length], [0, 0], 'no request for any departure offered');

  // #52: re-plans reuse every forecast that still reaches far enough; only places not fetched yet are asked for.
  const seen = [...chains];
  const replan = async (input, google = {}) => {
    const next = await planFullTrip(input, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime: PRICED_AT, ...google }).fetchImpl });
    const step = fakeWeather({ now: NOW }), had = new Set(seen);
    const result = await run(next, step, { cache });
    assert.equal(result.status, 'ok');
    const asked = locations(step.calls);
    seen.push(...asked);
    return { trip: next, result, pages: step.calls.pages, calls: step.calls.urls.length, refetched: asked.filter(k => had.has(k)), asked };
  };
  const meal = { id: 'meal', name: 'Diner', address: '', lat: PTS[200][0], lng: PTS[200][1], minutes: 45,
    driveMeters: 1000, driveSeconds: 60, backMeters: 1000, backSeconds: 60, detourMeters: 1609.344, detourSeconds: 120 };
  const added = await replan({ ...INPUT, extraStops: [meal] });
  assert.deepEqual(added.refetched, [], 'adding a 45-minute stop refetches no place already fetched');
  assert.equal(added.calls, 6 * added.asked.length);
  assert.equal(added.calls, 24, 'only the stop and the three fuel stops the fake moved (its stations follow the searched stretch)');
  const fuel = await replan({ ...INPUT, extraStops: [meal], fuel: 'diesel', backupPrice: 3.9 });
  assert.deepEqual(fuel.refetched, [], 'a fuel-type re-plan refetches no place already fetched');
  assert.equal((await replan({ ...INPUT, extraStops: [meal], fuel: 'premium', backupPrice: 3.5 })).calls, 0, 'same stations, other fuel: nothing asked');
  // A trip whose last hour passes the forecasts fetched does fetch again, with the extra page.
  const slow = await replan(INPUT, { mph: 20 });
  const placesBut = (t, start) => new Set(buildTimeline(t).map(p => `${Math.round(p.lat * 100) / 100},${Math.round(p.lng * 100) / 100}`).filter(k => k !== start));
  assert.deepEqual(new Set(slow.refetched), placesBut(slow.trip, chains[0]), 'every place but the start (its forecast is not tied to the trip) is fetched again');
  assert.equal(slow.calls, 7 * slow.asked.length);
  // A trip whose last hour is past the API's 240 (docs/weather-api-notes.md) asks for 240 hours, 10 pages, and no more.
  const crawl = await replan(INPUT, { mph: 5 });
  assert.ok(LAST_DEPARTURE + crawl.trip.totalSeconds * 1000 > Date.parse('2026-12-07T12:00:00Z') + 240 * HOUR);
  assert.ok(crawl.result.points.every(p => p.forecast), 'every place still has its forecast');
  assert.ok(crawl.pages.every(p => p.hours === 240), `asked ${[...new Set(crawl.pages.map(p => p.hours))]} hours`);
  assert.equal(crawl.calls, 10 * crawl.asked.length);
  // NWS alerts: one request per point, beside its forecast, ≤ 6 at a time; the Google key never goes to NWS.
  assert.deepEqual(nwsPoints(fake.calls).sort(), [...chains].sort(), 'one alerts request per point');
  assert.ok(fake.calls.nwsMaxInFlight <= 6, `${fake.calls.nwsMaxInFlight} alerts requests at once`);
  for (const c of fake.calls.nws) {
    assert.equal(c.headers['User-Agent'], USER_AGENT);
    assert.ok(!new URL(c.url).searchParams.has('key') && !JSON.stringify(c).includes('KEY'), `the key went to NWS: ${JSON.stringify(c)}`);
  }

  const again = fakeWeather({ now: NOW + 29 * MIN });
  await run(trip, again, { cache, now: NOW + 29 * MIN });
  await run(nudge(trip, 0.0004), again, { cache, now: NOW + 29 * MIN });
  assert.equal(again.calls.urls.length, 0, 'within 30 minutes, the same or nearly the same points ask nothing');
  assert.equal(again.calls.nws.length, 0, 'alerts are cached with the forecasts');
  const later = fakeWeather({ now: NOW + 31 * MIN });
  const fresh = await run(trip, later, { cache, now: NOW + 31 * MIN });
  assert.deepEqual(locations(later.calls), chains, 'after 30 minutes every point is fetched again');
  assert.deepEqual(nwsPoints(later.calls).sort(), [...chains].sort(), 'and its alerts');
  assert.equal(fresh.status, 'ok');
});

test('weather: a failed point is left out and the rest scored; when all fail, a plain message and no throw; the fuel plan is untouched', async () => {
  const trip = await planned();
  const before = structuredClone(trip);
  const points = buildTimeline(trip);
  const near = p => q => Math.abs(q.lat - p.lat) < 0.006 && Math.abs(q.lng - p.lng) < 0.006;
  const busy = points[3], offline = points[7];
  const fake = fakeWeather({ now: NOW, fail: q => (near(busy)(q) ? 503 : near(offline)(q) ? 'network' : null) });
  const result = await run(trip, fake);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.points.map(p => p.forecast === null), points.map((_, i) => i === 3 || i === 7));
  assert.deepEqual(result.missing, [{ fromMile: busy.mile, toMile: busy.mile }, { fromMile: offline.mile, toMile: offline.mile }]);
  assert.ok(result.candidates.length > 0 && result.candidates.every(c => c.points[0].level === 'clear'), 'the rest are scored');
  assert.equal(fake.calls.urls.filter(u => near(busy)({ lat: +new URL(u).searchParams.get('location.latitude'), lng: +new URL(u).searchParams.get('location.longitude') })).length, 4,
    'a 503 is retried 3 times, as Places and Routes are');

  const refused = fakeWeather({ now: NOW, fail: () => 403 });
  const none = await run(trip, refused);
  assert.equal(none.status, 'no-forecasts');
  assert.match(none.message, /^Weather forecasts are not available for this trip right now\. .*Weather API.*Fake failure 403/);
  assert.equal(refused.calls.urls.length, 1, 'with no forecast for the start no departure can be scored, so nothing more is asked');
  // #54: Google's 429 as Bobby saw it (project number replaced). A per-day limit says when weather comes back; neither
  // message shows Google's raw text.
  const quota = per => async () => jsonResponse(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: `Quota exceeded for quota metric 'Weather API - Forecast Hours Usage' and limit 'Weather API - Forecast Hours Usage per ${per}' of service 'weather.googleapis.com' for consumer 'project_number:000000000000'.` } });
  const daily = await run(trip, { fetchImpl: quota('day') });
  assert.equal(daily.status, 'no-forecasts');
  assert.equal(daily.message, 'Weather is not available today: the daily limit of weather requests for this app has been reached. It comes back after midnight Pacific time.');
  const minute = await run(trip, { fetchImpl: quota('minute') });
  assert.equal(minute.message, 'Weather forecasts are not available for this trip right now. Google says the request limit was reached. Wait a minute and try again.');
  for (const r of [daily, minute]) assert.doesNotMatch(r.message, /Quota exceeded|project_number|googleapis/, 'no raw Google text on screen');
  const noKey = await run(trip, fakeWeather({ now: NOW }), { apiKey: '' });
  assert.equal(noKey.status, 'no-forecasts');
  assert.match(noKey.message, /No Google API key/);
  assert.deepEqual(trip, before, 'weather never changes the planned trip');
});

test('weather: with the weather switch off nothing is fetched', async () => {
  const trip = await planned();
  const fake = fakeWeather({ now: NOW });
  const off = await run(trip, fake, { features: { weather: false, stops: true } });
  assert.equal(off.status, 'off');
  assert.deepEqual(off, { status: 'off' });
  assert.equal(fake.calls.urls.length, 0);
  assert.equal(fake.calls.nws.length, 0, 'NWS is not asked either');
});

test('weather: the phone bridge fetches with the saved key, returns the result without it, and reports errors plainly', async () => {
  const trip = await planned();
  const fake = fakeWeather({ now: NOW });
  const cache = createForecastCache();
  const m = new Map();
  const storage = { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
  const make = features => createBridge({ storage, bundledKey: 'BUILTIN-KEY-0000', features, testKey: async () => {}, planFullTrip: async () => ({}),
    createTileSession: async () => ({}), weatherFor: (t, opts) => weatherFor(t, { ...opts, fetchImpl: fake.fetchImpl, now: NOW, cache }) });
  const phone = make({ weather: true, stops: true });
  await phone.setKey('SAVED-KEY-9876');
  const reply = await phone.weatherFor(trip);
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'ok');
  assert.ok(fake.calls.urls.length > 0 && fake.calls.urls.every(u => new URL(u).searchParams.get('key') === 'SAVED-KEY-9876'));
  const sent = JSON.stringify(reply);
  assert.ok(!sent.includes('SAVED-KEY-9876') && !sent.includes('BUILTIN-KEY-0000'), 'the key never goes back to the screen');
  const off = await make({ weather: false, stops: true }).weatherFor(trip);
  assert.equal(off.result && off.result.status, 'off');
  assert.deepEqual(off, { ok: true, result: { status: 'off' } });
  const broken = await phone.weatherFor(null);
  assert.equal(broken.ok, false);
  assert.equal(typeof broken.error, 'string');
});

test('weather: NWS alerts join each point\'s forecast: Cancel and non-Actual dropped, onset before effective, ends else expires; they change the level', async () => {
  const trip = await planned();
  // Candidates at the start, Mon 7 Dec MST: 6 am = 13:00Z, 9 am = 16:00Z, noon = 19:00Z, 3 pm = 22:00Z.
  const atStart = q => q.lat === START.lat && q.lng === START.lng;
  const fake = fakeWeather({ now: NOW, alerts: q => (atStart(q) ? [
    nwsAlert('Winter Storm Warning', { onset: '2026-12-07T09:00:00-07:00', ends: null, expires: '2026-12-07T12:00:00-07:00' }),
    nwsAlert('Wind Advisory', { onset: null, effective: '2026-12-07T05:00:00-07:00', ends: '2026-12-07T08:00:00-07:00', expires: '2026-12-08T00:00:00-07:00' }),
    nwsAlert('Blizzard Warning', { messageType: 'Cancel' }),
    nwsAlert('Ice Storm Warning', { status: 'Test' }),
    nwsAlert('High Wind Watch', {}),
  ] : []) });
  const result = await run(trip, fake);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.points[0].forecast.alerts, [
    { event: 'Winter Storm Warning', start: '2026-12-07T16:00:00.000Z', end: '2026-12-07T19:00:00.000Z' },
    { event: 'Wind Advisory', start: '2026-12-07T12:00:00.000Z', end: '2026-12-07T15:00:00.000Z' },
    { event: 'High Wind Watch', start: '2026-12-07T07:00:00.000Z', end: '2026-12-09T07:00:00.000Z' },
  ]);
  assert.ok(result.points.slice(1).every(p => p.forecast && Array.isArray(p.forecast.alerts) && p.forecast.alerts.length === 0));
  const at = iso => result.candidates.find(c => c.departure === Date.parse(iso));
  const levels = ['13', '16', '19', '22'].map(h => at(`2026-12-07T${h}:00:00Z`).level);
  assert.deepEqual(levels, ['some', 'postpone', 'clear', 'clear'], '6 am advisory; 9 am warning; noon both over; Cancel, Test and the watch never count');
  assert.equal(at('2026-12-07T16:00:00Z').sentence.split('.')[0], 'Winter Storm Warning near Provo, UT around 9:00 am');
  assert.deepEqual([result.alertsMissing, result.alertsNote], [[], null]);
});

test('weather: an NWS failure leaves the forecast scoring and adds a note; a 4xx (outside NWS\'s area) is no alerts and no note; 429 and 5xx retried once after 5 s', async () => {
  const trip = await planned();
  const points = buildTimeline(trip);
  const near = p => q => Math.abs(q.lat - p.lat) < 0.006 && Math.abs(q.lng - p.lng) < 0.006;
  const fail = { 1: (_q, n) => (n === 0 ? 429 : null), 3: () => 503, 4: () => 'network', 5: () => 404, 7: () => 'garbage' };
  const which = q => Object.keys(fail).find(i => near(points[i])(q));
  const sleeps = [];
  const fake = fakeWeather({ now: NOW, weather: q => (near(points[3])(q) ? { gustMph: 40 } : {}),
    alerts: q => (near(points[1])(q) ? [nwsAlert('Wind Advisory')] : []),
    alertsFail: (q, n) => (which(q) ? fail[which(q)](q, n) : null) });
  const result = await run(trip, fake, { sleep: async ms => { sleeps.push(ms); } });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.missing, [], 'every forecast arrived');
  assert.deepEqual(result.points.map(p => p.forecast.alerts === null), points.map((_, i) => [3, 4, 7].includes(i)));
  assert.deepEqual(result.points[5].forecast.alerts, [], '404: no alerts available here');
  assert.deepEqual(result.points[1].forecast.alerts.map(a => a.event), ['Wind Advisory'], 'a 429 is retried and the retry counts');
  assert.ok(result.candidates.every(c => c.points[3].level === 'some' && c.points[3].condition === 'Wind gusts 40 mph'), 'scored on its forecast alone');
  const r = m => Math.round(m);
  assert.deepEqual(result.alertsMissing, [{ fromMile: points[3].mile, toMile: points[4].mile }, { fromMile: points[7].mile, toMile: points[7].mile }]);
  assert.equal(result.alertsNote, `Weather Service warnings couldn't be checked between mile ${r(points[3].mile)} and ${r(points[4].mile)}, at mile ${r(points[7].mile)}.`);
  const tries = i => fake.calls.nws.filter(c => { const [lat, lng] = new URL(c.url).searchParams.get('point').split(',').map(Number); return near(points[i])({ lat, lng }); }).length;
  assert.deepEqual([1, 3, 4, 5, 7].map(tries), [2, 2, 1, 1, 1], 'one retry on 429 or 5xx only');
  assert.deepEqual(sleeps, [5000, 5000], 'NWS asks for about 5 s before a retry');

  const abroad = await run(trip, fakeWeather({ now: NOW, alertsFail: () => 400 }));
  assert.deepEqual([abroad.status, abroad.alertsMissing, abroad.alertsNote], ['ok', [], null]);
  assert.ok(abroad.points.every(p => Array.isArray(p.forecast.alerts) && p.forecast.alerts.length === 0));
  const gone = await run(trip, fakeWeather({ now: NOW, alertsFail: () => 404 }));
  assert.deepEqual([gone.status, gone.alertsMissing, gone.alertsNote], ['ok', [], null], '404: no alerts here, no note');
  // A 403 (NWS refusing Fuelway) is "couldn't check", not "no alerts": every point gets the note, and it isn't retried.
  const blocked = fakeWeather({ now: NOW, alertsFail: () => 403 });
  const waits = [];
  const refused = await run(trip, blocked, { sleep: async ms => { waits.push(ms); } });
  assert.equal(refused.status, 'ok');
  assert.ok(refused.points.every(p => p.forecast && p.forecast.alerts === null), '403: alerts not checked');
  assert.equal(refused.alertsNote, `Weather Service warnings couldn't be checked between mile 0 and ${r(points.at(-1).mile)}.`);
  assert.deepEqual(waits, [], 'a 403 is not retried');
  assert.ok(blocked.calls.nws.length <= points.length, `${blocked.calls.nws.length} alerts requests for ${points.length} points`);
});
