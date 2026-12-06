'use strict';
// Glue: geocode both ends, get the route, then plan fuel stops with live Google station data.

const { createClient } = require('./http');
const { geocode, computeRoute, searchStations } = require('./google');
const { decode } = require('./polyline');
const { buildRoute } = require('./geo');
const { planTrip, addTimes } = require('./planner');
const { buildRouteLinks } = require('./routelink'); // Send to phone

async function planFullTrip(input, { apiKey, fetchImpl, progress = () => {}, sleep } = {}) {
  const client = createClient({ apiKey, fetchImpl, sleep });
  progress('Finding your starting point and destination…');
  // On phones the start can be the device's GPS position instead of typed text.
  const here = input.originLatLng;
  const [from, to] = await Promise.all([
    here && Number.isFinite(here.lat) && Number.isFinite(here.lng)
      ? Promise.resolve({ name: 'your location', address: 'Current location', lat: here.lat, lng: here.lng })
      : geocode(client, input.origin),
    geocode(client, input.destination),
  ]);
  progress('Getting the driving route…');
  const r = await computeRoute(client, from, to);
  const points = decode(r.encodedPolyline);
  const route = buildRoute(points, r.meters);
  const plan = await planTrip({
    route, start: from,
    tankGal: Number(input.tank), mpg: Number(input.mpg), reserve: Number(input.reserve),
    startFraction: Number(input.startFraction ?? 1), fuel: input.fuel, backupPrice: Number(input.backupPrice) || 0,
    findStations: (pts, origin) => searchStations(client, pts, origin),
    progress,
  });
  // Real drive time for the last leg (last fuel stop -> destination); estimated if this call fails.
  let finalSeconds = null;
  const last = plan.stops[plan.stops.length - 1];
  if (last) {
    progress('Timing the last leg…');
    try { finalSeconds = (await computeRoute(client, { lat: last.lat, lng: last.lng }, to)).seconds; } catch { finalSeconds = null; }
  }
  const stopMinutes = Number.isFinite(Number(input.stopMinutes)) && input.stopMinutes !== '' ? Number(input.stopMinutes) : 15;
  const timed = addTimes(plan, { routeSeconds: r.seconds, routeMiles: route.totalMiles, finalSeconds, stopMinutes });
  return { from, to, seconds: r.seconds, routeMiles: route.totalMiles, points, ...timed, routeLinks: buildRouteLinks({ from, to, stops: timed.stops }) };
}

// Cheap check that a key works: one place lookup.
async function testKey(apiKey, { fetchImpl } = {}) {
  const client = createClient({ apiKey, fetchImpl, retries: 1 });
  await geocode(client, 'Provo, UT');
  return true;
}

module.exports = { planFullTrip, testKey };
