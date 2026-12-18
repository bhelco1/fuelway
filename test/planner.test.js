'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { planTrip, addTimes } = require('../src/core/planner');
const { straightRoute, stationAt } = require('./helpers');
const { savings } = require('../src/core/savings');

// Fake "Google": returns every station on the route; the planner must filter to reachable ones.
const allStations = list => async () => list;
const start = { lat: 40, lng: -111 };

test('planner: a short trip needs no stops and costs nothing at the pump', async () => {
  const { route } = straightRoute(150);
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations([]) });
  assert.equal(plan.stops.length, 0);
  assert.equal(plan.pumpCost, 0);
  assert.ok(Math.abs(plan.arrivalGallons - (15 - 150 / 25)) < 0.05);
});

test('planner: long trip never drives past the reserve and totals match the stops', async () => {
  const { route, lngPerMile } = straightRoute(900);
  const stations = Array.from({ length: 45 }, (_, i) => stationAt(10 + i * 20, { lngPerMile, price: 3 + (i % 5) * 0.1 }));
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations) });
  const safe = 15 * 25 * 0.75; // 281.25 miles between fills
  assert.ok(plan.stops.length >= 3 && plan.stops.length <= 4, `stops ${plan.stops.length}`);
  for (const s of plan.stops) {
    assert.ok(s.legMiles <= safe + 0.01, `leg ${s.legMiles}`);
    assert.ok(s.arrivalFraction >= 0.25 - 1e-6);
    assert.equal(s.priceSource, 'station');
    assert.ok(Math.abs(s.cost - s.gallons * s.price) < 1e-9);
  }
  assert.ok(plan.arrivalFraction >= 0.25 - 1e-6, 'arrive above reserve');
  assert.ok(Math.abs(plan.pumpCost - plan.stops.reduce((a, s) => a + s.cost, 0)) < 1e-9);
});

test('planner: picks the cheaper of two stations near the end of the range', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const stations = [stationAt(270, { lngPerMile, id: 'pricey', price: 4.29 }), stationAt(255, { lngPerMile, id: 'cheap', price: 3.19 })];
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations) });
  assert.equal(plan.stops[0].id, 'cheap');
  assert.equal(plan.stops[0].price, 3.19);
});

test('planner: unpriced station uses nearby median, then the backup price', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const withNeighbors = [stationAt(275, { lngPerMile, id: 'noprice', price: null }), stationAt(100, { lngPerMile, id: 'n1', price: 3.0 }), stationAt(120, { lngPerMile, id: 'n2', price: 4.0 })];
  const p1 = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(withNeighbors) });
  // n1/n2 are priced but far from the end of the range, so the late unpriced station wins.
  assert.equal(p1.stops[0].id, 'noprice');
  assert.equal(p1.stops[0].priceSource, 'nearby');
  assert.equal(p1.stops[0].price, 3.5);

  const lonely = [stationAt(275, { lngPerMile, id: 'noprice', price: null })];
  const p2 = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, backupPrice: 3.89, findStations: allStations(lonely) });
  assert.equal(p2.stops[0].priceSource, 'backup');
  assert.equal(p2.stops[0].price, 3.89);
  await assert.rejects(planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(lonely) }), /backup price/);
});

test('planner: no reachable station gives a clear error instead of a bad plan', async () => {
  const { route, lngPerMile } = straightRoute(600);
  const tooFar = [stationAt(350, { lngPerMile })]; // beyond the 281-mile safe range
  await assert.rejects(planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(tooFar) }), /No gas station could be found between mile 0 and mile 281/);
});

test('planner: uses Google\'s real driving distance and time, and totals trip time', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const s = stationAt(250, { lngPerMile, id: 'detour' });
  s.driveMeters = 270 * 1609.344; // 20-mile detour to reach it
  s.driveSeconds = 4 * 3600;      // Google says 4 hours to get there
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations([s]) });
  assert.ok(Math.abs(plan.stops[0].legMiles - 270) < 1e-6);
  assert.ok(Math.abs(plan.stops[0].gallons - 270 / 25) < 1e-6, 'refill equals fuel burned getting there');

  const timed = addTimes(plan, { routeSeconds: 400 * 60, routeMiles: 400, finalSeconds: 9000, stopMinutes: 20 });
  assert.equal(timed.stops[0].legSeconds, 4 * 3600, 'uses Google time for the leg');
  assert.equal(timed.stops[0].legEstimated, false);
  assert.equal(timed.finalLegSeconds, 9000);
  assert.equal(timed.drivingSeconds, 4 * 3600 + 9000);
  assert.equal(timed.totalSeconds, 4 * 3600 + 9000 + 20 * 60, 'total adds time at each fuel stop');
  // Without Google times, legs fall back to the route's average speed (60 mph here).
  const est = addTimes({ ...plan, stops: plan.stops.map(x => ({ ...x, driveSeconds: null })) }, { routeSeconds: 400 * 60, routeMiles: 400, stopMinutes: 0 });
  assert.ok(Math.abs(est.stops[0].legSeconds - 270 * 60) < 1e-6);
  assert.equal(est.stops[0].legEstimated, true);
});

test('planner: a half tank at departure means an earlier first stop', async () => {
  const { route, lngPerMile } = straightRoute(300);
  const stations = Array.from({ length: 14 }, (_, i) => stationAt(20 + i * 20, { lngPerMile }));
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, startFraction: 0.5, findStations: allStations(stations) });
  assert.equal(plan.stops.length, 1);
  assert.ok(plan.stops[0].mile <= 15 * 25 * 0.25 + 0.01, `first stop at ${plan.stops[0].mile}`);
});

test('planner: always moves forward and ignores stations far off the route, even cheap ones', async () => {
  const { route, lngPerMile } = straightRoute(700);
  const far = stationAt(240, { lngPerMile, id: 'far', off: 12, price: 1.99 }); // cheapest and in range, but 12 mi off the road
  const near = stationAt(250, { lngPerMile, id: 'near', price: 3.5 });
  const second = stationAt(500, { lngPerMile, id: 'second', price: 3.5 });
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: async () => [far, near, second] });
  assert.deepEqual(plan.stops.map(s => s.id), ['near', 'second'], 'far-off station skipped despite its price');
  assert.ok(plan.stops[1].mile > plan.stops[0].mile, 'always moving forward');
  assert.equal(new Set(plan.stops.map(s => s.id)).size, plan.stops.length);
});

test('planner: with no prices anywhere it takes the latest safe station; bad inputs are rejected', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const unpriced = [100, 200, 270].map(m => stationAt(m, { lngPerMile, id: 'u' + m, price: null }));
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, backupPrice: 3, findStations: allStations(unpriced) });
  assert.equal(plan.stops[0].id, 'u270', 'goes as far as safely possible');
  assert.equal(plan.stops[0].priceSource, 'backup');
  const base = { route, start, findStations: allStations(unpriced) };
  await assert.rejects(planTrip({ ...base, tankGal: 0, mpg: 25 }), /greater than zero/);
  await assert.rejects(planTrip({ ...base, tankGal: 15, mpg: -1 }), /greater than zero/);
  await assert.rejects(planTrip({ ...base, tankGal: 15, mpg: 25, reserve: 0.95 }), /Reserve must be/);
  await assert.rejects(planTrip({ ...base, tankGal: 15, mpg: 25, reserve: 0.35, startFraction: 0.35 }), /Not enough fuel to safely start/);
});

test('planner: mid-grade, premium and diesel use their own prices', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const s = stationAt(260, { lngPerMile, id: 'multi', price: 3.0 });
  const t = new Date().toISOString();
  s.fuelPrices.push(
    { type: 'MIDGRADE', price: { units: '3', nanos: 400000000 }, updateTime: t },
    { type: 'PREMIUM', price: { units: '3', nanos: 800000000 }, updateTime: t },
    { type: 'DIESEL', price: { units: '4', nanos: 100000000 }, updateTime: t });
  const priceFor = async fuel => (await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, fuel, findStations: allStations([s]) })).stops[0].price;
  assert.deepEqual([await priceFor('regular'), await priceFor('midgrade'), await priceFor('premium'), await priceFor('diesel')], [3.0, 3.4, 3.8, 4.1]);
});

// Extra stops (plan 5.3), built by hand with known detours so the arithmetic can be checked exactly.
const M = 1609.344;
const extra = (mile, { lngPerMile, id = 'x' + mile, detourMi = 0, detourSeconds = 0, minutes = 0, off = 0 }) =>
  ({ id, name: 'Place ' + mile, address: '', lat: 40 + off / 69, lng: -111 + mile * lngPerMile, minutes, driveMeters: 0, driveSeconds: 0, backMeters: 0, backSeconds: 0, detourMeters: detourMi * M, detourSeconds });

test('planner: an extra stop\'s detour is paid in fuel, miles and time, and brings the fuel stop earlier to keep the reserve', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const stations = Array.from({ length: 39 }, (_, i) => stationAt(10 + i * 10, { lngPerMile }));
  stations[24].driveMeters = 260 * M; // st250 is 260 road miles away: fine alone, past the reserve with the detour
  const windowEnds = [];
  const o = { route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: async pts => { windowEnds.push((pts.at(-1)[1] + 111) / lngPerMile); return stations; } };
  const times = { routeSeconds: 400 * 60, routeMiles: 400, stopMinutes: 15 };
  const before = addTimes(await planTrip(o), times);
  assert.deepEqual(before.stops.map(s => s.id), ['st280'], 'without the stop, the latest safe station (281 mi of usable fuel)');
  windowEnds.length = 0;
  const after = addTimes(await planTrip({ ...o, extraStops: [extra(100, { lngPerMile, detourMi: 30, detourSeconds: 1800, minutes: 45 })] }), times);
  assert.deepEqual(after.stops.map(s => [s.kind, s.id]), [['stop', 'x100'], [undefined, 'st240']], 'a 30-mile detour moves the fill-up earlier');
  assert.ok(Math.abs(windowEnds[0] - (281.25 - 30)) < 0.01, `first search ends at mile ${windowEnds[0]}, not past what the detour leaves`);
  for (const s of after.stops) assert.ok(s.arrivalFraction >= 0.25 - 1e-9, `${s.id} arrives at ${s.arrivalFraction}`);
  assert.ok(after.arrivalFraction >= 0.25 - 1e-9);
  const [x, fill] = after.stops;
  assert.ok(Math.abs(x.legMiles - (100 + 30)) < 0.3, `road to the stop plus its detour: ${x.legMiles}`);
  assert.ok(Math.abs(fill.mile - (fill.legMiles + x.legMiles)) < 1e-9);
  assert.ok(Math.abs(fill.gallons - (fill.mile / 25)) < 1e-9, 'the refill replaces the detour too');
  assert.ok(Math.abs(after.miles - before.miles - 30) < 1e-9, `miles ${after.miles} vs ${before.miles}`);
  assert.ok(Math.abs(after.gallonsUsed - before.gallonsUsed - 30 / 25) < 1e-9);
  assert.ok(Math.abs(after.drivingSeconds - before.drivingSeconds - 1800) < 1e-6, 'detour time is driving time');
  assert.ok(Math.abs(after.totalSeconds - before.totalSeconds - 1800 - 45 * 60) < 1e-6, 'plus the stop\'s own minutes');
  assert.ok(Math.abs(fill.arriveAfterSeconds - ((fill.mile - 30) * 60 + 1800 + 45 * 60)) < 1e-6, 'later arrivals include detour and minutes');
  // 270 miles fit in one tank; the same detour makes a fill-up necessary.
  const short = await planTrip({ ...o, route: straightRoute(270).route, extraStops: [extra(200, { lngPerMile, detourMi: 30 })] });
  assert.deepEqual(short.stops.map(s => s.id), ['x200', 'st240']);
  assert.ok(short.arrivalFraction >= 0.25 - 1e-9, `arrives at ${short.arrivalFraction}`);
  await assert.rejects(planTrip({ ...o, extraStops: [extra(100, { lngPerMile, detourMi: 290 })] }), /detour to Place 100 is longer than a full tank/);
});

test('planner: extra stops fall in trip order before, between and after fuel stops, and behind the start or past the end', async () => {
  const { route, lngPerMile } = straightRoute(900);
  const stations = Array.from({ length: 45 }, (_, i) => stationAt(10 + i * 20, { lngPerMile }));
  const o = { route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations) };
  const plain = await planTrip(o);
  const fuelMiles = plain.stops.map(s => s.mile);
  assert.deepEqual(plain.stops.map(s => s.id), ['st270', 'st550', 'st830']);
  const at = [-20, 50, 400, 600, 860, 950];
  const plan = await planTrip({ ...o, extraStops: [...at].reverse().map(m => extra(m, { lngPerMile, id: 'x' + m, detourMi: 1 })) });
  assert.deepEqual(plan.stops.map(s => s.id), ['x-20', 'x50', 'st270', 'x400', 'st550', 'x600', 'st830', 'x860', 'x950']);
  assert.ok(plan.stops.every((s, i) => i === 0 || s.mile > plan.stops[i - 1].mile), 'miles only go up');
  assert.ok(plan.stops[0].mile < 1.01 && plan.stops.at(-1).mile > plan.miles - 0.01, 'behind the start counts as mile 0, past the end as the end');
  assert.deepEqual(plan.stops.filter(s => s.kind !== 'stop').map(s => s.id), plain.stops.map(s => s.id), 'small detours leave the fuel plan alone');
  assert.ok(Math.abs(plan.pumpCost - plan.stops.filter(s => s.kind !== 'stop').reduce((a, s) => a + s.cost, 0)) < 1e-9);
  assert.ok(Math.abs(plan.miles - plain.miles - 6) < 1e-9, 'six 1-mile detours');
  assert.ok(fuelMiles.every((m, i) => plan.stops.filter(s => s.kind !== 'stop')[i].mile > m), 'fuel stops are later in miles driven');
});

test('planner: a stop with a fill-up fills to full there, later fuel stops follow from a full tank, the totals count it, and it lasts the longer of meal and fuel minutes', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const stations = Array.from({ length: 39 }, (_, i) => stationAt(10 + i * 10, { lngPerMile }));
  const o = { route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations) };
  const times = { routeSeconds: 400 * 60, routeMiles: 400, stopMinutes: 15 };
  const pump = { station: { id: 'pump', name: 'Pump', address: '', lat: 40.005, lng: -111 + 200 * lngPerMile }, distanceMiles: 0.35, price: 3.2 };
  const meal = (more = {}) => extra(200, { lngPerMile, detourMi: 2, detourSeconds: 300, minutes: 45, ...more });
  assert.deepEqual((await planTrip(o)).stops.map(s => s.id), ['st280'], 'without the fill-up: the latest safe station');
  const off = addTimes(await planTrip({ ...o, extraStops: [meal()] }), times);
  assert.deepEqual(off.stops.map(s => s.id), ['x200', 'st270'], 'off: the detour brings the fuel stop earlier');

  const on = addTimes(await planTrip({ ...o, extraStops: [{ ...meal(), fillUpAt: pump }] }), times);
  assert.deepEqual(on.stops.map(s => s.id), ['x200'], 'full at mile 200, the last 200 miles need no fuel stop');
  const [x] = on.stops;
  assert.ok(Math.abs(x.legMiles - 202) < 0.3, `road to the stop plus its detour: ${x.legMiles}`);
  assert.deepEqual(Object.keys(x.fillUp), ['status', 'station', 'distanceMiles', 'price', 'gallons', 'cost', 'nearbyMedian', 'nearbyCount']);
  assert.deepEqual([x.fillUp.status, x.fillUp.station, x.fillUp.distanceMiles, x.fillUp.price], ['filled', pump.station, 0.35, 3.2]);
  assert.ok(Math.abs(x.fillUp.gallons - x.legMiles / 25) < 1e-9, 'to full: every gallon burned getting there');
  assert.ok(Math.abs(x.fillUp.cost - x.fillUp.gallons * 3.2) < 1e-9);
  assert.ok(Math.abs(x.arrivalGallons - (15 - x.legMiles / 25)) < 1e-9, 'arrives with what is left, then fills');
  assert.ok(Math.abs(on.miles - 402) < 1e-9, `400 road miles and the detour: ${on.miles}`);
  assert.ok(Math.abs(on.arrivalGallons - (15 - (on.miles - x.mile) / 25)) < 1e-9, 'the rest of the trip runs on the full tank');
  assert.deepEqual([on.gallonsBought, on.pumpCost], [x.fillUp.gallons, x.fillUp.cost], 'the totals include the fill-up');
  assert.ok(Math.abs(on.totalSeconds - on.drivingSeconds - 45 * 60) < 1e-6, '45-minute meal: the fill-up adds no time');
  const quick = addTimes(await planTrip({ ...o, extraStops: [{ ...meal({ minutes: 5 }), fillUpAt: pump }] }), times);
  assert.ok(Math.abs(quick.totalSeconds - quick.drivingSeconds - 15 * 60) < 1e-6, '5-minute stop: the 15-minute fill-up sets its length');
  assert.ok(Math.abs(on.drivingSeconds - (on.miles - 2) * 60 - 300) < 1e-6, 'estimated drive both sides of the fill-up, and the detour');

  const none = addTimes(await planTrip({ ...o, extraStops: [{ ...meal(), fillUpAt: null }] }), times);
  assert.deepEqual(none.stops[0].fillUp, { status: 'none' });
  delete none.stops[0].fillUp;
  assert.deepEqual(none, off, 'no station found: the plan fuels as if the fill-up were off');
  // Past the first tank's reach the fuel stop comes first, before the stop. The tank then reaches the stop above half full,
  // so it fills up there only when the driver asks for it anyway (#77).
  const late = await planTrip({ ...o, extraStops: [{ ...extra(330, { lngPerMile, detourMi: 2 }), fillUpAt: pump }] });
  assert.deepEqual(late.stops.map(s => s.id), ['st280', 'x330']);
  assert.ok(late.stops.every(s => s.arrivalFraction >= 0.25 - 1e-9) && late.arrivalFraction >= 0.25 - 1e-9);
  assert.deepEqual(late.stops[1].fillUp, { status: 'over-half' });
  const lateAnyway = await planTrip({ ...o, extraStops: [{ ...extra(330, { lngPerMile, detourMi: 2 }), fillUp: 'always', fillUpAt: pump }] });
  assert.ok(Math.abs(lateAnyway.stops[1].fillUp.gallons - lateAnyway.stops[1].legMiles / 25) < 1e-9);
  // Only a station past the stop is in reach (Google's road is shorter): the stop fills up on the way, and that leg's time
  // is estimated, since Google timed it from the start, not from the fill-up. Its 20-mile detour puts it more than 15 miles
  // of fuel past the reserve point, so it is not the fuel stop itself (#61).
  const past = { ...stationAt(285, { lngPerMile, id: 'past' }), driveMeters: 255 * M, driveSeconds: 4 * 3600 };
  const onTheWay = await planTrip({ ...o, findStations: allStations([past]), extraStops: [{ ...extra(279, { lngPerMile, detourMi: 20 }), fillUpAt: pump }] });
  assert.deepEqual(onTheWay.stops.map(s => s.id), ['x279', 'past']);
  assert.equal(onTheWay.stops[0].fillUp.status, 'filled');
  assert.ok(Math.abs(onTheWay.stops[1].gallons - onTheWay.stops[1].legMiles / 25) < 1e-9, 'the station tops up only what was burned since');
  assert.equal(onTheWay.stops[1].driveSeconds, null);
  // With one before it too, the fuel stop is before the stop, even though the one just past it is cheaper.
  const cheapPast = { ...stationAt(284, { lngPerMile, id: 'cheap-past', price: 2.9 }), driveMeters: 255 * M };
  const first = await planTrip({ ...o, findStations: allStations([stationAt(260, { lngPerMile }), cheapPast]), extraStops: [{ ...extra(283, { lngPerMile, detourMi: 20 }), fillUpAt: pump }] });
  assert.deepEqual(first.stops.map(s => s.id), ['st260', 'x283']);
});

// Bobby, #61 (plan 5.6): a food stop that fills up no more than 15 miles of fuel past the reserve point is the fuel stop; the
// driver arrives a little under the reserve. Here the reserve point is mile 281.25 (15 gal × 25 mpg × 75%).
test('planner: a food stop that fills up up to 15 miles past the reserve point replaces the fuel stop before it, never below empty; past 15 miles, skipped or with no station, the fuel stop stays', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const stations = Array.from({ length: 39 }, (_, i) => stationAt(10 + i * 10, { lngPerMile }));
  const o = { route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations) };
  const pump = mile => ({ station: { id: 'pump', name: 'Pump', address: '', lat: 40.005, lng: -111 + mile * lngPerMile }, distanceMiles: 0.1, price: 3.2 });
  const at = (mile, more = {}, fillUp = pump(mile)) => planTrip({ ...o, extraStops: [{ ...extra(mile, { lngPerMile, minutes: 45, ...more }), ...(fillUp !== 'off' && { fillUpAt: fillUp }) }] });
  const ids = p => p.stops.map(s => s.id);

  const burger = await at(290); // 8.75 miles past: Bobby's Cedar City trip, one stop instead of two
  assert.deepEqual(ids(burger), ['x290'], 'no separate fuel stop before it');
  const [x] = burger.stops;
  assert.ok(Math.abs(x.arrivalGallons - (375 - 290) / 25) < 1e-9 && x.arrivalFraction < 0.25, `just under the reserve: ${x.arrivalFraction}`);
  assert.ok(Math.abs(x.fillUp.gallons - 290 / 25) < 1e-9, 'fills every gallon burned');
  assert.ok(burger.arrivalFraction >= 0.25 - 1e-9, 'the rest of the trip keeps the reserve');
  assert.deepEqual(ids(await at(296)), ['x296'], '14.75 miles past: still the fuel stop');
  assert.deepEqual(ids(await at(297)), ['st280', 'x297'], '15.75 miles past: the reserve rule holds');
  // Miles of fuel, not of road: a 10-mile detour puts the same place 18.75 miles of fuel past the reserve point.
  assert.deepEqual(ids(await at(290, { detourMi: 10 })), ['st280', 'x290']);
  assert.deepEqual(ids(await at(290, {}, 'off')), ['st280', 'x290'], 'fill-up skipped: the fuel stop stays');
  // A food stop at the fuel stop's own mile (#71: found while stopped there): filling up, it is that one stop, not a second
  // fuel stop at the same place minutes later; it lasts the meal, which covers the fill-up. Skipped, both stops stay.
  const times = { routeSeconds: 400 * 60, routeMiles: 400, stopMinutes: 15 };
  const same = addTimes(await at(280), times), [y] = same.stops;
  assert.deepEqual([ids(same), y.fillUp.status, y.arrivalFraction >= 0.25 - 1e-9], [['x280'], 'filled', true], 'one stop, at the reserve');
  assert.ok(Math.abs(same.totalSeconds - same.drivingSeconds - 45 * 60) < 1e-6, 'the 45-minute meal is the only stop time');
  assert.deepEqual(ids(await at(280, {}, 'off')).sort(), ['st280', 'x280'], 'skipped: the fuel stop stays beside it');
  const none = await at(290, {}, null);
  assert.deepEqual([ids(none), none.stops[1].fillUp], [['st280', 'x290'], { status: 'none' }], 'no station near it: the fuel stop stays');
  // A 2% reserve is 7.5 miles of fuel: the grace never takes the tank below empty.
  const thin = { ...o, route: straightRoute(450).route, reserve: 0.02 };
  const thinAt = mile => planTrip({ ...thin, extraStops: [{ ...extra(mile, { lngPerMile }), fillUpAt: pump(mile) }] });
  const close = await thinAt(372);
  assert.deepEqual(ids(close), ['x372']);
  assert.ok(close.stops[0].arrivalGallons > 0);
  const empty = await thinAt(380);
  assert.deepEqual(ids(empty), ['st360', 'x380'], '12.5 miles past a 7.5-mile reserve would run dry');
  assert.ok(empty.stops.every(s => s.arrivalGallons >= 0));
});

// Bobby, #77 (plan 5.6): a food stop fills up only when the tank arrives at half or less (here 187.5 miles of fuel: 15 gal ×
// 25 mpg ÷ 2), unless the driver asks for it anyway; one that is the fuel stop under the 15-mile grace (#61) always fills.
test('planner: a food stop fills up only at half a tank or less; above half its fill-up says why and the plan is as without one; "always" fills anyway; a grace stop always fills', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const stations = Array.from({ length: 39 }, (_, i) => stationAt(10 + i * 10, { lngPerMile }));
  const o = { route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations) };
  const pump = mile => ({ station: { id: 'pump', name: 'Pump', address: '', lat: 40.005, lng: -111 + mile * lngPerMile }, distanceMiles: 0.1, price: 3.2 });
  const at = (mile, more = {}, opts = o) => planTrip({ ...opts, extraStops: [{ ...extra(mile, { lngPerMile }), fillUpAt: pump(mile), ...more }] });
  const status = p => p.stops.find(s => s.kind === 'stop').fillUp.status;

  const early = await at(187); // arrives with 188 miles of fuel: just over half
  assert.deepEqual(early.stops.map(s => [s.id, s.fillUp]), [['x187', { status: 'over-half' }], ['st280', undefined]], 'no fill-up, so the fuel stop stays');
  const off = await planTrip({ ...o, extraStops: [extra(187, { lngPerMile })] });
  delete early.stops[0].fillUp;
  assert.deepEqual(early, off, 'above half: the plan is the plan without a fill-up, totals included');
  assert.deepEqual([status(await at(187.5)), status(await at(188))], ['filled', 'filled'], 'exactly half and just under fill up');
  assert.deepEqual((await at(188)).stops.map(s => s.id), ['x188'], 'and the rest of the trip runs on that tank');
  const anyway = await at(100, { fillUp: 'always' });
  assert.deepEqual([anyway.stops.map(s => s.id), status(anyway)], [['x100', 'st380'], 'filled'], 'Fill up anyway: full at 73%, so the fuel stop moves from mile 280 to 380');
  const [x, st] = anyway.stops;
  assert.ok(Math.abs(x.fillUp.gallons - 100 / 25) < 1e-9 && Math.abs(anyway.gallonsBought - x.fillUp.gallons - st.gallons) < 1e-9, 'its gallons count');
  assert.equal(status(await at(100, { fillUp: true })), 'over-half', 'true is the default: half or less');

  // A 60% reserve (225 miles) puts the reserve point above half. A stop 10 miles past it is the fuel stop (#61) and fills,
  // though it arrives at 57%; one 10 miles short of it arrives above half and above the reserve, so it doesn't.
  const high = { ...o, reserve: 0.6 };
  const grace = await at(160, {}, high);
  assert.deepEqual([grace.stops[0].id, status(grace)], ['x160', 'filled'], 'the grace stop fills');
  assert.ok(grace.stops[0].arrivalFraction > 0.5 && grace.stops[0].arrivalFraction < 0.6, `arrives at ${grace.stops[0].arrivalFraction}`);
  assert.ok(grace.stops.every(s => s.kind === 'stop' || s.mile > 160), 'no fuel stop before it');
  const short = await at(140, {}, high);
  assert.deepEqual(short.stops.map(s => [s.id, s.fillUp && s.fillUp.status]), [['x140', 'over-half'], ['st140', undefined], ['st280', undefined]]);
});

// What you saved (plan 9.3): each place you buy fuel keeps the median fresh price of the stations its search found; the line
// shows only when the plan is $1 or more under those typical prices and every median comes from at least 3 priced stations.
test('planner: savings: each fuel stop keeps its search\'s median fresh price; saved counts fuel stops and fill-ups, shown only from $1 and 3 priced stations each', async () => {
  const { route, lngPerMile } = straightRoute(900);
  const stale = new Date(Date.now() - 30 * 86400000).toISOString();
  const stations = [...Array.from({ length: 89 }, (_, i) => stationAt(10 + i * 10, { lngPerMile, price: i % 3 ? 3.5 : 2.9 })),
    stationAt(5, { lngPerMile, id: 'pricey', price: 9.9 }), stationAt(15, { lngPerMile, id: 'stale', price: 1, updateTime: stale })];
  const pump = { station: { id: 'pump', name: 'Pump', address: '', lat: 40, lng: -111 + 200 * lngPerMile }, distanceMiles: 0.3, price: 3.2, nearbyMedian: 3.6, nearbyCount: 4 };
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations), extraStops: [{ ...extra(200, { lngPerMile }), fillUpAt: pump }] });
  const fuelStops = plan.stops.filter(s => s.kind !== 'stop'), fill = plan.stops[0].fillUp;
  assert.equal(fill.status, 'filled');
  assert.ok(fuelStops.length >= 2, `fuel stops ${fuelStops.length}`);
  for (const s of fuelStops) assert.deepEqual([s.price, s.nearbyMedian, s.nearbyCount], [2.9, 3.5, 90], 'the cheap pick; the median, not the mean, of the 90 fresh prices');
  assert.deepEqual([fill.nearbyMedian, fill.nearbyCount], [3.6, 4], 'a fill-up keeps the median its own search found');
  const typical = fuelStops.reduce((a, s) => a + s.gallons * 3.5, fill.gallons * 3.6);
  const shown = savings(plan);
  assert.ok(Math.abs(shown.typicalCost - typical) < 1e-9 && Math.abs(shown.saved - (typical - plan.pumpCost)) < 1e-9, 'fuel stops and the fill-up, each at its own median');
  // Hand-built plans for the rules: $1.00 exactly shows, 99 cents or a dearer plan does not; fewer than 3 priced stations at any
  // place you buy fuel, the fill-up's included, shows nothing; no fuel bought, nothing.
  const at = (cost, count = 3, more = []) => savings({ stops: [{ gallons: 10, cost, nearbyMedian: 3.5, nearbyCount: count }, ...more] });
  assert.ok(Math.abs(at(34).saved - 1) < 1e-9, '$1.00 shows');
  assert.equal(at(34.01), null, '99 cents does not');
  assert.equal(at(36), null, 'never "you\'d pay more"');
  assert.equal(at(30, 2), null, 'two priced stations are not enough');
  const thin = { kind: 'stop', fillUp: { status: 'filled', gallons: 5, cost: 15, nearbyMedian: 3.5, nearbyCount: 2 } };
  assert.equal(at(30, 3, [thin]), null, 'nor at a fill-up');
  assert.ok(at(30, 3, [{ kind: 'stop', fillUp: { status: 'over-half' } }]).saved > 1, 'a stop that does not fill buys nothing');
  assert.equal(savings({ stops: [] }), null);
});

test('planner: open when you get there: a station closed at its estimated arrival, in its own time zone, is passed over for one open or with hours not listed; kept when it is the only one; the arrival counts the stops before', async () => {
  const { route, lngPerMile } = straightRoute(400);
  const MOUNTAIN = -420, ALL_DAY = { periods: [{ open: { day: 0, hour: 0, minute: 0 } }] };
  const daily = (open, close) => ({ periods: Array.from({ length: 7 }, (_, day) => ({ open: { day, hour: open, minute: 0 }, close: { day, hour: close, minute: 0 } })) });
  const hours = (s, h) => (h ? { ...s, currentOpeningHours: h, utcOffsetMinutes: MOUNTAIN } : s);
  const cheap = hours(stationAt(270, { lngPerMile, id: 'cheap', price: 3.19 }), daily(5, 22)); // closes at 10 pm Mountain
  const allDay = hours(stationAt(255, { lngPerMile, id: 'allday', price: 4.29 }), ALL_DAY);
  const unlisted = stationAt(255, { lngPerMile, id: 'unlisted', price: 4.29 });
  const at = (iso, minutes = 15) => ({ departure: Date.parse(iso), secPerMile: 60, stopMinutes: minutes }); // 60 mph
  const pick = async (stations, openHours, r = route) => (await planTrip({ route: r, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations(stations), openHours })).stops.map(s => s.id);
  // Leaving at 6 pm, the cheap one is reached about 10:30 pm, when it is closed (5:30 am in UTC, when it would be open).
  const evening = at('2026-12-07T18:00:00-07:00');
  assert.deepEqual(await pick([cheap, allDay], evening), ['allday'], 'closed at arrival: the open one instead');
  assert.deepEqual(await pick([cheap, unlisted], evening), ['unlisted'], 'hours not listed are never passed over');
  assert.deepEqual(await pick([cheap], evening), ['cheap'], 'the only one is kept: hours never fail a plan');
  assert.deepEqual(await pick([cheap, allDay], at('2026-12-07T09:00:00-07:00')), ['cheap'], 'leaving at 9 am it is open');
  assert.deepEqual(await pick([cheap, allDay], undefined), ['cheap'], 'without hours, as before');
  const plan = await planTrip({ route, start, tankGal: 15, mpg: 25, reserve: 0.25, findStations: allStations([cheap, allDay]), openHours: evening });
  assert.deepEqual([plan.stops[0].currentOpeningHours, plan.stops[0].utcOffsetMinutes], [ALL_DAY, MOUNTAIN], 'the stop keeps its hours for its row');
  // Two stops, leaving at noon: the second's cheap station is reached about 9 pm plus the first stop's minutes; 90 of them
  // make it 10:30 pm, closed.
  const { route: long, lngPerMile: lpm } = straightRoute(700);
  const second = [hours(stationAt(270, { lngPerMile: lpm, id: 'first', price: 3.5 }), ALL_DAY),
    hours(stationAt(540, { lngPerMile: lpm, id: 'cheap2', price: 3.19 }), daily(5, 22)), hours(stationAt(520, { lngPerMile: lpm, id: 'allday2', price: 4.29 }), ALL_DAY)];
  assert.deepEqual(await pick(second, at('2026-12-07T12:00:00-07:00', 15), long), ['first', 'cheap2']);
  assert.deepEqual(await pick(second, at('2026-12-07T12:00:00-07:00', 90), long), ['first', 'allday2']);
});
