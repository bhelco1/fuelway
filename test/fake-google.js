'use strict';
// A fake Google Maps Platform for tests: an ~880-mile route, priced gas stations along it,
// Google-style routing summaries, and a record of every call made.
const { encode, decode } = require('../src/core/polyline');
const { haversineMiles, METERS_PER_MILE } = require('../src/core/geo');
const { jsonResponse } = require('./helpers');

const START = { latitude: 40.23, longitude: -111.66 };
// ~880-mile route heading north-west, one point every ~0.55 mi.
const PTS = Array.from({ length: 1601 }, (_, i) => [40.23 + i * 0.003, -111.66 - i * 0.008]);
const END = { latitude: PTS[1600][0], longitude: PTS[1600][1] };
const ROUTE_MILES = 880, MPH = 63;

// Fake Google. Stations every ~8 miles along whatever stretch is searched, priced, with Google-style
// routing summaries (drive distance/time from the search origin). Records every call.
// `updateTime` pins the price timestamps, so two plans can be compared exactly; `calls.urls` holds every request URL.
// `mph` sets the driving speed, so a slower one makes a trip that lasts more than a day.
// Any other search along a route is a stops search (plan 5.4), answered with STOP_PLACES; `nearFuel` ([lat, lng], a planned
// fuel stop) adds a place 0.3 mi from it; `earlier` adds one halfway along the part of the stretch before its last 60 miles,
// which is the 30 minutes before the asked time. `timed` replaces all of those with places given by when they are reached: each
// has `after`, its first leg's seconds from the search's origin, and sits that far along the searched road; one past the
// road's end is not returned. calls.stops records each stops search's body, field mask and reply.
function fakeGoogle({ failLastLeg = false, updateTime, mph = MPH, nearFuel = null, earlier = false, failStops = null, timed = null } = {}) {
  const calls = { geocode: [], route: [], routeTo: [], stations: 0, urls: [], stops: [] };
  const fetchImpl = async (url, opts) => {
    calls.urls.push(String(url));
    const body = JSON.parse(opts.body);
    if (url.includes('computeRoutes')) {
      const o = body.origin.location.latLng;
      calls.route.push(o);
      const fromStart = o.latitude === START.latitude && o.longitude === START.longitude;
      if (!fromStart && failLastLeg) return jsonResponse(400, { error: { message: 'boom' } });
      const d = body.destination.location.latLng;
      calls.routeTo.push(d);
      // The whole trip is start to end; any other request (a stops search from the start, too) is a fake drive.
      const whole = fromStart && d.latitude === END.latitude && d.longitude === END.longitude;
      const { meters, seconds } = fakeDrive([o.latitude, o.longitude], [d.latitude, d.longitude], mph);
      return jsonResponse(200, { routes: [{ distanceMeters: whole ? ROUTE_MILES * METERS_PER_MILE : meters, duration: (whole ? Math.round(ROUTE_MILES / mph * 3600) : seconds) + 's', polyline: { encodedPolyline: encode(PTS) } }] });
    }
    if (body.searchAlongRouteParameters && !body.includedType) {
      if (failStops) return jsonResponse(failStops, { error: { message: 'Fake stops failure ' + failStops } });
      const reply = stopsReply(body, { mph, nearFuel, earlier, timed });
      calls.stops.push({ body, fieldMask: opts.headers['X-Goog-FieldMask'], reply });
      return jsonResponse(200, reply);
    }
    if (body.includedType === 'gas_station') {
      calls.stations++;
      const seg = decode(body.searchAlongRouteParameters.polyline.encodedPolyline).filter((_, i) => i % 15 === 0);
      const o = body.routingParameters.origin;
      return jsonResponse(200, {
        places: seg.map((p, i) => ({ id: 'st' + p.join(), displayName: { text: 'Gas ' + i }, location: { latitude: p[0], longitude: p[1] },
          fuelOptions: { fuelPrices: [{ type: 'REGULAR_UNLEADED', price: { units: '3', nanos: (i * 37 % 90) * 1e7 }, updateTime: updateTime || new Date().toISOString() }] } })),
        routingSummaries: seg.map(p => { const mi = haversineMiles([o.latitude, o.longitude], p) * 1.05; return { legs: [{ distanceMeters: mi * METERS_PER_MILE, duration: Math.round(mi / mph * 3600) + 's' }, { distanceMeters: 1000, duration: '60s' }] }; }),
      });
    }
    calls.geocode.push(body.textQuery);
    return jsonResponse(200, { places: [{ displayName: { text: body.textQuery }, formattedAddress: body.textQuery, location: body.textQuery.startsWith('Provo') ? START : END }] });
  };
  return { calls, fetchImpl };
}
// Google-style drive between two points: 1.05 × straight line, whole seconds.
function fakeDrive(a, b, mph = MPH) {
  const miles = haversineMiles(a, b) * 1.05;
  return { meters: miles * METERS_PER_MILE, seconds: Math.round(miles / mph * 3600) };
}

// Opening hours: every day from `open` to `close` (24-hour clock), in the place's local time.
const daily = (open, close) => ({ periods: Array.from({ length: 7 }, (_, day) => ({ open: { day, hour: open, minute: 0 }, close: { day, hour: close, minute: 0 } })) });
const MOUNTAIN = -420; // utcOffsetMinutes in winter
// One fixture for each rule in plan 5.4. `at`: where along the last 60 route miles of the searched stretch (0 start, 1 end):
// the 60 miles past where the driver is at the asked time, unless the route ends sooner; or 'behind' (16 mi behind the
// search's origin, the window's start). `extra`: seconds the visit adds to the drive. Each dropped place would rank in the top 3 if it were kept; Edge BBQ
// adds exactly 15 minutes, which is not over the limit, so it is kept.
const STOP_PLACES = [
  { id: 'popular', name: 'Popular Tacos', at: 0.3, rating: 4.6, n: 1840, extra: 240, hours: daily(6, 23) },
  { id: 'tiny', name: 'Tiny Tacos', at: 0.4, rating: 4.9, n: 12, extra: 120, hours: daily(6, 23) },
  { id: 'mystery', name: 'Mystery Tacos', at: 0.5, rating: 4.4, n: 600, extra: 60, hours: null },
  { id: 'behind', name: 'Behind Diner', at: 'behind', rating: 4.9, n: 2000, extra: 60, hours: daily(0, 23) },
  { id: 'edge', name: 'Edge BBQ', at: 0.65, rating: 4.7, n: 500, extra: 15 * 60, hours: daily(6, 23) },
  { id: 'far', name: 'Far Grill', at: 0.6, rating: 4.9, n: 5000, extra: 15 * 60 + 1, hours: daily(6, 23) },
  { id: 'closed', name: 'Supper Club', at: 0.7, rating: 4.8, n: 3000, extra: 60, hours: daily(17, 22) },
  { id: 'gone', name: 'Gone Grill', at: 0.8, rating: 4.9, n: 4000, extra: 60, hours: daily(6, 23), status: 'CLOSED_PERMANENTLY' },
];
const NEAR_FUEL = { id: 'nearfuel', name: 'Pump-side Tacos', rating: 4.5, n: 900, extra: 180, hours: daily(6, 23) };
const EARLIER = { id: 'earlier', name: 'Early Bird Tacos', rating: 4.8, n: 1000, extra: 120, hours: daily(6, 23) };
const AHEAD_MILES = 60, ROUTE_SCALE = ROUTE_MILES / PTS.slice(1).reduce((a, p, i) => a + haversineMiles(PTS[i], p), 0);

// The reply to a stops search: legs from the routing origin to each place and from the place to the polyline's end,
// summing to the fake's own origin -> end drive plus the place's `extra`.
function stopsReply(body, { mph, nearFuel, earlier, timed }) {
  const seg = decode(body.searchAlongRouteParameters.polyline.encodedPolyline), end = seg.at(-1);
  const o = body.routingParameters.origin, origin = [o.latitude, o.longitude];
  const base = fakeDrive(origin, end, mph);
  const k = PTS.reduce((best, p, i) => (haversineMiles(p, origin) < haversineMiles(PTS[best], origin) ? i : best), 0);
  // j0: the last polyline point at least 60 route miles before its end (the route point at or just behind the driver at the
  // asked time), so the fixtures sit on the same points as when the search started at the driver.
  const toEnd = seg.map(() => 0);
  for (let j = seg.length - 2; j >= 0; j--) toEnd[j] = toEnd[j + 1] + haversineMiles(seg[j], seg[j + 1]) * ROUTE_SCALE;
  const j0 = Math.max(0, toEnd.findLastIndex(m => m >= AHEAD_MILES - 1e-3)), last = seg.length - 1;
  const at = (f, j) => ({ ...f, at: j / last, point: seg[j] });
  // A timed place sits as far along the searched road as Google's drive time to it, less half its extra, would take.
  const along = f => (f.after - Math.floor(f.extra / 2)) / base.seconds;
  const fixtures = timed
    ? timed.filter(f => along(f) >= 0 && along(f) <= 1).map(f => ({ ...f, at: along(f), point: seg[Math.round(along(f) * last)] }))
    : [...STOP_PLACES.map(f => (f.at === 'behind' ? { ...f, point: PTS[Math.max(0, k - 30)] } : at(f, j0 + Math.round(f.at * (last - j0))))),
      ...(nearFuel ? [{ ...NEAR_FUEL, at: 0.5, point: [nearFuel[0] + 0.3 / 69, nearFuel[1]] }] : []),
      ...(earlier ? [at(EARLIER, Math.round(j0 / 2))] : [])];
  const split = (total, f, extra) => { const first = Math.round(total * f) + Math.floor(extra / 2); return [first, total + extra - first]; };
  const extraMeters = f => f.extra / 3600 * mph * METERS_PER_MILE;
  return {
    places: fixtures.map(f => ({ id: f.id, displayName: { text: f.name }, formattedAddress: `1 Main St, Town ${f.id}, ID 83702, USA`,
      location: { latitude: f.point[0], longitude: f.point[1] }, rating: f.rating, userRatingCount: f.n, businessStatus: f.status || 'OPERATIONAL',
      utcOffsetMinutes: MOUNTAIN, ...(f.hours && { currentOpeningHours: f.hours }) })),
    routingSummaries: fixtures.map(f => {
      const fr = f.at === 'behind' ? 0 : f.at, [s0, s1] = f.after != null ? [f.after, base.seconds + f.extra - f.after] : split(base.seconds, fr, f.extra);
      const m0 = base.meters * fr + extraMeters(f) / 2, m1 = base.meters * (1 - fr) + extraMeters(f) / 2;
      return { legs: [{ distanceMeters: m0, duration: s0 + 's' }, { distanceMeters: m1, duration: s1 + 's' }] };
    }),
  };
}

const INPUT = { origin: 'Provo, UT', destination: 'Albany, OR', tank: 21.4, mpg: 18, reserve: 0.25, fuel: 'regular', startFraction: 1, stopMinutes: 15 };

module.exports = { START, END, PTS, ROUTE_MILES, MPH, INPUT, STOP_PLACES, fakeGoogle, fakeDrive };
