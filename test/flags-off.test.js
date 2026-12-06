'use strict';
// Gate 8 of the weather and stops plan: with both feature switches off, Fuelway is the fuel planner it was
// before those features, and asks nothing of any service but the Google hosts it already used.
// weatherDrive (Play the drive) rides on weather and is switched off with it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planFullTrip } = require('../src/core/trip');
const { weatherFor } = require('../src/core/weather');
const { findStops } = require('../src/core/stops');
const { createBridge } = require('../mobile/bridge-core');
const { INPUT, fakeGoogle } = require('./fake-google');

const OFF = { weather: false, weatherDrive: false, stops: false };
const SHIPPED = require('../src/core/features');
const FUEL_PLANNER_HOSTS = ['places.googleapis.com', 'routes.googleapis.com'];

test('flags-off: with both switches off a trip plans exactly as with the switches as shipped; a switch not true or false is refused', async () => {
  const updateTime = new Date().toISOString();
  const shipped = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl });
  const off = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle({ updateTime }).fetchImpl, features: OFF });
  assert.deepEqual(off, shipped);
  await assert.rejects(planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl, features: { ...OFF, weather: 'false' } }), /Feature switch "weather" must be true or false/);
  await assert.rejects(planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl, features: { ...OFF, weatherDrive: 0 } }), /Feature switch "weatherDrive" must be true or false/);
  assert.deepEqual(Object.keys(SHIPPED).sort(), Object.keys(OFF).sort(), 'every shipped switch is covered here, Play the drive included');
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
