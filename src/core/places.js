'use strict';
// Place picker (bug #100): suggestions as you type for the start and destination, and the place picked from them.
// Billing (Places API (New), README "Place picker"): Autocomplete requests carry a session token; the session ends with one
// Place Details call with the same token, which asks only location and formattedAddress ("Place Details Essentials"). Asking
// any other field (displayName too) would bill the details call, and so the session, at a higher tier: the name comes
// from the suggestion instead.

const { createClient, ApiError } = require('./http');
const FEATURES = require('./features');

const AUTOCOMPLETE = 'https://places.googleapis.com/v1/places:autocomplete';
const DETAILS = 'https://places.googleapis.com/v1/places/';
const AUTOCOMPLETE_FIELDS = 'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat';
const DETAILS_FIELDS = 'location,formattedAddress';
const MIN_CHARS = 3, MAX_SUGGESTIONS = 5, MAX_INPUT = 200;

function checkToken(sessionToken) {
  if (typeof sessionToken !== 'string' || !sessionToken) throw new TypeError('A place search needs a session token.');
  return sessionToken;
}

// Up to 5 suggestions for what has been typed, each { placeId, main, secondary }; none under 3 characters.
async function autocomplete(client, text, sessionToken) {
  const input = String(text || '').trim().slice(0, MAX_INPUT);
  if (input.length < MIN_CHARS) return [];
  const data = await client.post(AUTOCOMPLETE, { input, sessionToken: checkToken(sessionToken), includedRegionCodes: ['us'] }, AUTOCOMPLETE_FIELDS);
  return (data.suggestions || []).map(s => s && s.placePrediction).filter(p => p && p.placeId).slice(0, MAX_SUGGESTIONS).map(p => {
    const f = p.structuredFormat || {};
    return { placeId: p.placeId, main: (f.mainText && f.mainText.text) || (p.text && p.text.text) || '', secondary: (f.secondaryText && f.secondaryText.text) || '' };
  });
}

// Where a picked suggestion is: { lat, lng, address, placeId }. Ends the session started by its autocomplete requests.
async function placeDetails(client, placeId, sessionToken) {
  if (typeof placeId !== 'string' || !placeId) throw new TypeError('A place needs its place ID.');
  const data = await client.get(DETAILS + encodeURIComponent(placeId), { sessionToken: checkToken(sessionToken), fields: DETAILS_FIELDS });
  const loc = data.location;
  if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) throw new ApiError("Google didn't say where that place is. Pick it again or type the address.");
  return { lat: loc.latitude, lng: loc.longitude, address: data.formattedAddress || '', placeId };
}

// For the bridges: the key stays with them. With the switch off nothing is asked.
async function suggestPlaces(text, sessionToken, { apiKey, fetchImpl, sleep, features = FEATURES } = {}) {
  if (features.placePicker !== true) return [];
  return autocomplete(createClient({ apiKey, fetchImpl, sleep, retries: 1 }), text, sessionToken);
}
async function pickPlace(placeId, sessionToken, { apiKey, fetchImpl, sleep, features = FEATURES } = {}) {
  if (features.placePicker !== true) return null;
  return placeDetails(createClient({ apiKey, fetchImpl, sleep }), placeId, sessionToken);
}

// A picked place in a trip's input ({ name, address, lat, lng, placeId }), checked; null when there is none.
function pickedPlace(p, which) {
  if (p == null) return null;
  const ok = typeof p === 'object' && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;
  if (!ok) throw new TypeError(`The picked ${which} must have a latitude and longitude.`);
  const name = typeof p.name === 'string' && p.name ? p.name : null, address = typeof p.address === 'string' && p.address ? p.address : null;
  return { name: name || address || which, address: address || name || '', lat: p.lat, lng: p.lng, placeId: typeof p.placeId === 'string' && p.placeId ? p.placeId : null };
}

module.exports = { AUTOCOMPLETE, DETAILS, DETAILS_FIELDS, autocomplete, placeDetails, suggestPlaces, pickPlace, pickedPlace };
