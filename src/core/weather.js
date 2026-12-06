'use strict';
// Weather forecasts for a planned trip (plan 5.1, 5.2): fetch each timeline point's hourly forecast from the Google Weather
// API, normalise it to the shape weatherscore.js documents, and score every candidate departure from that one fetch.
// Request and fields: docs/weather-api-notes.md. Network goes through http.js (retries, timeouts) and an injected fetch.

const { createClient, ApiError } = require('./http');
const { buildTimeline } = require('./timeline');
const { weatherWindow, candidateDepartures } = require('./weatherscore');
const FEATURES = require('./features');

const HOURS_URL = 'https://weather.googleapis.com/v1/forecast/hours:lookup';
const PAGE_SIZE = 24, MAX_HOURS = 240; // the API's limits
const MAX_PAGES = Math.ceil(MAX_HOURS / PAGE_SIZE); // 10: no real forecast has more
const HOUR = 3600000, DAY = 24 * HOUR;
const CACHE_MS = 30 * 60000, CONCURRENCY = 6;
const KM_PER_MILE = 1.609344;

const floorHour = ms => Math.floor(ms / HOUR) * HOUR;
// The API counts hours from the start of the current hour; this many reach the hour holding `until`.
const hoursUntil = (until, now) => Math.min(MAX_HOURS, Math.max(1, Math.floor((until - floorHour(now)) / HOUR) + 1));
const lastDeparture = (timeZone, now) => candidateDepartures([{ forecast: { timeZone } }], now).departures.at(-1);

// A value in the units the API says it used, in imperial; a value with no unit is in the units asked for (IMPERIAL);
// an unknown unit gives null rather than a guess.
const round2 = v => Math.round(v * 100) / 100;
const convert = (factors, value, unit) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const to = unit == null ? (v => v) : factors[unit];
  return to ? round2(to(value)) : null;
};
const SPEED = { MILES_PER_HOUR: v => v, KILOMETERS_PER_HOUR: v => v / KM_PER_MILE };
const DISTANCE = { MILES: v => v, KILOMETERS: v => v / KM_PER_MILE };
const TEMPERATURE = { FAHRENHEIT: v => v, CELSIUS: v => v * 9 / 5 + 32 };
const orNull = v => (v == null ? null : v);

function normaliseHour(h) {
  const precip = (h.precipitation && h.precipitation.probability) || {};
  const gust = (h.wind && h.wind.gust) || {}, vis = h.visibility || {}, temp = h.temperature || {};
  const desc = h.weatherCondition && h.weatherCondition.description;
  return {
    start: h.interval && h.interval.startTime, end: h.interval && h.interval.endTime,
    precipType: orNull(precip.type), precipPercent: orNull(precip.percent), thunderPercent: orNull(h.thunderstormProbability),
    gustMph: convert(SPEED, gust.value, gust.unit), visibilityMiles: convert(DISTANCE, vis.distance, vis.unit),
    condition: orNull(desc && desc.text), tempF: convert(TEMPERATURE, temp.degrees, temp.unit),
  };
}

// http.js's 403 wording names Places and Routes; for weather, name the Weather API (keeping Google's own detail).
async function lookup(client, params) {
  try {
    return await client.get(HOURS_URL, params);
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) {
      const detail = /\(([^]*)\)$/.exec(e.message);
      throw new ApiError('Google refused the weather request. Make sure the Weather API is enabled for your key and billing is turned on.'
        + (detail ? ` (${detail[1]})` : ''), { status: 403 });
    }
    throw e;
  }
}

// One point's hourly forecast, `hours` long, 24 hours a page, following nextPageToken. Normalised (see weatherscore.js).
async function fetchForecast(client, { lat, lng }, { hours }) {
  const params = { 'location.latitude': lat, 'location.longitude': lng, hours, pageSize: PAGE_SIZE, unitsSystem: 'IMPERIAL' };
  const out = { timeZone: null, hours: [] };
  let token = null;
  // Never more pages than the hours asked for need (at most 10); a reply that still offers more fails the point.
  for (let page = 0; page < Math.min(MAX_PAGES, Math.ceil(hours / PAGE_SIZE)); page++) {
    const data = await lookup(client, token ? { ...params, pageToken: token } : params);
    out.timeZone = out.timeZone || (data.timeZone && data.timeZone.id) || null;
    out.hours.push(...(data.forecastHours || []).map(normaliseHour));
    token = data.nextPageToken;
    if (!token) break;
  }
  if (token) throw new ApiError('The weather service kept offering more forecast pages than were asked for.');
  // Local times come only from the forecast's zone (plan 5.1); a forecast without one can't be shown.
  if (!out.timeZone) throw new ApiError('The weather forecast came back without a time zone.');
  return out;
}

// Forecasts kept in memory for 30 minutes, keyed by point. `now` is passed in so tests control time.
function createForecastCache({ ttlMs = CACHE_MS } = {}) {
  const entries = new Map();
  return {
    get(key, now) {
      const e = entries.get(key);
      return e && now - e.at < ttlMs ? e : null;
    },
    set(key, entry) { entries.set(key, entry); },
    drop(key, entry) { if (entries.get(key) === entry) entries.delete(key); },
  };
}
const sharedCache = createForecastCache();

// Points are rounded to 0.01° (about 1 km): a re-plan with nearly the same points reuses their forecasts.
const roundTo = v => Math.round(v * 100) / 100;

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Everything the weather area needs for one planned trip: weatherWindow's result plus the timeline points, each with its
// forecast (null where its fetch failed). Never throws for a weather failure: when no forecast arrives, status
// 'no-forecasts' with a plain message. With the weather switch off it asks nothing and returns { status: 'off' }.
async function weatherFor(trip, { apiKey, fetchImpl, sleep, now = Date.now(), features = FEATURES, cache = sharedCache } = {}) {
  if (features.weather !== true) return { status: 'off' };
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const points = buildTimeline(trip);
  const failed = error => {
    const window = weatherWindow(points.map(p => ({ ...p, forecast: null })), { now: nowMs });
    return { ...window, message: `${window.message} ${error.message}`, points: points.map(p => ({ ...p, forecast: null })) };
  };
  let client;
  try { client = createClient({ apiKey, fetchImpl, sleep }); } catch (e) { return failed(e); }

  // A point's forecast reaching the instant `until`: from the cache when fresh and long enough, else fetched (once, even
  // when two points round to the same place).
  const forecastAt = (p, until) => {
    const lat = roundTo(p.lat), lng = roundTo(p.lng), key = `${lat},${lng}`;
    const hit = cache.get(key, nowMs);
    if (hit && hit.until > until) return hit.forecast;
    const hours = hoursUntil(until, nowMs);
    const entry = { at: nowMs, until: floorHour(nowMs) + hours * HOUR, forecast: fetchForecast(client, { lat, lng }, { hours }) };
    cache.set(key, entry);
    entry.forecast.catch(() => cache.drop(key, entry));
    return entry.forecast;
  };
  const settle = promise => promise.then(forecast => ({ forecast }), error => ({ forecast: null, error }));

  // The start's zone decides the candidate departures, so it goes first. Until its zone is known, the last candidate
  // (6 pm local, four days on) is at most that far from local midnight: measure it in UTC from UTC midnight.
  const midnight = Math.floor(nowMs / DAY) * DAY;
  const start = await settle(forecastAt(points[0], nowMs + lastDeparture('UTC', midnight) - midnight));
  // No start forecast: no departure can be scored, so the other points are not asked for.
  if (!start.forecast) return failed(start.error);
  const until = lastDeparture(start.forecast.timeZone, nowMs) + trip.totalSeconds * 1000;
  const rest = await mapLimit(points.slice(1), CONCURRENCY, p => settle(forecastAt(p, until)));
  const withForecasts = [start, ...rest].map((r, i) => ({ ...points[i], forecast: r.forecast }));
  const window = weatherWindow(withForecasts, { now: nowMs });
  return { ...window, points: withForecasts };
}

module.exports = { fetchForecast, weatherFor, createForecastCache, normaliseHour };
