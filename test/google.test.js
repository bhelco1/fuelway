'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, ApiError } = require('../src/core/http');
const { searchStations, computeRoute, PLACES_SEARCH } = require('../src/core/google');
const { encode } = require('../src/core/polyline');
const { jsonResponse } = require('./helpers');

const noSleep = async () => {};

test('http: retries a temporary Google outage and then succeeds', async () => {
  let calls = 0;
  const fetchImpl = async () => (++calls < 3 ? jsonResponse(503, { error: { message: 'Backend Error' } }) : jsonResponse(200, { ok: 1 }));
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  assert.deepEqual(await client.post('u', {}, 'm'), { ok: 1 });
  assert.equal(calls, 3);
});

test('http: a rejected key fails at once with Google\'s reason, no retries', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return jsonResponse(403, { error: { message: 'Places API (New) has not been used in project 123' } }); };
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep });
  await assert.rejects(client.post('u', {}, 'm'), e => e instanceof ApiError && /Places API \(New\)/.test(e.message) && /enabled/.test(e.message));
  assert.equal(calls, 1);
});

test('http: network failures retry, then give a plain-English error', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new TypeError('fetch failed'); };
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: noSleep, retries: 2 });
  await assert.rejects(client.post('u', {}, 'm'), /internet connection/);
  assert.equal(calls, 3);
  assert.throws(() => createClient({ apiKey: '' }), /API key/);
});

test('google: station search sends a search-along-route request with fuel prices', async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return jsonResponse(200, {
      places: [
        { id: 'a', displayName: { text: 'Maverik' }, formattedAddress: '1 Main St', location: { latitude: 40.1, longitude: -111.2 },
          fuelOptions: { fuelPrices: [{ type: 'REGULAR_UNLEADED', price: { units: '3', nanos: 99000000 } }] }, businessStatus: 'OPERATIONAL' },
        { id: 'b', displayName: { text: 'Closed Gas' }, location: { latitude: 40.2, longitude: -111.3 }, businessStatus: 'CLOSED_PERMANENTLY' },
      ],
      routingSummaries: [{ legs: [{ distanceMeters: 16093, duration: '900s' }, { distanceMeters: 5000, duration: '300s' }] }, {}],
    });
  };
  const client = createClient({ apiKey: 'KEY', fetchImpl, sleep: noSleep });
  const pts = [[40, -111], [40.1, -111.2]];
  const out = await searchStations(client, pts, { lat: 40, lng: -111 });
  assert.equal(seen.url, PLACES_SEARCH);
  assert.equal(seen.headers['X-Goog-Api-Key'], 'KEY');
  assert.match(seen.headers['X-Goog-FieldMask'], /places\.fuelOptions/);
  assert.match(seen.headers['X-Goog-FieldMask'], /(^|,)routingSummaries(,|$)/);
  assert.equal(seen.body.includedType, 'gas_station');
  assert.equal(seen.body.searchAlongRouteParameters.polyline.encodedPolyline, encode(pts));
  assert.deepEqual(seen.body.routingParameters.origin, { latitude: 40, longitude: -111 });
  assert.equal(out.length, 1, 'closed station dropped');
  assert.equal(out[0].driveMeters, 16093);
  assert.equal(out[0].name, 'Maverik');
});

test('google: route response maps to distance, time and polyline', async () => {
  const fetchImpl = async () => jsonResponse(200, { routes: [{ distanceMeters: 1300000, duration: '45000s', polyline: { encodedPolyline: 'abc' } }] });
  const r = await computeRoute(createClient({ apiKey: 'k', fetchImpl }), { lat: 1, lng: 2 }, { lat: 3, lng: 4 });
  assert.deepEqual(r, { meters: 1300000, seconds: 45000, encodedPolyline: 'abc' });
  const empty = async () => jsonResponse(200, {});
  await assert.rejects(computeRoute(createClient({ apiKey: 'k', fetchImpl: empty }), { lat: 1, lng: 2 }, { lat: 3, lng: 4 }), /no driving route/);
});
