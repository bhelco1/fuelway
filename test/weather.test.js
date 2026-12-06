'use strict';
// Weather forecasts for a trip (plan 5.1, 5.2; row B3): paging, normalisation, call budget, cache, failures, switch, bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('../src/core/http');
const { fetchForecast, weatherFor, createForecastCache } = require('../src/core/weather');
const { planFullTrip } = require('../src/core/trip');
const { buildTimeline } = require('../src/core/timeline');
const { createBridge } = require('../mobile/bridge-core');
const { INPUT, fakeGoogle } = require('./fake-google');
const { fakeWeather, pagesAt } = require('./fake-weather');

const HOUR = 3600000, MIN = 60000;
// Mon 7 Dec 2026, 5:20 am in Denver (MST, UTC-7). The last candidate departure is Fri 11 Dec, 6 pm MST = 12 Dec 01:00 UTC.
const NOW = Date.parse('2026-12-07T12:20:00Z');
const LAST_DEPARTURE = Date.parse('2026-12-12T01:00:00Z');
const START = { lat: 40.23, lng: -111.66 }; // fake-google's start, rounded to 0.01°
const noSleep = async () => {};
const tripOnce = planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime: '2026-12-07T00:00:00Z' }).fetchImpl });
// Each test gets its own copy, so one test's changes can't hide another's.
const planned = async () => structuredClone(await tripOnce);
const run = (trip, fake, opts = {}) => weatherFor(trip, { apiKey: 'KEY', fetchImpl: fake.fetchImpl, now: NOW, sleep: noSleep, cache: createForecastCache(), ...opts });
const locations = calls => [...new Set(calls.pages.map(p => `${p.lat},${p.lng}`))];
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
  // need: 4 days + 18 h from local midnight, plus the hour holding that instant = 115 hours.
  const chains = locations(fake.calls);
  assert.ok(chains.length <= points.length);
  assert.equal(chains[0], `${START.lat},${START.lng}`);
  const startPages = pagesAt(fake.calls, START);
  assert.deepEqual(startPages.map(p => p.page), [0, 1, 2, 3, 4]);
  assert.ok(startPages.every(p => p.hours === 115));
  // Every other point: the hours from the start of this hour that reach the last departure plus the whole trip.
  const hours = Math.floor((LAST_DEPARTURE + trip.totalSeconds * 1000 - Date.parse('2026-12-07T12:00:00Z')) / HOUR) + 1;
  assert.equal(hours, 122);
  for (const key of chains.slice(1)) {
    const [lat, lng] = key.split(',').map(Number);
    assert.deepEqual(pagesAt(fake.calls, { lat, lng }).map(p => [p.page, p.hours]), [[0, hours], [1, hours], [2, hours], [3, hours], [4, hours], [5, hours]], key);
  }
  assert.equal(fake.calls.urls.length, 5 + (chains.length - 1) * 6);
  assert.ok(fake.calls.maxInFlight <= 6, `${fake.calls.maxInFlight} requests at once`);

  const again = fakeWeather({ now: NOW + 29 * MIN });
  await run(trip, again, { cache, now: NOW + 29 * MIN });
  await run(nudge(trip, 0.0004), again, { cache, now: NOW + 29 * MIN });
  assert.equal(again.calls.urls.length, 0, 'within 30 minutes, the same or nearly the same points ask nothing');
  const later = fakeWeather({ now: NOW + 31 * MIN });
  const fresh = await run(trip, later, { cache, now: NOW + 31 * MIN });
  assert.deepEqual(locations(later.calls), chains, 'after 30 minutes every point is fetched again');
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
