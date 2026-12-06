'use strict';
// Weather scoring (plan 5.2): level per point-hour, worst moment and verdict per departure, candidate departures, best window.
// Pure functions; `now` is always passed in.
//
// Input: the timeline's points (timeline.js buildTimeline), each with `forecast`: the normalised forecast for that point
// (built by weather.js, row B3), or null when its fetch failed. Imperial units only:
//   {
//     timeZone: 'America/Denver',      // IANA zone of the point (Weather API timeZone.id)
//     hours: [{
//       start: '2026-12-07T15:00:00Z', // ISO UTC, inclusive (interval.startTime)
//       end: '2026-12-07T16:00:00Z',   // ISO UTC, exclusive (interval.endTime)
//       precipType: 'SNOW',            // precipitation.probability.type, e.g. NONE, RAIN, LIGHT_RAIN, HEAVY_RAIN, SNOW,
//                                      //   RAIN_AND_SNOW, SLEET, FREEZING_RAIN, PRECIPITATION_TYPE_HAIL
//       precipPercent: 60,             // precipitation.probability.percent, 0-100
//       thunderPercent: 10,            // thunderstormProbability, 0-100
//       gustMph: 25,                   // wind.gust in mph
//       visibilityMiles: 4,            // visibility in miles
//       condition: 'SNOW_SHOWERS',     // weatherCondition.type (for display; not scored)
//     }],
//   }
// A missing (null or undefined) field triggers nothing.

const { atDeparture, placeLabel, formatTime } = require('./timeline');

const SNOW_ICE = ['SNOW', 'RAIN_AND_SNOW', 'SLEET', 'FREEZING_RAIN'];
// Hail is not in plan 5.2's table; it is scored like rain until Bobby decides otherwise.
const RAIN = ['RAIN', 'LIGHT_RAIN', 'HEAVY_RAIN', 'PRECIPITATION_TYPE_HAIL'];
const PRECIP_LABEL = { SNOW: 'Snow', RAIN_AND_SNOW: 'Rain and snow', SLEET: 'Sleet', FREEZING_RAIN: 'Freezing rain',
  RAIN: 'Rain', LIGHT_RAIN: 'Light rain', HEAVY_RAIN: 'Heavy rain', PRECIPITATION_TYPE_HAIL: 'Hail' };
const precip = types => h => types.includes(h.precipType) && h.precipPercent;
const precipLabel = h => PRECIP_LABEL[h.precipType];

// The thresholds (plan 5.2, decision D7: start with these, tune after use). Rows are checked in order; the first
// postpone row that matches wins, else the first some row. `min`: value ≥ min; `under`: value < under.
const THRESHOLDS = [
  { level: 'postpone', value: precip(SNOW_ICE), min: 50, label: precipLabel },
  { level: 'postpone', value: h => h.gustMph, min: 50, label: h => `Wind gusts ${Math.round(h.gustMph)} mph` },
  { level: 'postpone', value: h => h.visibilityMiles, under: 0.25, label: () => 'Low visibility' },
  { level: 'some', value: precip(RAIN), min: 50, label: precipLabel },
  { level: 'some', value: precip(SNOW_ICE), min: 20, label: precipLabel, postponeAfterDark: true },
  { level: 'some', value: h => h.gustMph, min: 35, label: h => `Wind gusts ${Math.round(h.gustMph)} mph` },
  { level: 'some', value: h => h.visibilityMiles, under: 1, label: () => 'Low visibility' },
  { level: 'some', value: h => h.thunderPercent, min: 40, label: () => 'Thunderstorms' },
  // Row B4 adds the NWS rows here: an active warning for winter storm, blizzard, ice storm or high wind → postpone;
  // any active NWS advisory → some. Not implemented yet.
];

const RANK = { clear: 0, unknown: 1, some: 2, postpone: 3 };
const matches = (row, h) => {
  const v = row.value(h);
  if (v == null || v === false) return false;
  return row.min != null ? v >= row.min : v < row.under;
};

// Level for one forecast hour, at a point that is dark or not at arrival. null hour → unknown.
function scoreHour(hour, dark) {
  if (!hour) return { level: 'unknown', condition: null };
  const hits = THRESHOLDS.filter(r => matches(r, hour));
  const row = hits.find(r => r.level === 'postpone') || (dark && hits.find(r => r.postponeAfterDark)) || hits[0];
  if (!row) return { level: 'clear', condition: null };
  return { level: row.level === 'some' && dark && row.postponeAfterDark ? 'postpone' : row.level, condition: row.label(hour) };
}

// The forecast hour whose [start, end) holds the instant; null when the forecast doesn't reach it.
const hourAt = (forecast, ms) => forecast.hours.find(h => Date.parse(h.start) <= ms && ms < Date.parse(h.end)) || null;

// The label as a phrase after the condition: "near Albany, OR", "near Boise, ID", "40 mi past Boise, ID", "at mile 240".
const where = place => (/^near |mi past /.test(place) ? place : place.startsWith('mile ') ? `at ${place}` : `near ${place}`);

// Verdict line, in the mockup's wording. `clearerExists`: some candidate departure is clear.
function verdict({ level, worst }, { clearerExists = false } = {}) {
  if (level === 'clear') return 'Dry roads the whole way. This is a good time to go.';
  const moment = `${worst.condition} ${worst.where}${worst.localTime ? ` around ${worst.localTime}` : ''}${worst.dark ? ', after dark' : ''}.`;
  if (level === 'unknown') return `No forecast ${worst.where}${worst.localTime ? ` around ${worst.localTime}` : ''}. Check again closer to the day.`;
  if (level === 'postpone') return `${moment} Postpone if you can.`;
  return `${moment} ${clearerExists ? 'Drivable, but a clearer window exists.' : 'Drivable; no clearer window in the next five days.'}`;
}

// One departure (Date or ms): every point's arrival, dark flag, level and local time; the departure's level is its worst
// point-hour (postpone > some > unknown > clear), and its worst moment is the first point along the route at that level.
function scoreDeparture(points, departure, { clearerExists } = {}) {
  const timed = atDeparture(points, departure).map((p, i) => {
    const fc = p.forecast;
    const scored = fc ? scoreHour(hourAt(fc, p.arrival), p.dark) : scoreHour(null);
    const timeZone = fc ? fc.timeZone : null;
    return { ...p, ...scored, timeZone, localTime: timeZone ? formatTime(p.arrival, timeZone) : null, place: placeLabel(points, i) };
  });
  const top = timed.reduce((a, p) => (RANK[p.level] > RANK[a.level] ? p : a), timed[0]);
  const level = top.level;
  const worst = level === 'clear' ? null : {
    level, condition: top.condition || 'No forecast', place: top.place, where: where(top.place), mile: top.mile,
    arrival: top.arrival, timeZone: top.timeZone, localTime: top.localTime, dark: top.dark,
  };
  const out = { departure: timed[0].arrival, level, worst, points: timed };
  out.verdict = verdict(out, { clearerExists });
  return out;
}

// Offset (ms) of an IANA zone from UTC at an instant, via Intl.
function zoneOffset(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric',
    day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(ms).map(p => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(ms / 1000) * 1000;
}

// The UTC instant (ms) of a wall-clock time in an IANA zone. Correct on both sides of a DST change.
function zonedTimeToUtc({ year, month, day, hour, minute = 0 }, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let t = wall - zoneOffset(wall, timeZone);
  t = wall - zoneOffset(t, timeZone);
  return t;
}

const CANDIDATE_HOURS = [6, 9, 12, 15, 18], CANDIDATE_DAYS = 5;

// Candidate departures (ms): 6 am, 9 am, noon, 3 pm and 6 pm in the start point's zone, today and the next 4 days,
// leaving out any before `now`. No start forecast → no zone → no candidates, with the reason.
function candidateDepartures(points, now) {
  const fc = points[0] && points[0].forecast;
  if (!fc) return { departures: [], reason: 'No forecast for the starting point, so departure times cannot be checked.' };
  const today = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: fc.timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(now).map(p => [p.type, Number(p.value)]));
  const departures = [];
  for (let d = 0; d < CANDIDATE_DAYS; d++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + d));
    for (const hour of CANDIDATE_HOURS) {
      const t = zonedTimeToUtc({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour }, fc.timeZone);
      if (t >= now) departures.push(t);
    }
  }
  return { departures };
}

// Stretches of route whose forecasts failed, as mile ranges; neighbouring failed points merge into one.
function missingStretches(points) {
  const out = [];
  points.forEach((p, i) => {
    if (p.forecast) return;
    if (i > 0 && !points[i - 1].forecast) out[out.length - 1].toMile = p.mile;
    else out.push({ fromMile: p.mile, toMile: p.mile });
  });
  return out;
}

// Everything the weather screen needs for one trip. `now` (ms or Date) is injected.
function weatherWindow(points, { now }) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const missing = missingStretches(points);
  const empty = { candidates: [], best: null, allPoor: false, missing };
  if (points.every(p => !p.forecast)) return { status: 'no-forecasts', message: 'Weather forecasts are not available for this trip right now.', ...empty };
  const { departures, reason } = candidateDepartures(points, nowMs);
  if (reason) return { status: 'no-start-forecast', message: reason, ...empty };
  const candidates = departures.map(d => scoreDeparture(points, d));
  const clearerExists = candidates.some(c => c.level === 'clear');
  for (const c of candidates) c.verdict = verdict(c, { clearerExists });
  const best = candidates.find(c => c.level === 'clear') || candidates.find(c => c.level === 'some') || null;
  return { status: 'ok', candidates, best, allPoor: !best, missing };
}

module.exports = { THRESHOLDS, SNOW_ICE, RAIN, scoreHour, scoreDeparture, verdict, zonedTimeToUtc, candidateDepartures, weatherWindow };
