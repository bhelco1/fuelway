'use strict';
// Whole-trip tests: geocode -> route -> fuel stops -> last-leg timing, against a fake Google.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planFullTrip } = require('../src/core/trip');
const { haversineMiles } = require('../src/core/geo');
const { START, PTS, MPH, INPUT, fakeGoogle } = require('./fake-google');


test('trip: full plan is internally consistent (fuel, money, time)', async () => {
  const { fetchImpl } = fakeGoogle();
  const t = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl });
  const safe = 21.4 * 18 * 0.75;
  assert.ok(t.stops.length >= 2 && t.stops.length <= 4, `stops ${t.stops.length}`);
  t.stops.forEach(s => assert.ok(s.legMiles <= safe + 0.01 && s.arrivalFraction >= 0.25 - 1e-6));
  assert.ok(t.arrivalFraction >= 0.25 - 1e-6, 'arrives above reserve');
  assert.ok(Math.abs(t.pumpCost - t.stops.reduce((a, s) => a + s.gallons * s.price, 0)) < 1e-6, 'pump total = sum of fill-ups');
  assert.ok(Math.abs(t.gallonsUsed - t.miles / 18) < 1e-6);
  const legSum = t.stops.reduce((a, s) => a + s.legSeconds, 0) + t.finalLegSeconds;
  assert.ok(Math.abs(t.drivingSeconds - legSum) < 1e-6, 'driving time = sum of legs');
  assert.ok(Math.abs(t.totalSeconds - (t.drivingSeconds + t.stops.length * 15 * 60)) < 1e-6, 'total = driving + stop time');
  assert.ok(t.stops.every(s => !s.legEstimated), 'all legs timed by Google');
  const last = t.stops.at(-1), lastMiles = haversineMiles([last.lat, last.lng], PTS[1600]) * 1.05;
  assert.equal(t.finalLegSeconds, Math.round(lastMiles / MPH * 3600), 'last leg uses Google\'s time, not an estimate');
  assert.ok(Math.abs(t.stops.at(-1).arriveAfterSeconds + 15 * 60 + t.finalLegSeconds - t.totalSeconds) < 1e-6);
});

test('trip: stays inside the API call budget, and GPS start skips the lookup', async () => {
  const { calls, fetchImpl } = fakeGoogle();
  const t = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl });
  assert.equal(calls.geocode.length, 2);
  assert.equal(calls.route.length, 2, 'main route + last-leg timing');
  assert.ok(calls.stations <= t.stops.length * 2, `station searches ${calls.stations} for ${t.stops.length} stops`);

  const gps = fakeGoogle();
  const t2 = await planFullTrip({ ...INPUT, origin: 'Current location', originLatLng: { lat: START.latitude, lng: START.longitude } }, { apiKey: 'k', fetchImpl: gps.fetchImpl });
  assert.deepEqual(gps.calls.geocode, ['Albany, OR'], 'only the destination is looked up');
  assert.equal(t2.from.address, 'Current location');
});

test('trip: if timing the last leg fails, the plan still comes back with an estimate', async () => {
  const { fetchImpl } = fakeGoogle({ failLastLeg: true });
  const t = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl, sleep: async () => {} });
  assert.ok(t.stops.length >= 2);
  assert.ok(t.finalLegSeconds > 0 && Number.isFinite(t.totalSeconds), 'estimated, not NaN');
  const expected = t.finalLegMiles * (t.seconds / t.routeMiles);
  assert.ok(Math.abs(t.finalLegSeconds - expected) < 1e-6, 'uses the route\'s average speed');
});

test('trip: result carries Send-to-phone links; an unknown destination fails clearly', async () => {
  const { fetchImpl } = fakeGoogle();
  const t = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl });
  assert.ok(t.routeLinks.length >= 1);
  const p = new URL(t.routeLinks[0].url).searchParams;
  assert.equal(p.get('waypoints').split('|').length, Math.min(9, t.stops.length));
  assert.equal(p.get('waypoint_place_ids').split('|')[0], t.stops[0].id, 'first fuel stop is the first waypoint');

  const lost = fakeGoogle();
  const fetchLost = async (url, opts) => (JSON.parse(opts.body).textQuery === 'Nowhere, ZZ' ? { ok: true, status: 200, json: async () => ({}) } : lost.fetchImpl(url, opts));
  await assert.rejects(planFullTrip({ ...INPUT, destination: 'Nowhere, ZZ' }, { apiKey: 'k', fetchImpl: fetchLost }), /Couldn't find "Nowhere, ZZ"/);
  assert.equal(lost.calls.route.length, 0, 'no route or station searches wasted on a bad address');
});

test('trip: a valid ISO 8601 departure comes back unchanged and nothing else changes; an invalid one is dropped', async () => {
  const updateTime = new Date().toISOString();
  const plan = input => planFullTrip(input, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  const base = await plan(INPUT);
  assert.equal('departure' in base, false, 'no departure given, none returned');
  const { departure, ...rest } = await plan({ ...INPUT, departure: '2026-12-06T09:00:00-07:00' });
  assert.equal(departure, '2026-12-06T09:00:00-07:00');
  assert.deepEqual(rest, base);
  for (const bad of ['tomorrow', '2026-12-06', 'Dec 6 2026 09:00', '2026-13-06T09:00', '', 1765036800000, null]) {
    assert.equal('departure' in await plan({ ...INPUT, departure: bad }), false, `kept invalid departure ${JSON.stringify(bad)}`);
  }
});
