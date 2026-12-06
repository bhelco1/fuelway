'use strict';
// How Fuelway copes when Google misbehaves: rate limits, hangs, junk replies, missing fields.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, ApiError } = require('../src/core/http');
const { geocode, computeRoute, searchStations } = require('../src/core/google');
const { jsonResponse } = require('./helpers');

const noSleep = async () => {};

test('robustness: rate limiting (429) is retried, then explained in plain English', async () => {
  let calls = 0; const waits = [];
  const fetchImpl = async () => { calls++; return jsonResponse(429, { error: { message: 'Quota exceeded' } }); };
  const client = createClient({ apiKey: 'k', fetchImpl, sleep: async ms => { waits.push(ms); }, retries: 3 });
  await assert.rejects(client.post('u', {}, 'm'), e => e instanceof ApiError && /request limit/.test(e.message) && /Quota exceeded/.test(e.message));
  assert.equal(calls, 4, 'first try + 3 retries');
  assert.deepEqual(waits, [800, 2000, 4000], 'backs off between tries');
});

test('robustness: a request that hangs is cut off and retried, not waited on forever', async () => {
  let calls = 0;
  // Never answers, but honours the abort signal the way real fetch does.
  const hang = (_url, opts) => { calls++; return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))); };
  const client = createClient({ apiKey: 'k', fetchImpl: hang, sleep: noSleep, retries: 1, timeoutMs: 30 });
  const started = Date.now();
  await assert.rejects(client.post('u', {}, 'm'), /timed out/);
  assert.equal(calls, 2);
  assert.ok(Date.now() - started < 2000, 'gave up quickly');
});

test('robustness: junk or empty replies from Google give clear errors, not crashes', async () => {
  const junk = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } });
  const client = createClient({ apiKey: 'k', fetchImpl: junk, sleep: noSleep });
  assert.deepEqual(await client.post('u', {}, 'm'), {}, 'unreadable 200 reply becomes empty');
  await assert.rejects(computeRoute(client, { lat: 1, lng: 2 }, { lat: 3, lng: 4 }), /no driving route/);
  assert.deepEqual(await searchStations(client, [[40, -111], [40.1, -111.1]], { lat: 40, lng: -111 }), [], 'no stations, no crash');
  const html500 = async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('html'); } });
  await assert.rejects(createClient({ apiKey: 'k', fetchImpl: html500, sleep: noSleep, retries: 1 }).post('u', {}, 'm'), /HTTP 502/);
});

test('robustness: place lookup returns the place ID; empty or unknown places get friendly errors', async () => {
  let mask;
  const found = async (_u, o) => { mask = o.headers['X-Goog-FieldMask']; return jsonResponse(200, { places: [{ id: 'PID', displayName: { text: 'Provo' }, formattedAddress: 'Provo, UT, USA', location: { latitude: 40.2, longitude: -111.6 } }] }); };
  assert.deepEqual(await geocode(createClient({ apiKey: 'k', fetchImpl: found }), 'Provo'), { name: 'Provo', address: 'Provo, UT, USA', lat: 40.2, lng: -111.6, placeId: 'PID' });
  assert.match(mask, /places\.id/);
  const none = createClient({ apiKey: 'k', fetchImpl: async () => jsonResponse(200, {}) });
  await assert.rejects(geocode(none, 'Zzyzxville'), /Couldn't find "Zzyzxville". Try adding the city and state/);
  await assert.rejects(geocode(none, '   '), /Enter a starting location and a destination/);
});

test('robustness: stations without Google routing data still work (distance left to the planner)', async () => {
  const fetchImpl = async () => jsonResponse(200, { places: [
    { id: 'a', displayName: { text: 'A' }, location: { latitude: 40, longitude: -111 } },
    { id: 'b', location: { latitude: 40.1, longitude: -111.1 }, fuelOptions: {} },
    { id: 'c', displayName: { text: 'No location' } },
  ] });
  const out = await searchStations(createClient({ apiKey: 'k', fetchImpl }), [[40, -111], [40.1, -111.1]], { lat: 40, lng: -111 });
  assert.equal(out.length, 2, 'station without a location is dropped');
  assert.equal(out[0].driveMeters, null); assert.equal(out[0].driveSeconds, null);
  assert.equal(out[1].name, 'Gas station', 'unnamed station gets a fallback name');
  assert.deepEqual(out[1].fuelPrices, []);
});
