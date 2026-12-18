'use strict';
// Map tile sessions and the phone app's bridge (mobile/bridge-core.js), without a phone.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTileSession } = require('../src/core/google');
const { createBridge } = require('../mobile/bridge-core');
const { jsonResponse } = require('./helpers');

test('map tiles: session request is correct; a refusal says to enable Map Tiles API', async () => {
  let seen;
  const ok = async (url, opts) => { seen = { url, body: JSON.parse(opts.body) }; return jsonResponse(200, { session: 'SESSION', expiry: '1900000000' }); };
  assert.deepEqual(await createTileSession('K Y', ok), { session: 'SESSION', expiry: 1900000000 });
  assert.equal(seen.url, 'https://tile.googleapis.com/v1/createSession?key=K%20Y');
  assert.deepEqual(seen.body, { mapType: 'roadmap', language: 'en-US', region: 'US' });

  const denied = async () => jsonResponse(403, { error: { message: 'Permission denied on the service.' } });
  await assert.rejects(createTileSession('k', denied), e => /Map Tiles API/.test(e.message) && /Permission denied/.test(e.message));
});

function memoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}
const noGps = { requestPermissions: async () => ({ location: 'granted' }), getCurrentPosition: async () => ({ coords: { latitude: 1, longitude: 2 } }) };

test('phone bridge: built-in key vs saved key, bad keys rejected, inputs remembered', async () => {
  const keysUsed = [];
  const bridge = createBridge({
    storage: memoryStorage(), geolocation: noGps, bundledKey: 'BUILTIN',
    testKey: async k => { if (k === 'BAD') throw new Error('Your Google API key was not accepted.'); },
    planFullTrip: async (input, { apiKey }) => { keysUsed.push(apiKey); return { stops: [] }; },
    createTileSession: async () => ({ session: 's', expiry: 0 }),
    // Place picker: suggestions and details get the key like every other call; a failure is a message, not a crash.
    suggestPlaces: async (text, token, { apiKey, features }) => { keysUsed.push(apiKey); if (text === 'boom') throw new Error('Google map service error: boom'); return [{ placeId: 'p', main: text, secondary: token, on: features.placePicker }]; },
    pickPlace: async (placeId, token, { apiKey }) => { keysUsed.push(apiKey); return { lat: 1, lng: 2, address: placeId + token, placeId }; },
  });
  assert.deepEqual(await bridge.getSettings(), { hasKey: true, builtIn: true, keyHint: '', lastInputs: null });
  assert.deepEqual(await bridge.setKey('BAD'), { ok: false, error: 'Your Google API key was not accepted.' });
  assert.equal((await bridge.getSettings()).builtIn, true, 'bad key not saved');
  assert.deepEqual(await bridge.setKey('  MYKEY1234 '), { ok: true });
  const s = await bridge.getSettings();
  assert.equal(s.builtIn, false); assert.equal(s.keyHint, '••••1234');
  await bridge.planTrip({ origin: 'Provo' });
  assert.deepEqual(keysUsed, ['MYKEY1234'], 'saved key wins over built-in');
  assert.deepEqual((await bridge.getSettings()).lastInputs, { origin: 'Provo' });
  await bridge.setKey('');
  await bridge.planTrip({ origin: 'Provo' });
  assert.equal(keysUsed[1], 'BUILTIN', 'clearing the saved key falls back to built-in');
  assert.deepEqual(await bridge.autocomplete('Las', 'T1'), { ok: true, result: [{ placeId: 'p', main: 'Las', secondary: 'T1', on: true }] });
  assert.deepEqual(await bridge.placeDetails('p', 'T1'), { ok: true, result: { lat: 1, lng: 2, address: 'pT1', placeId: 'p' } });
  assert.deepEqual(await bridge.autocomplete('boom', 'T2'), { ok: false, error: 'Google map service error: boom' });
  assert.deepEqual(keysUsed.slice(2), ['BUILTIN', 'BUILTIN', 'BUILTIN']);
});

test('phone bridge: location permission denied, GPS errors, and success', async () => {
  const make = geolocation => createBridge({ storage: memoryStorage(), geolocation, testKey: async () => {}, planFullTrip: async () => ({}), createTileSession: async () => ({}) });
  const denied = await make({ requestPermissions: async () => ({ location: 'denied', coarseLocation: 'denied' }) }).getLocation();
  assert.equal(denied.ok, false); assert.match(denied.error, /permission/i);
  const off = await make({ requestPermissions: async () => { throw new Error('Location services are not enabled'); } }).getLocation();
  assert.equal(off.ok, false); assert.match(off.error, /Location services are not enabled/);
  const coarse = await make({ requestPermissions: async () => ({ location: 'denied', coarseLocation: 'granted' }), getCurrentPosition: async () => ({ coords: { latitude: 44.6, longitude: -123.1 } }) }).getLocation();
  assert.deepEqual(coarse, { ok: true, lat: 44.6, lng: -123.1 }, 'approximate location is enough');
  const noKey = await make(noGps).mapSession();
  assert.deepEqual(noKey, { ok: false, error: 'No API key.' });
});

// Saved cars (plan 9.4): remove this test with src/core/cars.js.
test('phone bridge: saved cars: "My car" from the last trip once, add, edit, choose, delete, and all kept for the next launch', async () => {
  const storage = memoryStorage();
  const make = () => createBridge({ storage, geolocation: noGps, testKey: async () => {}, planFullTrip: async () => ({}), createTileSession: async () => ({}) });
  storage.setItem('fuelway.lastInputs', JSON.stringify({ origin: 'Provo', tank: 18, mpg: 25, fuel: 'regular' }));
  let bridge = make();
  const mine = { id: 'c1', name: 'My car', tank: 18, mpg: 25, fuel: 'regular', summary: '18 gal · 25 MPG · Regular' };
  assert.deepEqual(await bridge.getCars(), { cars: [mine], chosen: 'c1', note: true });
  const bad = await bridge.saveCar({ name: 'my car', tank: '20', mpg: '0' });
  assert.deepEqual(bad, { ok: false, errors: { name: 'You already have a car called My car.', mpg: 'Enter the MPG.' } });
  const truck = await bridge.saveCar({ name: 'Truck', tank: '26', mpg: '17', fuel: 'diesel' });
  assert.deepEqual([truck.ok, truck.id, truck.chosen, truck.note, truck.cars.map(c => c.name)], [true, 'c2', 'c2', false, ['My car', 'Truck']], 'added, chosen, note gone');
  await bridge.saveCar({ name: 'Civic', tank: '12.4', mpg: '34', fuel: 'regular' }, 'c1');
  assert.equal((await bridge.chooseCar('c1')).chosen, 'c1');
  // The next launch: same list and choice, and "My car" is not made again although the last trip still has a tank.
  bridge = make();
  const later = await bridge.getCars();
  assert.deepEqual([later.chosen, later.note, later.cars.map(c => c.summary)], ['c1', false, ['12.4 gal · 34 MPG · Regular', '26 gal · 17 MPG · Diesel']]);
  assert.equal((await bridge.deleteCar('c1')).chosen, 'c2', 'deleting the chosen car chooses the first car left');
  assert.deepEqual(await bridge.deleteCar('c2'), { cars: [], chosen: null, note: false });
  assert.deepEqual(await make().getCars(), { cars: [], chosen: null, note: false }, 'an emptied list stays empty');
  assert.equal(JSON.parse(storage.getItem('fuelway.cars')).cars.length, 0, 'kept as JSON in the phone store');
});
