'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decode, encode } = require('../src/core/polyline');
const { haversineMiles, sliceRoute, projectMile } = require('../src/core/geo');
const { moneyToNumber, stationPrice, median } = require('../src/core/prices');
const { straightRoute } = require('./helpers');

test('polyline: decodes Google\'s documented example', () => {
  const pts = decode('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.deepEqual(pts, [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
});

test('polyline: encode then decode round-trips to 5 decimals', () => {
  const pts = [[40.23384, -111.65853], [40.76078, -111.89105], [-33.8688, 151.2093]];
  assert.deepEqual(decode(encode(pts)), pts);
});

test('geo: one degree of latitude is about 69 miles', () => {
  const d = haversineMiles([40, -111], [41, -111]);
  assert.ok(Math.abs(d - 69.09) < 0.2, `got ${d}`);
});

test('geo: route mileage is scaled to the road distance and stations project onto it', () => {
  const { route, lngPerMile } = straightRoute(300);
  assert.ok(Math.abs(route.totalMiles - 300) < 1e-9);
  const p = projectMile(route, [40.003, -111 + 120 * lngPerMile]);
  assert.ok(Math.abs(p.mile - 120) < 0.6, `mile ${p.mile}`);
  assert.ok(p.offMiles < 0.5);
});

test('geo: sliceRoute keeps both ends and caps the point count', () => {
  const { route } = straightRoute(500);
  const s = sliceRoute(route, 100, 400, 50);
  assert.ok(s.length <= 50, `length ${s.length}`);
  assert.ok(Math.abs(projectMile(route, s[0]).mile - 100) < 0.6);
  assert.ok(Math.abs(projectMile(route, s[s.length - 1]).mile - 400) < 0.6);
});

test('prices: Google Money converts to dollars', () => {
  assert.equal(moneyToNumber({ currencyCode: 'USD', units: '3', nanos: 459000000 }), 3.459);
  assert.ok(Number.isNaN(moneyToNumber(null)));
});

test('prices: picks the requested fuel type and ignores stale or bogus prices', () => {
  const now = Date.parse('2026-11-27T12:00:00Z');
  const fresh = '2026-11-27T08:00:00Z', stale = '2026-10-01T08:00:00Z';
  const prices = [
    { type: 'REGULAR_UNLEADED', price: { units: '3', nanos: 290000000 }, updateTime: fresh },
    { type: 'PREMIUM', price: { units: '4', nanos: 100000000 }, updateTime: stale },
    { type: 'DIESEL', price: { units: '0', nanos: 10000000 }, updateTime: fresh },
  ];
  assert.equal(stationPrice(prices, 'regular', now).price, 3.29);
  assert.equal(stationPrice(prices, 'premium', now), null, 'stale price rejected');
  assert.equal(stationPrice(prices, 'diesel', now), null, 'bogus $0.01 rejected');
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 2]), 3);
});

// Saved cars (plan 9.4): remove this test with src/core/cars.js.
test('cars: the summary line, every Add a car / Edit car message, and "My car" made once from the last trip', () => {
  const { summary, validate, load, MESSAGES } = require('../src/core/cars');
  assert.equal(summary({ tank: 26, mpg: 17, fuel: 'diesel' }), '26 gal · 17 MPG · Diesel');
  assert.equal(summary({ tank: 13.2, mpg: 30.0, fuel: 'midgrade' }), '13.2 gal · 30 MPG · Mid-grade');
  const cars = [{ id: 'c1', name: 'Truck', tank: 26, mpg: 17, fuel: 'diesel' }];
  const ok = { name: 'Civic', tank: '12.4', mpg: '34', fuel: 'premium' };
  assert.deepEqual(validate(ok, cars), { car: { name: 'Civic', tank: 12.4, mpg: 34, fuel: 'premium' } });
  assert.deepEqual(validate({ ...ok, name: '  Civic ', fuel: undefined }, cars).car, { name: 'Civic', tank: 12.4, mpg: 34, fuel: 'regular' }, 'trimmed; Regular by default');
  const bad = (draft, editing) => validate({ ...ok, ...draft }, cars, editing).errors || {};
  assert.deepEqual(bad({ name: ' ' }), { name: MESSAGES.name });
  assert.equal(MESSAGES.name, 'Give this car a name.');
  assert.deepEqual(bad({ name: 'x'.repeat(31) }), { name: 'Keep the name to 30 characters.' }, 'over 30 characters');
  assert.deepEqual(bad({ name: 'x'.repeat(30) }), {}, '30 characters is fine');
  assert.deepEqual(bad({ name: 'truck' }), { name: 'You already have a car called Truck.' });
  assert.deepEqual(bad({ name: 'Truck' }, 'c1'), {}, 'a car keeps its own name when edited');
  for (const [tank, mpg, want] of [['', '', ['tank', 'mpg']], ['0', '0', ['tank', 'mpg']], ['0.9', '150.1', ['tank', 'mpg']], ['500.1', 'x', ['tank', 'mpg']], ['1', '1', []], ['500', '150', []]]) {
    assert.deepEqual(Object.keys(bad({ tank, mpg })), want, `tank ${tank}, mpg ${mpg}`);
  }
  assert.deepEqual(bad({ name: '', tank: '', mpg: '' }), { name: 'Give this car a name.', tank: 'Enter the tank size.', mpg: 'Enter the MPG.' });

  // First load: the last trip's tank, MPG and fuel become "My car", chosen, with the note; it must be stored (fresh).
  assert.deepEqual(load(null, { tank: 18, mpg: 25, fuel: 'premium', origin: 'Provo' }),
    { state: { cars: [{ id: 'c1', name: 'My car', tank: 18, mpg: 25, fuel: 'premium' }], chosen: 'c1', note: true }, fresh: true });
  assert.deepEqual(load(null, { origin: 'Provo' }), { state: { cars: [], chosen: null, note: false }, fresh: true }, 'no tank or MPG: a brand-new user');
  assert.deepEqual(load(null, null).state.cars, []);
  // Once stored, never again: an emptied list stays empty, and a stored list is kept as it is.
  assert.deepEqual(load({ cars: [], chosen: null, note: false }, { tank: 18, mpg: 25 }), { state: { cars: [], chosen: null, note: false }, fresh: false });
  const two = { cars: [...cars, { id: 'c2', name: 'Civic', tank: 12.4, mpg: 34, fuel: 'regular' }], chosen: 'c2', note: false };
  assert.deepEqual(load(two, { tank: 18, mpg: 25 }), { state: two, fresh: false });
  assert.equal(load({ ...two, chosen: 'gone' }).state.chosen, 'c1', 'a lost choice falls back to the first car');
});
