'use strict';
// Weather scoring (plan 5.2): level per point-hour, worst moment per departure, candidate departures, the nearest better
// departure, and the one weather sentence (plan 5.5).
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
//       condition: 'Light snow',       // weatherCondition.description.text, the provider's word (display only, not scored)
//       tempF: 31,                     // temperature.degrees in °F (display only, not scored)
//     }],
//     alerts: [{                       // active NWS alerts at the point (row B4); [] when none, null when they
//       event: 'Winter Storm Warning', //   couldn't be checked. event: the NWS event name
//       start: '2026-12-07T10:00:00Z', // ISO UTC, inclusive: onset, else effective
//       end: '2026-12-08T06:00:00Z',   // ISO UTC, exclusive: ends, else expires
//     }],                              // Cancel messages and any status but Actual are left out by weather.js.
//   }
// A missing (null or undefined) field triggers nothing.

const { atDeparture, placeLabel, formatTime, zoneOffset, zoneAt, zoneTag } = require('./timeline');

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
];

// The NWS rows (row B4): an alert active at the arrival instant scores by its event name, the first row that matches.
// Any other event (watches, statements, outlooks) is ignored. Names as NWS lists them (docs/weather-api-notes.md, 3).
const NWS_ALERTS = [
  { level: 'postpone', events: ['Winter Storm Warning', 'Blizzard Warning', 'Ice Storm Warning', 'High Wind Warning'] },
  { level: 'some', suffix: ' Warning' },
  { level: 'some', suffix: ' Advisory' },
];
const alertLevel = event => {
  const row = NWS_ALERTS.find(r => (r.events ? r.events.includes(event) : typeof event === 'string' && event.endsWith(r.suffix)));
  return row ? row.level : null;
};

const RANK = { clear: 0, unknown: 1, some: 2, postpone: 3 };
const matches = (row, h) => {
  const v = row.value(h);
  if (v == null || v === false) return false;
  return row.min != null ? v >= row.min : v < row.under;
};

// Level for one forecast hour, at a point that is dark or not at arrival. null hour → unknown.
function forecastLevel(hour, dark) {
  if (!hour) return { level: 'unknown', condition: null };
  const hits = THRESHOLDS.filter(r => matches(r, hour));
  const row = hits.find(r => r.level === 'postpone') || (dark && hits.find(r => r.postponeAfterDark)) || hits[0];
  if (!row) return { level: 'clear', condition: null };
  return { level: row.level === 'some' && dark && row.postponeAfterDark ? 'postpone' : row.level, condition: row.label(hour) };
}

// The forecast's level, raised (never lowered) by the worst of the NWS alerts active then; the alert is named only when
// it raised the level.
function scoreHour(hour, dark, alerts = []) {
  const scored = forecastLevel(hour, dark);
  for (const a of alerts) {
    const level = alertLevel(a.event);
    if (level && RANK[level] > RANK[scored.level]) Object.assign(scored, { level, condition: a.event });
  }
  return scored;
}

// The alerts whose [start, end) holds the instant.
const alertsAt = (forecast, ms) => (forecast.alerts || []).filter(a => Date.parse(a.start) <= ms && ms < Date.parse(a.end));

// The forecast hour whose [start, end) holds the instant; null when the forecast doesn't reach it.
const hourAt = (forecast, ms) => forecast.hours.find(h => Date.parse(h.start) <= ms && ms < Date.parse(h.end)) || null;

// The label as a phrase after the condition: "near Albany, OR", "near Boise, ID", "40 mi past Boise, ID", "at mile 240".
const where = place => (/^near |mi past /.test(place) ? place : place.startsWith('mile ') ? `at ${place}` : `near ${place}`);

// One departure (Date or ms): every point's arrival, dark flag, level and local time; the departure's level is its worst
// point-hour (postpone > some > unknown > clear), and its worst moment is the first point along the route at that level.
// Each point also carries, for display only, the hour's temperature (tempF) and the provider's condition word (conditionWord).
// Times (plan 5.7): localZone is the zone its clock shows, its forecast's, or the nearest point's when its forecast failed;
// zoneLabel is that zone's short name when its offset at the arrival differs from the start's, else null.
function scoreDeparture(points, departure) {
  const startZone = zoneAt(points.slice(0, 1), { mile: 0 });
  const timed = atDeparture(points, departure).map((p, i) => {
    const fc = p.forecast, hour = fc ? hourAt(fc, p.arrival) : null;
    const timeZone = fc ? fc.timeZone : null, localZone = timeZone || zoneAt(points, { mile: p.mile });
    return { ...p, ...scoreHour(hour, p.dark, fc ? alertsAt(fc, p.arrival) : []), tempF: hour ? hour.tempF ?? null : null, conditionWord: hour ? hour.condition ?? null : null,
      timeZone, localTime: timeZone ? formatTime(p.arrival, timeZone) : null, place: placeLabel(points, i),
      localZone, zoneLabel: localZone && startZone ? zoneTag(p.arrival, localZone, startZone) : null };
  });
  const top = timed.reduce((a, p) => (RANK[p.level] > RANK[a.level] ? p : a), timed[0]);
  const level = top.level;
  const worst = level === 'clear' ? null : {
    level, condition: top.condition || 'No forecast', place: top.place, where: where(top.place), mile: top.mile,
    arrival: top.arrival, timeZone: top.timeZone, localTime: top.localTime, zoneLabel: top.zoneLabel, dark: top.dark,
  };
  return { departure: timed[0].arrival, level, worst, points: timed };
}

// The departure to offer instead of `chosen` (plan 5.2): when it isn't clear, the clear candidate nearest in time (the
// earlier on a tie); with none clear and `chosen` at postpone, the nearest some-weather one; otherwise null. Never unknown.
// Returns { candidate, offsetMs } where offsetMs is candidate − chosen (negative = earlier).
function betterDeparture(candidates, chosen) {
  if (!chosen || chosen.level === 'clear') return null;
  const nearest = level => candidates.filter(c => c.level === level).reduce((best, c) => {
    if (!best) return c;
    const d = Math.abs(c.departure - chosen.departure), b = Math.abs(best.departure - chosen.departure);
    return d < b || (d === b && c.departure < best.departure) ? c : best;
  }, null);
  const candidate = nearest('clear') || (chosen.level === 'postpone' ? nearest('some') : null);
  return candidate ? { candidate, offsetMs: candidate.departure - chosen.departure } : null;
}

const LESS_CERTAIN_DAYS = 4;
const localDate = (ms, timeZone) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(ms).map(x => [x.type, Number(x.value)]));
  return { year: p.year, month: p.month, day: p.day };
};
// Calendar days from `now` to `ms` in a zone (0 = today).
const daysAhead = (ms, now, timeZone) => {
  const a = localDate(ms, timeZone), b = localDate(now, timeZone);
  return Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / 86400000);
};
// "Sat 6:00 am", "Sat noon": a candidate departure in the start's zone, in the mockup's wording.
const dayTime = (ms, timeZone) => {
  const time = formatTime(ms, timeZone);
  return `${formatTime(ms, timeZone, { weekday: 'short' })} ${time === '12:00 pm' ? 'noon' : time}`;
};

// The button that switches to the better departure: "Leave Sat 6:00 am instead".
const switchLabel = (departure, timeZone) => `Leave ${dayTime(departure, timeZone)} instead`;

// The one weather sentence for a departure (plan 5.5, mockup wording). `better` is betterDeparture's result or null;
// `timeZone` is the start's zone; `now` decides whether the departure is far enough ahead to be less certain.
function sentence(dep, better, { timeZone, now }) {
  let text;
  if (dep.level === 'clear') text = 'Good to go. Dry roads the whole way.';
  else {
    const w = dep.worst, at = w.localTime ? ` around ${w.localTime}${w.zoneLabel ? ` ${w.zoneLabel}` : ''}` : '';
    const moment = dep.level === 'unknown' ? `No forecast yet ${w.where}${at}.` : `${w.condition} ${w.where}${at}${w.dark ? ', after dark' : ''}.`;
    let next = 'No clear time in the next five days.';
    if (better) {
      // A departure off the candidates' hours (#79) can be minutes from one: "45 minutes", "2 hours 30 minutes".
      const minutes = Math.round(Math.abs(better.offsetMs) / 60000), h = Math.floor(minutes / 60), m = minutes % 60;
      const span = [h && `${h} ${h === 1 ? 'hour' : 'hours'}`, m && `${m} ${m === 1 ? 'minute' : 'minutes'}`].filter(Boolean).join(' ');
      const when = h < 24 ? `${span} ${better.offsetMs < 0 ? 'earlier' : 'later'}`
        : dayTime(better.candidate.departure, timeZone).replace(' ', ' at ');
      next = dep.level === 'unknown' ? `Leaving ${when} is clear all the way.`
        : better.candidate.level === 'clear' ? `Leaving ${when} misses it.` : `Leaving ${when} avoids the worst of it.`;
    }
    text = `${moment} ${next}`;
  }
  if (now != null && daysAhead(dep.departure, now, timeZone) >= LESS_CERTAIN_DAYS) text += ' A forecast this far ahead is less certain.';
  return text;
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

// Stretches of route whose forecasts failed (or, given `has`, that lack something else), as mile ranges; neighbouring
// points that lack it merge into one.
function missingStretches(points, has = p => p.forecast) {
  const out = [];
  points.forEach((p, i) => {
    if (has(p)) return;
    if (i > 0 && !has(points[i - 1])) out[out.length - 1].toMile = p.mile;
    else out.push({ fromMile: p.mile, toMile: p.mile });
  });
  return out;
}

// Everything the weather area needs for one trip. `now` (ms or Date) is injected. Every candidate carries its own
// better departure, sentence and switch-button label, so the screen can show whichever the driver picks; the default
// departure is the first candidate still ahead of `now`. `departure` (ms), when given, is the one the driver chose (#79:
// "Now" or any half hour, not only a candidate): `chosen` is it, scored the same way, its better departure still one of
// the candidates.
function weatherWindow(points, { now, departure }) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const missing = missingStretches(points);
  const empty = { candidates: [], defaultDeparture: null, missing };
  if (points.every(p => !p.forecast)) return { status: 'no-forecasts', message: 'Weather forecasts are not available for this trip right now.', ...empty };
  const { departures, reason } = candidateDepartures(points, nowMs);
  if (reason) return { status: 'no-start-forecast', message: reason, ...empty };
  const timeZone = points[0].forecast.timeZone;
  const candidates = departures.map(d => scoreDeparture(points, d));
  const offer = c => {
    const better = betterDeparture(candidates, c);
    c.better = better && { departure: better.candidate.departure, level: better.candidate.level, offsetMs: better.offsetMs };
    c.sentence = sentence(c, better, { timeZone, now: nowMs });
    c.switchLabel = better ? switchLabel(better.candidate.departure, timeZone) : null;
    return c;
  };
  candidates.forEach(offer);
  const asked = Number.isFinite(departure) ? candidates.find(c => c.departure === departure) || offer(scoreDeparture(points, departure)) : null;
  return { status: 'ok', candidates, defaultDeparture: candidates.length ? candidates[0].departure : null, missing, ...(asked && { chosen: asked }) };
}

module.exports = { THRESHOLDS, NWS_ALERTS, SNOW_ICE, RAIN, scoreHour, scoreDeparture, betterDeparture, sentence, switchLabel, zonedTimeToUtc, candidateDepartures, weatherWindow, missingStretches };
