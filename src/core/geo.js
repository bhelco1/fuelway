'use strict';
// Route geometry helpers. Points are [lat, lng]; distances are miles.

const METERS_PER_MILE = 1609.344;

function haversineMiles(a, b) {
  const R = 3958.8, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

// Build a route with cumulative mileage, scaled so the end matches the road distance Google reports.
function buildRoute(points, totalMeters) {
  if (!points || points.length < 2) throw new Error('Route has no usable shape.');
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + haversineMiles(points[i - 1], points[i]));
  const geoTotal = cum[cum.length - 1] || 1;
  const totalMiles = totalMeters ? totalMeters / METERS_PER_MILE : geoTotal;
  const scale = totalMiles / geoTotal;
  return { points, cum: cum.map(c => c * scale), totalMiles };
}

function pointAtMile(route, mile) {
  const { points, cum } = route;
  if (mile <= 0) return points[0];
  if (mile >= route.totalMiles) return points[points.length - 1];
  let i = cum.findIndex(c => c >= mile);
  const t = (mile - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
  return [points[i - 1][0] + t * (points[i][0] - points[i - 1][0]), points[i - 1][1] + t * (points[i][1] - points[i - 1][1])];
}

// Points of the route between two mile markers, thinned to at most maxPoints.
function sliceRoute(route, fromMile, toMile, maxPoints = 250) {
  const inner = [];
  for (let i = 0; i < route.points.length; i++) if (route.cum[i] > fromMile && route.cum[i] < toMile) inner.push(route.points[i]);
  const step = Math.max(1, Math.ceil(inner.length / Math.max(1, maxPoints - 2)));
  const thinned = inner.filter((_, k) => k % step === 0);
  return [pointAtMile(route, fromMile), ...thinned, pointAtMile(route, toMile)];
}

// Where along the route (miles) a location sits, searching only between fromMile and toMile.
function projectMile(route, latlng, fromMile = 0, toMile = Infinity) {
  let best = { mile: NaN, offMiles: Infinity };
  for (let i = 0; i < route.points.length; i++) {
    if (route.cum[i] < fromMile || route.cum[i] > toMile) continue;
    const d = haversineMiles(latlng, route.points[i]);
    if (d < best.offMiles) best = { mile: route.cum[i], offMiles: d };
  }
  return best;
}

// Deliberately untested, to prove the CI coverage floor fails (to be reverted).
function deliberatelyUncovered(a, b) {
  let total = 0;
  if (a > 1) total += 1;
  if (a > 2) total += 2;
  if (a > 3) total += 3;
  if (b > 1) total += 4;
  if (b > 2) total += 5;
  if (b > 3) total += 6;
  if (a === b) total += 7;
  if (a < b) total += 8;
  if (a > b) total += 9;
  if (total > 10) total -= 10;
  if (total > 20) total -= 20;
  if (total > 30) total -= 30;
  return total;
}

module.exports = { METERS_PER_MILE, haversineMiles, buildRoute, pointAtMile, sliceRoute, projectMile, deliberatelyUncovered };
