'use strict';
// Whole-trip tests: geocode -> route -> fuel stops -> last-leg timing, against a fake Google.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planFullTrip } = require('../src/core/trip');
const { haversineMiles, buildRoute, projectMile, pointAtMile, METERS_PER_MILE } = require('../src/core/geo');
const { findStops } = require('../src/core/stops');
const { buildTimeline, placeLabel } = require('../src/core/timeline');
const { createHash } = require('node:crypto');
const { START, END, PTS, MPH, INPUT, MIXED_HOURS, MOUNTAIN, ALL_DAY, daily, fakeGoogle } = require('./fake-google');
const { openAt } = require('../src/core/hours');
const FEATURES = require('../src/core/features');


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

// Place picker (bug #100): remove this test with src/core/places.js.
test('trip: a picked place plans from where it is, with no Text Search for that end; unpicked text is looked up as before; swapped ends, one a GPS position, plan the other way; with the switch off picks are ignored', async () => {
  const updateTime = new Date().toISOString(), on = { ...FEATURES, placePicker: true };
  const albany = { name: 'Albany', address: 'Albany, OR 97321, USA', lat: END.latitude, lng: END.longitude, placeId: 'pid-albany' };
  const plain = fakeGoogle({ updateTime }), picked = fakeGoogle({ updateTime });
  const t0 = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: plain.fetchImpl, features: on });
  assert.deepEqual(plain.calls.geocode, ['Provo, UT', 'Albany, OR'], 'unpicked text: Text Search for both ends');
  const t1 = await planFullTrip({ ...INPUT, destination: 'Albany, OR, USA', destinationPlace: albany }, { apiKey: 'k', fetchImpl: picked.fetchImpl, features: on });
  assert.deepEqual(picked.calls.geocode, ['Provo, UT'], 'the picked destination is not looked up');
  assert.deepEqual(picked.calls.routeTo[0], END, 'the route ends at the picked place');
  assert.deepEqual(t1.to, albany);
  assert.equal(new URL(t1.routeLinks[0].url).searchParams.get('destination_place_id'), 'pid-albany');
  assert.deepEqual({ ...t1, to: null, routeLinks: null }, { ...t0, to: null, routeLinks: null }, 'the same trip otherwise');

  // Swapped: the picked place is now the start, and the GPS start the destination.
  const swapped = fakeGoogle({ updateTime });
  const gps = { lat: START.latitude, lng: START.longitude };
  const t2 = await planFullTrip({ ...INPUT, origin: 'Albany, OR, USA', destination: 'Current location', originPlace: albany, destinationLatLng: gps }, { apiKey: 'k', fetchImpl: swapped.fetchImpl, features: on });
  assert.deepEqual(swapped.calls.geocode, [], 'nothing looked up');
  assert.deepEqual([swapped.calls.route[0], swapped.calls.routeTo[0]], [END, START], 'the route runs the other way');
  assert.deepEqual([t2.from.placeId, t2.to.address], ['pid-albany', 'Current location']);
  assert.ok(haversineMiles(t2.points[0], [END.latitude, END.longitude]) < 0.01, 'the road starts at the picked place');
  assert.ok(t2.stops.length >= 2 && t2.arrivalFraction >= 0.25 - 1e-6, 'a whole fuel plan the other way');

  const off = fakeGoogle({ updateTime });
  const t3 = await planFullTrip({ ...INPUT, destinationPlace: albany, destinationLatLng: gps }, { apiKey: 'k', fetchImpl: off.fetchImpl, features: { ...on, placePicker: false } });
  assert.deepEqual(off.calls.geocode, ['Provo, UT', 'Albany, OR'], 'switch off: typed text, as before');
  assert.deepEqual(t3, t0);
  await assert.rejects(planFullTrip({ ...INPUT, originPlace: { name: 'X' } }, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl, features: on }), /picked starting location must have a latitude/);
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

// Extra stops (plan 5.3), hand-built: placed on the fake route's own points, with known detours.
const OFF_STOPS = { weather: true, stops: false, savings: true };
const extraAt = (i, more = {}) => ({ id: 'X' + i, name: 'Place ' + i, address: '', lat: PTS[i][0], lng: PTS[i][1], minutes: 30,
  driveMeters: 1000, driveSeconds: 60, backMeters: 1000, backSeconds: 60, detourMeters: 1609.344, detourSeconds: 120, ...more });

test('trip: no extra stops, an empty list, or the switch off all give today\'s trip exactly; bad stops are refused', async () => {
  const updateTime = new Date().toISOString();
  const plan = (input, features) => planFullTrip(input, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl, features });
  const base = await plan(INPUT);
  // Snapshot of the trip as it was before extra stops existed (main at ef223ce).
  assert.deepEqual(base.stops.map(s => s.id), ['st41.703,-115.588', 'st43.197,-119.572', 'st44.80084,-123.84891']);
  assert.equal(base.miles, 771.8210727628762);
  assert.equal(base.totalSeconds, 46506);
  assert.equal(base.pumpCost, 130.16998713763354);
  assert.deepEqual(Object.keys(base), ['from', 'to', 'seconds', 'routeMiles', 'points', 'rangeMi', 'reserveMi', 'stops', 'miles', 'gallonsUsed', 'gallonsBought', 'pumpCost',
    'arrivalGallons', 'arrivalFraction', 'allPricesListed', 'stopMinutes', 'finalLegSeconds', 'finalLegMiles', 'drivingSeconds', 'totalSeconds', 'routeLinks', 'savings']);
  assert.deepEqual(Object.keys(base.stops[0]), ['id', 'name', 'address', 'lat', 'lng', 'mapsUri', 'mile', 'routeMile', 'legMiles', 'offMiles', 'driveSeconds', 'arrivalGallons',
    'arrivalFraction', 'gallons', 'price', 'priceSource', 'updateTime', 'cost', 'nearbyMedian', 'nearbyCount', 'legSeconds', 'legEstimated', 'arriveAfterSeconds']);
  const empty = await plan({ ...INPUT, extraStops: [] });
  assert.equal(empty.stops.length, 3); assert.equal(empty.totalSeconds, base.totalSeconds);
  assert.deepEqual(empty, base);
  const off = await plan({ ...INPUT, extraStops: [extraAt(500)] }, OFF_STOPS);
  assert.equal(off.stops.length, 3); assert.equal(off.miles, base.miles);
  assert.deepEqual(off, base);
  assert.deepEqual(await plan({ ...INPUT, extraStops: [{ bad: true }] }, OFF_STOPS), base, 'with the switch off the list is not even read');
  for (const [field, value] of [['lat', NaN], ['lng', Infinity], ['minutes', -1], ['minutes', '30'], ['detourMeters', -5], ['detourSeconds', -1], ['detourSeconds', undefined], ['driveMeters', null], ['backSeconds', NaN], ['fillUp', 'false'], ['fillUp', 1], ['fillUp', null]]) {
    await assert.rejects(plan({ ...INPUT, extraStops: [extraAt(500, { [field]: value })] }), new RegExp(`Extra stop 1: "${field}" must`), `${field}=${value} accepted`);
  }
  await assert.rejects(plan({ ...INPUT, extraStops: 'tacos' }), /Extra stops must be a list/);
  await assert.rejects(plan({ ...INPUT, extraStops: Array.from({ length: 21 }, (_, i) => extraAt(100 + i)) }), /at most 20/);
});

test('trip: extra stops ride along in trip order, in the totals and in the Send-to-phone links, split at 9 per link', async () => {
  const updateTime = new Date().toISOString();
  const base = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  const extras = [100, 300, 500, 700, 900, 1100, 1300, 1500, 1560].map(i => extraAt(i));
  const t = await planFullTrip({ ...INPUT, extraStops: [...extras].reverse() }, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  assert.equal(t.stops.length, 12);
  assert.deepEqual(t.stops.filter(s => s.kind === 'stop').map(s => s.id), extras.map(e => e.id), 'sorted along the road');
  assert.ok(t.stops.every((s, i) => i === 0 || s.mile > t.stops[i - 1].mile), 'one list, in trip order');
  assert.ok(t.stops.findIndex(s => s.kind !== 'stop') > 0 && t.stops.findLastIndex(s => s.kind === 'stop') > t.stops.findIndex(s => s.kind !== 'stop'), 'interleaved');
  assert.ok(t.stops.filter(s => s.kind === 'stop').every(s => s.detourMiles === 1 && s.legMiles > 1), 'each leg carries its 1-mile detour');
  assert.ok(Math.abs(t.miles - t.stops.reduce((a, s) => a + s.legMiles, t.finalLegMiles)) < 1e-6, 'miles = every leg, detours included');
  assert.ok(Math.abs(t.gallonsUsed - t.miles / 18) < 1e-9);
  assert.ok(Math.abs(t.drivingSeconds - t.stops.reduce((a, s) => a + s.legSeconds, t.finalLegSeconds)) < 1e-6);
  assert.ok(Math.abs(t.totalSeconds - (t.drivingSeconds + 3 * 15 * 60 + 9 * 30 * 60)) < 1e-6, 'total = driving + fuel stops + extra stops\' minutes');
  assert.ok(t.drivingSeconds > base.drivingSeconds + 9 * 120 - 1, `driving ${t.drivingSeconds}`);
  t.stops.forEach(s => assert.ok(s.arrivalFraction >= 0.25 - 1e-6));
  const lastFuel = t.stops.filter(s => s.kind !== 'stop').at(-1), after = t.stops.at(-1);
  assert.equal(after.kind, 'stop', 'an extra stop after the last fill-up');
  const googleLastStretch = Math.round(haversineMiles([lastFuel.lat, lastFuel.lng], PTS[1600]) * 1.05 / MPH * 3600);
  assert.ok(Math.abs(after.legSeconds - 120 + t.finalLegSeconds - googleLastStretch) < 1e-6, 'last stretch timed by Google from the last fuel stop, split at the extra stop');
  assert.equal(t.routeLinks.length, 2, '12 stops -> 9 + 3');
  const legs = t.routeLinks.map(l => new URL(l.url).searchParams);
  legs.forEach(p => assert.ok(p.get('waypoints').split('|').length <= 9));
  const visited = legs.flatMap((p, i) => [...p.get('waypoints').split('|'), ...(i < legs.length - 1 ? [p.get('destination')] : [])]);
  const coord = s => `${s.lat.toFixed(5)},${s.lng.toFixed(5)}`;
  assert.deepEqual(visited, t.stops.map(coord), 'every stop, fuel and extra, once and in trip order');
  assert.deepEqual(t.routeLinks.flatMap(l => l.stops.map(s => s.name)).concat(t.routeLinks[0].end.name).sort(), t.stops.map(s => s.name).sort());
});

test('trip: search for a stop, add the best pick, re-plan: its detour and minutes are in the totals, and the timeline shows it as a stop', async () => {
  const updateTime = new Date().toISOString();
  const departure = '2026-12-07T09:00:00-07:00';
  const base = await planFullTrip({ ...INPUT, departure }, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  const found = await findStops(base, { query: 'tacos', at: Date.parse(departure) + 2 * 3600 * 1000 }, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  assert.equal(found.status, 'ok');
  const pick = found.results.find(p => p.best);
  assert.equal(pick.id, 'popular');
  const t = await planFullTrip({ ...INPUT, departure, extraStops: [pick] }, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  const stop = t.stops.find(s => s.kind === 'stop');
  assert.equal(stop.id, 'popular');
  assert.deepEqual([stop.detourMiles, stop.detourSeconds], [pick.detourMeters / METERS_PER_MILE, 240]);
  assert.ok(stop.legMiles > stop.detourMiles);
  assert.ok(Math.abs(t.miles - t.stops.reduce((m, s) => m + s.legMiles, t.finalLegMiles)) < 1e-6, 'miles = every leg, the detour included');
  assert.ok(Math.abs(t.gallonsUsed - t.miles / INPUT.mpg) < 1e-9);
  // The same stop with no added time: same miles, so the same fuel stops; the drive differs by the 240 s alone.
  const flat = await planFullTrip({ ...INPUT, departure, extraStops: [{ ...pick, detourSeconds: 0 }] }, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  assert.deepEqual(flat.stops.map(s => s.id), t.stops.map(s => s.id));
  assert.ok(Math.abs(t.drivingSeconds - flat.drivingSeconds - 240) < 1e-6, `driving ${t.drivingSeconds - flat.drivingSeconds}`);
  assert.ok(Math.abs(t.totalSeconds - t.drivingSeconds - 3 * 15 * 60 - 45 * 60) < 1e-6, 'total = driving + fuel stops + the stop\'s 45 minutes');
  const tl = buildTimeline(t), i = tl.findIndex(p => p.kind === 'stop');
  assert.deepEqual(tl.map(p => p.kind).filter(k => k !== 'sample'), ['start', 'stop', 'fuel', 'fuel', 'fuel', 'destination']);
  assert.equal(tl[i].secondsFromStart, stop.arriveAfterSeconds);
  assert.equal(placeLabel(tl, i), 'Popular Tacos');
});

test('trip: open when you get there: leaving at noon, the third fuel stop is not one closed when the car gets there, from the departure asked for or else now; with every station closed the plan is as without hours', async () => {
  const NOON = '2026-12-07T12:00:00-07:00', noon = Date.parse(NOON), updateTime = new Date().toISOString();
  const plan = (input, fake, opts = {}) => planFullTrip(input, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime, ...fake }).fetchImpl, ...opts });
  const OFF = { weather: true, stops: true, savings: true, openHours: false };
  const g = fakeGoogle({ updateTime, stationHours: MIXED_HOURS });
  // Planned at 9 am to leave at noon: the departure asked for counts, not the planning moment.
  const on = await planFullTrip({ ...INPUT, departure: NOON }, { apiKey: 'k', fetchImpl: g.fetchImpl, now: Date.parse('2026-12-07T09:00:00-07:00') });
  assert.ok(g.calls.stationMasks.every(m => m.endsWith(',places.currentOpeningHours,places.utcOffsetMinutes')), 'the station search asks for hours');
  const off = await plan({ ...INPUT, departure: NOON }, { stationHours: MIXED_HOURS }, { features: OFF });
  const arrival = s => noon + s.arriveAfterSeconds * 1000;
  // Off, the stops carry no hours; the fake's "Gas 10" is the 10th station of its search, which MIXED_HOURS gives 5 am to 10 pm.
  const listed = s => ({ currentOpeningHours: MIXED_HOURS(s, Number(s.name.split(' ')[1])), utcOffsetMinutes: MOUNTAIN });
  const closed = off.stops.filter(s => openAt(listed(s), arrival(s)) === false);
  assert.deepEqual(closed.map(s => s.name), ['Gas 10'], 'without hours the third stop is reached after it closes at 10 pm');
  assert.ok(on.stops.every(s => openAt(s, arrival(s)) === true), 'with hours every stop is open when the car gets there');
  assert.notEqual(on.stops[2].id, off.stops[2].id);
  const fromNow = await plan(INPUT, { stationHours: MIXED_HOURS }, { now: noon });
  assert.deepEqual(fromNow.stops.map(s => s.id), on.stops.map(s => s.id), 'no departure: it leaves now');
  // Every station closes at 10 pm: the third stop is closed whatever is picked, so it is picked as without hours.
  const night = { stationHours: () => daily(5, 22) };
  const allClosed = await plan({ ...INPUT, departure: NOON }, night);
  assert.equal(openAt(allClosed.stops[2], arrival(allClosed.stops[2])), false);
  assert.deepEqual(allClosed.stops.map(s => s.id), (await plan({ ...INPUT, departure: NOON }, night, { features: OFF })).stops.map(s => s.id));
});

// Fill up at a food stop (plan 5.6). The fake's fill-up stations sit around the stop: the nearest priced one within a mile is
// fill-near (0.6 mi); fill-cheaper (0.9 mi) and fill-out (1.05 mi) are cheaper, and fill-unpriced (0.2 mi) sells only diesel.
// Planner searches are counted by their progress lines, so whatever else the fake was asked is the fill-up's searches.
const FILL_AT = 950, updated = new Date().toISOString(), departure = '2026-12-07T09:00:00-07:00';
async function fillPlan(extraStops, fake = {}, features) {
  const g = fakeGoogle({ updateTime: updated, ...fake });
  let planner = 0;
  const t = await planFullTrip({ ...INPUT, departure, extraStops }, { apiKey: 'k', fetchImpl: g.fetchImpl, features, progress: m => { planner += m.startsWith('Finding gas stations') ? 1 : 0; } });
  return { t, fillSearches: g.calls.stations - planner, calls: g.calls };
}
const fuelStops = t => t.stops.filter(s => s.kind !== 'stop');

test('trip: a food stop fills up at the nearest priced station within a mile, with one search; later fuel stops follow from the full tank, and it shows as one stop', async () => {
  // Open when you get there (plan 9.2): the stations here are open all day, so nothing changes but that the fill-up keeps its hours.
  const near = { fillUpNear: PTS[FILL_AT], stationHours: () => ALL_DAY };
  const { t, fillSearches } = await fillPlan([extraAt(FILL_AT)], near);
  assert.equal(fillSearches, 1, 'one extra station search for the one stop that fills up');
  const stop = t.stops.find(s => s.kind === 'stop'), [first, later] = fuelStops(t);
  assert.equal(stop.fillUp.status, 'filled', 'fillUp is on when the stop does not say');
  assert.deepEqual([stop.fillUp.station.id, stop.fillUp.price], ['fill-near', 3.49], 'nearest priced inside the mile, not the cheaper one farther in or outside it');
  assert.ok(Math.abs(stop.fillUp.distanceMiles - 0.6) < 0.01);
  assert.deepEqual([stop.fillUp.station.currentOpeningHours, stop.fillUp.station.utcOffsetMinutes], [ALL_DAY, MOUNTAIN], 'for its row');
  // What you saved (plan 9.3): the same search gives the fill-up's typical price, the median of its 4 fresh prices (a fake
  // station at $3.00 and the three priced fill-up ones). Its $3.49 is dearer than that, so the trip shows no saving.
  assert.equal(stop.fillUp.nearbyCount, 4);
  assert.ok(Math.abs(stop.fillUp.nearbyMedian - (3 + 3.09) / 2) < 1e-9);
  assert.equal(t.savings, null);
  const { t: off } = await fillPlan([extraAt(FILL_AT, { fillUp: false })], near);
  assert.equal(fuelStops(off).length, 3);
  assert.deepEqual(fuelStops(t).map(s => s.id), [fuelStops(off)[0].id, later.id], 'the second fuel stop is gone');
  assert.ok(Math.abs(stop.fillUp.gallons - (stop.mile - first.mile) / 18) < 1e-9, 'full again: every gallon since the first fuel stop');
  assert.ok(Math.abs(later.gallons - (later.mile - stop.mile) / 18) < 1e-9, 'the next fill-up starts from the full tank');
  assert.ok(Math.abs(t.arrivalGallons - (21.4 - (t.miles - later.mile) / 18)) < 1e-9);
  assert.ok(Math.abs(t.gallonsBought - (first.gallons + stop.fillUp.gallons + later.gallons)) < 1e-9);
  assert.ok(Math.abs(t.pumpCost - (first.cost + stop.fillUp.cost + later.cost)) < 1e-9, 'the totals include the fill-up');
  assert.ok(Math.abs(t.totalSeconds - t.drivingSeconds - (2 * 15 + 30) * 60) < 1e-6, 'two fuel stops and the 30-minute meal, the fill-up inside it');
  assert.ok(Math.abs(stop.legSeconds - (stop.legMiles - stop.detourMiles) * t.seconds / t.routeMiles - 120) < 1e-6, 'to the stop: estimated, plus its detour');
  assert.equal(later.legSeconds, later.driveSeconds, 'from it: Google\'s time from the fill-up station');
  assert.equal(buildTimeline(t).filter(p => p.kind === 'stop' || p.kind === 'fuel').length, 3, 'one point for the meal and its fill-up');
  assert.deepEqual(new URL(t.routeLinks[0].url).searchParams.get('waypoints').split('|'), t.stops.map(s => `${s.lat.toFixed(5)},${s.lng.toFixed(5)}`), 'one waypoint for it');

  // Off is C1's plan exactly: a snapshot of this trip taken on main at 1dc460a, before fill-ups existed, with no searches. Stops
  // have since gained routeMile (#32), left out of the hash; so is updateTime, the price date, which is the day the test runs
  // (prices over 10 days old are dropped), and What you saved (plan 9.3): nearbyMedian, nearbyCount and savings. Hash
  // recomputed at 1dc460a without updateTime.
  const c1 = await fillPlan([extraAt(FILL_AT, { fillUp: false })]);
  assert.equal(c1.fillSearches, 0);
  assert.deepEqual(c1.t.stops.map(s => s.id), ['st41.703,-115.588', 'X950', 'st43.191,-119.556', 'st44.79471,-123.83257']);
  assert.deepEqual([c1.t.miles, c1.t.totalSeconds, c1.t.pumpCost], [772.9581925076174, 48426, 130.17884094485217]);
  const c1Then = JSON.stringify(c1.t, (k, v) => (['routeMile', 'updateTime', 'nearbyMedian', 'nearbyCount', 'savings'].includes(k) ? undefined : v));
  assert.equal(createHash('sha256').update(c1Then).digest('hex').slice(0, 16), '8aa4e0f5d4ad7b8a');
  // Removing the stop gives back the plan from before it.
  const before = await fillPlan([]), removed = await fillPlan([]);
  assert.deepEqual(removed.t, before.t);
  assert.equal(removed.fillSearches, 0);
});

test('trip: with no priced station within a mile the stop says so and the plan fuels as if the fill-up were off; a late fill-up times the last leg; with Stops off nothing is searched', async () => {
  for (const only of [['fill-out'], ['fill-unpriced'], []]) {
    const fake = { fillUpNear: PTS[FILL_AT], fillUpOnly: only };
    const { t, fillSearches } = await fillPlan([extraAt(FILL_AT)], fake);
    assert.equal(fillSearches, 1, `${only}: one search`);
    const stop = t.stops.find(s => s.kind === 'stop');
    assert.deepEqual(stop.fillUp, { status: 'none' }, `${only}: flagged`);
    delete stop.fillUp;
    assert.deepEqual(t, (await fillPlan([extraAt(FILL_AT, { fillUp: false })], fake)).t, `${only}: same plan as off`);
  }
  const two = await fillPlan([extraAt(400), extraAt(FILL_AT)], { fillUpNear: PTS[FILL_AT] });
  assert.equal(two.fillSearches, 2, 'one search per stop that fills up');
  assert.deepEqual(two.t.stops.filter(s => s.kind === 'stop').map(s => s.fillUp.status), ['none', 'filled']);
  // A fill-up after the last fuel stop: Google times the last leg from its station.
  const late = await fillPlan([extraAt(1500)], { fillUpNear: PTS[1500] }), last = late.t.stops.at(-1);
  assert.equal(last.fillUp.status, 'filled');
  assert.equal(late.t.finalLegSeconds, Math.round(haversineMiles([last.fillUp.station.lat, last.fillUp.station.lng], PTS[1600]) * 1.05 / MPH * 3600));
  // A place 1.8 mi off the road: the search runs 2 mi plus that distance either side of where it meets the road. The fill-up
  // searches come before the planner's, so it is the first. The ends are exact points of the route, so they must match to
  // within the polyline's rounding (1e-5 degrees, under 0.001 mi); 0.01 mi leaves room for that and nothing else.
  const offRoad = { lat: PTS[FILL_AT][0] + 0.02322, lng: PTS[FILL_AT][1] + 0.01624 };
  const wide = await fillPlan([extraAt(FILL_AT, offRoad)], { fillUpNear: [offRoad.lat, offRoad.lng] });
  const road = buildRoute(wide.t.points, wide.t.routeMiles * METERS_PER_MILE), { mile, offMiles } = projectMile(road, [offRoad.lat, offRoad.lng]);
  assert.ok(offMiles > 1.7 && offMiles < 1.9, `off the road by ${offMiles} mi`);
  const line = wide.calls.stationLines[0];
  assert.ok(haversineMiles(line[0], pointAtMile(road, mile - 2 - offMiles)) < 0.01, 'starts 2 mi plus the offset before the stop');
  assert.ok(haversineMiles(line.at(-1), pointAtMile(road, mile + 2 + offMiles)) < 0.01, 'ends 2 mi plus the offset past it');
  assert.equal(wide.t.stops.find(s => s.kind === 'stop').fillUp.station.id, 'fill-near');
  const offSwitch = await fillPlan([extraAt(FILL_AT)], { fillUpNear: PTS[FILL_AT] }, OFF_STOPS);
  assert.equal(offSwitch.fillSearches, 0);
  assert.equal(offSwitch.t.stops.length, 3);
});
