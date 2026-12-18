'use strict';
// Google Routes API + Places API (New) calls used by Fuelway.

const { encode } = require('./polyline');
const { ApiError } = require('./http');
const { HOURS_FIELDS, hoursOf } = require('./hours'); // Open when you get there (plan 9.2)

const PLACES_SEARCH = 'https://places.googleapis.com/v1/places:searchText';
const COMPUTE_ROUTES = 'https://routes.googleapis.com/directions/v2:computeRoutes';

const parseSeconds = d => (typeof d === 'string' ? parseFloat(d) : Number(d)) || 0;

async function geocode(client, text) {
  const q = String(text || '').trim();
  if (!q) throw new ApiError('Enter a starting location and a destination.');
  const data = await client.post(PLACES_SEARCH, { textQuery: q, pageSize: 1, regionCode: 'US' },
    'places.id,places.displayName,places.formattedAddress,places.location');
  const p = data.places && data.places[0];
  if (!p || !p.location) throw new ApiError(`Couldn't find "${q}". Try adding the city and state.`);
  return { name: (p.displayName && p.displayName.text) || q, address: p.formattedAddress || q, lat: p.location.latitude, lng: p.location.longitude, placeId: p.id || null };
}

async function computeRoute(client, from, to) {
  const ll = p => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
  const data = await client.post(COMPUTE_ROUTES, {
    origin: ll(from), destination: ll(to), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', units: 'IMPERIAL',
  }, 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline');
  const r = data.routes && data.routes[0];
  if (!r || !r.polyline || !r.polyline.encodedPolyline) throw new ApiError('Google found no driving route between those places.');
  return { meters: r.distanceMeters, seconds: parseSeconds(r.duration), encodedPolyline: r.polyline.encodedPolyline };
}

const STATION_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.location,places.fuelOptions,places.googleMapsUri,places.businessStatus,routingSummaries';

// Gas stations along a stretch of road. `points` is that stretch ([lat,lng]); `origin` is where the car is now.
// Each result includes driveMeters: Google's driving distance from origin to the station.
// `hours` (Open when you get there, plan 9.2) also asks for opening hours, at no extra cost (the search is already billed at
// Enterprise + Atmosphere); a station whose hours are listed then carries currentOpeningHours and utcOffsetMinutes.
async function searchStations(client, points, origin, { hours = false } = {}) {
  const data = await client.post(PLACES_SEARCH, {
    textQuery: 'gas station',
    includedType: 'gas_station',
    strictTypeFiltering: true,
    pageSize: 20,
    searchAlongRouteParameters: { polyline: { encodedPolyline: encode(points) } },
    routingParameters: { origin: { latitude: origin.lat, longitude: origin.lng }, travelMode: 'DRIVE' },
  }, hours ? `${STATION_FIELDS},${HOURS_FIELDS}` : STATION_FIELDS);
  const places = data.places || [], summaries = data.routingSummaries || [];
  return places.map((p, i) => {
    const legs = (summaries[i] && summaries[i].legs) || [];
    return {
      id: p.id,
      name: (p.displayName && p.displayName.text) || 'Gas station',
      address: p.formattedAddress || '',
      lat: p.location && p.location.latitude,
      lng: p.location && p.location.longitude,
      mapsUri: p.googleMapsUri || '',
      fuelPrices: (p.fuelOptions && p.fuelOptions.fuelPrices) || [],
      driveMeters: legs[0] && Number.isFinite(legs[0].distanceMeters) ? legs[0].distanceMeters : null,
      driveSeconds: legs[0] ? parseSeconds(legs[0].duration) : null,
      status: p.businessStatus || 'OPERATIONAL',
      ...(hours && hoursOf(p)),
    };
  }).filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lng) && s.status === 'OPERATIONAL');
}

// Map Tiles API: a session token is required for 2D roadmap tiles.
const TILE_SESSION = 'https://tile.googleapis.com/v1/createSession';
async function createTileSession(apiKey, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(TILE_SESSION + '?key=' + encodeURIComponent(apiKey), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mapType: 'roadmap', language: 'en-US', region: 'US' }),
  });
  let data = {}; try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok || !data.session) {
    const msg = (data.error && data.error.message) || `HTTP ${res.status}`;
    throw new ApiError('Map tiles unavailable. Enable "Map Tiles API" for your key in Google Cloud. (' + msg + ')', { status: res.status });
  }
  return { session: data.session, expiry: Number(data.expiry) || 0 };
}

module.exports = { PLACES_SEARCH, COMPUTE_ROUTES, geocode, computeRoute, searchStations, createTileSession };
