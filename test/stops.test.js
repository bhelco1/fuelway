'use strict';
// Stops along the way (plan 5.4): position at a time, the one search over the hour around it, drop rules, added drive time, ranking.
const test = require('node:test');
const assert = require('node:assert/strict');
const { findStops, score, placeFacts, STOP_FIELDS } = require('../src/core/stops');
const { planFullTrip } = require('../src/core/trip');
const { decode } = require('../src/core/polyline');
const { buildRoute, projectMile, METERS_PER_MILE } = require('../src/core/geo');
const { positionAt } = require('../src/core/timeline');
const { createBridge } = require('../mobile/bridge-core');
const { jsonResponse } = require('./helpers');
const { INPUT, MPH, CONSISTENT_MILES, fakeGoogle, fakeDrive } = require('./fake-google');

const DEPART = '2026-12-07T09:00:00-07:00'; // a Monday, Mountain time
const departMs = Date.parse(DEPART);
const atSeconds = s => departMs + s * 1000;
const updateTime = new Date().toISOString();
let planned;
const trip = async () => (planned = planned || await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl }));
const RECORD = ['id', 'name', 'address', 'lat', 'lng', 'minutes', 'driveMeters', 'driveSeconds', 'backMeters', 'backSeconds', 'detourMeters', 'detourSeconds'];
const look = (t, fake, request, opts = {}) => findStops(t, { departure: DEPART, ...request }, { apiKey: 'k', fetchImpl: fake.fetchImpl, sleep: async () => {}, ...opts });
// One search and one route request, both from the window's start; the route request and every second leg end at the
// polyline's end; added drive time = to + back - direct and, with no stop on the way, arrival = leaving the window's start + to.
function checkLegs(r, fake) {
  assert.equal(fake.calls.stops.length, 1, 'one search');
  assert.equal(fake.calls.route.length, 1, 'one route request');
  assert.equal(fake.calls.urls.length, 2, 'nothing else');
  const { body, reply } = fake.calls.stops[0], w = r.windowStart;
  const origin = { latitude: w.lat, longitude: w.lng }, end = decode(body.searchAlongRouteParameters.polyline.encodedPolyline).at(-1);
  assert.deepEqual(body.routingParameters.origin, origin);
  assert.deepEqual(fake.calls.route[0], origin);
  assert.deepEqual(fake.calls.routeTo[0], { latitude: end[0], longitude: end[1] });
  const direct = fakeDrive([w.lat, w.lng], end, MPH);
  for (const p of r.results) {
    const legs = reply.routingSummaries[reply.places.findIndex(q => q.id === p.id)].legs;
    const s0 = parseFloat(legs[0].duration), s1 = parseFloat(legs[1].duration);
    assert.equal(p.driveSeconds, s0); assert.equal(p.backSeconds, s1);
    assert.equal(p.detourSeconds, s0 + s1 - direct.seconds, `${p.id} added seconds`);
    assert.equal(p.detourMeters, legs[0].distanceMeters + legs[1].distanceMeters - direct.meters, `${p.id} added meters`);
    assert.equal(p.arrival, w.at + s0 * 1000, `${p.id} arrival`);
  }
}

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

test('stops: one search from where the driver is 30 minutes before the time to 10 miles past where they are 30 minutes after it, and one route request; added drive time = to + back - direct, exactly; each result is the 5.3 record', async () => {
  const t = await trip(), route = buildRoute(t.points, t.routeMiles * METERS_PER_MILE);
  const fake = fakeGoogle();
  const at = atSeconds(2 * 3600);
  const r = await look(t, fake, { query: '  Tacos al pastor ', at, minutes: 20 });
  checkLegs(r, fake);
  const { body, fieldMask } = fake.calls.stops[0];
  assert.equal(body.textQuery, 'Tacos al pastor');
  assert.equal(fieldMask, 'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.currentOpeningHours,places.utcOffsetMinutes,places.businessStatus,'
    + 'places.priceRange,places.priceLevel,places.primaryTypeDisplayName,places.accessibilityOptions,routingSummaries');
  assert.equal(fieldMask, STOP_FIELDS);
  assert.equal(body.routingParameters.travelMode, 'DRIVE');
  assert.equal(body.routingParameters.routingPreference, 'TRAFFIC_UNAWARE');
  const seg = decode(body.searchAlongRouteParameters.polyline.encodedPolyline), end = seg.at(-1);
  // The window starts where the driver is at 1 h 30 min, 30 minutes before the asked 2 h, and leaves there then.
  assert.deepEqual(r.windowStart, { ...positionAt(t, 5400), secondsFromStart: 5400, at: at - 1800 * 1000, near: r.windowStart.near });
  assert.equal(r.searchedMiles.from, r.windowStart.mile);
  assert.ok(Math.abs(projectMile(route, seg[0]).mile - r.windowStart.mile) < 1, 'the polyline starts at the window\'s start');
  assert.ok(Math.abs(r.searchedMiles.to - positionAt(t, 9000).mile - 10) < 1e-9, '10 miles past the position 30 minutes after the asked time');
  assert.ok(Math.abs(projectMile(route, end).mile - r.searchedMiles.to) < 1, 'the polyline ends there');
  assert.ok(Math.abs(r.position.secondsFromStart - 7200) < 1e-9);
  assert.match(fake.calls.urls[1], /computeRoutes/);
  assert.ok(r.results.every(p => p.minutes === 20));
  assert.deepEqual(r.results.map(p => p.detourSeconds), [240, 60, 900]);
  assert.deepEqual(Object.keys(r.results[0]).slice(0, 12), ['id', 'name', 'address', 'lat', 'lng', 'minutes', 'driveMeters', 'driveSeconds', 'backMeters', 'backSeconds', 'detourMeters', 'detourSeconds']);
  assert.equal((await look(t, fakeGoogle(), { query: 'tacos', at })).results[0].minutes, 45, 'a stop is 45 minutes unless said');

  // Stopped at a fuel stop 30 minutes after the asked time: the search ends 10 miles past the stop.
  const fuel = t.stops[0], held = fakeGoogle();
  const hr = await look(t, held, { query: 'tacos', at: atSeconds(fuel.arriveAfterSeconds - 1500) });
  assert.equal(hr.searchedMiles.to, fuel.routeMile + 10);
  checkLegs(hr, held);
  // Arriving within 30 minutes of the asked time, the search stops at the route's end, and the route request goes there too.
  const late = fakeGoogle();
  const lr = await look(t, late, { query: 'coffee', at: atSeconds(t.totalSeconds - 120) });
  assert.equal(lr.searchedMiles.to, route.totalMiles);
  const lateEnd = decode(late.calls.stops[0].body.searchAlongRouteParameters.polyline.encodedPolyline).at(-1);
  assert.deepEqual(lateEnd, t.points.at(-1));
  assert.equal(late.calls.route.length, 1);
});

test('stops: the window starts 30 minutes earlier: a place there is found and one behind it dropped; from the start, or from a stop the driver is at then', async () => {
  const t = await trip(), route = buildRoute(t.points, t.routeMiles * METERS_PER_MILE);
  // Early Bird Tacos lies between the window's start and the driver at the asked time: found, reached before the asked time.
  const at = atSeconds(2 * 3600), fake = fakeGoogle({ earlier: true });
  const r = await look(t, fake, { query: 'tacos', at });
  checkLegs(r, fake);
  const early = r.results[0], earlyMile = projectMile(route, [early.lat, early.lng]).mile;
  assert.equal(early.id, 'earlier');
  assert.ok(earlyMile > r.windowStart.mile && earlyMile < r.position.mile, 'between the window start and the position');
  const earlyLegs = fake.calls.stops[0].reply.routingSummaries[fake.calls.stops[0].reply.places.findIndex(q => q.id === 'earlier')].legs;
  assert.equal(early.arrival, at - 1800 * 1000 + parseFloat(earlyLegs[0].duration) * 1000);
  assert.ok(early.arrival < at);
  // Behind Diner (16 miles behind the window's start, rated 4.9 from 2,000) is in Google's reply and dropped.
  assert.ok(fake.calls.stops[0].reply.places.some(q => q.id === 'behind'));
  assert.deepEqual(r.results.map(p => p.id), ['earlier', 'popular', 'mystery']);

  // 20 minutes after leaving: 30 minutes before that is before departure, so the window starts at the start, at departure.
  const soon = fakeGoogle(), rs = await look(t, soon, { query: 'tacos', at: atSeconds(1200) });
  assert.deepEqual(rs.windowStart, { lat: t.points[0][0], lng: t.points[0][1], mile: 0, secondsFromStart: 0, at: departMs, near: rs.windowStart.near });
  assert.deepEqual(rs.window, { from: departMs, to: atSeconds(1200 + 1800) }, 'the hour starts at departure');
  assert.deepEqual(decode(soon.calls.stops[0].body.searchAlongRouteParameters.polyline.encodedPolyline)[0], t.points[0]);
  checkLegs(rs, soon);

  // 40 minutes after arriving at the first fuel stop (15 minutes long): 30 minutes earlier the driver is at the stop, so
  // the window starts at the stop, when the driver leaves it.
  const s = t.stops[0], stopped = fakeGoogle();
  const rt = await look(t, stopped, { query: 'tacos', at: atSeconds(s.arriveAfterSeconds + 2400) });
  assert.equal(rt.status, 'ok');
  assert.deepEqual([rt.windowStart.lat, rt.windowStart.lng, rt.windowStart.mile], [s.lat, s.lng, s.routeMile]);
  assert.ok(Math.abs(rt.windowStart.secondsFromStart - (s.arriveAfterSeconds + t.stopMinutes * 60)) < 1e-6, 'leaves the stop');
  assert.equal(rt.windowStart.at, departMs + rt.windowStart.secondsFromStart * 1000);
  checkLegs(rt, stopped);
});

test('stops: only places reached from 30 minutes before to 30 minutes after the asked time, both ends kept; the arrival counts the fuel and added stops on the way (#46)', async () => {
  const t = await trip();
  const place = (id, after, rating) => ({ id, name: id, after, rating, n: 500, extra: 60, hours: null });
  // On the road, no stop in the hour: kept at 25 minutes before and after; one 45 minutes after is beyond the search.
  const at = atSeconds(2 * 3600), fake = fakeGoogle({ timed: [place('late45', 4500, 4.9), place('early25', 300, 4.6), place('late25', 3300, 4.5)] });
  const r = await look(t, fake, { query: 'tacos', at });
  checkLegs(r, fake);
  assert.deepEqual(r.results.map(p => [p.id, (p.arrival - at) / 60e3]), [['early25', -25], ['late25', 25]]);
  assert.deepEqual(r.window, { from: at - 1800e3, to: at + 1800e3 });
  assert.ok(!fake.calls.stops[0].reply.places.some(q => q.id === 'late45'), 'the search no longer reaches 45 minutes on');

  // 5 minutes after leaving the first fuel stop, so the window starts before it: a place past the station (by where it lies
  // on the route, as the planner orders stops) is reached 15 minutes later than Google's drive time says; one before it, 7
  // minutes into the window (the station is 10 minutes in), is not.
  // 30 minutes after the asked time is kept, 31 is not.
  const fuel = t.stops[0], at2 = atSeconds(fuel.arriveAfterSeconds + t.stopMinutes * 60 + 300);
  const fuelled = fakeGoogle({ timed: [place('late31', 2760, 4.9), place('late30', 2700, 4.7), place('past', 2460, 4.6), place('before', 420, 4.5)] });
  const r2 = await look(t, fuelled, { query: 'tacos', at: at2 });
  assert.equal(r2.windowStart.at, at2 - 1800e3);
  assert.ok(fuelled.calls.stops[0].reply.places.some(q => q.id === 'late31'), 'Google returns it');
  assert.deepEqual(r2.results.map(p => [p.id, (p.arrival - at2) / 60e3]), [['late30', 30], ['past', 26], ['before', -23]]);
  assert.deepEqual([fuelled.calls.stops.length, fuelled.calls.route.length, fuelled.calls.urls.length], [1, 1, 2], 'one search, one route request');
  const none = await look(t, fakeGoogle({ timed: [place('late31', 2760, 4.9)] }), { query: 'tacos', at: at2 });
  assert.deepEqual([none.status, none.window], ['none', { from: at2 - 1800e3, to: at2 + 1800e3 }]);

  // An added 10-minute stop that fills the tank, reached 5 minutes into the window: it lasts the planner's 15 minutes, the
  // longer of its minutes and a fuel stop's (5.6), so a place past it is later by those and its detour. Its tank is still over
  // half full there, so it fills only because the driver asked to anyway (#77).
  const extra = { ...Object.fromEntries(RECORD.map(k => [k, r.results[0][k]])), minutes: 10, fillUp: 'always' };
  const withStop = await planFullTrip({ ...INPUT, extraStops: [extra], departure: DEPART }, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime, fillUpNear: [extra.lat, extra.lng] }).fetchImpl });
  const x = withStop.stops.find(s => s.kind === 'stop'), at3 = atSeconds(x.arriveAfterSeconds + 900 + 300);
  assert.equal(x.fillUp.status, 'filled');
  const r3 = await look(withStop, fakeGoogle({ timed: [place('past', 1500, 4.5), place('first', 120, 4.4)] }), { query: 'tacos', at: at3 });
  assert.ok(x.detourSeconds > 0);
  assert.deepEqual(r3.results.map(p => [p.id, p.arrival]), [['past', r3.windowStart.at + (1500 + 900 + x.detourSeconds) * 1000], ['first', r3.windowStart.at + 120e3]]);
});

// One mile scale (#32): the timeline and the search place things by route position, as the planner does. A place added from
// a card arrives in the card's window, at the card's time plus the half of its detour the card leaves out (the row counts all
// of it), within a minute; a window starting at a stop starts at the stop's route position.
const addedRow = async (r, fake, extraStops) => {
  const best = r.results[0], plan = await planFullTrip({ ...INPUT, extraStops: [...extraStops, { ...Object.fromEntries(RECORD.map(k => [k, best[k]])), fillUp: false }], departure: DEPART }, { apiKey: 'k', fetchImpl: fake.fetchImpl });
  const row = departMs + plan.stops.find(s => s.id === best.id).arriveAfterSeconds * 1000;
  assert.ok(row >= r.window.from && row <= r.window.to, `${best.id}: row ${(row - departMs) / 60e3} min is in the window`);
  assert.ok(Math.abs(row - best.arrival - best.detourSeconds * 500) < 60e3, `${best.id}: row ${(row - departMs) / 60e3} min, card ${(best.arrival - departMs) / 60e3} min`);
};

test('stops: one mile scale (#32) on the test fake: at 1:30 pm leaving 9:00 the window starts at fuel stop 1 and nothing behind it is offered; the pick, added, arrives in its window at its card\'s time', async () => {
  const t = await trip(), route = buildRoute(t.points, t.routeMiles * METERS_PER_MILE), fuel = t.stops[0];
  const fake = fakeGoogle(), r = await look(t, fake, { query: 'tacos', at: Date.parse('2026-12-07T13:30:00-07:00') });
  assert.deepEqual([r.windowStart.lat, r.windowStart.lng, r.windowStart.mile], [fuel.lat, fuel.lng, projectMile(route, [fuel.lat, fuel.lng]).mile]);
  assert.ok(fake.calls.stops[0].reply.places.some(q => q.id === 'behind'), 'Google returns Behind Diner');
  assert.deepEqual(r.results.map(p => p.id), ['popular', 'mystery', 'edge']);
  await addedRow(r, fakeGoogle({ updateTime }), []);
});

test('stops: one mile scale (#32) with the fake\'s route as long as its legs: after two added stops, a window starting at the second starts at its route position, and an added pick arrives at its card\'s time', async () => {
  const fake = () => fakeGoogle({ updateTime, routeMiles: CONSISTENT_MILES });
  const plan = extraStops => planFullTrip({ ...INPUT, extraStops, departure: DEPART }, { apiKey: 'k', fetchImpl: fake().fetchImpl });
  const pick = (r, id) => ({ ...Object.fromEntries(RECORD.map(k => [k, r.results[0][k]])), id, minutes: 30, fillUp: false });
  const base = await plan([]), first = pick(await look(base, fake(), { query: 'tacos', at: atSeconds(3600) }), 'one');
  const one = await plan([first]), second = pick(await look(one, fake(), { query: 'tacos', at: atSeconds(7200) }), 'two');
  const t = await plan([first, second]), route = buildRoute(t.points, t.routeMiles * METERS_PER_MILE), x = t.stops[1];
  assert.deepEqual(t.stops.map(s => s.kind || 'fuel'), ['stop', 'stop', 'fuel', 'fuel']);
  // At 3 h the window starts 30 minutes earlier, while the driver is at the second added stop.
  const r = await look(t, fake(), { query: 'tacos', at: atSeconds(3 * 3600) });
  assert.deepEqual([r.windowStart.lat, r.windowStart.lng, r.windowStart.mile], [x.lat, x.lng, projectMile(route, [x.lat, x.lng]).mile]);
  await addedRow(r, fake(), [first, second]);
  await addedRow(await look(t, fake(), { query: 'tacos', at: atSeconds(200 * 60) }), fake(), [first, second]);
});

test('stops: not on the road before leaving or after arriving: say so and ask nothing; a time while stopped at a fuel or added stop is searched from that stop (#71)', async () => {
  const t = await trip(), s = t.stops[0];
  const urls = [];
  const fake = { fetchImpl: async url => { urls.push(url); throw new Error('no network in tests'); } };
  const cases = [[0, 'before-departure'], [-3600, 'before-departure'], [t.totalSeconds + 60, 'after-arrival']];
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

  // 5 minutes into the first fuel stop: where you'll be is the stop, at its route mile; the window is the hour around the
  // time, from where you are 30 minutes before (25 minutes' drive before the stop). A place past the stop is reached after
  // the stop's 15 minutes; one before it is not; one reached 31 minutes after the time is dropped.
  const place = (id, after, rating) => ({ id, name: id, after, rating, n: 500, extra: 60, hours: null });
  const inStop = s.arriveAfterSeconds + 300, at = atSeconds(inStop);
  const held = fakeGoogle({ timed: [place('late31', 2760, 4.9), place('past', 1800, 4.7), place('before', 600, 4.5)] });
  const r = await look(t, held, { query: 'tacos', at });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.position, { lat: s.lat, lng: s.lng, mile: s.routeMile, secondsFromStart: inStop, near: 'at Gas 8' });
  assert.equal(s.name, 'Gas 8');
  assert.deepEqual(r.windowStart, { ...positionAt(t, inStop - 1800), secondsFromStart: inStop - 1800, at: at - 1800e3, near: r.windowStart.near });
  assert.ok(r.windowStart.mile < s.routeMile);
  assert.deepEqual(r.window, { from: at - 1800e3, to: at + 1800e3 });
  assert.ok(Math.abs(r.searchedMiles.to - positionAt(t, inStop + 1800).mile - 10) < 1e-9, '10 miles past where you are 30 minutes after it');
  assert.ok(held.calls.stops[0].reply.places.some(q => q.id === 'late31'), 'Google returns it');
  assert.deepEqual(r.results.map(p => [p.id, (p.arrival - at) / 60e3]), [['past', 15], ['before', -20]]);
  assert.deepEqual([held.calls.stops.length, held.calls.route.length, held.calls.urls.length], [1, 1, 2], 'one search, one route request');
  // At the moment of leaving the stop it is still the stop.
  const leaving = await look(t, fakeGoogle(), { query: 'tacos', at: atSeconds(s.arriveAfterSeconds + t.stopMinutes * 60) });
  assert.deepEqual([leaving.status, leaving.position.mile, leaving.position.near], ['ok', s.routeMile, 'at Gas 8']);

  // An added food stop is searched from too, named with its town.
  const pick = (await look(t, fakeGoogle(), { query: 'tacos', at: atSeconds(2 * 3600) })).results[0];
  const withStop = await planFullTrip({ ...INPUT, extraStops: [{ ...Object.fromEntries(RECORD.map(k => [k, pick[k]])), fillUp: false }], departure: DEPART }, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  const x = withStop.stops.find(q => q.kind === 'stop'), xr = await look(withStop, fakeGoogle(), { query: 'pie', at: atSeconds(x.arriveAfterSeconds + 600) });
  assert.deepEqual([xr.status, xr.position.lat, xr.position.lng, xr.position.mile], ['ok', x.lat, x.lng, x.routeMile]);
  assert.equal(xr.position.near, `at ${pick.name}, Town ${pick.id}, ID`);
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
  assert.deepEqual([none.message, none.query, none.window], ['Nothing for "sushi" within 30 minutes of that time. Try another time.', 'sushi', { from: at - 1800e3, to: at + 1800e3 }]);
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

test('stops: each card reads like a Google Maps listing: rating to the nearest half star, price range or level, type, accessible entrance, address; every missing-data rule', async () => {
  const usd = (units, nanos) => ({ currencyCode: 'USD', ...(units != null && { units: String(units) }), ...(nanos && { nanos }) });
  const full = { rating: 4.7, userRatingCount: 329, priceRange: { startPrice: usd(10), endPrice: usd(20) }, priceLevel: 'PRICE_LEVEL_MODERATE',
    primaryTypeDisplayName: { text: 'American restaurant', languageCode: 'en-US' }, accessibilityOptions: { wheelchairAccessibleEntrance: true },
    formattedAddress: '1220 Overland Ave, Burley, ID 83318, USA' };
  const S = { F: 'full', H: 'half', E: 'empty' }, stars = s => [...s].map(c => S[c]);
  const bare = { formattedAddress: full.formattedAddress };
  const cases = [
    ['full', full, { rating: '4.7', stars: stars('FFFFH'), reviews: '329', label: 'Rated 4.7 out of 5, 329 reviews.', price: '$10–20', type: 'American restaurant', accessible: true, address: '1220 Overland Ave, Burley, ID 83318' }],
    ['no price', { ...full, priceRange: undefined, priceLevel: undefined }, { price: null }],
    ['a level only', { ...full, priceRange: undefined }, { price: '$$' }],
    ['each level', ['INEXPENSIVE', 'EXPENSIVE', 'VERY_EXPENSIVE', 'UNSPECIFIED'].map(l => placeFacts({ ...full, priceRange: undefined, priceLevel: `PRICE_LEVEL_${l}` }).price), ['$', '$$$', '$$$$', null]],
    ['free', { ...full, priceRange: undefined, priceLevel: 'PRICE_LEVEL_FREE' }, { price: 'Free' }],
    ['a range with no top', { ...full, priceRange: { startPrice: usd(50) } }, { price: '$50+' }],
    ['a range from nothing, with cents', { ...full, priceRange: { startPrice: usd(), endPrice: usd(12, 500000000) } }, { price: '$0–12.50' }],
    ['another currency', { ...full, priceRange: { startPrice: { currencyCode: 'CAD', units: '10' }, endPrice: { currencyCode: 'CAD', units: '20' } } }, { price: null }],
    ['no type, accessible', { ...full, primaryTypeDisplayName: undefined }, { type: null, accessible: true }],
    ['no type, not accessible', { ...full, primaryTypeDisplayName: undefined, accessibilityOptions: { wheelchairAccessibleEntrance: false } }, { type: null, accessible: false }],
    ['accessibility unknown', { ...full, accessibilityOptions: {} }, { accessible: false }],
    ['no rating', { ...full, rating: undefined, userRatingCount: undefined }, { rating: null, stars: [], reviews: null, label: null, price: '$10–20' }],
    ['nothing but an address', bare, { rating: null, stars: [], reviews: null, label: null, price: null, type: null, accessible: false, address: '1220 Overland Ave, Burley, ID 83318' }],
    ['4.2', { ...full, rating: 4.2 }, { rating: '4.2', stars: stars('FFFFE'), label: 'Rated 4.2 out of 5, 329 reviews.' }],
    ['4.8', { ...full, rating: 4.8, userRatingCount: 12406 }, { rating: '4.8', stars: stars('FFFFF'), reviews: '12,406', label: 'Rated 4.8 out of 5, 12,406 reviews.' }],
    ['4.25', { ...full, rating: 4.25, userRatingCount: 1 }, { rating: '4.3', stars: stars('FFFFH'), reviews: '1', label: 'Rated 4.3 out of 5, 1 review.' }],
  ];
  const whole = placeFacts(full);
  for (const [name, input, want] of cases) {
    if (Array.isArray(input)) assert.deepEqual(input, want, name);
    else assert.deepEqual(placeFacts(input), { ...whole, ...want }, name);
  }

  // Each result carries its listing, from the fields the search asked for.
  const t = await trip(), r = await look(t, fakeGoogle(), { query: 'tacos', at: atSeconds(2 * 3600) });
  assert.deepEqual(r.results.map(p => [p.id, p.listing.price, p.listing.type, p.listing.accessible]),
    [['popular', '$10–20', 'Taco restaurant', true], ['mystery', null, 'Mexican restaurant', false], ['edge', '$50+', 'Barbecue restaurant', true]]);
  assert.deepEqual(r.results.map(p => p.listing.address), ['1 Main St, Town popular, ID 83702', '1 Main St, Town mystery, ID 83702', '1 Main St, Town edge, ID 83702']);
  assert.equal(r.results[0].address, '1 Main St, Town popular, ID 83702, USA', 'the stop keeps Google\'s address');
});
