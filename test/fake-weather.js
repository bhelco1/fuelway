'use strict';
// A fake Google Weather API (forecast.hours:lookup), shaped from docs/weather-api-notes.md: GET, `key=` query parameter,
// `location.latitude`/`location.longitude`, `hours` 1-240, `pageSize` 1-24, `pageToken`/`nextPageToken`, `unitsSystem`.
// Hour 1 starts at the start of the current hour. Records every request; can fail chosen points; can answer in metric.
// Also a fake NWS alerts endpoint (docs/weather-api-notes.md, 3): GET https://api.weather.gov/alerts/active?point=lat,lon,
// GeoJSON FeatureCollection of alerts; refuses a request without a User-Agent (403) or with a malformed point (400).
// Its requests are recorded apart from Google's, in calls.nws ({ url, headers }).
const { jsonResponse } = require('./helpers');

const HOST = 'weather.googleapis.com', PATH = '/v1/forecast/hours:lookup', HOUR = 3600000;
const NWS_HOST = 'api.weather.gov', NWS_PATH = '/alerts/active', NWS_POINT = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;
const KM_PER_MILE = 1.609344;

// Imperial weather for one hour; `weather` overrides it per point and hour.
const CLEAR = { precipType: 'NONE', precipPercent: 0, thunderPercent: 0, gustMph: 10, visibilityMiles: 10, tempF: 40, condition: 'Clear' };

// now: ms, the provider's clock. fail({ lat, lng }, page) → an HTTP status, 'network', or nothing to answer normally.
// metric: answer in metric units whatever was asked (the docs disagree on the units parameter's name).
// endless: always offer a next page, like a broken server.
// alerts({ lat, lng }) → the alerts' `properties` at a point (default none); alertsFail({ lat, lng }, attempt) → an HTTP
// status, 'network', 'garbage' (a 200 that isn't a FeatureCollection), or nothing to answer normally.
function fakeWeather({ now, timeZone = 'America/Denver', metric = false, fail = () => null, weather = () => ({}), endless = false,
  alerts = () => [], alertsFail = () => null } = {}) {
  const calls = { urls: [], pages: [], headers: [], inFlight: 0, maxInFlight: 0, nws: [], nwsInFlight: 0, nwsMaxInFlight: 0 };
  const nwsFetch = async (u, opts) => {
    const headers = opts.headers || {};
    calls.nws.push({ url: u.toString(), headers });
    calls.nwsInFlight++; calls.nwsMaxInFlight = Math.max(calls.nwsMaxInFlight, calls.nwsInFlight);
    try {
      await new Promise(r => setImmediate(r));
      if (u.pathname !== NWS_PATH || (opts.method || 'GET') !== 'GET') return jsonResponse(404, { title: 'Not Found' });
      if (!Object.keys(headers).some(k => k.toLowerCase() === 'user-agent')) return jsonResponse(403, { title: 'Forbidden' });
      const m = NWS_POINT.exec(u.searchParams.get('point') || '');
      if (!m || [...u.searchParams.keys()].some(k => k !== 'point')) return jsonResponse(400, { title: 'Bad Request' });
      const where = { lat: Number(m[1]), lng: Number(m[2]) };
      const attempt = calls.nws.filter(c => c.url === u.toString()).length - 1;
      const failure = alertsFail(where, attempt);
      if (failure === 'network') throw new TypeError('fetch failed');
      if (failure === 'garbage') return jsonResponse(200, { title: 'Not alerts' });
      if (failure) return jsonResponse(failure, { title: `Fake failure ${failure}` });
      return jsonResponse(200, { type: 'FeatureCollection', features: alerts(where).map(properties => ({ type: 'Feature', geometry: null, properties })) });
    } finally {
      calls.nwsInFlight--;
    }
  };
  const fetchImpl = async (url, opts = {}) => {
    if (new URL(url).hostname === NWS_HOST) return nwsFetch(new URL(url), opts);
    calls.urls.push(String(url));
    calls.headers.push(opts.headers || {});
    calls.inFlight++; calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight);
    try {
      await new Promise(r => setImmediate(r));
      const u = new URL(url), q = u.searchParams;
      if (u.hostname !== HOST || u.pathname !== PATH || (opts.method || 'GET') !== 'GET' || opts.body !== undefined) return jsonResponse(404, { error: { message: 'Not found' } });
      if (!q.get('key')) return jsonResponse(403, { error: { message: 'The request is missing a valid API key.' } });
      const lat = Number(q.get('location.latitude')), lng = Number(q.get('location.longitude'));
      const hours = Number(q.get('hours') ?? 240), pageSize = Number(q.get('pageSize') ?? 24);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(hours >= 1 && hours <= 240) || !(pageSize >= 1 && pageSize <= 24)) {
        return jsonResponse(400, { error: { message: 'Invalid argument.' } });
      }
      // A page token is only good for the same request it came from.
      const same = `${lat},${lng},${hours},${pageSize}`;
      let page = 0;
      if (q.has('pageToken')) {
        const [at, ...req] = q.get('pageToken').split('|');
        if (req.join('|') !== same) return jsonResponse(400, { error: { message: 'Invalid page token.' } });
        page = Number(at);
      }
      calls.pages.push({ lat, lng, hours, pageSize, page, units: q.get('unitsSystem') });
      const failure = fail({ lat, lng }, page);
      if (failure === 'network') throw new TypeError('fetch failed');
      if (failure) return jsonResponse(failure, { error: { message: `Fake failure ${failure}` } });
      const from = Math.floor(now / HOUR) * HOUR;
      const first = page * pageSize, last = Math.min(hours, first + pageSize);
      const forecastHours = [];
      for (let i = first; i < last; i++) forecastHours.push(hourJson({ ...CLEAR, ...weather({ lat, lng }, i) }, from + i * HOUR, metric));
      return jsonResponse(200, {
        forecastHours, timeZone: { id: timeZone },
        ...((endless || last < hours) && { nextPageToken: `${page + 1}|${same}` }),
      });
    } finally {
      calls.inFlight--;
    }
  };
  return { calls, fetchImpl };
}

function hourJson(h, startMs, metric) {
  return {
    interval: { startTime: new Date(startMs).toISOString(), endTime: new Date(startMs + HOUR).toISOString() },
    weatherCondition: { type: 'CLEAR', description: { text: h.condition, languageCode: 'en' } },
    temperature: metric ? { degrees: (h.tempF - 32) * 5 / 9, unit: 'CELSIUS' } : { degrees: h.tempF, unit: 'FAHRENHEIT' },
    precipitation: { probability: { percent: h.precipPercent, type: h.precipType } },
    thunderstormProbability: h.thunderPercent,
    wind: { gust: metric ? { value: h.gustMph * KM_PER_MILE, unit: 'KILOMETERS_PER_HOUR' } : { value: h.gustMph, unit: 'MILES_PER_HOUR' } },
    visibility: metric ? { distance: h.visibilityMiles * KM_PER_MILE, unit: 'KILOMETERS' } : { distance: h.visibilityMiles, unit: 'MILES' },
    isDaytime: true,
  };
}

// Pages of one chain: every recorded page for a location, in order.
const pagesAt = (calls, { lat, lng }) => calls.pages.filter(p => p.lat === lat && p.lng === lng);

// One NWS alert's properties, as the API sends them; `over` replaces any field.
const nwsAlert = (event, over = {}) => ({ event, severity: 'Severe', messageType: 'Alert', status: 'Actual', onset: null, ends: null,
  effective: '2026-12-07T00:00:00-07:00', expires: '2026-12-09T00:00:00-07:00', ...over });

module.exports = { fakeWeather, pagesAt, nwsAlert, CLEAR, HOST, NWS_HOST };
