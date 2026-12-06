'use strict';
// Stops along the way (plan 5.4): position at a time, the one search ahead of it, drop rules, added drive time, ranking.
const test = require('node:test');
const assert = require('node:assert/strict');
const { findStops, score, STOP_FIELDS } = require('../src/core/stops');
const { planFullTrip } = require('../src/core/trip');
const { decode } = require('../src/core/polyline');
const { buildRoute, projectMile, METERS_PER_MILE } = require('../src/core/geo');
const { createBridge } = require('../mobile/bridge-core');
const { jsonResponse } = require('./helpers');
const { INPUT, MPH, fakeGoogle, fakeDrive } = require('./fake-google');

const DEPART = '2026-12-07T09:00:00-07:00'; // a Monday, Mountain time
const departMs = Date.parse(DEPART);
const atSeconds = s => departMs + s * 1000;
const updateTime = '2026-12-01T00:00:00Z';
let planned;
const trip = async () => (planned = planned || await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl }));
const look = (t, fake, request, opts = {}) => findStops(t, { departure: DEPART, ...request }, { apiKey: 'k', fetchImpl: fake.fetchImpl, sleep: async () => {}, ...opts });

test('stops: ranked by Bayesian rating less added time (many-review 4.6 beats few-review 4.9); each drop rule; hours not listed; one stop instead of two', async () => {
  const t = await trip(), fuel = t.stops[0];
  const fake = fakeGoogle({ nearFuel: [fuel.lat, fuel.lng] });
  const r = await look(t, fake, { query: 'tacos', at: atSeconds(fuel.arriveAfterSeconds - 1800) });
  assert.equal(r.status, 'ok');
  // Dropped and each would otherwise rank in the top 3: behind (4.9), 15 min 1 s added (4.9), closed at arrival (4.8),
  // not operational (4.9). Tiny Tacos (4.9 from 12 reviews) ranks below Popular Tacos (4.6 from 1,840).
  assert.deepEqual(r.results.map(p => p.id), ['popular', 'nearfuel', 'mystery']);
  assert.deepEqual(r.results.map(p => p.best), [true, false, false], 'top score is the Best pick');
  assert.ok(score(4.6, 1840, 4) > score(4.9, 12, 2));
  assert.equal(r.results[0].score, (4.6 * 1840 + 4.0 * 50) / (1840 + 50) - 0.03 * 4);
  assert.equal(score(4.9, 12, 2), (4.9 * 12 + 4.0 * 50) / 62 - 0.06);
  assert.deepEqual(r.results.map(p => [p.openAtArrival, p.hoursNote]), [[true, null], [true, null], [null, 'hours not listed']]);
  assert.deepEqual(r.results.map(p => p.note), [null, 'one stop instead of two', null]);
  assert.deepEqual(r.results[1].nearFuelStop, { id: fuel.id, name: fuel.name });
  assert.deepEqual(r.results.map(p => [p.rating, p.reviews, p.addedMinutes]), [[4.6, 1840, 4], [4.5, 900, 3], [4.4, 600, 1]]);
  assert.match(r.position.near, /mi past |^near /);

  // Without the fuel-stop place, third is the one adding exactly 15 minutes (kept: only more than 15 is dropped), ahead of
  // the 4.9 from 12 reviews.
  const lunch = await look(t, fakeGoogle(), { query: 'tacos', at: atSeconds(2 * 3600) });
  assert.deepEqual(lunch.results.map(p => p.id), ['popular', 'mystery', 'edge']);
  assert.deepEqual([lunch.results[2].detourSeconds, lunch.results[2].addedMinutes], [900, 15]);
  // Closed at arrival is judged in the place's own time: at 6 pm Mountain the supper club (5-10 pm) is open and ranks first.
  const evening = await look(t, fakeGoogle(), { query: 'tacos', at: Date.parse('2026-12-07T18:00:00-07:00') });
  assert.equal(evening.status, 'ok');
  assert.equal(evening.results[0].id, 'closed');
});

test('stops: one search ahead of the position and one route request; added drive time = to + back - direct, exactly; each result is the 5.3 record', async () => {
  const t = await trip(), route = buildRoute(t.points, t.routeMiles * METERS_PER_MILE);
  const fake = fakeGoogle();
  const at = atSeconds(2 * 3600);
  const r = await look(t, fake, { query: '  Tacos al pastor ', at, minutes: 20 });
  assert.equal(fake.calls.stops.length, 1, 'one search');
  assert.equal(fake.calls.route.length, 1, 'one route request');
  assert.equal(fake.calls.urls.length, 2, 'nothing else');
  const { body, fieldMask, reply } = fake.calls.stops[0];
  assert.equal(body.textQuery, 'Tacos al pastor');
  assert.equal(fieldMask, 'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.currentOpeningHours,places.utcOffsetMinutes,places.businessStatus,routingSummaries');
  assert.equal(fieldMask, STOP_FIELDS);
  assert.deepEqual(body.routingParameters, { origin: { latitude: r.position.lat, longitude: r.position.lng }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' });
  const seg = decode(body.searchAlongRouteParameters.polyline.encodedPolyline), end = seg.at(-1);
  assert.ok(Math.abs(r.searchedMiles.to - r.searchedMiles.from - 60) < 1e-9, 'the next 60 miles');
  assert.ok(Math.abs(projectMile(route, end).mile - r.searchedMiles.to) < 1, 'the polyline ends 60 miles on');
  assert.ok(Math.abs(r.position.secondsFromStart - 7200) < 1e-9);
  // The route request runs from the same origin to the polyline's end, where each place's second leg ends.
  assert.match(fake.calls.urls[1], /computeRoutes/);
  assert.deepEqual(fake.calls.route[0], { latitude: r.position.lat, longitude: r.position.lng });
  assert.deepEqual(fake.calls.routeTo[0], { latitude: end[0], longitude: end[1] });
  const direct = fakeDrive([r.position.lat, r.position.lng], end, MPH);
  for (const p of r.results) {
    const legs = reply.routingSummaries[reply.places.findIndex(q => q.id === p.id)].legs;
    const s0 = parseFloat(legs[0].duration), s1 = parseFloat(legs[1].duration);
    assert.equal(p.driveSeconds, s0); assert.equal(p.backSeconds, s1);
    assert.equal(p.detourSeconds, s0 + s1 - direct.seconds, `${p.id} added seconds`);
    assert.equal(p.detourMeters, legs[0].distanceMeters + legs[1].distanceMeters - direct.meters, `${p.id} added meters`);
    assert.equal(p.arrival, at + s0 * 1000);
    assert.equal(p.minutes, 20);
  }
  assert.deepEqual(r.results.map(p => p.detourSeconds), [240, 60, 900]);
  assert.deepEqual(Object.keys(r.results[0]).slice(0, 12), ['id', 'name', 'address', 'lat', 'lng', 'minutes', 'driveMeters', 'driveSeconds', 'backMeters', 'backSeconds', 'detourMeters', 'detourSeconds']);
  assert.equal((await look(t, fakeGoogle(), { query: 'tacos', at })).results[0].minutes, 45, 'a stop is 45 minutes unless said');

  // Near the end the search stops at the route's end, and the route request goes there too.
  const late = fakeGoogle();
  const lr = await look(t, late, { query: 'coffee', at: atSeconds(t.totalSeconds - 120) });
  assert.ok(lr.position.mile > t.routeMiles - 60, 'fewer than 60 miles to go');
  assert.equal(lr.searchedMiles.to, route.totalMiles);
  const lateEnd = decode(late.calls.stops[0].body.searchAlongRouteParameters.polyline.encodedPolyline).at(-1);
  assert.deepEqual(lateEnd, t.points.at(-1));
  assert.equal(late.calls.route.length, 1);
});

test('stops: not on the road before leaving, after arriving or during a stop: say so and ask nothing', async () => {
  const t = await trip(), s = t.stops[0];
  const urls = [];
  const fake = { fetchImpl: async url => { urls.push(url); throw new Error('no network in tests'); } };
  const cases = [[0, 'before-departure'], [-3600, 'before-departure'], [t.totalSeconds + 60, 'after-arrival'],
    [s.arriveAfterSeconds + 60, 'at-stop'], [s.arriveAfterSeconds + t.stopMinutes * 60, 'at-stop']];
  for (const [sec, reason] of cases) {
    const r = await look(t, fake, { query: 'tacos', at: atSeconds(sec) });
    assert.deepEqual(r, { status: 'off-road', reason, message: "You're not on the road at that time with this departure. Pick another time." }, `${sec} s`);
  }
  assert.equal((await look(t, fake, { query: '   ', at: atSeconds(3600) })).status, 'invalid');
  assert.equal((await look(t, fake, { query: 'tacos', at: atSeconds(3600), departure: 'soon' })).status, 'invalid');
  assert.equal((await findStops(t, { query: 'tacos', at: atSeconds(3600) }, { apiKey: 'k', fetchImpl: fake.fetchImpl })).status, 'invalid', 'no departure on the trip or the request');
  assert.equal(urls.length, 0);
  // Just after leaving and just after a stop the driver is on the road.
  const moving = fakeGoogle();
  assert.equal((await look(t, moving, { query: 'tacos', at: atSeconds(60) })).status, 'ok');
  assert.equal((await look(t, moving, { query: 'tacos', at: atSeconds(s.arriveAfterSeconds + t.stopMinutes * 60 + 60) })).status, 'ok');
});

test('stops: a failed search or route request gives a plain message, never a throw; nothing found asks for no route; the phone bridge keeps the key', async () => {
  const t = await trip(), at = atSeconds(2 * 3600);
  const refused = fakeGoogle({ failStops: 403 });
  const r = await look(t, refused, { query: 'tacos', at });
  assert.equal(r.status, 'error');
  assert.match(r.message, /^Couldn't search for places right now\. .*Fake stops failure 403/);
  assert.equal(refused.calls.route.length, 0);
  const noKey = await findStops(t, { query: 'tacos', at, departure: DEPART }, { apiKey: '' });
  assert.match(noKey.message, /No Google API key/);

  const routeFails = fakeGoogle();
  const inner = routeFails.fetchImpl;
  const failing = { fetchImpl: async (url, opts) => (String(url).includes('computeRoutes') ? jsonResponse(400, { error: { message: 'no route' } }) : inner(url, opts)) };
  const rf = await look(t, failing, { query: 'tacos', at });
  assert.equal(rf.status, 'error');
  assert.match(rf.message, /added drive time.*no route/);

  const empty = { calls: [], fetchImpl: async url => { empty.calls.push(url); return jsonResponse(200, {}); } };
  const none = await look(t, empty, { query: 'sushi', at });
  assert.equal(none.status, 'none');
  assert.equal(none.message, 'Nothing for "sushi" on the next 60 miles of road. Try another word or time.');
  assert.equal(empty.calls.length, 1, 'no route request when nothing was found');

  const fake = fakeGoogle();
  const m = new Map(), keys = [];
  const storage = { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
  const make = features => createBridge({ storage, bundledKey: 'BUILTIN-KEY-0000', features, testKey: async () => {}, planFullTrip: async () => ({}), createTileSession: async () => ({}),
    findStops: (tr, req, opts) => findStops(tr, req, { ...opts, fetchImpl: (url, o) => { keys.push(o.headers['X-Goog-Api-Key']); return fake.fetchImpl(url, o); } }) });
  const phone = make({ weather: true, stops: true });
  await phone.setKey('SAVED-KEY-9876');
  const reply = await phone.findStops(t, { query: 'tacos', at, departure: DEPART });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'ok');
  assert.deepEqual([...new Set(keys)], ['SAVED-KEY-9876']);
  assert.ok(!JSON.stringify(reply).includes('SAVED-KEY-9876') && !JSON.stringify(reply).includes('BUILTIN'), 'the key never goes back to the screen');
  assert.deepEqual(await make({ weather: true, stops: false }).findStops(t, { query: 'tacos', at, departure: DEPART }), { ok: true, result: { status: 'off' } });
  const broken = await phone.findStops(null, { query: 'tacos', at });
  assert.equal(broken.ok, false);
  assert.equal(typeof broken.error, 'string');
});
