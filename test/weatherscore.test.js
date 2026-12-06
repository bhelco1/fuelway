'use strict';
// Weather scoring (plan 5.2) on fixture forecasts: the threshold table, dark escalation, worst moment, unknown hours,
// candidate departures (past, DST, time zones), best window, and partial or total forecast failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreHour, scoreDeparture, candidateDepartures, weatherWindow } = require('../src/core/weatherscore');

const H = 3600000;
// A normalised forecast: `count` one-hour slots from `startIso`, clear unless `at(i)` returns fields for hour i.
function forecast(timeZone, startIso, count = 120, at = () => ({})) {
  const t0 = Date.parse(startIso);
  return { timeZone, hours: Array.from({ length: count }, (_, i) => ({
    start: new Date(t0 + i * H).toISOString(), end: new Date(t0 + (i + 1) * H).toISOString(),
    precipType: 'NONE', precipPercent: 0, thunderPercent: 0, gustMph: 10, visibilityMiles: 10, condition: 'CLEAR', ...at(i, t0 + i * H) })) };
}
// Timeline-shaped points (Provo, UT area, Mountain time, then Oregon, Pacific time), each with a forecast.
const DEN = 'America/Denver', LA = 'America/Los_Angeles';
function points(fc = () => forecast(DEN, '2026-12-07T00:00:00Z')) {
  const base = [
    { kind: 'start', name: 'Provo, UT', town: 'Provo, UT', lat: 40.23, lng: -111.66, mile: 0, secondsFromStart: 0 },
    { kind: 'sample', lat: 41.5, lng: -113, mile: 100, secondsFromStart: 1.5 * 3600 },
    { kind: 'fuel', name: 'Chevron', address: '1200 W Main St, Boise, ID 83702, USA', town: 'Boise, ID', lat: 43.6, lng: -116.2, mile: 340, secondsFromStart: 5.5 * 3600 },
    { kind: 'sample', lat: 44, lng: -117.5, mile: 400, secondsFromStart: 6.5 * 3600 },
    { kind: 'sample', lat: 45.5, lng: -122.7, mile: 700, secondsFromStart: 11.5 * 3600 },
    { kind: 'destination', name: 'Albany, OR', town: 'Albany, OR', lat: 44.63, lng: -123.1, mile: 770, secondsFromStart: 12.5 * 3600 },
  ];
  return base.map((p, i) => ({ ...p, forecast: fc(p, i) }));
}

test('weatherscore: threshold table boundaries (5.2)', () => {
  const cases = [
    [{ precipType: 'RAIN', precipPercent: 49 }, 'clear'], [{ precipType: 'RAIN', precipPercent: 50 }, 'some', 'Rain'],
    [{ precipType: 'LIGHT_RAIN', precipPercent: 50 }, 'some', 'Light rain'], [{ precipType: 'HEAVY_RAIN', precipPercent: 90 }, 'some', 'Heavy rain'],
    [{ precipType: 'PRECIPITATION_TYPE_HAIL', precipPercent: 50 }, 'some', 'Hail'], [{ precipType: 'PRECIPITATION_TYPE_HAIL', precipPercent: 49 }, 'clear'],
    [{ precipType: 'SNOW', precipPercent: 19 }, 'clear'], [{ precipType: 'SNOW', precipPercent: 20 }, 'some', 'Snow'],
    [{ precipType: 'SNOW', precipPercent: 49 }, 'some'], [{ precipType: 'SNOW', precipPercent: 50 }, 'postpone', 'Snow'],
    [{ precipType: 'RAIN_AND_SNOW', precipPercent: 50 }, 'postpone', 'Rain and snow'], [{ precipType: 'SLEET', precipPercent: 50 }, 'postpone', 'Sleet'],
    [{ precipType: 'FREEZING_RAIN', precipPercent: 50 }, 'postpone', 'Freezing rain'], [{ precipType: 'FREEZING_RAIN', precipPercent: 20 }, 'some'],
    [{ precipType: 'NONE', precipPercent: 90 }, 'clear'],
    [{ gustMph: 34 }, 'clear'], [{ gustMph: 35 }, 'some', 'Wind gusts 35 mph'], [{ gustMph: 49 }, 'some'], [{ gustMph: 50 }, 'postpone', 'Wind gusts 50 mph'],
    [{ visibilityMiles: 1 }, 'clear'], [{ visibilityMiles: 0.99 }, 'some', 'Low visibility'], [{ visibilityMiles: 0.25 }, 'some'], [{ visibilityMiles: 0.24 }, 'postpone'],
    [{ thunderPercent: 39 }, 'clear'], [{ thunderPercent: 40 }, 'some', 'Thunderstorms'],
    [{ precipType: 'RAIN', precipPercent: 80, gustMph: 55 }, 'postpone', 'Wind gusts 55 mph'],
    [{ precipType: null, precipPercent: null, thunderPercent: null, gustMph: null, visibilityMiles: null }, 'clear'],
  ];
  for (const [fields, level, condition] of cases) {
    const got = scoreHour({ precipType: 'NONE', precipPercent: 0, thunderPercent: 0, gustMph: 0, visibilityMiles: 10, ...fields }, false);
    assert.equal(got.level, level, JSON.stringify(fields));
    if (condition) assert.equal(got.condition, condition, JSON.stringify(fields));
  }
  assert.equal(scoreHour(null, false).level, 'unknown');
});

test('weatherscore: a snow or ice "some weather" hour after dark becomes postpone; other conditions do not', () => {
  const snow = { precipType: 'SNOW', precipPercent: 30 }, ice = { precipType: 'FREEZING_RAIN', precipPercent: 25 };
  assert.deepEqual([scoreHour(snow, false).level, scoreHour(snow, true).level, scoreHour(ice, true).level], ['some', 'postpone', 'postpone']);
  for (const other of [{ precipType: 'RAIN', precipPercent: 90 }, { gustMph: 45 }, { visibilityMiles: 0.5 }, { thunderPercent: 60 }])
    assert.equal(scoreHour(other, true).level, 'some', JSON.stringify(other));
  assert.equal(scoreHour({ ...snow, gustMph: 40 }, true).level, 'postpone', 'snow after dark escalates even with another some-condition');
  // Through a departure: the sample at mile 100 is reached at 6:30 pm MST (dark), the destination by day.
  const pts = points(p => forecast(p.kind === 'destination' ? LA : DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 100 ? snow : {}));
  const night = scoreDeparture(pts, Date.parse('2026-12-08T00:00:00Z')), day = scoreDeparture(pts, Date.parse('2026-12-07T15:00:00Z'));
  assert.deepEqual([night.level, night.worst.dark, day.level], ['postpone', true, 'some']);
});

test('weatherscore: worst moment is the worst hour, first along the route, named by place and local time', () => {
  const dep = Date.parse('2026-12-07T14:00:00Z'); // 7 am MST
  const cond = { 100: { precipType: 'RAIN', precipPercent: 70 }, 400: { gustMph: 55 }, 700: { precipType: 'SNOW', precipPercent: 80 } };
  const pts = points(p => forecast(p.mile >= 700 ? LA : DEN, '2026-12-07T00:00:00Z', 120, () => cond[p.mile] || {}));
  const d = scoreDeparture(pts, dep);
  assert.equal(d.level, 'postpone');
  assert.deepEqual(d.points.map(p => p.level), ['clear', 'some', 'clear', 'postpone', 'postpone', 'clear']);
  assert.deepEqual({ ...d.worst }, { level: 'postpone', condition: 'Wind gusts 55 mph', place: '60 mi past Boise, ID', where: '60 mi past Boise, ID', mile: 400,
    arrival: dep + 6.5 * H, timeZone: DEN, localTime: '1:30 pm', dark: false });
  assert.equal(d.verdict, 'Wind gusts 55 mph 60 mi past Boise, ID around 1:30 pm. Postpone if you can.');

  const late = scoreDeparture(points(p => forecast(p.mile >= 700 ? LA : DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 700 ? cond[700] : {})), dep);
  assert.equal(late.verdict, 'Snow 360 mi past Boise, ID around 5:30 pm, after dark. Postpone if you can.');
  const atStop = scoreDeparture(points(p => forecast(DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 340 ? { gustMph: 60 } : {})), dep);
  assert.deepEqual([atStop.worst.place, atStop.verdict], ['near Boise, ID', 'Wind gusts 60 mph near Boise, ID around 12:30 pm. Postpone if you can.'],
    'a fuel stop is named by its town, not the station brand');
  const clear = scoreDeparture(points(), dep);
  assert.deepEqual([clear.level, clear.worst, clear.verdict], ['clear', null, 'Dry roads the whole way. This is a good time to go.']);
});

test('weatherscore: missing forecasts and hours past the forecast are unknown, never clear', () => {
  const dep = Date.parse('2026-12-07T14:00:00Z');
  const noFc = scoreDeparture(points((p, i) => i === 3 ? null : forecast(DEN, '2026-12-07T00:00:00Z')), dep);
  assert.equal(noFc.level, 'unknown');
  assert.deepEqual([noFc.worst.condition, noFc.worst.place, noFc.worst.localTime], ['No forecast', '60 mi past Boise, ID', null]);
  assert.equal(noFc.verdict, 'No forecast 60 mi past Boise, ID. Check again closer to the day.');
  // 24 hours of forecast from midnight UTC: the destination (12.5 h after a 14:00Z start) is past the last hour.
  const short = scoreDeparture(points(() => forecast(DEN, '2026-12-07T00:00:00Z', 24)), dep);
  assert.deepEqual(short.points.map(p => p.level), ['clear', 'clear', 'clear', 'clear', 'unknown', 'unknown']);
  assert.equal(short.level, 'unknown');
  // An arrival exactly on an hour boundary uses the hour starting then; exactly at the last hour's end is unknown.
  const edge = points(() => forecast(DEN, '2026-12-07T00:00:00Z', 24, (i, t) => t === dep ? { gustMph: 60 } : {}));
  assert.deepEqual([scoreDeparture(edge, dep).points[0].level, scoreDeparture(edge, Date.parse('2026-12-08T00:00:00Z')).points[0].level], ['postpone', 'unknown']);
  // Before the first hour is unknown too; any real weather outranks unknown.
  assert.equal(scoreDeparture(points(() => forecast(DEN, '2026-12-07T15:00:00Z')), dep).points[0].level, 'unknown');
  const some = scoreDeparture(points((p, i) => i === 3 ? null : forecast(DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 100 ? { gustMph: 40 } : {})), dep);
  assert.equal(some.level, 'some');
});

test('weatherscore: candidates are 6, 9, 12, 3 and 6 start-local for 5 days, past ones left out, across a DST change', () => {
  // now = 9:00 am MDT, Sat 31 Oct 2026; Mountain time falls back to MST at 2 am on Sun 1 Nov.
  const now = Date.parse('2026-10-31T15:00:00Z');
  const pts = points(p => forecast(p.kind === 'start' ? DEN : LA, '2026-10-31T00:00:00Z'));
  const { departures } = candidateDepartures(pts, now);
  const day = (d, offset) => [6, 9, 12, 15, 18].map(h => new Date(Date.parse(`2026-${d}T00:00:00Z`) + (h + offset) * H).toISOString());
  assert.deepEqual(departures.map(t => new Date(t).toISOString()), [
    ...day('10-31', 6).slice(1), ...day('11-01', 7), ...day('11-02', 7), ...day('11-03', 7), ...day('11-04', 7)]);
  assert.equal(candidateDepartures(pts, now + 1).departures.length, 23, 'a candidate one ms in the past is left out');
  const none = candidateDepartures(points((p, i) => i === 0 ? null : forecast(DEN, '2026-10-31T00:00:00Z')), now);
  assert.deepEqual(none.departures, []);
  assert.match(none.reason, /starting point/);
});

test('weatherscore: crossing from Mountain to Pacific time, each place keeps its own local time', () => {
  const now = Date.parse('2026-12-07T13:00:00Z'); // 6 am MST, 5 am PST
  const pts = points(p => forecast(p.mile >= 400 ? LA : DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 700 ? { precipType: 'RAIN', precipPercent: 80 } : {}));
  const w = weatherWindow(pts, { now });
  const first = w.candidates[0];
  assert.equal(new Date(first.departure).toISOString(), '2026-12-07T13:00:00.000Z', 'candidates in the start point\'s zone');
  assert.deepEqual([first.worst.timeZone, first.worst.localTime], [LA, '4:30 pm'], 'Pacific clock for an Oregon point (5:30 pm Mountain)');
  const local = first.points.map(p => p.localTime);
  assert.deepEqual(local, ['6:00 am', '7:30 am', '11:30 am', '11:30 am', '4:30 pm', '5:30 pm']);
});

test('weatherscore: best window is the earliest clear, else earliest some weather, else all poor; unknown is never chosen', () => {
  const now = Date.parse('2026-12-07T13:00:00Z');
  // Bad weather everywhere until `clearFrom`, some weather (gusts) from `someFrom`; hours the forecast doesn't reach are unknown.
  const run = (badUntil, someUntil, count = 120) => weatherWindow(points(() => forecast(DEN, '2026-12-07T00:00:00Z', count, (i, t) =>
    t < badUntil ? { gustMph: 60 } : t < someUntil ? { gustMph: 40 } : {})), { now });
  const day2 = Date.parse('2026-12-09T00:00:00Z');
  const clear = run(Date.parse('2026-12-08T00:00:00Z'), day2);
  assert.equal(clear.best.level, 'clear');
  assert.ok(clear.best.departure >= day2 && clear.candidates.filter(c => c.departure < clear.best.departure).every(c => c.level !== 'clear'));
  assert.equal(clear.candidates.find(c => c.level === 'some').verdict.endsWith('Drivable, but a clearer window exists.'), true);
  const some = run(Date.parse('2026-12-08T00:00:00Z'), Infinity);
  assert.equal(some.best.level, 'some');
  assert.equal(some.best.departure, Math.min(...some.candidates.filter(c => c.level === 'some').map(c => c.departure)));
  assert.equal(some.best.verdict.endsWith('Drivable; no clearer window in the next five days.'), true);
  // Poor while forecast lasts, then unknown: the unknown candidates are not chosen.
  const poor = run(Infinity, Infinity, 60);
  assert.ok(poor.candidates.some(c => c.level === 'unknown') && poor.candidates.some(c => c.level === 'postpone'));
  assert.deepEqual([poor.best, poor.allPoor, clear.allPoor], [null, true, false]);
});

test('weatherscore: partial failure scores the rest and names the missing stretches; total failure says so plainly', () => {
  const now = Date.parse('2026-12-07T13:00:00Z');
  const partial = weatherWindow(points((p, i) => [2, 3, 5].includes(i) ? null : forecast(DEN, '2026-12-07T00:00:00Z')), { now });
  assert.equal(partial.status, 'ok');
  assert.deepEqual(partial.missing, [{ fromMile: 340, toMile: 400 }, { fromMile: 770, toMile: 770 }]);
  assert.ok(partial.candidates.length > 0 && partial.candidates.every(c => c.level === 'unknown'));
  const rest = weatherWindow(points((p, i) => i === 4 ? null : forecast(DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 100 ? { gustMph: 40 } : {})), { now });
  assert.deepEqual([rest.candidates[0].level, rest.missing], ['some', [{ fromMile: 700, toMile: 700 }]]);

  const none = weatherWindow(points(() => null), { now });
  assert.deepEqual([none.status, none.candidates, none.best, none.missing], ['no-forecasts', [], null, [{ fromMile: 0, toMile: 770 }]]);
  assert.match(none.message, /weather/i);
  const noStart = weatherWindow(points((p, i) => i === 0 ? null : forecast(DEN, '2026-12-07T00:00:00Z')), { now });
  assert.deepEqual([noStart.status, noStart.candidates], ['no-start-forecast', []]);
  assert.match(noStart.message, /starting point/);
});
