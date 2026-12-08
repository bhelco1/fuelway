'use strict';
// Weather timeline (plan 5.1): sample points along a planned trip, clock times for a departure, and dark/light per point.
// Pure functions: input is planFullTrip's result; times are UTC instants in ms.

const { buildRoute, pointAtMile, METERS_PER_MILE } = require('./geo');

const SAMPLE_MILES = 50, MAX_POINTS = 30, NEAR_MILES = 5;
const SUN_ZENITH = 90.833; // NOAA: sunrise/sunset is when the sun's centre is 0.833° below the horizon (refraction + radius)

// "Boise, ID" from a US formatted address like "123 Main St, Boise, ID 83702, USA"; null when it doesn't have that shape.
function townOf(address) {
  const parts = String(address || '').split(',').map(s => s.trim());
  if (parts.at(-1) === 'USA') parts.pop();
  const state = /^([A-Z]{2})(\s+\d{5}(-\d{4})?)?$/.exec(parts.at(-1) || '');
  return state && parts.length >= 2 && parts.at(-2) ? `${parts.at(-2)}, ${state[1]}` : null;
}

// Miles here are route miles: position along the polyline, 0 to trip.routeMiles, as the planner places stops (`routeMile`)
// and the stops search projects places (#32). Not miles driven: a detour costs time on its leg without moving along the route.
// Time anchors: arrive at each stop, leave it again (the next leg's start), arrive at the end. Anchor 2i+1 is arriving at
// stop i and 2i+2 leaving it, so the stretch ending at an odd anchor is driven and one ending at an even anchor is stopped.
function anchorsOf(trip) {
  const stops = trip.stops || [];
  const anchors = [{ mile: 0, seconds: 0 }];
  stops.forEach((s, i) => {
    anchors.push({ mile: s.routeMile, seconds: s.arriveAfterSeconds });
    const next = stops[i + 1];
    anchors.push({ mile: s.routeMile, seconds: next ? next.arriveAfterSeconds - next.legSeconds : trip.totalSeconds - trip.finalLegSeconds });
  });
  anchors.push({ mile: trip.routeMiles, seconds: trip.totalSeconds });
  return anchors;
}

// Points: start, one about every 50 miles (wider on long routes so the total stays ≤ 30), every fuel stop, destination.
// Each has kind, lat, lng, mile (route miles), secondsFromStart (driving plus time at earlier stops); named places also have name,
// and town ("Boise, ID", or null when the address doesn't give one).
// Extra stops (planner kind 'stop') are kind 'stop' here; their times flow through each stop's arriveAfterSeconds/legSeconds.
function buildTimeline(trip, { spacingMiles = SAMPLE_MILES, maxPoints = MAX_POINTS } = {}) {
  const miles = trip.routeMiles, route = buildRoute(trip.points, miles * METERS_PER_MILE);
  const stops = trip.stops || [];
  const anchors = anchorsOf(trip);
  const secondsAt = mile => {
    let i = 1;
    while (i < anchors.length - 1 && anchors[i].mile < mile) i++;
    const a = anchors[i - 1], b = anchors[i];
    return b.mile > a.mile ? a.seconds + (b.seconds - a.seconds) * (mile - a.mile) / (b.mile - a.mile) : a.seconds;
  };
  const place = p => ({ ...(p.name && { name: p.name }), town: townOf(p.address) });
  const fixed = [
    { kind: 'start', lat: trip.from.lat, lng: trip.from.lng, mile: 0, secondsFromStart: 0, ...place(trip.from) },
    ...stops.map(s => ({ kind: s.kind === 'stop' ? 'stop' : 'fuel', lat: s.lat, lng: s.lng, mile: s.routeMile, secondsFromStart: s.arriveAfterSeconds, ...place(s) })),
    { kind: 'destination', lat: trip.to.lat, lng: trip.to.lng, mile: miles, secondsFromStart: trip.totalSeconds, ...place(trip.to) },
  ];
  const room = Math.max(0, maxPoints - fixed.length);
  const spacing = Math.max(spacingMiles, miles / (room + 1));
  const samples = [];
  for (let k = 1; k * spacing < miles - 1e-9 && samples.length < room; k++) {
    const mile = k * spacing, [lat, lng] = pointAtMile(route, mile);
    samples.push({ kind: 'sample', lat, lng, mile, secondsFromStart: secondsAt(mile) });
  }
  const order = { start: 0, sample: 1, fuel: 1, stop: 1, destination: 2 };
  return [...fixed, ...samples].sort((a, b) => order[a.kind] - order[b.kind] || a.mile - b.mile);
}

// Where the driver is `seconds` after leaving: { mile (route miles), lat, lng } while driving; null at or before the start,
// after the arrival, or while stopped (fuel or extra: after arriving, until leaving; stoppedAt gives the stop then). Same
// anchors as buildTimeline.
// A leg that does not advance along the route (a stop's detour only) keeps the driver at that mile while it is driven.
function positionAt(trip, seconds) {
  const anchors = anchorsOf(trip), i = stretchAt(trip, anchors, seconds);
  if (i < 0 || i % 2 === 0) return null;
  const a = anchors[i - 1], b = anchors[i];
  const mile = a.mile + (b.mile - a.mile) * (seconds - a.seconds) / ((b.seconds - a.seconds) || 1);
  const [lat, lng] = pointAtMile(buildRoute(trip.points, trip.routeMiles * METERS_PER_MILE), mile);
  return { mile, lat, lng };
}

// Where the driver is stopped `seconds` after leaving, exactly when positionAt is null between leaving and arriving: the
// stop (fuel or extra) they have arrived at and not yet left, as { mile (its route mile), lat, lng (the stop's own), stop
// (its index in trip.stops), leaves (seconds from start) }; null while driving, at or before the start, or after arriving.
function stoppedAt(trip, seconds) {
  const anchors = anchorsOf(trip), i = stretchAt(trip, anchors, seconds);
  if (i < 0 || i % 2 === 1) return null;
  const k = i / 2 - 1, s = trip.stops[k];
  return { mile: s.routeMile, lat: s.lat, lng: s.lng, stop: k, leaves: anchors[i].seconds };
}

// The anchor ending the stretch the driver is on `seconds` after leaving (odd: driving, even: stopped); -1 at or before
// the start or after arriving.
function stretchAt(trip, anchors, seconds) {
  if (!(seconds > 0) || !(seconds <= trip.totalSeconds)) return -1;
  return anchors.findIndex((b, i) => i > 0 && seconds <= b.seconds);
}

// What to call point i on screen. A fuel stop goes by its town ("near Boise, ID"), not the station's brand; other named
// places (start, destination) by their name. An unnamed point is "40 mi past Boise, ID" after the nearest named place behind
// it (by town, else its name), "near Boise, ID" within 5 miles of it; "mile 240" when nothing named lies behind.
function placeLabel(points, i) {
  const p = points[i];
  if (p.kind === 'fuel' && p.town) return `near ${p.town}`;
  if (p.name) return p.name;
  for (let j = i - 1; j >= 0; j--) {
    const q = points[j], ref = q.town || q.name;
    if (ref && q.mile <= p.mile) {
      const past = Math.round(p.mile - q.mile);
      return past <= NEAR_MILES ? `near ${ref}` : `${past} mi past ${ref}`;
    }
  }
  return `mile ${Math.round(p.mile)}`;
}

// The sun's zenith angle (degrees) at an instant and place: NOAA solar position equations (NOAA ESRL solar calculator spreadsheet).
function solarZenith(ms, lat, lng) {
  const rad = Math.PI / 180, deg = 180 / Math.PI;
  const jc = (ms / 86400000 + 2440587.5 - 2451545) / 36525;
  const L = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360;
  const M = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
  const e = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);
  const C = Math.sin(M * rad) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) + Math.sin(2 * M * rad) * (0.019993 - 0.000101 * jc) + Math.sin(3 * M * rad) * 0.000289;
  const omega = 125.04 - 1934.136 * jc;
  const appLong = L + C - 0.00569 - 0.00478 * Math.sin(omega * rad);
  const obliq = 23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(omega * rad);
  const decl = Math.asin(Math.sin(obliq * rad) * Math.sin(appLong * rad));
  const y = Math.tan(obliq * rad / 2) ** 2;
  const eqTime = 4 * deg * (y * Math.sin(2 * L * rad) - 2 * e * Math.sin(M * rad) + 4 * e * y * Math.sin(M * rad) * Math.cos(2 * L * rad)
    - 0.5 * y * y * Math.sin(4 * L * rad) - 1.25 * e * e * Math.sin(2 * M * rad));
  const utcMinutes = (((ms % 86400000) + 86400000) % 86400000) / 60000;
  const trueSolar = (((utcMinutes + eqTime + 4 * lng) % 1440) + 1440) % 1440;
  const hourAngle = trueSolar / 4 - 180;
  const cosZ = Math.sin(lat * rad) * Math.sin(decl) + Math.cos(lat * rad) * Math.cos(decl) * Math.cos(hourAngle * rad);
  return Math.acos(Math.max(-1, Math.min(1, cosZ))) * deg;
}

// Before sunrise or after sunset at that place.
const isDark = (ms, lat, lng) => solarZenith(ms, lat, lng) > SUN_ZENITH;

const toMs = t => (t instanceof Date ? t.getTime() : Number(t));

// Each point with its arrival instant (ms, UTC) and whether it is dark then, for one departure (Date or ms).
function atDeparture(points, departure) {
  const start = toMs(departure);
  return points.map(p => {
    const arrival = start + p.secondsFromStart * 1000;
    return { ...p, arrival, dark: isDark(arrival, p.lat, p.lng) };
  });
}

// "3:20 pm" for an instant in an IANA zone (the zone comes from the point's forecast, never hard-coded).
function formatTime(instant, timeZone, options = { hour: 'numeric', minute: '2-digit' }) {
  return new Intl.DateTimeFormat('en-US', { ...options, hour12: true, timeZone }).format(toMs(instant))
    .replace(/\s+/g, ' ').replace(/\b(AM|PM)\b/g, s => s.toLowerCase());
}

// Times and time zones (plan 5.7, the airline-ticket rule): every time is the local time where it happens, labelled with
// its zone when that zone's offset differs from the start's at that instant.

// Offset (ms) of an IANA zone from UTC at an instant, via Intl. An undefined zone is this device's.
function zoneOffset(instant, timeZone) {
  const ms = toMs(instant);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric',
    day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(ms).map(p => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(ms / 1000) * 1000;
}

// The zone at a spot on the route: that of the point nearest it, by route mile ({ mile }) or by trip time ({ seconds }).
// Points are timeline points with their zone as `timeZone` or in their `forecast`; those without one are skipped. null when
// none has a zone (no forecast: the caller uses this device's zone).
function zoneAt(points, { mile, seconds }) {
  const key = mile != null ? ['mile', mile] : ['secondsFromStart', seconds];
  let best = null, bestGap = Infinity;
  for (const p of points || []) {
    const zone = p.timeZone || (p.forecast && p.forecast.timeZone);
    const gap = Math.abs(p[key[0]] - key[1]);
    if (zone && gap < bestGap) { best = zone; bestGap = gap; }
  }
  return best;
}

// The zone's short name at an instant, from Intl's timeZoneName 'short' (en-US): "PST", "MDT", "CST", "EST" for US zones,
// "AKST" and "HST" too; zones without an English abbreviation give "GMT+9" (Tokyo), "GMT" or "GMT+1" (London).
function zoneLabel(instant, timeZone) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(toMs(instant)).find(p => p.type === 'timeZoneName');
  return part ? part.value : null;
}

// The label a time shows (plan 5.7): its zone's short name when that zone's offset at the instant differs from the start's,
// else null (a trip in one zone shows no labels).
const zoneTag = (instant, timeZone, startZone) => (zoneOffset(instant, timeZone) === zoneOffset(instant, startZone) ? null : zoneLabel(instant, timeZone));

module.exports = { buildTimeline, anchorsOf, positionAt, stoppedAt, placeLabel, townOf, atDeparture, isDark, solarZenith, formatTime, zoneOffset, zoneAt, zoneLabel, zoneTag };
