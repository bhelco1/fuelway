'use strict';
// Send to phone: Google Maps links that carry the fuel stops.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRouteLinks, MAX_URL, MAX_STOPS_PER_LINK, QR_FRIENDLY_LENGTH } = require('../src/core/routelink');

const from = { lat: 40.2338, lng: -111.6585, placeId: 'PROVO' };
const to = { lat: 44.6365, lng: -123.1059, placeId: 'ALBANY' };
const stop = (n, extra = {}) => ({ lat: 41 + n * 0.5, lng: -112 - n, id: 'ST' + n, name: 'Gas ' + n, ...extra });
const params = url => new URL(url).searchParams;

test('send to phone: one link holds start, destination and the stops in order', () => {
  const links = buildRouteLinks({ from, to, stops: [stop(1), stop(2)] });
  assert.equal(links.length, 1);
  assert.equal(links[0].label, 'Whole trip');
  assert.ok(links[0].url.startsWith('https://www.google.com/maps/dir/?api=1&'));
  const p = params(links[0].url);
  assert.equal(p.get('origin'), '40.23380,-111.65850');
  assert.equal(p.get('origin_place_id'), 'PROVO');
  assert.equal(p.get('destination'), '44.63650,-123.10590');
  assert.equal(p.get('destination_place_id'), 'ALBANY');
  assert.equal(p.get('waypoints'), '41.50000,-113.00000|42.00000,-114.00000', 'stops in trip order');
  assert.equal(p.get('waypoint_place_ids'), 'ST1|ST2', 'names match the stops one-for-one');
  assert.equal(p.get('travelmode'), 'driving');
  // Names and trip-wide stop numbers for the printed sheet.
  assert.deepEqual(links[0].stops.map(s => [s.number, s.name]), [[1, 'Gas 1'], [2, 'Gas 2']]);
  assert.equal(links[0].start.number, null); assert.equal(links[0].end.number, null, 'start and destination are not numbered stops');
});

test('send to phone: missing place IDs are left out instead of mismatching stops', () => {
  const gpsStart = { lat: 40.25, lng: -111.65 }; // "Current location" has no place ID
  const p = params(buildRouteLinks({ from: gpsStart, to, stops: [stop(1), stop(2, { id: undefined })] })[0].url);
  assert.equal(p.has('origin_place_id'), false);
  assert.equal(p.get('origin'), '40.25000,-111.65000');
  assert.equal(p.has('waypoint_place_ids'), false, 'not every stop has an ID, so none are sent');
  assert.equal(p.get('waypoints').split('|').length, 2);
  const noStops = params(buildRouteLinks({ from, to, stops: [] })[0].url);
  assert.equal(noStops.has('waypoints'), false);
});

test('send to phone: 9 stops per link by default; more splits into chained parts that cover every stop', () => {
  assert.equal(MAX_STOPS_PER_LINK, 9);
  const nine = buildRouteLinks({ from, to, stops: Array.from({ length: 9 }, (_, i) => stop(i + 1)) });
  assert.equal(nine.length, 1, '9 stops fit one link');
  assert.equal(params(nine[0].url).get('waypoints').split('|').length, 9);
  // Splitting logic, shown with a limit of 3 to keep the example small.
  const stops = Array.from({ length: 8 }, (_, i) => stop(i + 1));
  const links = buildRouteLinks({ from, to, stops }, { maxWaypoints: 3 });
  assert.deepEqual(links.map(l => l.label), ['Part 1 of 3: start → stop 4', 'Part 2 of 3: stop 4 → stop 8', 'Part 3 of 3: stop 8 → destination']);
  const legs = links.map(l => params(l.url));
  legs.forEach(p => assert.ok((p.get('waypoints') || '').split('|').filter(Boolean).length <= 3, 'never more than 3 waypoints'));
  for (let i = 1; i < legs.length; i++) assert.equal(legs[i].get('origin'), legs[i - 1].get('destination'), 'each part starts where the last ended');
  assert.deepEqual(links.map(l => [l.start.number, l.stops.map(s => s.number), l.end.number]), [[null, [1, 2, 3], 4], [4, [5, 6, 7], 8], [8, [], null]], 'numbers match the fuel plan across parts');
  const visited = legs.flatMap(p => [...(p.get('waypoint_place_ids') || '').split('|').filter(Boolean), p.get('destination_place_id')]);
  assert.deepEqual(visited.filter(id => id.startsWith('ST')), stops.map(s => s.id), 'every fuel stop appears exactly once');
  assert.equal(legs.at(-1).get('destination_place_id'), 'ALBANY');
});

test('send to phone: long links drop station IDs to stay scannable; odd IDs are encoded safely', () => {
  const stops = Array.from({ length: 25 }, (_, i) => stop(i + 1, { id: 'ChIJ' + 'x'.repeat(23) + i + '&?' }));
  const links = buildRouteLinks({ from, to, stops });
  assert.equal(links.length, 3, '25 stops -> 9 + 9 + 7');
  links.forEach(l => {
    assert.ok(l.url.length < MAX_URL, `length ${l.url.length}`);
    assert.ok(params(l.url).get('waypoints').split('|').length <= 9);
    assert.ok(l.url.length <= QR_FRIENDLY_LENGTH || !params(l.url).has('waypoint_place_ids'), 'long link without station IDs');
  });
  assert.equal(params(links[0].url).has('waypoint_place_ids'), false, '9 long IDs would make a dense QR code');
  const short = buildRouteLinks({ from, to, stops: stops.slice(0, 2) })[0].url;
  assert.ok(short.length <= QR_FRIENDLY_LENGTH);
  assert.equal(params(short).get('waypoint_place_ids').split('|')[0], 'ChIJ' + 'x'.repeat(23) + '0&?', 'short link keeps IDs, special characters encoded');
  assert.equal(params(short).get('travelmode'), 'driving', 'nothing after the IDs got swallowed');
});
