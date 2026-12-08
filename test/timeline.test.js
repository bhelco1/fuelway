'use strict';
// Weather timeline (plan 5.1): sample points, arrival times with stop time included, dark/light, place labels.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTimeline, positionAt, stoppedAt, placeLabel, atDeparture, isDark, formatTime, zoneAt, zoneLabel, zoneTag } = require('../src/core/timeline');
const { planFullTrip } = require('../src/core/trip');
const { straightRoute } = require('./helpers');
const { INPUT, fakeGoogle } = require('./fake-google');

// A planner-shaped result on a straight route: fuel stops at the given miles, 60 mph, 15 min per stop.
function fakeTrip(miles, stopMiles, stopFields = {}) {
  const { route } = straightRoute(miles);
  let t = 0, prev = 0;
  const stops = stopMiles.map((mile, i) => {
    const legSeconds = (mile - prev) * 60; t += legSeconds; prev = mile;
    const s = { mile, routeMile: mile, lat: 40, lng: route.points[Math.round(mile * 2)]?.[1] ?? -111, name: 'Chevron', address: '', legSeconds, arriveAfterSeconds: t, ...stopFields[i] };
    t += 15 * 60; return s;
  });
  const finalLegSeconds = (miles - prev) * 60;
  return {
    points: route.points, routeMiles: miles, stops, stopMinutes: 15, finalLegSeconds, totalSeconds: t + finalLegSeconds,
    from: { name: 'Provo', address: 'Provo, UT, USA', lat: 40, lng: -111 }, to: { name: 'Albany, OR', address: 'Albany, OR, USA', lat: 40, lng: -100 },
  };
}

test('timeline: ~50-mile spacing, stops and ends included, capped at 30 on long routes; unnamed points labelled from the place behind', () => {
  const tl = buildTimeline(fakeTrip(400, [197], [{ address: '1 Main St, Boise, ID 83702, USA' }]));
  assert.deepEqual(tl.map(p => p.kind), ['start', 'sample', 'sample', 'sample', 'fuel', 'sample', 'sample', 'sample', 'sample', 'destination']);
  assert.deepEqual(tl.filter(p => p.kind === 'sample').map(p => p.mile), [50, 100, 150, 200, 250, 300, 350]);
  assert.ok(tl.every(p => (p.kind === 'sample') === (p.name === undefined)), 'only sample points lack a name');
  assert.deepEqual(tl.map((_, i) => placeLabel(tl, i)), ['Provo', '50 mi past Provo, UT', '100 mi past Provo, UT', '150 mi past Provo, UT', 'near Boise, ID',
    'near Boise, ID', '53 mi past Boise, ID', '103 mi past Boise, ID', '153 mi past Boise, ID', 'Albany, OR']);
  // A stop whose address gives no town goes by its name as given; nothing named behind falls back to the mile.
  const bare = buildTimeline(fakeTrip(120, [60]));
  assert.deepEqual([60, 100].map(m => placeLabel(bare, bare.findIndex(p => p.mile === m && p.kind !== 'start'))), ['Chevron', '40 mi past Chevron']);
  assert.equal(placeLabel([{ kind: 'sample', mile: 240.4 }], 0), 'mile 240');

  const long = buildTimeline(fakeTrip(3000, [250, 500, 750, 1000]));
  assert.equal(long.length, 30);
  const s = long.filter(p => p.kind === 'sample').map(p => p.mile);
  assert.equal(s.length, 24);
  assert.ok(Math.abs(s[1] - s[0] - 3000 / 25) < 1e-9, `widened spacing ${s[1] - s[0]}`);
  assert.ok(long.every((p, i) => i === 0 || p.mile >= long[i - 1].mile), 'in route order');
});

test('timeline: arrival = departure + driving + time at earlier fuel stops', async () => {
  const trip = await planFullTrip(INPUT, { apiKey: 'k', fetchImpl: fakeGoogle().fetchImpl });
  const tl = buildTimeline(trip);
  const fuel = tl.filter(p => p.kind === 'fuel');
  assert.deepEqual(fuel.map(p => p.secondsFromStart), trip.stops.map(s => s.arriveAfterSeconds));
  assert.equal(tl.at(-1).secondsFromStart, trip.totalSeconds);
  const [a, b] = trip.stops, after = tl.find(p => p.kind === 'sample' && p.mile > a.routeMile && p.mile < b.routeMile);
  const leave = a.arriveAfterSeconds + 15 * 60;
  assert.ok(Math.abs(after.secondsFromStart - (leave + b.legSeconds * (after.mile - a.routeMile) / (b.routeMile - a.routeMile))) < 1e-6, 'includes the 15 min at stop 1');
  assert.ok(tl.every((p, i) => i === 0 || p.secondsFromStart >= tl[i - 1].secondsFromStart));

  // Route miles (#32): a leg that is only a detour (the next stop at the same route mile) is driven in place, not a stop.
  const detour = fakeTrip(400, [197, 197]), [s1, s2] = detour.stops;
  Object.assign(s2, { legSeconds: 600, arriveAfterSeconds: s2.arriveAfterSeconds + 600 }); detour.totalSeconds += 600;
  assert.deepEqual([s1.arriveAfterSeconds + 60, s1.arriveAfterSeconds + 15 * 60 + 300, s2.arriveAfterSeconds + 60].map(t => positionAt(detour, t)?.mile ?? null), [null, 197, null]);
  assert.deepEqual([s1.arriveAfterSeconds + 60, s1.arriveAfterSeconds + 15 * 60 + 300, s2.arriveAfterSeconds + 60].map(t => stoppedAt(detour, t)?.stop ?? null), [0, null, 1]);
  // Stopped (#71) is exactly when not driving between leaving and arriving: from just after arriving at a stop to leaving it.
  assert.deepEqual([a.arriveAfterSeconds, a.arriveAfterSeconds + 1, leave, leave + 1].map(t => [!!positionAt(trip, t), stoppedAt(trip, t)?.stop ?? null]),
    [[true, null], [false, 0], [false, 0], [true, null]]);
  assert.deepEqual(stoppedAt(trip, leave), { mile: a.routeMile, lat: a.lat, lng: a.lng, stop: 0, leaves: leave });
  for (let t = 60; t <= trip.totalSeconds; t += 60) assert.ok(!positionAt(trip, t) !== !stoppedAt(trip, t), `one of driving or stopped at ${t} s`);
  assert.deepEqual([0, -60, trip.totalSeconds + 1].map(t => stoppedAt(trip, t)), [null, null, null], 'before leaving and after arriving: neither');

  const dep = Date.parse('2026-12-06T16:00:00Z');
  for (const d of [dep, new Date(dep)]) assert.deepEqual(atDeparture(tl, d).map(p => p.arrival), tl.map(p => dep + p.secondsFromStart * 1000));
});

test('timeline: dark before sunrise and after sunset, and local clock time per zone', () => {
  // Expected times come from a different method than the code under test: the US Naval Observatory "Almanac for Computers"
  // (1990) sunrise/sunset algorithm, zenith 90.833°, run separately: Denver 2026-12-21 14:17.4 / 23:38.7 UTC (7:17 am / 4:39 pm MST);
  // Portland 2026-06-21 12:21.8 / 04:03.1 UTC next day (5:22 am / 9:03 pm PDT). Checked against the USNO API
  // (aa.usno.navy.mil/api/rstt/oneday) on 2026-12-05: Denver 14:18 / 23:39 UTC, Portland 12:22 / 04:03 UTC, within a minute.
  // Tolerance ±3 minutes.
  const cases = [
    { lat: 39.7392, lng: -104.9903, rise: '2026-12-21T14:17:24Z', set: '2026-12-21T23:38:42Z' },
    { lat: 45.5152, lng: -122.6784, rise: '2026-06-21T12:21:48Z', set: '2026-06-22T04:03:06Z' },
  ];
  const m3 = 3 * 60000;
  for (const { lat, lng, rise, set } of cases) {
    const r = Date.parse(rise), s = Date.parse(set);
    assert.deepEqual([r - m3, r + m3, s - m3, s + m3, r - 6 * 3600000].map(t => isDark(t, lat, lng)), [true, false, false, true, true], `${rise} / ${set}`);
  }
  const t = Date.parse('2026-12-21T23:39:00Z');
  assert.equal(formatTime(t, 'America/Denver'), '4:39 pm');
  assert.equal(formatTime(new Date(t), 'America/Los_Angeles'), '3:39 pm');
});

test('timeline: a spot on the route takes the zone of the nearest point, by mile or trip time; a label only where its offset differs from the start\'s (5.7)', () => {
  // Los Angeles to New York shape: a zone per point, the third point's forecast failed (no zone).
  const LA = 'America/Los_Angeles', DEN = 'America/Denver', CHI = 'America/Chicago', NY = 'America/New_York';
  const pts = [
    { mile: 0, secondsFromStart: 0, timeZone: LA }, { mile: 300, secondsFromStart: 5 * 3600, forecast: { timeZone: DEN } },
    { mile: 500, secondsFromStart: 8 * 3600 }, { mile: 1000, secondsFromStart: 16 * 3600, timeZone: CHI },
    { mile: 2400, secondsFromStart: 40 * 3600, timeZone: NY },
  ];
  assert.deepEqual([0, 140, 160, 500, 640, 660, 1699, 1701, 9999].map(mile => zoneAt(pts, { mile })), [LA, LA, DEN, DEN, DEN, CHI, CHI, NY, NY],
    'nearest by mile; the point with no zone is skipped (its spot takes the nearest zone)');
  assert.deepEqual([0, 2.4, 2.6, 10.4, 10.6, 28.1].map(h => zoneAt(pts, { seconds: h * 3600 })), [LA, LA, DEN, DEN, CHI, NY], 'nearest by trip time');
  assert.equal(zoneAt([{ mile: 0, secondsFromStart: 0 }], { mile: 0 }), null, 'no forecast: no zone');

  const winter = Date.parse('2026-12-07T19:00:00Z'), summer = Date.parse('2026-07-07T19:00:00Z');
  assert.deepEqual([LA, DEN, CHI, NY].map(z => zoneLabel(winter, z)), ['PST', 'MST', 'CST', 'EST'], 'US zones by their short names');
  assert.deepEqual([LA, DEN, CHI, NY].map(z => zoneLabel(summer, z)), ['PDT', 'MDT', 'CDT', 'EDT']);
  assert.deepEqual(['Asia/Tokyo', 'Europe/London'].map(z => zoneLabel(summer, z)), ['GMT+9', 'GMT+1'], 'elsewhere, the offset');
  assert.deepEqual([LA, DEN, CHI, NY].map(z => zoneTag(winter, z, LA)), [null, 'MST', 'CST', 'EST'], 'the start\'s zone unlabelled');
  assert.equal(zoneTag(winter, 'America/Phoenix', DEN), null, 'Arizona in winter keeps Mountain\'s offset: no label');
  assert.equal(zoneTag(summer, 'America/Phoenix', DEN), 'MST', 'in summer it is an hour behind: labelled');
});
