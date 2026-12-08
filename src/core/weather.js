'use strict';
// Weather forecasts for a planned trip (plan 5.1, 5.2): fetch each timeline point's hourly forecast from the Google Weather
// API, normalise it to the shape weatherscore.js documents, and score every candidate departure from that one fetch.
// Request and fields: docs/weather-api-notes.md. Network goes through http.js (retries, timeouts) and an injected fetch.
// Each point's active US National Weather Service alerts (row B4) come beside its forecast, as forecast.alerts.

const { createClient, ApiError } = require('./http');
const { buildTimeline } = require('./timeline');
const { weatherWindow, candidateDepartures, missingStretches } = require('./weatherscore');
const FEATURES = require('./features');

const HOURS_URL = 'https://weather.googleapis.com/v1/forecast/hours:lookup';
const PAGE_SIZE = 24, MAX_HOURS = 240; // the API's limits
const MAX_PAGES = Math.ceil(MAX_HOURS / PAGE_SIZE); // 10: no real forecast has more
const HOUR = 3600000, DAY = 24 * HOUR;
const CACHE_MS = 30 * 60000, CONCURRENCY = 6;
const KM_PER_MILE = 1.609344;
// NWS alerts (docs/weather-api-notes.md, 3): no key, a User-Agent naming the app; on a limit, retry after about 5 s.
const NWS_URL = 'https://api.weather.gov/alerts/active';
const NWS_HEADERS = Object.freeze({ 'User-Agent': 'Fuelway (github.com/bhelco1/fuelway)', Accept: 'application/geo+json' });
const NWS_TIMEOUT_MS = 15000, NWS_RETRY_MS = 5000, MAX_ALERTS = 100;
// Google resets per-day quotas at midnight Pacific time (https://docs.cloud.google.com/docs/quotas/overview).
const DAILY_LIMIT = 'Weather is not available today: the daily limit of weather requests for this app has been reached. It comes back after midnight Pacific time.';

const floorHour = ms => Math.floor(ms / HOUR) * HOUR;
// The API counts hours from the start of the current hour; this many reach the hour holding `until`, rounded up to whole
// pages: the pages cost the same, and a re-plan that makes the trip a little longer can reuse the forecast (#52).
const hoursUntil = (until, now) => Math.min(MAX_HOURS,
  Math.ceil(Math.max(1, Math.floor((until - floorHour(now)) / HOUR) + 1) / PAGE_SIZE) * PAGE_SIZE);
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
    // A 429 never shows Google's text: it names the Cloud project number (#54). The limit's period is read from that text
    // ("... Usage per day'"), because docs/weather-api-notes.md doesn't document the structured error details.
    if (e instanceof ApiError && e.status === 429) {
      if (/ per day'/.test(e.message)) {
        const err = new ApiError(DAILY_LIMIT, { status: 429 });
        err.daily = true;
        throw err;
      }
      throw new ApiError('Google says the request limit was reached. Wait a minute and try again.', { status: 429 });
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

// An NWS time as ISO UTC; null when missing or unreadable.
const isoUtc = v => {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

// An NWS alerts reply as [{ event, start, end }] (see weatherscore.js). Cancel messages and any status but Actual are left
// out. Active from onset (else effective) until ends (else expires); an alert without both times is left out.
function normaliseAlerts(data) {
  if (!data || !Array.isArray(data.features)) throw new Error('The Weather Service sent something other than a list of alerts.');
  const out = [];
  for (const f of data.features.slice(0, MAX_ALERTS)) {
    const a = (f && f.properties) || {};
    if (a.messageType === 'Cancel' || a.status !== 'Actual' || typeof a.event !== 'string') continue;
    const start = isoUtc(a.onset ?? a.effective), end = isoUtc(a.ends ?? a.expires);
    if (start && end) out.push({ event: a.event, start, end });
  }
  return out;
}

// One point's active NWS alerts. Straight through the injected fetch, never http.js: the Google key must not go to NWS.
// A 4xx other than 403 and 429 means no alerts are available there, as for a point outside the US: []. A 403 (NWS
// refusing Fuelway) throws at once: warnings must not vanish silently. A network error, timeout, unreadable reply, or
// 429 or 5xx after one retry throws.
async function fetchAlerts({ lat, lng }, { fetchImpl = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), timeoutMs = NWS_TIMEOUT_MS } = {}) {
  const url = `${NWS_URL}?point=${lat},${lng}`;
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res, data;
    try {
      res = await fetchImpl(url, { method: 'GET', headers: { ...NWS_HEADERS }, signal: controller.signal });
      if (res.ok) data = await res.json();
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) return normaliseAlerts(data);
    if (res.status === 403) throw new Error('The Weather Service refused the request (403).');
    if (res.status >= 400 && res.status < 500 && res.status !== 429) return [];
    if (attempt >= 1) throw new Error(`The Weather Service answered ${res.status}.`);
    await sleep(NWS_RETRY_MS);
  }
}

// "between mile 340 and 400, at mile 512": the stretches whose alerts couldn't be checked.
const stretchText = stretches => stretches.map(s => (Math.round(s.fromMile) === Math.round(s.toMile) ? `at mile ${Math.round(s.fromMile)}`
  : `between mile ${Math.round(s.fromMile)} and ${Math.round(s.toMile)}`)).join(', ');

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
// forecast (null where its fetch failed) carrying its NWS alerts (null where they couldn't be checked), plus
// `alertsMissing` (mile stretches whose alerts failed though their forecast came) and `alertsNote` (a sentence naming
// them, or null). Never throws for a weather failure: when no forecast arrives, status 'no-forecasts' with a plain
// message. With the weather switch off it asks nothing and returns { status: 'off' }.
// trip.departure (ISO), when set, is the departure the driver chose (#79): the result's `chosen` is it, scored. Any half hour
// up to the last candidate needs no more forecast than the candidates do, so choosing one asks nothing the cache holds.
async function weatherFor(trip, { apiKey, fetchImpl, sleep, now = Date.now(), features = FEATURES, cache = sharedCache } = {}) {
  if (features.weather !== true) return { status: 'off' };
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const points = buildTimeline(trip);
  const departure = trip.departure ? Date.parse(trip.departure) : NaN;
  const failed = error => {
    const window = weatherWindow(points.map(p => ({ ...p, forecast: null })), { now: nowMs });
    return { ...window, message: error.daily ? error.message : `${window.message} ${error.message}`, points: points.map(p => ({ ...p, forecast: null })), alertsMissing: [], alertsNote: null };
  };
  let client;
  try { client = createClient({ apiKey, fetchImpl, sleep }); } catch (e) { return failed(e); }

  // A point's forecast reaching the instant `until`: from the cache when fresh and long enough, else fetched (once, even
  // when two points round to the same place).
  const forecastAt = (p, until) => {
    const lat = roundTo(p.lat), lng = roundTo(p.lng), key = `${lat},${lng}`;
    const hit = cache.get(key, nowMs);
    // Past the API's 240 hours nothing more can be fetched, so a forecast reaching that far is long enough.
    if (hit && hit.until > Math.min(until, floorHour(nowMs) + MAX_HOURS * HOUR - 1)) return hit.forecast;
    const hours = hoursUntil(until, nowMs);
    const entry = { at: nowMs, until: floorHour(nowMs) + hours * HOUR, forecast: fetchForecast(client, { lat, lng }, { hours }) };
    cache.set(key, entry);
    entry.forecast.catch(() => cache.drop(key, entry));
    return entry.forecast;
  };
  const settle = promise => promise.then(forecast => ({ forecast }), error => ({ forecast: null, error }));

  // A point's alerts: from the cache when fresh, else asked for once (alerts don't depend on how far ahead).
  const alertsAt = p => {
    const lat = roundTo(p.lat), lng = roundTo(p.lng), key = `alerts:${lat},${lng}`;
    const hit = cache.get(key, nowMs);
    if (hit) return hit.alerts;
    const entry = { at: nowMs, alerts: fetchAlerts({ lat, lng }, { fetchImpl, sleep }) };
    cache.set(key, entry);
    entry.alerts.catch(() => cache.drop(key, entry));
    return entry.alerts;
  };
  // Forecast and alerts side by side; the alerts ride on the forecast (a copy: cached forecasts are shared).
  const pointWeather = async (p, until) => {
    const [fc, alerts] = await Promise.all([settle(forecastAt(p, until)), alertsAt(p).catch(() => null)]);
    return fc.forecast ? { forecast: { ...fc.forecast, alerts } } : fc;
  };

  // The start's zone decides the candidate departures, so it goes first. Until its zone is known, the last candidate
  // (6 pm local, four days on) is at most that far from local midnight: measure it in UTC from UTC midnight.
  const midnight = Math.floor(nowMs / DAY) * DAY;
  const start = await pointWeather(points[0], nowMs + lastDeparture('UTC', midnight) - midnight);
  // No start forecast: no departure can be scored, so the other points are not asked for.
  if (!start.forecast) return failed(start.error);
  // A chosen departure past the last candidate (none is offered) would need its own hours.
  const until = Math.max(lastDeparture(start.forecast.timeZone, nowMs), departure || 0) + trip.totalSeconds * 1000;
  const rest = await mapLimit(points.slice(1), CONCURRENCY, p => pointWeather(p, until));
  const withForecasts = [start, ...rest].map((r, i) => ({ ...points[i], forecast: r.forecast }));
  const window = weatherWindow(withForecasts, { now: nowMs, departure });
  const alertsMissing = missingStretches(withForecasts, p => !p.forecast || p.forecast.alerts !== null);
  const alertsNote = alertsMissing.length ? `Weather Service warnings couldn't be checked ${stretchText(alertsMissing)}.` : null;
  return { ...window, points: withForecasts, alertsMissing, alertsNote };
}

module.exports = { fetchForecast, fetchAlerts, weatherFor, createForecastCache, normaliseHour };
