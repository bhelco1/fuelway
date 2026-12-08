'use strict';
// Weather scoring (plan 5.2) on fixture forecasts: the threshold table, dark escalation, worst moment, unknown hours,
// candidate departures (past, DST, time zones), the better departure, the sentence, and partial or total forecast failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreHour, scoreDeparture, betterDeparture, sentence, switchLabel, candidateDepartures, weatherWindow } = require('../src/core/weatherscore');

const H = 3600000;
// A normalised forecast: `count` one-hour slots from `startIso`, clear unless `at(i)` returns fields for hour i.
function forecast(timeZone, startIso, count = 120, at = () => ({})) {
  const t0 = Date.parse(startIso);
  return { timeZone, hours: Array.from({ length: count }, (_, i) => ({
    start: new Date(t0 + i * H).toISOString(), end: new Date(t0 + (i + 1) * H).toISOString(),
    precipType: 'NONE', precipPercent: 0, thunderPercent: 0, gustMph: 10, visibilityMiles: 10, condition: 'Clear', tempF: 40, ...at(i, t0 + i * H) })) };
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
  const cond = { 100: { precipType: 'RAIN', precipPercent: 70 }, 400: { gustMph: 55, tempF: 28, condition: 'Windy' }, 700: { precipType: 'SNOW', precipPercent: 80 } };
  const pts = points(p => forecast(p.mile >= 700 ? LA : DEN, '2026-12-07T00:00:00Z', 120, () => cond[p.mile] || {}));
  const d = scoreDeparture(pts, dep);
  assert.equal(d.level, 'postpone');
  assert.deepEqual(d.points.map(p => p.level), ['clear', 'some', 'clear', 'postpone', 'postpone', 'clear']);
  assert.deepEqual({ ...d.worst }, { level: 'postpone', condition: 'Wind gusts 55 mph', place: '60 mi past Boise, ID', where: '60 mi past Boise, ID', mile: 400,
    arrival: dep + 6.5 * H, timeZone: DEN, localTime: '1:30 pm', zoneLabel: null, dark: false });
  assert.deepEqual([d.points[3].tempF, d.points[3].conditionWord, d.points[0].tempF, d.points[0].conditionWord], [28, 'Windy', 40, 'Clear'], 'display only');

  // The sentence (plan 5.5, mockup wording). Mon 7 Dec 2026; `now` is the departure unless testing distance ahead.
  const say = (dep2, better, now = dep) => sentence(dep2, better, { timeZone: DEN, now });
  const offer = (hours, level) => ({ candidate: { departure: dep + hours * H, level }, offsetMs: hours * H });
  assert.equal(say(d, offer(3, 'clear')), 'Wind gusts 55 mph 60 mi past Boise, ID around 1:30 pm. Leaving 3 hours later misses it.');
  const late = scoreDeparture(points(p => forecast(p.mile >= 700 ? LA : DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 700 ? cond[700] : {})), dep);
  assert.equal(say(late, offer(-3, 'clear')), 'Snow 360 mi past Boise, ID around 5:30 pm PST, after dark. Leaving 3 hours earlier misses it.');
  const atStop = scoreDeparture(points(p => forecast(DEN, '2026-12-07T00:00:00Z', 120, () => p.mile === 340 ? { gustMph: 60 } : {})), dep);
  assert.equal(atStop.worst.place, 'near Boise, ID', 'a fuel stop is named by its town, not the station brand');
  assert.equal(say(atStop, offer(119, 'some')), 'Wind gusts 60 mph near Boise, ID around 12:30 pm. Leaving Sat at 6:00 am avoids the worst of it.');
  assert.equal(say(atStop, null), 'Wind gusts 60 mph near Boise, ID around 12:30 pm. No clear time in the next five days.');
  const clear = scoreDeparture(points(), dep);
  assert.deepEqual([clear.level, clear.worst, say(clear, null)], ['clear', null, 'Good to go. Dry roads the whole way.']);
  assert.equal(say(clear, null, dep - 4 * 24 * H), 'Good to go. Dry roads the whole way. A forecast this far ahead is less certain.');
  assert.equal(say(clear, null, dep - 3 * 24 * H), 'Good to go. Dry roads the whole way.', '3 days ahead is not flagged');
  assert.deepEqual([switchLabel(dep + 119 * H, DEN), switchLabel(Date.parse('2026-12-12T19:00:00Z'), DEN)], ['Leave Sat 6:00 am instead', 'Leave Sat noon instead']);
});

test('weatherscore: missing forecasts and hours past the forecast are unknown, never clear', () => {
  const dep = Date.parse('2026-12-07T14:00:00Z');
  const noFc = scoreDeparture(points((p, i) => i === 3 ? null : forecast(DEN, '2026-12-07T00:00:00Z')), dep);
  assert.equal(noFc.level, 'unknown');
  assert.deepEqual([noFc.worst.condition, noFc.worst.place, noFc.worst.localTime], ['No forecast', '60 mi past Boise, ID', null]);
  assert.equal(noFc.points[3].tempF, null);
  assert.equal(sentence(noFc, null, { timeZone: DEN, now: dep }), 'No forecast yet 60 mi past Boise, ID. No clear time in the next five days.');
  assert.equal(sentence(noFc, { candidate: { departure: dep - 3 * H, level: 'clear' }, offsetMs: -3 * H }, { timeZone: DEN, now: dep }),
    'No forecast yet 60 mi past Boise, ID. Leaving 3 hours earlier is clear all the way.');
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
  // Plan 5.7: a time is labelled with its zone only where that differs from the start's.
  assert.deepEqual(first.points.map(p => p.zoneLabel), [null, null, null, 'PST', 'PST', 'PST']);
  assert.equal(first.sentence, 'Rain 360 mi past Boise, ID around 4:30 pm PST, after dark. No clear time in the next five days.');
  // Los Angeles to New York shape, a zone per point: each labelled by its own zone, the start's unlabelled. A point whose
  // forecast failed shows its clock in the nearest point's zone.
  const zones = [LA, LA, 'America/Denver', 'America/Chicago', 'America/New_York', 'America/New_York'];
  const three = weatherWindow(points((p, i) => (i === 4 ? null : forecast(zones[i], '2026-12-07T00:00:00Z'))), { now: Date.parse('2026-12-07T14:00:00Z') }).candidates[0];
  assert.deepEqual(three.points.map(p => [p.localZone, p.zoneLabel]), [[LA, null], [LA, null], [DEN, 'MST'], ['America/Chicago', 'CST'],
    ['America/New_York', 'EST'], ['America/New_York', 'EST']]);
  assert.equal(three.points[4].localTime, null, 'no forecast there: no time of its own');
});

test('weatherscore: better departure is the nearest clear (earlier on a tie), else the nearest some only when postponing; never unknown; a chosen departure off the candidates is scored against them (#79)', () => {
  const c = (h, level) => ({ departure: h * H, level });
  const pick = (cands, i) => { const r = betterDeparture(cands, cands[i]); return r && [r.candidate.departure / H, r.offsetMs / H]; };
  const a = [c(0, 'clear'), c(3, 'some'), c(6, 'postpone'), c(9, 'unknown'), c(12, 'clear')];
  assert.deepEqual([pick(a, 2), pick(a, 3), pick(a, 1), pick(a, 0)], [[0, -6], [12, 3], [0, -3], null], 'tie → earlier; nearest, not earliest; clear → none');
  const b = [c(0, 'some'), c(3, 'unknown'), c(6, 'postpone'), c(9, 'unknown'), c(15, 'some')];
  assert.deepEqual([pick(b, 2), pick(b, 0)], [[0, -6], null], 'some only for a postpone; unknown never offered');
  assert.equal(pick([c(0, 'postpone'), c(3, 'unknown'), c(6, 'postpone')], 0), null);

  // Through weatherWindow: gusts 60 mph until noon MST Mon 7 Dec, clear after. Default = first candidate still ahead.
  const now = Date.parse('2026-12-07T13:00:00Z');
  const pts = points(() => forecast(DEN, '2026-12-07T00:00:00Z', 120, (i, t) => t < Date.parse('2026-12-07T18:00:00Z') ? { gustMph: 60 } : {}));
  const w = weatherWindow(pts, { now }), first = w.candidates[0];
  assert.deepEqual([w.defaultDeparture, weatherWindow(pts, { now: now + 1 }).defaultDeparture], [now, now + 3 * H]);
  assert.deepEqual(first.better, { departure: now + 6 * H, level: 'clear', offsetMs: 6 * H });
  assert.equal(first.sentence, 'Wind gusts 60 mph near Provo, UT around 6:00 am, after dark. Leaving 6 hours later misses it.');
  assert.equal(first.switchLabel, 'Leave Mon noon instead');
  assert.deepEqual([w.candidates[2].better, w.candidates[2].switchLabel], [null, null]);

  // A chosen departure off the candidates (#79: "Now" or any half hour) is scored too; its better departure is still a
  // candidate, and minutes away reads as minutes. A candidate chosen is that candidate; none chosen, no `chosen`.
  assert.equal(w.chosen, undefined);
  const atNoon = weatherWindow(pts, { now, departure: now + 6 * H });
  assert.equal(atNoon.chosen, atNoon.candidates[2]);
  const gustsTill = end => points(() => forecast(DEN, '2026-12-07T00:00:00Z', 120, (i, t) => t < Date.parse(end) ? { gustMph: 60 } : {}));
  const at1045 = weatherWindow(pts, { now, departure: Date.parse('2026-12-07T17:45:00Z') }).chosen;
  assert.deepEqual([at1045.departure, at1045.level, at1045.better], [Date.parse('2026-12-07T17:45:00Z'), 'postpone', { departure: now + 6 * H, level: 'clear', offsetMs: 75 * 60000 }]);
  assert.equal(at1045.sentence, 'Wind gusts 60 mph near Provo, UT around 10:45 am. Leaving 1 hour 15 minutes later misses it.');
  assert.equal(at1045.switchLabel, 'Leave Mon noon instead');
  const at1115 = weatherWindow(gustsTill('2026-12-07T19:00:00Z'), { now, departure: Date.parse('2026-12-07T18:15:00Z') }).chosen;
  assert.equal(at1115.sentence, 'Wind gusts 60 mph near Provo, UT around 11:15 am. Leaving 45 minutes later misses it.');
  assert.equal(weatherWindow(pts, { now, departure: Date.parse('2026-12-07T18:30:00Z') }).chosen.sentence, 'Good to go. Dry roads the whole way.');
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
  assert.deepEqual([none.status, none.candidates, none.defaultDeparture, none.missing], ['no-forecasts', [], null, [{ fromMile: 0, toMile: 770 }]]);
  assert.match(none.message, /weather/i);
  const noStart = weatherWindow(points((p, i) => i === 0 ? null : forecast(DEN, '2026-12-07T00:00:00Z')), { now });
  assert.deepEqual([noStart.status, noStart.candidates], ['no-start-forecast', []]);
  assert.match(noStart.message, /starting point/);
});

test('weatherscore: NWS alerts: the four warnings postpone, other warnings and advisories are some, the rest ignored; raise, never lower', () => {
  const dep = Date.parse('2026-12-07T14:00:00Z'); // 7 am MST; the fuel stop at Boise (mile 340) is reached at 12:30 pm MST
  const atBoise = dep + 5.5 * H;
  const alert = (event, start = atBoise - H, end = atBoise + H) => ({ event, start: new Date(start).toISOString(), end: new Date(end).toISOString() });
  const run = (alerts, at = () => ({})) => scoreDeparture(points(p => ({ ...forecast(DEN, '2026-12-07T00:00:00Z', 120, () => at(p)), alerts: p.mile === 340 ? alerts : [] })), dep);
  const cases = [
    ['Winter Storm Warning', 'postpone'], ['Blizzard Warning', 'postpone'], ['Ice Storm Warning', 'postpone'], ['High Wind Warning', 'postpone'],
    ['Snow Squall Warning', 'some'], ['Extreme Cold Warning', 'some'], ['Winter Weather Advisory', 'some'], ['Dense Fog Advisory', 'some'],
    ['Winter Storm Watch', 'clear'], ['High Wind Watch', 'clear'], ['Special Weather Statement', 'clear'], ['Hazardous Weather Outlook', 'clear'],
    ['Winter Storm Warnings', 'clear'],
  ];
  for (const [event, level] of cases) {
    const d = run([alert(event)]);
    assert.equal(d.level, level, event);
    assert.equal(d.points[2].level, level, event);
    if (level !== 'clear') assert.equal(d.worst.condition, event, event);
  }
  // Named in the worst moment and the sentence, at the alert's place and the arrival's local time.
  const storm = run([alert('Wind Advisory'), alert('Winter Storm Warning')]);
  assert.deepEqual([storm.level, storm.worst.condition, storm.worst.mile], ['postpone', 'Winter Storm Warning', 340]);
  assert.equal(sentence(storm, null, { timeZone: DEN, now: dep }), 'Winter Storm Warning near Boise, ID around 12:30 pm. No clear time in the next five days.');
  // Active on [start, end): from the start instant, not at the end instant.
  assert.equal(run([alert('Blizzard Warning', atBoise, atBoise + H)]).level, 'postpone', 'active from its start');
  assert.equal(run([alert('Blizzard Warning', atBoise + 1, atBoise + H)]).level, 'clear', 'not yet active');
  assert.equal(run([alert('Blizzard Warning', atBoise - H, atBoise)]).level, 'clear', 'over at its end');
  // Raise, never lower: an advisory leaves a postpone hour at postpone, named by its forecast; it lifts an unknown hour.
  const gusts = run([alert('Wind Advisory')], p => (p.mile === 340 ? { gustMph: 60 } : {}));
  assert.deepEqual([gusts.level, gusts.worst.condition], ['postpone', 'Wind gusts 60 mph']);
  const snowy = run([alert('High Wind Warning')], p => (p.mile === 340 ? { precipType: 'SNOW', precipPercent: 30 } : {}));
  assert.deepEqual([snowy.points[2].level, snowy.points[2].condition], ['postpone', 'High Wind Warning']);
  assert.equal(scoreHour(null, false, [alert('Wind Advisory')]).level, 'some', 'an alert lifts an hour past the forecast from unknown');
  assert.deepEqual(scoreHour({ gustMph: 60 }, false, [alert('Winter Weather Advisory')]), { level: 'postpone', condition: 'Wind gusts 60 mph' });
});
