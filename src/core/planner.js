'use strict';
// Fuel stop planning. Pure logic: station lookups are injected so this can be tested offline.

const { METERS_PER_MILE, sliceRoute, projectMile } = require('./geo');
const { stationPrice, median } = require('./prices');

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
 */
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

  while (route.totalMiles - pos > fuelMi - reserveMi + 1e-9) {
    if (stops.length >= 40) throw new PlanError('This trip needs more than 40 fuel stops. Split it into shorter trips.');
    const usable = fuelMi - reserveMi;
    if (usable < 2) throw new PlanError('Not enough fuel to safely start. Try a fuller starting tank or a smaller reserve.');
    const reach = pos + usable;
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
        if (drive > usable + 0.01) continue;
        candidates.push({ ...s, along: mile, offMiles, drive, listed: stationPrice(s.fuelPrices, fuel, now) });
      }
      if (candidates.length) { picked = choose(candidates); break; }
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

    const arrivalMi = fuelMi - picked.drive;
    const gallons = (rangeMi - arrivalMi) / mpg;
    stops.push({
      id: picked.id, name: picked.name, address: picked.address, lat: picked.lat, lng: picked.lng, mapsUri: picked.mapsUri,
      mile: drivenMi + picked.drive, legMiles: picked.drive, offMiles: picked.offMiles,
      driveSeconds: Number.isFinite(picked.driveSeconds) && picked.driveSeconds > 0 ? picked.driveSeconds : null,
      arrivalGallons: arrivalMi / mpg, arrivalFraction: arrivalMi / rangeMi,
      gallons, price, priceSource, updateTime, cost: gallons * price,
    });
    visited.add(picked.id);
    drivenMi += picked.drive; pos = picked.along; loc = { lat: picked.lat, lng: picked.lng }; lastOff = picked.offMiles;
    fuelMi = rangeMi;
  }

  const finalMi = route.totalMiles - pos + lastOff;
  drivenMi += finalMi;
  const arrivalMi = fuelMi - finalMi;
  const pumpCost = stops.reduce((s, x) => s + x.cost, 0);
  const gallonsBought = stops.reduce((s, x) => s + x.gallons, 0);
  return {
    rangeMi, reserveMi, stops, miles: drivenMi,
    gallonsUsed: drivenMi / mpg, gallonsBought, pumpCost,
    arrivalGallons: arrivalMi / mpg, arrivalFraction: arrivalMi / rangeMi,
    allPricesListed: stops.every(s => s.priceSource === 'station'),
  };
}

/**
 * Adds drive times to a plan.
 * Leg times use Google's driving time to each station when known; otherwise they're estimated
 * from the whole route's average speed. finalSeconds is the last stop -> destination drive time.
 */
function addTimes(plan, { routeSeconds, routeMiles, finalSeconds, stopMinutes = 15 }) {
  const secPerMile = routeMiles > 0 && routeSeconds > 0 ? routeSeconds / routeMiles : 60; // fallback: 60 mph
  let driving = 0, elapsed = 0;
  const stops = plan.stops.map(s => {
    const legSeconds = s.driveSeconds ?? s.legMiles * secPerMile;
    driving += legSeconds; elapsed += legSeconds;
    const out = { ...s, legSeconds, legEstimated: s.driveSeconds == null, arriveAfterSeconds: elapsed };
    elapsed += stopMinutes * 60;
    return out;
  });
  const lastLegMiles = plan.stops.length ? plan.miles - plan.stops[plan.stops.length - 1].mile : plan.miles;
  const finalLegSeconds = Number.isFinite(finalSeconds) && finalSeconds > 0 ? finalSeconds
    : !plan.stops.length && routeSeconds > 0 ? routeSeconds : lastLegMiles * secPerMile;
  driving += finalLegSeconds; elapsed += finalLegSeconds;
  return { ...plan, stops, stopMinutes, finalLegSeconds, finalLegMiles: lastLegMiles, drivingSeconds: driving, totalSeconds: elapsed };
}

module.exports = { PlanError, planTrip, choose, addTimes };
