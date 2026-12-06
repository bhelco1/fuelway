'use strict';
// Test helpers: a straight synthetic route and fake Google responses.
const { buildRoute } = require('../src/core/geo');
const { METERS_PER_MILE } = require('../src/core/geo');

// Due-east route along latitude 40; one point every ~0.53 miles.
function straightRoute(miles) {
  const lngPerMile = 1 / (69.172 * Math.cos(40 * Math.PI / 180));
  const n = Math.ceil(miles * 2);
  const pts = Array.from({ length: n + 1 }, (_, i) => [40, -111 + (i / n) * miles * lngPerMile]);
  return { route: buildRoute(pts, miles * METERS_PER_MILE), lngPerMile };
}

// A station `mile` miles along the straight route, `off` miles north of it.
function stationAt(mile, { lngPerMile, id = 'st' + mile, price = 3.5, off = 0.2, updateTime = new Date().toISOString(), type = 'REGULAR_UNLEADED' } = {}) {
  const fuelPrices = price == null ? [] : [{ type, price: { currencyCode: 'USD', units: String(Math.floor(price)), nanos: Math.round((price % 1) * 1e9) }, updateTime }];
  return { id, name: 'Station ' + mile, address: '', lat: 40 + off / 69, lng: -111 + mile * lngPerMile, fuelPrices, driveMeters: null };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

module.exports = { straightRoute, stationAt, jsonResponse };
