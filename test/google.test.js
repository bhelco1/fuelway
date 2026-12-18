'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, ApiError } = require('../src/core/http');
const { searchStations, computeRoute, PLACES_SEARCH } = require('../src/core/google');
const { encode } = require('../src/core/polyline');
const { jsonResponse } = require('./helpers');
const { AUTOCOMPLETE, DETAILS_FIELDS, suggestPlaces, pickPlace, pickedPlace } = require('../src/core/places');
const { fakeGoogle } = require('./fake-google');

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

// Place picker (bug #100): remove this test with src/core/places.js.
test('places: suggestions ask Autocomplete (New) with the session token and the US only, from 3 characters, at most 5; the pick\'s details ask exactly location,formattedAddress with the same token; the switch off asks nothing', async () => {
  const { calls, fetchImpl } = fakeGoogle();
  const on = { apiKey: 'k', fetchImpl, features: { placePicker: true } };
  assert.deepEqual(await suggestPlaces(' La ', 'tok-1', on), [], 'under 3 characters: nothing asked');
  assert.equal(calls.autocomplete.length, 0);
  const list = await suggestPlaces('Las Angeles', 'tok-1', on);
  assert.equal(calls.autocomplete.length, 1);
  assert.deepEqual(calls.autocomplete[0].body, { input: 'Las Angeles', sessionToken: 'tok-1', includedRegionCodes: ['us'] });
  assert.equal(calls.urls[0], AUTOCOMPLETE);
  assert.equal(list.length, 5, 'six places found, five shown');
  assert.deepEqual(list[0], { placeId: 'pid-la', main: 'Los Angeles', secondary: 'CA, USA' });

  const place = await pickPlace('pid-la', 'tok-1', on);
  assert.deepEqual(place, { lat: 34.05, lng: -118.24, address: 'Los Angeles, CA, USA', placeId: 'pid-la' });
  assert.deepEqual(calls.details, [{ placeId: 'pid-la', sessionToken: 'tok-1', fields: 'location,formattedAddress', fieldMask: undefined }], 'Essentials fields only, same session');
  assert.equal(DETAILS_FIELDS, 'location,formattedAddress');
  await assert.rejects(pickPlace('pid-nowhere', 'tok-2', { ...on, sleep: async () => {} }), /Google map service error/);
  const noPlace = async () => jsonResponse(200, { formattedAddress: 'Somewhere' });
  await assert.rejects(pickPlace('pid-x', 'tok-3', { apiKey: 'k', fetchImpl: noPlace, features: { placePicker: true } }), /Pick it again or type the address/);
  await assert.rejects(suggestPlaces('Provo', '', on), /session token/);
  await assert.rejects(pickPlace('', 'tok-4', on), /place ID/);

  const off = fakeGoogle(), offOpts = { apiKey: 'k', fetchImpl: off.fetchImpl, features: { placePicker: false } };
  assert.deepEqual(await suggestPlaces('Las Angeles', 'tok-5', offOpts), []);
  assert.equal(await pickPlace('pid-la', 'tok-5', offOpts), null);
  assert.equal(off.calls.urls.length, 0, 'switch off: no request');

  assert.equal(pickedPlace(null, 'destination'), null);
  assert.deepEqual(pickedPlace({ lat: 1, lng: 2, address: 'A St' }, 'destination'), { name: 'A St', address: 'A St', lat: 1, lng: 2, placeId: null });
  assert.throws(() => pickedPlace({ name: 'X', lat: 'n', lng: 2 }, 'destination'), /picked destination must have a latitude/);
});
