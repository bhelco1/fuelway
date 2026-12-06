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
