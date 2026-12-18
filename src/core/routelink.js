'use strict';
// "Send to phone": Google Maps directions links that include the fuel stops and any extra stops, in trip order
// (the plan's `stops` list already interleaves them).
// Format: https://developers.google.com/maps/documentation/urls/get-started (Directions action).
// Google documents up to 9 waypoints (3 if the link opens in a mobile *browser*). Opened from the
// phone camera, the Google Maps app on Android showed all 9 (tested Nov 2026), so links carry up to
// 9 stops; longer trips are split into chained legs.

const BASE = 'https://www.google.com/maps/dir/?api=1';
const MAX_URL = 2048;
const MAX_STOPS_PER_LINK = 9;
// Longer links make denser QR codes that phones struggle to read off a screen. Past this length,
// station place IDs (which let Google Maps show station names) are dropped; the route is unchanged.
const QR_FRIENDLY_LENGTH = 450;
const coord = p => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;

function link(origin, destination, stops, { withStopIds = true } = {}) {
  const q = [BASE, 'origin=' + encodeURIComponent(coord(origin))];
  if (origin.placeId) q.push('origin_place_id=' + encodeURIComponent(origin.placeId));
  q.push('destination=' + encodeURIComponent(coord(destination)));
  if (destination.placeId) q.push('destination_place_id=' + encodeURIComponent(destination.placeId));
  if (stops.length) {
    q.push('waypoints=' + stops.map(s => encodeURIComponent(coord(s))).join('%7C'));
    // Place IDs must match the waypoints one-for-one, so only send them if every stop has one.
    if (withStopIds && stops.every(s => s.placeId)) q.push('waypoint_place_ids=' + stops.map(s => encodeURIComponent(s.placeId)).join('%7C'));
  }
  q.push('travelmode=driving');
  return q.join('&');
}

/**
 * @param {{from:{lat,lng,placeId?,name?}, to:{lat,lng,placeId?,name?}, stops:Array<{lat,lng,id?,name?}>}} trip
 * @returns {Array<{label:string, url:string, stopCount:number, start:{name}, end:{name}, stops:Array<{name,address}>}>}
 *   one link per leg (usually just one), with the names and trip-wide stop numbers of its start, end and stops
 */
function buildRouteLinks(trip, { maxWaypoints = MAX_STOPS_PER_LINK } = {}) {
  const points = [trip.from, ...trip.stops.map(s => ({ lat: s.lat, lng: s.lng, placeId: s.id, name: s.name, address: s.address })), trip.to];
  const legs = [];
  // Each leg covers up to maxWaypoints stops between its two ends; the next leg starts where it ended.
  for (let i = 0; i < points.length - 1; i += maxWaypoints + 1) {
    const end = Math.min(i + maxWaypoints + 1, points.length - 1);
    legs.push({ start: i, end });
  }
  return legs.map(({ start, end }, n) => {
    const legStops = points.slice(start + 1, end);
    let url = link(points[start], points[end], legStops);
    if (url.length > QR_FRIENDLY_LENGTH) url = link(points[start], points[end], legStops, { withStopIds: false });
    if (url.length > MAX_URL) throw new Error('Route link is too long for Google Maps.');
    const label = legs.length === 1 ? 'Whole trip'
      : `Part ${n + 1} of ${legs.length}: ${start === 0 ? 'start' : 'stop ' + start} → ${end === points.length - 1 ? 'destination' : 'stop ' + end}`;
    const nameOf = (p, i) => (p && p.name) || (i === 0 ? 'Start' : i === points.length - 1 ? 'Destination' : 'Stop ' + i);
    return {
      label, url, stopCount: end - start - 1,
      // number = the stop's number in the whole trip (as in the fuel plan); null for the start and destination
      start: { name: nameOf(points[start], start), number: start === 0 ? null : start },
      end: { name: nameOf(points[end], end), number: end === points.length - 1 ? null : end },
      stops: legStops.map((p, k) => ({ name: nameOf(p, start + 1 + k), address: p.address || '', number: start + 1 + k })),
    };
  });
}

module.exports = { buildRouteLinks, MAX_URL, MAX_STOPS_PER_LINK, QR_FRIENDLY_LENGTH };
