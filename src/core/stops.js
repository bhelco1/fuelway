'use strict';
// Stops along the way (plan 5.4): where the driver is at a time, one search along the road the driver covers from 30 minutes
// before then to 30 minutes after, only places reached in that hour, the drop rules, the open-at-arrival check and the
// ranking. Each result carries the extra-stop record planTrip takes (plan 5.3).
// Request, fields, legs and billing: docs/stops-api-notes.md. Network goes through http.js and an injected fetch.

const { createClient } = require('./http');
const { PLACES_SEARCH, computeRoute } = require('./google');
const { encode, decode } = require('./polyline');
const { buildRoute, sliceRoute, projectMile, pointAtMile, haversineMiles, METERS_PER_MILE } = require('./geo');
const { stationPrice } = require('./prices');
const { nearbyPrices } = require('./savings');
const { buildTimeline, anchorsOf, positionAt, stoppedAt, placeLabel, townOf } = require('./timeline');
const FEATURES = require('./features');

// Ranking and limits (D7: start with these, tune after use).
const WEIGHTS = Object.freeze({
  priorRating: 4.0,      // Bayesian rating: (rating × n + priorRating × priorCount) / (n + priorCount)
  priorCount: 50,
  perAddedMinute: 0.03,  // taken off the score for each minute of added driving
  maxAddedMinutes: 15,   // more than this is dropped
  earlierMinutes: 30,    // only places reached from this long before the asked time (Bobby, 2026-12-07)
  laterMinutes: 30,      // to this long after it, both ends included (Bobby, 2026-12-07, #44)
  // The search runs this far past where the timeline puts the driver at the window's end. The timeline moves the driver at
  // each leg's average speed, so on a faster stretch Google reaches a place sooner than that: an hour at 10 mph faster is
  // 10 miles. A place past the window is still dropped by its arrival; the room only costs a few of the 20 results.
  endMarginMiles: 10,
  nearFuelMiles: 1,      // this close to a planned fuel stop: "one stop instead of two"; also how near a food stop its fill-up must be (5.6)
  reserveGraceMiles: 15, // a food stop that fills up this many miles of fuel past the reserve point is the fuel stop (Bobby, #61)
  maxResults: 3,
});
const DEFAULT_MINUTES = 45; // the mockup's stop length
const PAGE_SIZE = 20;       // the API's most per request; one request, no paging (one search per press)
const MAX_QUERY = 100;
const STOP_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,'
  + 'places.currentOpeningHours,places.utcOffsetMinutes,places.businessStatus,'
  + 'places.priceRange,places.priceLevel,places.primaryTypeDisplayName,places.accessibilityOptions,routingSummaries';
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

// What a card shows above the trip facts, as a Google Maps listing does (canvas handoff v2, item 2): the rating to one
// decimal and in stars rounded to the nearest half, the review count, the price, the place type, a wheelchair-accessible
// entrance, the address. A price range wins over a price level; a range in any currency but US dollars shows no price.
// Accessibility false and not listed read the same: nothing is shown.
const PRICE_LEVELS = { PRICE_LEVEL_FREE: 'Free', PRICE_LEVEL_INEXPENSIVE: '$', PRICE_LEVEL_MODERATE: '$$', PRICE_LEVEL_EXPENSIVE: '$$$', PRICE_LEVEL_VERY_EXPENSIVE: '$$$$' };
// Google's Money: currencyCode, units (an int64 string, left out when 0) and nanos; dollars only.
function dollars(money) {
  if (!money || money.currencyCode !== 'USD') return null;
  const units = Number(money.units || 0), nanos = Number(money.nanos || 0);
  if (!Number.isFinite(units) || !Number.isFinite(nanos)) return null;
  const v = units + nanos / 1e9;
  return Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function priceOf(place) {
  const range = place.priceRange;
  if (range && range.startPrice) {
    const from = dollars(range.startPrice);
    if (from == null) return null;
    if (!range.endPrice) return `$${from}+`;
    const to = dollars(range.endPrice);
    return to == null ? null : `$${from}–${to}`;
  }
  return PRICE_LEVELS[place.priceLevel] || null;
}
function placeFacts(place) {
  const rated = Number.isFinite(place.rating), n = Number.isFinite(place.userRatingCount) ? place.userRatingCount : 0;
  const rating = rated ? place.rating.toFixed(1) : null, reviews = rated ? n.toLocaleString('en-US') : null;
  const half = rated ? Math.round(place.rating * 2) / 2 : 0;
  const type = place.primaryTypeDisplayName && typeof place.primaryTypeDisplayName.text === 'string' ? place.primaryTypeDisplayName.text.trim() : '';
  return {
    rating, reviews,
    stars: rated ? [1, 2, 3, 4, 5].map(i => (i <= half ? 'full' : i - 0.5 === half ? 'half' : 'empty')) : [],
    label: rated ? `Rated ${rating} out of 5, ${reviews} review${n === 1 ? '' : 's'}.` : null,
    price: priceOf(place),
    type: type || null,
    accessible: !!(place.accessibilityOptions && place.accessibilityOptions.wheelchairAccessibleEntrance === true),
    address: String(place.formattedAddress || '').replace(/, USA$/, ''),
  };
}

const score = (rating, n, addedMinutes) => {
  const r = Number.isFinite(rating) ? rating : 0, count = Number.isFinite(n) && n > 0 && Number.isFinite(rating) ? n : 0;
  return (r * count + WEIGHTS.priorRating * WEIGHTS.priorCount) / (count + WEIGHTS.priorCount) - WEIGHTS.perAddedMinute * addedMinutes;
};

// Where the search starts (or ends): where the driver is `seconds` after leaving, as { lat, lng, mile (route miles), secondsFromStart },
// where secondsFromStart is when the driver sets off from there. At or before departure that is the start, at departure;
// while stopped (fuel or extra) it is the stop, when the driver leaves it, since the drive to a place starts then.
function windowStartAt(trip, route, seconds) {
  if (!(seconds > 0)) {
    const [lat, lng] = route.points[0];
    return { lat, lng, mile: 0, secondsFromStart: 0 };
  }
  const moving = positionAt(trip, seconds);
  if (moving) return { ...moving, secondsFromStart: seconds };
  const { lat, lng, mile, leaves } = stoppedAt(trip, seconds);
  return { lat, lng, mile, secondsFromStart: leaves };
}

// The stops still ahead when the driver sets off from the window's start, as { mile, seconds }: the route mile the planner
// placed it at and the time it adds to a drive past it, which Google's drive time leaves out (#46): its minutes there, and for
// an added stop its detour. A place is past a stop when it projects further along, as the planner orders them.
function stopsAhead(trip, from) {
  const anchors = anchorsOf(trip);
  return (trip.stops || []).flatMap((s, i) => (s.arriveAfterSeconds > from.secondsFromStart
    ? [{ mile: s.routeMile, seconds: anchors[2 * i + 2].seconds - s.arriveAfterSeconds + (s.kind === 'stop' ? s.detourSeconds : 0) }]
    : []));
}

/**
 * Places to stop for `query` around the instant `at`, reached from 30 minutes before it to 30 minutes after: the search runs
 * on the road from where the driver is 30 minutes earlier (the window's start) to 10 miles past where the driver is 30
 * minutes later, or the destination.
 * @param {object} trip     planFullTrip's result
 * @param {object} request  { query, at, departure, minutes }: `at` and `departure` are instants (ISO string, ms or Date);
 *                          departure defaults to trip.departure; minutes is the stop's length (default 45)
 * A time while stopped at a stop (fuel or added) is searched from that stop, at its route mile (Bobby, 2026-12-08, #71).
 * @returns {Promise<object>} { status, message?, ... }. status 'off' (switch off: nothing asked), 'invalid', 'off-road'
 *   (with reason: before-departure or after-arrival), 'error', 'none' or 'ok'. 'none' and 'ok' carry position { lat, lng,
 *   mile, secondsFromStart, near } (where the driver is at `at`; while stopped, the stop and "at Maverik, Cedar City, UT"),
 *   windowStart (the same fields, plus `at`, the instant the driver sets off from there), window
 *   { from, to } (ms: the hour around `at`, from departure if that is later) and searchedMiles; 'none' also carries query;
 *   'ok' carries up to 3 results, best first, each with its arrival (ms) and its listing (placeFacts). Never throws for a Google failure.
 */
async function findStops(trip, request = {}, { apiKey, fetchImpl, sleep, features = FEATURES } = {}) {
  if (features.stops !== true) return { status: 'off' };
  const query = String((request && request.query) || '').trim().slice(0, MAX_QUERY);
  if (!query) return { status: 'invalid', message: "Type what you'd like to stop for." };
  const at = toMs(request.at), departure = toMs(request.departure ?? trip.departure);
  if (!Number.isFinite(at) || !Number.isFinite(departure)) return { status: 'invalid', message: 'Pick a departure time and a time for the stop.' };
  const minutes = Number.isFinite(request.minutes) && request.minutes >= 0 ? request.minutes : DEFAULT_MINUTES;

  const seconds = (at - departure) / 1000;
  const moving = positionAt(trip, seconds), stopped = !moving && stoppedAt(trip, seconds);
  if (!moving && !stopped) return { status: 'off-road', reason: seconds <= 0 ? 'before-departure' : 'after-arrival', message: OFF_ROAD };
  const route = buildRoute(trip.points, trip.routeMiles * METERS_PER_MILE);
  const from = windowStartAt(trip, route, seconds - WEIGHTS.earlierMinutes * 60);
  const endSeconds = seconds + WEIGHTS.laterMinutes * 60;
  const end = endSeconds >= trip.totalSeconds ? route.totalMiles : windowStartAt(trip, route, endSeconds).mile;
  const endMile = Math.min(route.totalMiles, end + WEIGHTS.endMarginMiles);
  // "Near Boise, ID" / "40 mi past Boise, ID": named timeline places behind a point, then the point.
  const timeline = buildTimeline(trip).filter(p => p.kind !== 'sample' && p.kind !== 'destination');
  const near = mile => { const behind = timeline.filter(p => p.mile <= mile); return placeLabel([...behind, { kind: 'sample', mile }], behind.length); };
  const here = moving || stopped, stop = stopped && trip.stops[stopped.stop], town = stop && townOf(stop.address);
  const position = { lat: here.lat, lng: here.lng, mile: here.mile, secondsFromStart: seconds,
    near: stop ? `at ${stop.name}${town ? `, ${town}` : ''}` : near(here.mile) };
  const windowStart = { ...from, at: departure + from.secondsFromStart * 1000, near: near(from.mile) };
  const hour = { from: Math.max(departure, at - WEIGHTS.earlierMinutes * 60000), to: at + WEIGHTS.laterMinutes * 60000 };
  const searchedMiles = { from: from.mile, to: endMile };

  // The search polyline runs from the window's start to endMile, and the routing origin is the window's start. Each place's
  // second leg ends at the polyline's end, and so does the route request below (from the same origin), so all three legs of
  // the added-drive sum share their ends. The end is sent as Google will read it back from the polyline (rounded to 5 decimals).
  const encodedPolyline = encode(sliceRoute(route, from.mile, endMile));
  const [endLat, endLng] = decode(encodedPolyline).at(-1);
  let client, data;
  try {
    client = createClient({ apiKey, fetchImpl, sleep });
    data = await client.post(PLACES_SEARCH, {
      textQuery: query, pageSize: PAGE_SIZE,
      searchAlongRouteParameters: { polyline: { encodedPolyline } },
      routingParameters: { origin: { latitude: from.lat, longitude: from.lng }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' },
    }, STOP_FIELDS);
  } catch (e) {
    return { status: 'error', message: `Couldn't search for places right now. ${e.message}` };
  }

  // Before the route request: drop what isn't operational, lies behind the window's start, or has no routing summary.
  const places = (data.places || []).slice(0, PAGE_SIZE), summaries = data.routingSummaries || [];
  const candidates = [];
  places.forEach((p, i) => {
    const lat = p.location && p.location.latitude, lng = p.location && p.location.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || p.businessStatus !== 'OPERATIONAL') return;
    const { mile } = projectMile(route, [lat, lng]);
    if (!(mile >= from.mile)) return;
    const legs = (summaries[i] && summaries[i].legs) || [], to = leg(legs[0]), back = leg(legs[1]);
    if (to && back) candidates.push({ p, lat, lng, mile, to, back });
  });
  const none = { status: 'none', query, position, windowStart, window: hour, searchedMiles, message: `Nothing for "${query}" within ${WEIGHTS.laterMinutes} minutes of that time. Try another time.` };
  if (!candidates.length) return none;

  let direct;
  try {
    direct = await computeRoute(client, from, { lat: endLat, lng: endLng });
  } catch (e) {
    return { status: 'error', message: `Couldn't work out the added drive time right now. ${e.message}` };
  }

  const fuelStops = (trip.stops || []).filter(s => s.kind !== 'stop'), ahead = stopsAhead(trip, from);
  const ranked = [];
  for (const { p, lat, lng, mile, to, back } of candidates) {
    const detourSeconds = Math.max(0, to.seconds + back.seconds - direct.seconds);
    const detourMeters = Math.max(0, to.meters + back.meters - direct.meters);
    const addedMinutes = detourSeconds / 60;
    if (addedMinutes > WEIGHTS.maxAddedMinutes) continue;
    const arrival = windowStart.at + ahead.reduce((a, s) => a + (s.mile < mile ? s.seconds : 0), to.seconds) * 1000;
    if (arrival > hour.to) continue; // never before hour.from: the drive sets off from the window's start, at or after it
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
      score: score(p.rating, p.userRatingCount, addedMinutes), best: false, listing: placeFacts(p),
    });
  }
  if (!ranked.length) return none;
  ranked.sort((a, b) => b.score - a.score);
  const results = ranked.slice(0, WEIGHTS.maxResults);
  results[0].best = true;
  return { status: 'ok', query, position, windowStart, window: hour, searchedMiles, results };
}

/**
 * Fill up at a food stop (plan 5.6): one gas-station search on the road beside the stop, then the station with a listed
 * price for `fuel` that is nearest the place in a straight line, within nearFuelMiles.
 * The stretch searched runs from 2 × nearFuelMiles plus the place's distance off the road before the stop's route mile to the
 * same after it, so every station within the radius of the place lies beside it; the origin is the stretch's start, on the
 * road, as in the planner's own searches.
 * @returns {Promise<object|null>} { station: { id, name, address, lat, lng }, distanceMiles, price, updateTime }, or null
 */
async function fillUpStation(stop, route, { findStations, fuel, now = Date.now() }) {
  const { mile, offMiles } = projectMile(route, [stop.lat, stop.lng]);
  const half = 2 * WEIGHTS.nearFuelMiles + offMiles;
  const from = Math.max(0, mile - half), to = Math.min(route.totalMiles, mile + half);
  const [lat, lng] = pointAtMile(route, from);
  const found = await findStations(sliceRoute(route, from, to), { lat, lng });
  let best = null;
  for (const s of found) {
    const listed = stationPrice(s.fuelPrices, fuel, now), distanceMiles = haversineMiles([stop.lat, stop.lng], [s.lat, s.lng]);
    if (!listed || !(distanceMiles <= WEIGHTS.nearFuelMiles) || (best && best.distanceMiles <= distanceMiles)) continue;
    best = { station: { id: s.id, name: s.name, address: s.address, lat: s.lat, lng: s.lng }, distanceMiles, price: listed.price, updateTime: listed.updateTime };
  }
  return best && { ...best, ...nearbyPrices(found, fuel, now) }; // What you saved (plan 9.3)
}

module.exports = { WEIGHTS, DEFAULT_MINUTES, STOP_FIELDS, findStops, openAt, score, placeFacts, fillUpStation };
