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
function fakeGoogle({ failLastLeg = false, updateTime, mph = MPH } = {}) {
  const calls = { geocode: [], route: [], stations: 0, urls: [] };
  const fetchImpl = async (url, opts) => {
    calls.urls.push(String(url));
    const body = JSON.parse(opts.body);
    if (url.includes('computeRoutes')) {
      const o = body.origin.location.latLng;
      calls.route.push(o);
      const fromStart = o.latitude === START.latitude && o.longitude === START.longitude;
      if (!fromStart && failLastLeg) return jsonResponse(400, { error: { message: 'boom' } });
      const miles = fromStart ? ROUTE_MILES : haversineMiles([o.latitude, o.longitude], PTS[1600]) * 1.05;
      return jsonResponse(200, { routes: [{ distanceMeters: miles * METERS_PER_MILE, duration: Math.round(miles / mph * 3600) + 's', polyline: { encodedPolyline: encode(PTS) } }] });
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
const INPUT = { origin: 'Provo, UT', destination: 'Albany, OR', tank: 21.4, mpg: 18, reserve: 0.25, fuel: 'regular', startFraction: 1, stopMinutes: 15 };

module.exports = { START, END, PTS, ROUTE_MILES, MPH, INPUT, fakeGoogle };
