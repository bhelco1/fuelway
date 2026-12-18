'use strict';
// Fuel stop planning. Pure logic: station lookups are injected so this can be tested offline.

const { METERS_PER_MILE, sliceRoute, projectMile } = require('./geo');
const { stationPrice, median } = require('./prices');
const { WEIGHTS } = require('./stops');
const { nearbyPrices } = require('./savings'); // What you saved (plan 9.3)
const { openAt, hoursOf } = require('./hours'); // Open when you get there (plan 9.2)

class PlanError extends Error {}

const LATE_POOL_MILES = 30;   // among stations this close to the latest reachable one, pick the cheapest
const MAX_OFF_ROUTE_MILES = 5;

function choose(candidates) {
  const latest = Math.max(...candidates.map(c => c.along));
  const pool = candidates.filter(c => c.along >= latest - LATE_POOL_MILES);
  const priced = pool.filter(c => c.listed);
  if (priced.length) return priced.sort((a, b) => a.listed.price - b.listed.price || b.along - a.along)[0];
  return pool.sort((a, b) => b.along - a.along)[0];
}

/**
 * @param {object} o
 * @param {object} o.route        from geo.buildRoute
 * @param {{lat,lng}} o.start
 * @param {number} o.tankGal, o.mpg, o.reserve (0..1), o.startFraction (0..1)
 * @param {string} o.fuel         regular | midgrade | premium | diesel
 * @param {number} [o.backupPrice] used only when no station price is available nearby
 * @param {(points, origin) => Promise<Array>} o.findStations
 * @param {Array} [o.extraStops]  places to visit on the way (plan 5.3); only detourMeters/detourSeconds count for fuel and time.
 *   A stop's fillUpAt (plan 5.6) is the station to fill to full at while there, { station, distanceMiles, price }, or null when
 *   none was found (the stop's row then says so and the plan fuels as if there were no fill-up). It fills only when the tank
 *   arrives at half or less (#77), unless the stop's fillUp is 'always' (the driver's "Fill up anyway") or it is the fuel stop
 *   under the reserve grace (#61); otherwise its fillUp is { status: 'over-half' } and the plan fuels as if it were off.
 * @param {object} [o.openHours]  Open when you get there (plan 9.2): { departure (ms), secPerMile, stopMinutes }. A candidate
 *   known to be closed when the car would reach it is dropped while another in that search (open, or hours not listed)
 *   remains; with none, the choice is as without hours. The arrival is estimated as addTimes times the trip: the route's
 *   seconds per mile over the miles driven, plus the minutes at the stops before. Each fuel stop keeps its station's hours.
 */
// Each stop has two miles (#32): `mile`, miles driven to it (road plus detours, for fuel), and `routeMile`, where it projects onto
// the route polyline (the scale the trip timeline, the stops search and the map use). A detour adds to `mile`, not `routeMile`.
async function planTrip(o) {
  const { route, start, tankGal, mpg, findStations } = o;
  const reserve = o.reserve ?? 0.25, startFraction = o.startFraction ?? 1, fuel = o.fuel || 'regular';
  const progress = o.progress || (() => {});
  const now = o.now ?? Date.now();
  if (!(tankGal > 0) || !(mpg > 0)) throw new PlanError('Tank size and MPG must be greater than zero.');
  if (!(reserve >= 0 && reserve < 0.9)) throw new PlanError('Reserve must be between 0% and 90%.');

  const rangeMi = tankGal * mpg, reserveMi = rangeMi * reserve;
  let fuelMi = rangeMi * startFraction, pos = 0, loc = start, drivenMi = 0, lastOff = 0;
  const stops = [], visited = new Set();
  // Extra stops sit at the mile they project to (behind the start: mile 0; past the end: the last mile). Their detour is
  // burned at that mile, on top of the road miles. `next` is the first one not yet passed.
  const extras = (o.extraStops || []).map(e => ({ ...e, ...projectMile(route, [e.lat, e.lng]), detourMi: e.detourMeters / METERS_PER_MILE }))
    .sort((a, b) => a.mile - b.mile);
  for (const e of extras) if (e.detourMi > rangeMi - reserveMi) throw new PlanError(`The detour to ${e.name || 'a stop'} is longer than a full tank allows above your reserve.`);
  let next = 0, refilled;
  const detoursTo = mile => { let d = 0; for (let k = next; k < extras.length && extras[k].mile <= mile; k++) d += extras[k].detourMi; return d; };
  // Drive one stretch whose road distance is `legMi` and whose route miles run from `pos` to `toMile`, visiting the extra stops
  // on it in order (`last`: every one left; `upto`: none past that index); each gets its share of the stretch plus its detour,
  // and one with a fill-up station fills the tank to full there. Returns the share driven.
  const visitExtras = (legMi, toMile, last = false, upto = Infinity) => {
    const span = toMile - pos;
    let done = 0;
    while (next < extras.length && next <= upto && (last || extras[next].mile <= toMile)) {
      const e = extras[next++], f = span > 0 ? Math.min(1, Math.max(0, (e.mile - pos) / span)) : 0;
      const leg = legMi * (f - done) + e.detourMi;
      drivenMi += leg; fuelMi -= leg; done = f;
      stops.push({
        kind: 'stop', id: e.id, name: e.name, address: e.address, lat: e.lat, lng: e.lng, minutes: e.minutes,
        mile: drivenMi, routeMile: e.mile, legMiles: leg, offMiles: e.offMiles, detourMiles: e.detourMi, detourSeconds: e.detourSeconds,
        arrivalGallons: fuelMi / mpg, arrivalFraction: fuelMi / rangeMi,
      });
      if (e.fillUpAt === null) stops.at(-1).fillUp = { status: 'none' };
      else if (e.overHalf) stops.at(-1).fillUp = { status: 'over-half' };
      else if (e.fillUpAt) {
        const { station, distanceMiles, price, nearbyMedian = null, nearbyCount = 0 } = e.fillUpAt, gallons = (rangeMi - fuelMi) / mpg;
        stops.at(-1).fillUp = { status: 'filled', station, distanceMiles, price, gallons, cost: gallons * price, nearbyMedian, nearbyCount };
        fuelMi = rangeMi; refilled = true;
      }
    }
    return done;
  };
  const fillUps = () => stops.filter(s => s.fillUp && s.fillUp.status === 'filled').map(s => s.fillUp);
  // A fill-up at a food stop only at half a tank or less (Bobby, #77), unless the driver asked for it anyway.
  const halfMi = rangeMi / 2, fillsAnyway = e => e.fillUp === 'always';

  // A stop with a fill-up is the fuel stop if the tank reaches it no more than reserveGraceMiles of fuel past the reserve
  // point (Bobby, #61), and never past empty: the driver arrives a little under the reserve instead of stopping twice.
  const graceMi = Math.min(WEIGHTS.reserveGraceMiles, reserveMi);

  // Open when you get there (plan 9.2): when the car reaches candidate `c` of the search from `pos`, in ms.
  const oh = o.openHours;
  const stopSeconds = s => 60 * (s.kind !== 'stop' ? oh.stopMinutes : s.fillUp && s.fillUp.status === 'filled' ? Math.max(s.minutes, oh.stopMinutes) : s.minutes);
  const arrivalAt = c => {
    let seconds = oh.secPerMile * (drivenMi + c.drive + detoursTo(c.along)) + stops.reduce((a, s) => a + stopSeconds(s), 0);
    for (let j = next; j < extras.length && extras[j].mile <= c.along; j++) seconds += 60 * extras[j].minutes;
    return oh.departure + seconds * 1000;
  };
  const openOnes = list => { const open = oh ? list.filter(c => openAt(c, arrivalAt(c)) !== false) : list; return open.length ? open : list; };
  for (;;) {
    // The next stop with a fill-up comes first if the tank reaches it within that grace; else, as without one: done if the
    // destination is in reach, otherwise a fuel stop.
    // One the tank reaches above half full gets no fill-up (it is then passed like a stop without one); one reached only
    // under the grace is at or near the reserve, so it always fills.
    const k = extras.findIndex((e, j) => j >= next && e.fillUpAt && !e.overHalf);
    if (k >= 0) {
      const e = extras[k], roadMi = e.mile - pos + lastOff;
      let need = roadMi;
      for (let j = next; j <= k; j++) need += extras[j].detourMi;
      if (need <= fuelMi - reserveMi + 1e-9 && fuelMi - need > halfMi + 1e-9 && !fillsAnyway(e)) { e.overHalf = true; continue; }
      if (need <= fuelMi - reserveMi + graceMi + 1e-9) {
        visitExtras(roadMi, e.mile, false, k);
        pos = e.mile; loc = { lat: e.fillUpAt.station.lat, lng: e.fillUpAt.station.lng }; lastOff = 0;
        continue;
      }
    } else if (!(route.totalMiles - pos + detoursTo(Infinity) > fuelMi - reserveMi + 1e-9)) break;
    if (visited.size >= 40) throw new PlanError('This trip needs more than 40 fuel stops. Split it into shorter trips.');
    const usable = fuelMi - reserveMi;
    if (usable < 2) throw new PlanError('Not enough fuel to safely start. Try a fuller starting tank or a smaller reserve.');
    // How far the road goes on this tank once the detours on the way are paid for. If a detour would end below the reserve,
    // the fuel stop has to come before that extra stop.
    let budget = usable, reach = pos + usable;
    for (let k = next; k < extras.length && extras[k].mile <= reach; k++) {
      budget -= extras[k].detourMi;
      if (pos + budget < extras[k].mile) { reach = extras[k].mile; break; }
      reach = pos + budget;
    }
    const windows = [[Math.max(pos + 1, reach - Math.min(80, usable * 0.4)), reach], [pos + 1, reach]];
    let picked = null, searched = [];

    for (const [lo, hi] of windows) {
      progress(`Finding gas stations between mile ${Math.round(lo)} and ${Math.round(hi)}…`);
      const found = await findStations(sliceRoute(route, lo, hi), loc);
      searched = found;
      const candidates = [];
      for (const s of found) {
        if (visited.has(s.id)) continue;
        const { mile, offMiles } = projectMile(route, [s.lat, s.lng], pos, hi + 3);
        if (!(mile > pos + 0.5) || offMiles > MAX_OFF_ROUTE_MILES) continue;
        const drive = s.driveMeters != null ? s.driveMeters / METERS_PER_MILE : (mile - pos) + offMiles;
        if (drive + detoursTo(mile) > usable + 0.01) continue;
        candidates.push({ ...s, along: mile, offMiles, drive, listed: stationPrice(s.fuelPrices, fuel, now) });
      }
      // A fuel stop before a stop with a fill-up: one past it would refill a full tank, so take one past it only if none is before.
      const pool = openOnes(candidates);
      const before = k >= 0 ? pool.filter(c => c.along < extras[k].mile) : pool;
      if (candidates.length) { picked = choose(before.length ? before : pool); break; }
    }
    if (!picked) throw new PlanError(`No gas station could be found between mile ${Math.round(pos)} and mile ${Math.round(reach)} that you can safely reach. Try a smaller reserve or a different route.`);

    let price, priceSource, updateTime = null;
    if (picked.listed) { price = picked.listed.price; priceSource = 'station'; updateTime = picked.listed.updateTime; }
    else {
      const nearby = median(searched.map(s => stationPrice(s.fuelPrices, fuel, now)).filter(Boolean).map(p => p.price));
      if (Number.isFinite(nearby)) { price = nearby; priceSource = 'nearby'; }
      else if (o.backupPrice > 0) { price = o.backupPrice; priceSource = 'backup'; }
      else throw new PlanError(`No fuel price is listed near ${picked.name}. Enter a backup price per gallon and try again.`);
    }

    refilled = false;
    const done = visitExtras(picked.drive, picked.along);
    const legMiles = picked.drive * (1 - done);
    const arrivalMi = fuelMi - legMiles;
    const gallons = (rangeMi - arrivalMi) / mpg;
    stops.push({
      id: picked.id, name: picked.name, address: picked.address, lat: picked.lat, lng: picked.lng, mapsUri: picked.mapsUri,
      mile: drivenMi + legMiles, routeMile: picked.along, legMiles, offMiles: picked.offMiles,
      // Google's time runs from the last fuel stop; after a fill-up on the way the leg starts there, so it is estimated instead.
      driveSeconds: !refilled && Number.isFinite(picked.driveSeconds) && picked.driveSeconds > 0 ? picked.driveSeconds : null,
      arrivalGallons: arrivalMi / mpg, arrivalFraction: arrivalMi / rangeMi,
      gallons, price, priceSource, updateTime, cost: gallons * price, ...nearbyPrices(searched, fuel, now),
      ...(oh && hoursOf(picked)),
    });
    visited.add(picked.id);
    drivenMi += legMiles; pos = picked.along; loc = { lat: picked.lat, lng: picked.lng }; lastOff = picked.offMiles;
    fuelMi = rangeMi;
  }

  const finalRoadMi = route.totalMiles - pos + lastOff;
  const finalMi = finalRoadMi * (1 - visitExtras(finalRoadMi, route.totalMiles, true));
  drivenMi += finalMi;
  const arrivalMi = fuelMi - finalMi;
  const fuelStops = stops.filter(s => s.kind !== 'stop'), bought = [...fuelStops, ...fillUps()];
  const pumpCost = bought.reduce((s, x) => s + x.cost, 0);
  const gallonsBought = bought.reduce((s, x) => s + x.gallons, 0);
  return {
    rangeMi, reserveMi, stops, miles: drivenMi,
    gallonsUsed: drivenMi / mpg, gallonsBought, pumpCost,
    arrivalGallons: arrivalMi / mpg, arrivalFraction: arrivalMi / rangeMi,
    allPricesListed: fuelStops.every(s => s.priceSource === 'station'),
  };
}

/**
 * Adds drive times to a plan.
 * Leg times use Google's driving time to each station when known; otherwise they're estimated
 * from the whole route's average speed. finalSeconds is the last fuel stop -> destination drive time.
 * An extra stop splits the stretch it sits on by road miles, adds its detour time to its own leg and its minutes after it;
 * one where the tank is filled (plan 5.6) lasts the longer of its minutes and stopMinutes, as the fill-up overlaps the stop.
 * Such a stop ends a stretch like a fuel stop does (the next leg starts from its station), timed from the route's average
 * speed; finalSeconds is then timed from the last fuel stop or fill-up, whichever is later.
 */
function addTimes(plan, { routeSeconds, routeMiles, finalSeconds, stopMinutes = 15 }) {
  const secPerMile = routeMiles > 0 && routeSeconds > 0 ? routeSeconds / routeMiles : 60; // fallback: 60 mph
  const isExtra = s => s.kind === 'stop', filled = s => isExtra(s) && s.fillUp && s.fillUp.status === 'filled';
  const roadMiles = s => s.legMiles - (isExtra(s) ? s.detourMiles : 0);
  const lastLegMiles = plan.stops.length ? plan.miles - plan.stops[plan.stops.length - 1].mile : plan.miles;
  const finalKnown = Number.isFinite(finalSeconds) && finalSeconds > 0 ? finalSeconds
    : !plan.stops.some(s => !isExtra(s) || filled(s)) && routeSeconds > 0 ? routeSeconds : null;
  let driving = 0, elapsed = 0, pending = [];
  const stops = [];
  // Times one stretch: the extra stops waiting in `pending`, then `endMiles` more road; returns the seconds of that last part.
  // An extra stop's share of the stretch is split by road miles, so its leg time is always an estimate.
  const stretch = (knownSeconds, endMiles) => {
    const miles = pending.reduce((a, s) => a + roadMiles(s), endMiles);
    const seconds = knownSeconds ?? miles * secPerMile, share = m => (miles > 0 ? m / miles : 0);
    for (const s of pending) {
      const legSeconds = seconds * share(roadMiles(s)) + s.detourSeconds;
      driving += legSeconds; elapsed += legSeconds;
      stops.push({ ...s, legSeconds, legEstimated: true, arriveAfterSeconds: elapsed });
      elapsed += (filled(s) ? Math.max(s.minutes, stopMinutes) : s.minutes) * 60;
    }
    const rest = pending.length ? seconds * share(endMiles) : seconds;
    pending = [];
    return rest;
  };
  for (const s of plan.stops) {
    if (isExtra(s)) { pending.push(s); if (filled(s)) stretch(null, 0); continue; }
    const legSeconds = stretch(s.driveSeconds ?? null, s.legMiles);
    driving += legSeconds; elapsed += legSeconds;
    stops.push({ ...s, legSeconds, legEstimated: s.driveSeconds == null, arriveAfterSeconds: elapsed });
    elapsed += stopMinutes * 60;
  }
  const finalLegSeconds = stretch(finalKnown, lastLegMiles);
  driving += finalLegSeconds; elapsed += finalLegSeconds;
  return { ...plan, stops, stopMinutes, finalLegSeconds, finalLegMiles: lastLegMiles, drivingSeconds: driving, totalSeconds: elapsed };
}

module.exports = { PlanError, planTrip, choose, addTimes };
