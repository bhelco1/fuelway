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
// `fillUpNear` ([lat, lng], a food stop, plan 5.6) adds the FILL_UP stations around it to any gas-station search that passes
// within 3 miles of it; `fillUpOnly` keeps just the named ones. calls.stationLines holds each gas-station search's polyline.
// `routeMiles` sets the whole route's length; CONSISTENT_MILES matches the fake's own legs, which total far less than 880 (#32).
// `stationHours` (Open when you get there, plan 9.2), (station, i) => opening hours or null, gives gas stations hours, in
// Mountain time, when the field mask asks for them (MIXED_HOURS: not listed, 5 am to 10 pm, 24 hours, in turn).
// calls.stationMasks holds each gas-station search's field mask.
function fakeGoogle({ failLastLeg = false, updateTime, mph = MPH, nearFuel = null, earlier = false, failStops = null, timed = null, fillUpNear = null, fillUpOnly = null, routeMiles = ROUTE_MILES, stationHours = null } = {}) {
  const calls = { geocode: [], route: [], routeTo: [], stations: 0, stationLines: [], stationMasks: [], urls: [], stops: [], autocomplete: [], details: [] };
  const fetchImpl = async (url, opts) => {
    calls.urls.push(String(url));
    // Place picker: Place Details (New) is a GET with the place ID in the path; Autocomplete (New) a POST.
    if (opts.method === 'GET' && String(url).startsWith(DETAILS)) {
      const u = new URL(url), placeId = decodeURIComponent(u.pathname.split('/').pop()), place = SUGGESTIONS.find(p => p.placeId === placeId);
      calls.details.push({ placeId, sessionToken: u.searchParams.get('sessionToken'), fields: u.searchParams.get('fields'), fieldMask: opts.headers && opts.headers['X-Goog-FieldMask'] });
      return place ? jsonResponse(200, { location: place.location, formattedAddress: place.address }) : jsonResponse(404, { error: { message: 'Not found' } });
    }
    const body = JSON.parse(opts.body);
    if (String(url).includes('places:autocomplete')) {
      calls.autocomplete.push({ body, fieldMask: opts.headers['X-Goog-FieldMask'] });
      return jsonResponse(200, { suggestions: suggestionsFor(body.input).map(p => ({ placePrediction: { placeId: p.placeId, text: { text: `${p.main}, ${p.secondary}` },
        structuredFormat: { mainText: { text: p.main }, secondaryText: { text: p.secondary } } } })) });
    }
    if (url.includes('computeRoutes')) {
      const o = body.origin.location.latLng;
      calls.route.push(o);
      const fromStart = o.latitude === START.latitude && o.longitude === START.longitude;
      if (!fromStart && failLastLeg) return jsonResponse(400, { error: { message: 'boom' } });
      const d = body.destination.location.latLng;
      calls.routeTo.push(d);
      // The whole trip is start to end; any other request (a stops search from the start, too) is a fake drive.
      // The place picker's swap asks for it the other way, end to start: the same road, reversed.
      const back = o.latitude === END.latitude && o.longitude === END.longitude && d.latitude === START.latitude && d.longitude === START.longitude;
      const whole = back || (fromStart && d.latitude === END.latitude && d.longitude === END.longitude);
      const { meters, seconds } = fakeDrive([o.latitude, o.longitude], [d.latitude, d.longitude], mph);
      return jsonResponse(200, { routes: [{ distanceMeters: whole ? routeMiles * METERS_PER_MILE : meters, duration: (whole ? Math.round(routeMiles / mph * 3600) : seconds) + 's', polyline: { encodedPolyline: encode(back ? [...PTS].reverse() : PTS) } }] });
    }
    if (body.searchAlongRouteParameters && !body.includedType) {
      if (failStops) return jsonResponse(failStops, { error: { message: 'Fake stops failure ' + failStops } });
      const reply = stopsReply(body, { mph, nearFuel, earlier, timed });
      calls.stops.push({ body, fieldMask: opts.headers['X-Goog-FieldMask'], reply });
      return jsonResponse(200, reply);
    }
    if (body.includedType === 'gas_station') {
      calls.stations++;
      const line = decode(body.searchAlongRouteParameters.polyline.encodedPolyline), seg = line.filter((_, i) => i % 15 === 0);
      calls.stationLines.push(line);
      const mask = opts.headers['X-Goog-FieldMask'];
      calls.stationMasks.push(mask);
      const hoursOf = (g, i) => (stationHours && mask.includes('places.currentOpeningHours') && stationHours(g, i)) || null;
      const o = body.routingParameters.origin, at = updateTime || new Date().toISOString();
      const fill = fillUpNear && line.some(p => haversineMiles(p, fillUpNear) <= 3)
        ? FILL_UP.filter(f => !fillUpOnly || fillUpOnly.includes(f.id)).map(f => ({ ...f, point: [fillUpNear[0] + f.miles / 69, fillUpNear[1]] })) : [];
      const gas = [...seg.map((p, i) => ({ id: 'st' + p.join(), name: 'Gas ' + i, point: p, type: 'REGULAR_UNLEADED', price: { units: '3', nanos: (i * 37 % 90) * 1e7 } })), ...fill];
      return jsonResponse(200, {
        places: gas.map((g, i) => ({ id: g.id, displayName: { text: g.name }, location: { latitude: g.point[0], longitude: g.point[1] },
          fuelOptions: { fuelPrices: [{ type: g.type, price: g.price, updateTime: at }] },
          ...(hoursOf(g, i) && { currentOpeningHours: hoursOf(g, i), utcOffsetMinutes: MOUNTAIN }) })),
        routingSummaries: gas.map(({ point: p }) => { const mi = haversineMiles([o.latitude, o.longitude], p) * 1.05; return { legs: [{ distanceMeters: mi * METERS_PER_MILE, duration: Math.round(mi / mph * 3600) + 's' }, { distanceMeters: 1000, duration: '60s' }] }; }),
      });
    }
    calls.geocode.push(body.textQuery);
    return jsonResponse(200, { places: [{ displayName: { text: body.textQuery }, formattedAddress: body.textQuery, location: body.textQuery.startsWith('Provo') ? START : END }] });
  };
  return { calls, fetchImpl };
}
// Stations around a food stop, `miles` due north of it: the nearest priced one within a mile, a cheaper one farther in, a
// cheaper one just outside the mile, and the nearest of all with no regular price (diesel only).
const FILL_UP = [
  { id: 'fill-near', name: 'Near Gas', miles: 0.6, type: 'REGULAR_UNLEADED', price: { units: '3', nanos: 490000000 } },
  { id: 'fill-cheaper', name: 'Cheaper Gas', miles: 0.9, type: 'REGULAR_UNLEADED', price: { units: '3', nanos: 90000000 } },
  { id: 'fill-out', name: 'Outside Gas', miles: 1.05, type: 'REGULAR_UNLEADED', price: { units: '2', nanos: 990000000 } },
  { id: 'fill-unpriced', name: 'Diesel Only', miles: 0.2, type: 'DIESEL', price: { units: '3', nanos: 990000000 } },
];

// Google-style drive between two points: 1.05 × straight line, whole seconds.
function fakeDrive(a, b, mph = MPH) {
  const miles = haversineMiles(a, b) * 1.05;
  return { meters: miles * METERS_PER_MILE, seconds: Math.round(miles / mph * 3600) };
}

// Opening hours: every day from `open` to `close` (24-hour clock), in the place's local time.
const daily = (open, close) => ({ periods: Array.from({ length: 7 }, (_, day) => ({ open: { day, hour: open, minute: 0 }, close: { day, hour: close, minute: 0 } })) });
const MOUNTAIN = -420; // utcOffsetMinutes in winter
const ALL_DAY = { periods: [{ open: { day: 0, hour: 0, minute: 0 } }] }; // Google's form for open 24 hours
const MIXED_HOURS = (g, i) => [null, daily(5, 22), ALL_DAY][i % 3];
// One fixture for each rule in plan 5.4. `at`: where along the last 60 route miles of the searched stretch (0 start, 1 end):
// the 60 miles past where the driver is at the asked time, unless the route ends sooner; or 'behind' (16 mi behind the
// search's origin, the window's start). `extra`: seconds the visit adds to the drive. Each dropped place would rank in the top 3 if it were kept; Edge BBQ
// adds exactly 15 minutes, which is not over the limit, so it is kept.
// `listing`: the Google Maps fields a card shows (price, type, accessibility), some missing, as Google leaves them out.
const usd = units => ({ currencyCode: 'USD', units: String(units) });
const STOP_PLACES = [
  { id: 'popular', name: 'Popular Tacos', at: 0.3, rating: 4.6, n: 1840, extra: 240, hours: daily(6, 23),
    listing: { priceRange: { startPrice: usd(10), endPrice: usd(20) }, priceLevel: 'PRICE_LEVEL_INEXPENSIVE', primaryTypeDisplayName: { text: 'Taco restaurant', languageCode: 'en' }, accessibilityOptions: { wheelchairAccessibleEntrance: true } } },
  { id: 'tiny', name: 'Tiny Tacos', at: 0.4, rating: 4.9, n: 12, extra: 120, hours: daily(6, 23) },
  { id: 'mystery', name: 'Mystery Tacos', at: 0.5, rating: 4.4, n: 600, extra: 60, hours: null,
    listing: { primaryTypeDisplayName: { text: 'Mexican restaurant', languageCode: 'en' }, accessibilityOptions: { wheelchairAccessibleEntrance: false } } },
  { id: 'behind', name: 'Behind Diner', at: 'behind', rating: 4.9, n: 2000, extra: 60, hours: daily(0, 23) },
  { id: 'edge', name: 'Edge BBQ', at: 0.65, rating: 4.7, n: 500, extra: 15 * 60, hours: daily(6, 23),
    listing: { priceRange: { startPrice: usd(50) }, primaryTypeDisplayName: { text: 'Barbecue restaurant', languageCode: 'en' }, accessibilityOptions: { wheelchairAccessibleEntrance: true } } },
  { id: 'far', name: 'Far Grill', at: 0.6, rating: 4.9, n: 5000, extra: 15 * 60 + 1, hours: daily(6, 23) },
  { id: 'closed', name: 'Supper Club', at: 0.7, rating: 4.8, n: 3000, extra: 60, hours: daily(17, 22) },
  { id: 'gone', name: 'Gone Grill', at: 0.8, rating: 4.9, n: 4000, extra: 60, hours: daily(6, 23), status: 'CLOSED_PERMANENTLY' },
];
const NEAR_FUEL = { id: 'nearfuel', name: 'Pump-side Tacos', rating: 4.5, n: 900, extra: 180, hours: daily(6, 23),
  listing: { priceLevel: 'PRICE_LEVEL_MODERATE', accessibilityOptions: { wheelchairAccessibleEntrance: true } } };
const EARLIER = { id: 'earlier', name: 'Early Bird Tacos', rating: 4.8, n: 1000, extra: 120, hours: daily(6, 23) };
const GEO_MILES = PTS.slice(1).reduce((a, p, i) => a + haversineMiles(PTS[i], p), 0);
const AHEAD_MILES = 60, ROUTE_SCALE = ROUTE_MILES / GEO_MILES, CONSISTENT_MILES = GEO_MILES * 1.05;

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
      utcOffsetMinutes: MOUNTAIN, ...(f.hours && { currentOpeningHours: f.hours }), ...f.listing })),
    routingSummaries: fixtures.map(f => {
      const fr = f.at === 'behind' ? 0 : f.at, [s0, s1] = f.after != null ? [f.after, base.seconds + f.extra - f.after] : split(base.seconds, fr, f.extra);
      const m0 = base.meters * fr + extraMeters(f) / 2, m1 = base.meters * (1 - fr) + extraMeters(f) / 2;
      return { legs: [{ distanceMeters: m0, duration: s0 + 's' }, { distanceMeters: m1, duration: s1 + 's' }] };
    }),
  };
}

// Place picker: six places, so a reply is cut to five. Those whose name holds what was typed come first.
const DETAILS = 'https://places.googleapis.com/v1/places/';
const SUGGESTIONS = [
  { placeId: 'pid-la', main: 'Los Angeles', secondary: 'CA, USA', address: 'Los Angeles, CA, USA', location: { latitude: 34.05, longitude: -118.24 } },
  { placeId: 'pid-vegas', main: 'Las Vegas', secondary: 'NV, USA', address: 'Las Vegas, NV, USA', location: { latitude: 36.17, longitude: -115.14 } },
  { placeId: 'pid-cruces', main: 'Las Cruces', secondary: 'NM, USA', address: 'Las Cruces, NM, USA', location: { latitude: 32.32, longitude: -106.76 } },
  { placeId: 'pid-provo', main: 'Provo', secondary: 'UT, USA', address: 'Provo, UT, USA', location: START },
  { placeId: 'pid-albany', main: 'Albany', secondary: 'OR, USA', address: 'Albany, OR 97321, USA', location: END },
  { placeId: 'pid-lancaster', main: 'Lancaster', secondary: 'CA, USA', address: 'Lancaster, CA, USA', location: { latitude: 34.69, longitude: -118.15 } },
];
const suggestionsFor = input => {
  const q = String(input).toLowerCase(), has = p => p.main.toLowerCase().includes(q);
  return [...SUGGESTIONS.filter(has), ...SUGGESTIONS.filter(p => !has(p))];
};

const INPUT = { origin: 'Provo, UT', destination: 'Albany, OR', tank: 21.4, mpg: 18, reserve: 0.25, fuel: 'regular', startFraction: 1, stopMinutes: 15 };

module.exports = { SUGGESTIONS, START, END, PTS, ROUTE_MILES, CONSISTENT_MILES, MPH, INPUT, STOP_PLACES, MOUNTAIN, ALL_DAY, MIXED_HOURS, daily, fakeGoogle, fakeDrive };
