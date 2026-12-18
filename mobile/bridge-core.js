'use strict';
// The phone app's window.fuelway, as a factory so it can be tested without a phone.
// Everything platform-specific (storage, GPS, Google calls) is passed in.
const FEATURES = require('../src/core/features');
const { createCarsApi } = require('../src/core/cars');

function createBridge({ storage, geolocation, planFullTrip, testKey, createTileSession, weatherFor, findStops, suggestPlaces, pickPlace, bundledKey = '', now = () => Date.now(), features = FEATURES }) {
  const store = {
    get(k) { try { return storage.getItem(k); } catch { return null; } },
    set(k, v) { try { v == null ? storage.removeItem(k) : storage.setItem(k, v); } catch { /* storage unavailable */ } },
  };
  const savedKey = () => store.get('fuelway.key') || '';
  const getKey = () => savedKey() || bundledKey;
  const listeners = new Set();
  const progress = msg => listeners.forEach(fn => fn(msg));
  let tileSession = null;
  const json = k => { try { return JSON.parse(store.get(k) || 'null'); } catch { return null; } };
  // Saved cars (plan 9.4), kept beside lastInputs.
  const cars = createCarsApi({ read: () => json('fuelway.cars'), write: s => store.set('fuelway.cars', JSON.stringify(s)), lastInputs: () => json('fuelway.lastInputs') });

  return {
    platform: 'phone',
    async getFeatures() { return { ...features }; },
    async getSettings() {
      const own = savedKey(), k = getKey();
      const lastInputs = json('fuelway.lastInputs');
      return { hasKey: !!k, builtIn: !own && !!k, keyHint: own ? '••••' + own.slice(-4) : '', lastInputs };
    },
    async getCars() { return cars.getCars(); },
    async saveCar(draft, id) { return cars.saveCar(draft, id); },
    async deleteCar(id) { return cars.deleteCar(id); },
    async chooseCar(id) { return cars.chooseCar(id); },
    async setKey(key) {
      key = String(key || '').trim();
      if (!key) { store.set('fuelway.key', null); return { ok: true }; }
      try { await testKey(key); store.set('fuelway.key', key); return { ok: true }; }
      catch (err) { return { ok: false, error: err.message }; }
    },
    async planTrip(input) {
      store.set('fuelway.lastInputs', JSON.stringify(input));
      try { return { ok: true, result: await planFullTrip(input, { apiKey: getKey(), progress }) }; }
      catch (err) { return { ok: false, error: err.message || 'Something went wrong planning this trip.' }; }
    },
    // Weather for a planned trip; the key stays here.
    async weatherFor(trip) {
      try { return { ok: true, result: await weatherFor(trip, { apiKey: getKey(), features }) }; }
      catch (err) { return { ok: false, error: (err && err.message) || 'Something went wrong getting the weather.' }; }
    },
    // Places to stop at along the way (plan 5.4); the key stays here.
    async findStops(trip, request) {
      try { return { ok: true, result: await findStops(trip, request, { apiKey: getKey(), features }) }; }
      catch (err) { return { ok: false, error: (err && err.message) || 'Something went wrong finding places to stop.' }; }
    },
    // Place picker: suggestions as you type and the place picked; the key stays here.
    async autocomplete(text, sessionToken) {
      try { return { ok: true, result: await suggestPlaces(text, sessionToken, { apiKey: getKey(), features }) }; }
      catch (err) { return { ok: false, error: (err && err.message) || 'Could not get suggestions.' }; }
    },
    async placeDetails(placeId, sessionToken) {
      try { return { ok: true, result: await pickPlace(placeId, sessionToken, { apiKey: getKey(), features }) }; }
      catch (err) { return { ok: false, error: (err && err.message) || 'Could not look up that place.' }; }
    },
    async mapSession() {
      const key = getKey();
      if (!key) return { ok: false, error: 'No API key.' };
      if (!tileSession || tileSession.key !== key || tileSession.expiry - now() / 1000 < 3600) {
        try { tileSession = { key, ...(await createTileSession(key)) }; }
        catch (err) { tileSession = null; return { ok: false, error: err.message }; }
      }
      return { ok: true, session: tileSession.session, key };
    },
    async getLocation() {
      try {
        const perm = await geolocation.requestPermissions();
        if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
          return { ok: false, error: 'Location permission was not granted. Type your starting location instead.' };
        }
        const pos = await geolocation.getCurrentPosition({ enableHighAccuracy: false, timeout: 15000 });
        return { ok: true, lat: pos.coords.latitude, lng: pos.coords.longitude };
      } catch (err) {
        return { ok: false, error: 'Couldn\'t get your location (' + ((err && err.message) || err) + '). Check that Location is on, or type your start.' };
      }
    },
    onProgress(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

module.exports = { createBridge };
