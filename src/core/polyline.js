'use strict';
// Google encoded polyline format (precision 5). Points are [lat, lng].

function decode(str) {
  const points = [];
  let index = 0, lat = 0, lng = 0;
  while (index < str.length) {
    for (const axis of [0, 1]) {
      let result = 0, shift = 0, byte;
      do {
        byte = str.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += delta; else lng += delta;
    }
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

function encodeValue(v) {
  v = v < 0 ? ~(v << 1) : v << 1;
  let out = '';
  while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
  return out + String.fromCharCode(v + 63);
}

function encode(points) {
  let out = '', pLat = 0, pLng = 0;
  for (const [lat, lng] of points) {
    const iLat = Math.round(lat * 1e5), iLng = Math.round(lng * 1e5);
    out += encodeValue(iLat - pLat) + encodeValue(iLng - pLng);
    pLat = iLat; pLng = iLng;
  }
  return out;
}

module.exports = { decode, encode };
