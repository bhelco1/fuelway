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
