'use strict';
// Stops along the way (plan 5.4): where the driver is at a time, one search along the road ahead of there, the drop rules,
// the open-at-arrival check and the ranking. Each result carries the extra-stop record planTrip takes (plan 5.3).
// Request, fields, legs and billing: docs/stops-api-notes.md. Network goes through http.js and an injected fetch.

const { createClient } = require('./http');
const { PLACES_SEARCH, computeRoute } = require('./google');
const { encode, decode } = require('./polyline');
const { buildRoute, sliceRoute, projectMile, haversineMiles, METERS_PER_MILE } = require('./geo');
const { buildTimeline, positionAt, placeLabel } = require('./timeline');
const FEATURES = require('./features');

// Ranking and limits (D7: start with these, tune after use).
const WEIGHTS = Object.freeze({
  priorRating: 4.0,      // Bayesian rating: (rating × n + priorRating × priorCount) / (n + priorCount)
  priorCount: 50,
  perAddedMinute: 0.03,  // taken off the score for each minute of added driving
  maxAddedMinutes: 15,   // more than this is dropped
  aheadMiles: 60,        // how much road ahead of the driver is searched
  nearFuelMiles: 1,      // this close to a planned fuel stop: "one stop instead of two"
  maxResults: 3,
});
const DEFAULT_MINUTES = 45; // the mockup's stop length
const PAGE_SIZE = 20;       // the API's most per request; one request, no paging (one search per press)
const MAX_QUERY = 100;
const STOP_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,'
  + 'places.currentOpeningHours,places.utcOffsetMinutes,places.businessStatus,routingSummaries';
const OFF_ROAD = "You're not on the road at that time with this departure. Pick another time.";
const WEEK = 7 * 1440;

const parseSeconds = d => (typeof d === 'string' ? parseFloat(d) : Number(d));
const toMs = t => (t instanceof Date ? t.getTime() : typeof t === 'string' ? Date.parse(t) : Number(t));
const leg = l => {
  const meters = l && Number(l.distanceMeters), seconds = l && parseSeconds(l.duration);
  return Number.isFinite(meters) && Number.isFinite(seconds) ? { meters, seconds } : null;
};

// Open at `arrival` (ms) by the place's listed hours: true, false, or null when hours or its UTC offset aren't listed.
// currentOpeningHours holds the next seven days in the place's local time, special hours included; an empty list means
// never open; an open with no close is always open.
function openAt(place, arrival) {
  const hours = place.currentOpeningHours, offset = place.utcOffsetMinutes;
  if (!hours || !Array.isArray(hours.periods) || !Number.isFinite(offset)) return null;
  const local = new Date(arrival + offset * 60000);
  const m = local.getUTCDay() * 1440 + local.getUTCHours() * 60 + local.getUTCMinutes();
  const at = p => p.day * 1440 + (p.hour || 0) * 60 + (p.minute || 0);
  for (const p of hours.periods.slice(0, 50)) {
    if (!p || !p.open) continue;
    if (!p.close) return true;
    const o = at(p.open);
    let c = at(p.close);
    if (c <= o) c += WEEK;
    if ((m >= o && m < c) || (m + WEEK >= o && m + WEEK < c)) return true;
  }
  return false;
}

const score = (rating, n, addedMinutes) => {
  const r = Number.isFinite(rating) ? rating : 0, count = Number.isFinite(n) && n > 0 && Number.isFinite(rating) ? n : 0;
  return (r * count + WEIGHTS.priorRating * WEIGHTS.priorCount) / (count + WEIGHTS.priorCount) - WEIGHTS.perAddedMinute * addedMinutes;
};

/**
 * Places to stop for `query` around the instant `at`, on the road ahead of where the driver is then.
 * @param {object} trip     planFullTrip's result
 * @param {object} request  { query, at, departure, minutes }: `at` and `departure` are instants (ISO string, ms or Date);
 *                          departure defaults to trip.departure; minutes is the stop's length (default 45)
 * @returns {Promise<object>} { status, message?, ... }. status 'off' (switch off: nothing asked), 'invalid', 'off-road'
 *   (with reason), 'error', 'none' or 'ok'. 'none' and 'ok' carry position { lat, lng, mile, secondsFromStart, near } and
 *   searchedMiles; 'ok' carries up to 3 results, best first. Never throws for a Google failure.
 */
async function findStops(trip, request = {}, { apiKey, fetchImpl, sleep, features = FEATURES } = {}) {
  if (features.stops !== true) return { status: 'off' };
  const query = String((request && request.query) || '').trim().slice(0, MAX_QUERY);
  if (!query) return { status: 'invalid', message: "Type what you'd like to stop for." };
  const at = toMs(request.at), departure = toMs(request.departure ?? trip.departure);
  if (!Number.isFinite(at) || !Number.isFinite(departure)) return { status: 'invalid', message: 'Pick a departure time and a time for the stop.' };
  const minutes = Number.isFinite(request.minutes) && request.minutes >= 0 ? request.minutes : DEFAULT_MINUTES;

  const seconds = (at - departure) / 1000;
  const here = positionAt(trip, seconds);
  if (!here) {
    const reason = seconds <= 0 ? 'before-departure' : seconds > trip.totalSeconds ? 'after-arrival' : 'at-stop';
    return { status: 'off-road', reason, message: OFF_ROAD };
  }
  const route = buildRoute(trip.points, trip.routeMiles * METERS_PER_MILE);
  const endMile = Math.min(route.totalMiles, here.mile + WEIGHTS.aheadMiles);
  // "Near Boise, ID" / "40 mi past Boise, ID": named timeline places behind the driver, then the driver.
  const behind = buildTimeline(trip).filter(p => p.kind !== 'sample' && p.kind !== 'destination' && p.mile <= here.mile);
  const position = { ...here, secondsFromStart: seconds, near: placeLabel([...behind, { kind: 'sample', mile: here.mile }], behind.length) };
  const searchedMiles = { from: here.mile, to: endMile };

  // The search polyline runs from the driver to endMile. Each place's second leg ends at the polyline's end, and so does the
  // route request below, so all three legs of the added-drive sum share their ends.
  // The end is sent as Google will read it back from the polyline (rounded to 5 decimals).
  const encodedPolyline = encode(sliceRoute(route, here.mile, endMile));
  const [endLat, endLng] = decode(encodedPolyline).at(-1);
  let client, data;
  try {
    client = createClient({ apiKey, fetchImpl, sleep });
    data = await client.post(PLACES_SEARCH, {
      textQuery: query, pageSize: PAGE_SIZE,
      searchAlongRouteParameters: { polyline: { encodedPolyline } },
      routingParameters: { origin: { latitude: here.lat, longitude: here.lng }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' },
    }, STOP_FIELDS);
  } catch (e) {
    return { status: 'error', message: `Couldn't search for places right now. ${e.message}` };
  }

  // Before the route request: drop what isn't operational, lies behind the driver, or has no routing summary.
  const places = (data.places || []).slice(0, PAGE_SIZE), summaries = data.routingSummaries || [];
  const candidates = [];
  places.forEach((p, i) => {
    const lat = p.location && p.location.latitude, lng = p.location && p.location.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || p.businessStatus !== 'OPERATIONAL') return;
    if (!(projectMile(route, [lat, lng]).mile >= here.mile)) return;
    const legs = (summaries[i] && summaries[i].legs) || [], to = leg(legs[0]), back = leg(legs[1]);
    if (to && back) candidates.push({ p, lat, lng, to, back });
  });
  const none = { status: 'none', position, searchedMiles, message: `Nothing for "${query}" on the next ${Math.round(endMile - here.mile)} miles of road. Try another word or time.` };
  if (!candidates.length) return none;

  let direct;
  try {
    direct = await computeRoute(client, here, { lat: endLat, lng: endLng });
  } catch (e) {
    return { status: 'error', message: `Couldn't work out the added drive time right now. ${e.message}` };
  }

  const fuelStops = (trip.stops || []).filter(s => s.kind !== 'stop');
  const ranked = [];
  for (const { p, lat, lng, to, back } of candidates) {
    const detourSeconds = Math.max(0, to.seconds + back.seconds - direct.seconds);
    const detourMeters = Math.max(0, to.meters + back.meters - direct.meters);
    const addedMinutes = detourSeconds / 60;
    if (addedMinutes > WEIGHTS.maxAddedMinutes) continue;
    const arrival = at + to.seconds * 1000;
    const open = openAt(p, arrival);
    if (open === false) continue;
    const fuel = fuelStops.find(s => haversineMiles([s.lat, s.lng], [lat, lng]) <= WEIGHTS.nearFuelMiles);
    ranked.push({
      id: p.id, name: (p.displayName && p.displayName.text) || query, address: p.formattedAddress || '', lat, lng, minutes,
      driveMeters: to.meters, driveSeconds: to.seconds, backMeters: back.meters, backSeconds: back.seconds, detourMeters, detourSeconds,
      rating: Number.isFinite(p.rating) ? p.rating : null, reviews: Number.isFinite(p.userRatingCount) ? p.userRatingCount : 0,
      addedMinutes: Math.round(addedMinutes), arrival, utcOffsetMinutes: Number.isFinite(p.utcOffsetMinutes) ? p.utcOffsetMinutes : null,
      openAtArrival: open, hoursNote: open === null ? 'hours not listed' : null,
      nearFuelStop: fuel ? { id: fuel.id, name: fuel.name } : null, note: fuel ? 'one stop instead of two' : null,
      score: score(p.rating, p.userRatingCount, addedMinutes), best: false,
    });
  }
  if (!ranked.length) return none;
  ranked.sort((a, b) => b.score - a.score);
  const results = ranked.slice(0, WEIGHTS.maxResults);
  results[0].best = true;
  return { status: 'ok', query, position, searchedMiles, results };
}

module.exports = { WEIGHTS, DEFAULT_MINUTES, STOP_FIELDS, findStops, openAt, score };
