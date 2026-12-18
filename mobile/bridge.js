// Phone version of window.fuelway (the desktop app gets this from Electron's preload + main process).
// Bundled with esbuild into www/bridge.js. Network calls go through Capacitor's native HTTP (no CORS).
// The logic lives in bridge-core.js, which is unit-tested; this file only wires in the phone pieces.
import { Geolocation } from '@capacitor/geolocation';
import { planFullTrip, testKey } from '../src/core/trip';
import { createTileSession } from '../src/core/google';
import { weatherFor } from '../src/core/weather';
import { findStops } from '../src/core/stops';
import { suggestPlaces, pickPlace } from '../src/core/places';
import { createBridge } from './bridge-core';

window.fuelway = createBridge({
  storage: window.localStorage,
  geolocation: Geolocation,
  planFullTrip, testKey, createTileSession, weatherFor, findStops, suggestPlaces, pickPlace,
  bundledKey: typeof __FUELWAY_KEY__ === 'string' ? __FUELWAY_KEY__ : '',
});
