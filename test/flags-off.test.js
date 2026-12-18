'use strict';
// Gate 8 of the weather and stops plan: with both feature switches off, Fuelway is the fuel planner it was
// before those features, and asks nothing of any service but the Google hosts it already used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planFullTrip } = require('../src/core/trip');
const { weatherFor } = require('../src/core/weather');
const { findStops } = require('../src/core/stops');
const { createBridge } = require('../mobile/bridge-core');
const { INPUT, MIXED_HOURS, fakeGoogle } = require('./fake-google');

const OFF = { weather: false, stops: false, savings: false, openHours: false, placePicker: false };
// The gas-station search's fields before Open when you get there (plan 9.2).
const STATION_MASK = 'places.id,places.displayName,places.formattedAddress,places.location,places.fuelOptions,places.googleMapsUri,places.businessStatus,routingSummaries';
const SHIPPED = require('../src/core/features');
const FUEL_PLANNER_HOSTS = ['places.googleapis.com', 'routes.googleapis.com'];

test('flags-off: with the switches off a trip plans exactly as with the switches as shipped, less What you saved; a switch not true or false is refused', async () => {
  const updateTime = new Date().toISOString();
  const { savings, ...shipped } = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  const off = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl, features: OFF });
  assert.ok(savings.saved >= 1, 'on, this trip has a saving to show');
  assert.equal('savings' in off, false, 'off: no saving, so no sentence');
  assert.deepEqual(off, shipped);
  // Open when you get there off: the station search asks only today's fields, so no hours come back, at night nothing is
  // avoided, and no stop carries hours for its row.
  const NIGHT = '2026-12-07T18:00:00-07:00', hours = fakeGoogle({ updateTime, stationHours: MIXED_HOURS });
  const offAtNight = await planFullTrip({ ...INPUT, departure: NIGHT }, { apiKey: 'k', fetchImpl: hours.fetchImpl, features: OFF });
  assert.deepEqual(offAtNight, { ...off, departure: NIGHT });
  assert.ok(hours.calls.stationMasks.length > 0 && hours.calls.stationMasks.every(m => m === STATION_MASK), 'off: the station field mask is unchanged');
  await assert.rejects(planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl, features: { ...OFF, weather: 'false' } }), /Feature switch "weather" must be true or false/);
  assert.deepEqual(Object.keys(SHIPPED).sort(), Object.keys(OFF).sort(), 'every shipped switch is covered here');
  const phone = createBridge({ storage: null, features: OFF, planFullTrip: async () => ({}), testKey: async () => {}, createTileSession: async () => ({}) });
  assert.deepEqual(await phone.getFeatures(), OFF, 'the phone bridge hands the renderer the switches it was given');
});

test('flags-off: with both switches off only the fuel planner\'s Google hosts are asked anything', async () => {
  const { calls, fetchImpl } = fakeGoogle();
  const trip = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl, features: OFF });
  const weather = await weatherFor(trip, { apiKey: 'k', fetchImpl: async url => { calls.urls.push(String(url)); throw new Error('no network in tests'); }, sleep: async () => {}, features: OFF });
  assert.equal(weather.status, 'off');
  assert.deepEqual(weather, { status: 'off' });
  const stops = await findStops(trip, { query: 'tacos', at: Date.now() + 3600000, departure: Date.now() }, { apiKey: 'k', fetchImpl, features: OFF });
  assert.deepEqual(stops, { status: 'off' }, 'no stop search with stops off');
  assert.ok(calls.urls.length > 0);
  assert.ok(!calls.urls.some(url => new URL(url).hostname === 'api.weather.gov'), 'the Weather Service is never asked with weather off');
  for (const url of calls.urls) assert.ok(FUEL_PLANNER_HOSTS.includes(new URL(url).hostname), `unexpected request with the switches off: ${url}`);
});
