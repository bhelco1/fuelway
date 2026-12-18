'use strict';
// Glue: geocode both ends, get the route, then plan fuel stops with live Google station data.

const { createClient } = require('./http');
const { geocode, computeRoute, searchStations } = require('./google');
const { decode } = require('./polyline');
const { buildRoute } = require('./geo');
const { planTrip, addTimes } = require('./planner');
const { buildRouteLinks } = require('./routelink'); // Send to phone
const { fillUpStation } = require('./stops'); // Fill up at a food stop (plan 5.6)
const { savings } = require('./savings'); // What you saved (plan 9.3)
const { pickedPlace } = require('./places'); // Place picker (bug #100)
const FEATURES = require('./features');

// An ISO 8601 date-time such as 2026-12-06T09:00 or 2026-12-06T09:00:00-07:00; anything else is dropped.
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;
const validDeparture = d => typeof d === 'string' && ISO_DATE_TIME.test(d) && Number.isFinite(Date.parse(d));

// Extra stops (plan 5.3), each checked before any request. A bad one is a program error, not something the driver typed.
const MAX_EXTRA_STOPS = 20;
const EXTRA_NUMBERS = ['lat', 'lng', 'minutes', 'driveMeters', 'driveSeconds', 'backMeters', 'backSeconds', 'detourMeters', 'detourSeconds'];
const NOT_NEGATIVE = ['minutes', 'detourMeters', 'detourSeconds'];
// fillUp (plan 5.6): true (the default) fills at half a tank or less (#77), false skips it, 'always' is "Fill up anyway".
const FILL_UP = [true, false, 'always'];
function checkExtraStops(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_EXTRA_STOPS) throw new TypeError(`Extra stops must be a list of at most ${MAX_EXTRA_STOPS}.`);
  list.forEach((e, i) => {
    for (const k of EXTRA_NUMBERS) if (!Number.isFinite(e && e[k])) throw new TypeError(`Extra stop ${i + 1}: "${k}" must be a finite number.`);
    for (const k of NOT_NEGATIVE) if (e[k] < 0) throw new TypeError(`Extra stop ${i + 1}: "${k}" must not be negative.`);
    if (e.fillUp !== undefined && !FILL_UP.includes(e.fillUp)) throw new TypeError(`Extra stop ${i + 1}: "fillUp" must be true, false or 'always'.`);
  });
  return list;
}

// `features` (the switches in features.js) decides which optional features may run; with one off, its code is never called.
// `now` is the planning moment (ms): prices' age and, with no departure asked for, when the trip leaves.
async function planFullTrip(input, { apiKey, fetchImpl, progress = () => {}, sleep, features = FEATURES, now = Date.now() } = {}) {
  // A hand-edited switch like 'false' or 0 must not quietly count as on (or off).
  for (const [name, on] of Object.entries(features)) if (typeof on !== 'boolean') throw new TypeError(`Feature switch "${name}" must be true or false.`);
  const extraStops = features.stops ? checkExtraStops(input.extraStops) : [];
  const client = createClient({ apiKey, fetchImpl, sleep });
  progress('Finding your starting point and destination…');
  // On phones the start can be the device's GPS position instead of typed text. With the place picker, either end can be a
  // place picked from the suggestions (no lookup), and the destination the GPS position after a swap.
  const gps = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && { name: 'your location', address: 'Current location', lat: p.lat, lng: p.lng };
  const picker = features.placePicker === true;
  const end = (text, at, picked) => at || picked || geocode(client, text);
  const [from, to] = await Promise.all([
    end(input.origin, gps(input.originLatLng), picker && pickedPlace(input.originPlace, 'starting location')),
    end(input.destination, picker && gps(input.destinationLatLng), picker && pickedPlace(input.destinationPlace, 'destination')),
  ]);
  progress('Getting the driving route…');
  const r = await computeRoute(client, from, to);
  const points = decode(r.encodedPolyline);
  const route = buildRoute(points, r.meters);
  const findStations = (pts, origin) => searchStations(client, pts, origin, { hours: features.openHours });
  // Fill up at a food stop (plan 5.6): `fillUp` is on unless set to false; one station search per stop that may fill up (the
  // planner then decides whether the tank is low enough, #77).
  // fillUpAt is the station picked, or null when none with a price lies near enough (the plan then fuels as if it were off).
  const planned = await Promise.all(extraStops.map(async e => {
    if (e.fillUp === false) return e;
    return { ...e, fillUpAt: await fillUpStation(e, route, { findStations, fuel: input.fuel, now }) };
  }));
  const stopMinutes = Number.isFinite(Number(input.stopMinutes)) && input.stopMinutes !== '' ? Number(input.stopMinutes) : 15;
  // Open when you get there (plan 9.2): leaving at the departure asked for, else now, at the route's average speed.
  const openHours = features.openHours && {
    departure: validDeparture(input.departure) ? Date.parse(input.departure) : now,
    secPerMile: route.totalMiles > 0 && r.seconds > 0 ? r.seconds / route.totalMiles : 60, stopMinutes,
  };
  const plan = await planTrip({
    route, start: from,
    tankGal: Number(input.tank), mpg: Number(input.mpg), reserve: Number(input.reserve),
    startFraction: Number(input.startFraction ?? 1), fuel: input.fuel, backupPrice: Number(input.backupPrice) || 0,
    findStations, progress, extraStops: planned, now, ...(openHours && { openHours }),
  });
  // Real drive time for the last leg (last fuel stop or fill-up at a stop -> destination); estimated if this call fails.
  let finalSeconds = null;
  const last = plan.stops.filter(s => s.kind !== 'stop' || (s.fillUp && s.fillUp.status === 'filled')).at(-1);
  if (last) {
    const at = last.kind === 'stop' ? last.fillUp.station : last;
    progress('Timing the last leg…');
    try { finalSeconds = (await computeRoute(client, { lat: at.lat, lng: at.lng }, to)).seconds; } catch { finalSeconds = null; }
  }
  const timed = addTimes(plan, { routeSeconds: r.seconds, routeMiles: route.totalMiles, finalSeconds, stopMinutes });
  return {
    from, to, seconds: r.seconds, routeMiles: route.totalMiles, points, ...timed, routeLinks: buildRouteLinks({ from, to, stops: timed.stops }),
    ...(features.savings && { savings: savings(timed) }),
    ...(validDeparture(input.departure) && { departure: input.departure }),
  };
}

// Cheap check that a key works: one place lookup.
async function testKey(apiKey, { fetchImpl } = {}) {
  const client = createClient({ apiKey, fetchImpl, retries: 1 });
  await geocode(client, 'Provo, UT');
  return true;
}

module.exports = { planFullTrip, testKey };
