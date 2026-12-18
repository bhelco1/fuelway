'use strict';
// Stops along the way (plan 5.4, 5.5): the "Add a stop" box under the fuel plan. The driver types what they'd like and picks
// roughly when; one press of "Find a place on my route" makes one findStops call (typing never searches). Up to three
// results; "Add to trip" re-plans the trip with that place as an extra stop, and the stop's row in the plan gets a
// "Remove" button that re-plans without it. Each stop is a fill-up unless the driver skips it (plan 5.6): the row's
// "Skip the fill-up" re-plans with the stop's fillUp false, and "Fill up here" re-plans without it, back to the default. A stop
// the tank reaches above half full gets no fill-up (#77); its "Fill up anyway" re-plans with fillUp 'always'.
// A stop added for one departure, when the leave time changes, is asked about once (#78, plan 5.4). A departure change doesn't
// re-plan, so the stop keeps its place and its time moves with the departure. Each added stop remembers its arrival just after
// it was added and the "Around" time it was picked for; a departure change that moves an unsettled stop more than 30 minutes
// from that arrival opens a bottom sheet (#stopSheet) listing each such stop, with Keep it here (settled: later changes move it
// without asking), Remove it (one re-plan without them) and "Go back to <the departure before>". Every added stop's row says
// "You added this", and a kept one "· kept for the place". None of this is sent to the planner (RECORD), so it plays no part
// in the trip or the recent trips. Go back asks weather.js for the old departure with 'fuelway:set-departure' (detail:
// { departure }); with weather off there is no picker, the departure never changes and nothing asks.
// Self-contained like sendtophone.js: it listens to app.js's 'fuelway:planned' (the trip, plus event.view with the stop rows)
// and 'fuelway:cleared', asks for re-plans with 'fuelway:replan' (detail: { extraStops, departure }) and hears of a failed
// one from 'fuelway:replan-failed' (detail: { error }), and reads the
// departure the driver chose from weather.js's 'fuelway:departure' (detail: { trip, departure, zone, zones, loading }, with
// or without a forecast). With weather off it uses the trip's departure, or else the moment the trip was planned.
// Times (plan 5.7, the airline-ticket rule): each "Around" time is the clock where you'll be then, from the forecast's zones
// (the nearest point in trip time), and a place's arrival is its own local time; each is labelled with its zone when that
// differs from the start's. Without a forecast, times are in this device's zone and the box says so once.
// A stop re-plan carries that departure, so the weather picker keeps the driver's choice (weather.js honours trip.departure).
// It draws only in #addStop (the sheet included) and the line and the Remove and fill-up buttons it adds to extra-stop rows, so removing
// the feature removes all of it.
// With the stops switch off nothing is asked for and #addStop stays hidden.
(() => {
  const api = window.fuelway;
  const $ = id => document.getElementById(id);
  const box = $('addStop');
  let weatherOn = false;          // a forecast may come (weather.js is on), so no "this phone's time zone" note until it fails
  const switchedOn = Promise.resolve().then(() => api.getFeatures()).then(f => { weatherOn = !!f && f.weather === true; return !!f && f.stops === true; }, () => false);

  const MEALS = [[11, 30], [12, 30], [13, 30], [18, 30]]; // the mockup's "Around" times, on each day the trip spans
  const DEFAULT_TIME = '12:30 pm';                         // the mockup's default
  const MINUTES = 45;                                      // stop length (C2: the mockup's row)
  const MAX_STOPS = 20;                                    // the planner's limit (C1)
  const NO_ZONES = `Times are in this ${api.platform === 'phone' ? 'phone' : 'computer'}'s time zone; weather isn't available to work out local times.`;
  const MOVED = 30 * 60000;                                // a leave-time change that moves a stop more than this asks about it (#78)
  const RECORD = ['id', 'name', 'address', 'lat', 'lng', 'minutes', 'driveMeters', 'driveSeconds', 'backMeters', 'backSeconds', 'detourMeters', 'detourSeconds'];

  let trip = null, view = null;
  let plannedAt = null;          // fallback departure (ms) when neither weather nor the trip gives one
  let chosen = null, zone;       // weather.js's chosen departure (ms) and the start's IANA zone (undefined: this device's)
  let zones = null, loading = false; // the forecast's points' { secondsFromStart, mile, timeZone } (null: none); still loading
  let announced = null;          // weather.js's latest 'fuelway:departure', which can come before its trip is set here
  let added = new Map();         // id -> extra-stop record (plan 5.3), in the order added; fillUp: false once skipped, 'always' after Fill up anyway;
                                 // renderer only (#78): foundFor { at, zone }, the "Around" time it was picked for; addedAt, its arrival (ms)
                                 // just after it was added; kept, true once Keep it here settled it
  let answer = null;             // the results on screen: { results, departure, foundFor }
  let asking = null;             // the open sheet (#78): { ids, back (the departure before, ms), focus (the element to return to) }
  let pending = null;            // a re-plan this file asked for: { list, focus, mode }
  let searches = 0;              // bumped by each press and each reset, so only the latest answer is drawn
  let plans = 0;                 // bumped by each plan and each reset, so a late switch check can't revive an old trip
  let many = false;              // the trip spans more than one calendar day, so times carry their weekday

  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };

  // ---------- times ----------
  const parts = (ms, timeZone) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' })
    .formatToParts(ms).map(p => [p.type, p.value]));
  const clock = (ms, timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(ms).replace(/\s+/g, ' ').replace(/\b(AM|PM)\b/, s => s.toLowerCase());
  const offsetAt = (ms, timeZone) => { const p = parts(ms, timeZone); return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(ms / 60000) * 60000; };
  // The instant of a wall-clock time in a zone (two passes settle a daylight-saving edge).
  const instant = (y, m, d, h, min, timeZone) => {
    const wall = Date.UTC(y, m, d, h, min);
    return wall - offsetAt(wall - offsetAt(wall, timeZone), timeZone);
  };
  const departure = () => chosen ?? (trip && trip.departure ? Date.parse(trip.departure) : plannedAt);

  // ---------- zones (plan 5.7) ----------
  // The zone where you'll be at an instant: the forecast point nearest in trip time (as core timeline.js's zoneAt; a copy,
  // so this file stays removable on its own); without a forecast, the start's (this device's).
  function here(ms) {
    const s = (ms - departure()) / 1000;
    let best = null;
    for (const p of zones || []) if (p.timeZone && (!best || Math.abs(p.secondsFromStart - s) < Math.abs(best.secondsFromStart - s))) best = p;
    return best ? best.timeZone : zone;
  }
  const zoneName = (ms, timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(ms).find(x => x.type === 'timeZoneName').value;
  // " PST" when the zone's offset at that instant differs from the start's, else "" (as core timeline.js's zoneTag).
  const tag = (ms, timeZone) => (offsetAt(ms, timeZone) === offsetAt(ms, zone) ? '' : ` ${zoneName(ms, timeZone)}`);
  // A place's own UTC offset (minutes) by name: the trip's zone nearest it in time with that offset then, else "GMT-8".
  function offsetName(ms, minutes) {
    const s = (ms - departure()) / 1000;
    const near = [...(zones || [])].filter(p => p.timeZone).sort((a, b) => Math.abs(a.secondsFromStart - s) - Math.abs(b.secondsFromStart - s))
      .find(p => offsetAt(ms, p.timeZone) === minutes * 60000);
    if (near) return zoneName(ms, near.timeZone);
    const h = Math.floor(Math.abs(minutes) / 60), m = Math.abs(minutes) % 60;
    return minutes ? `GMT${minutes < 0 ? '-' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}` : 'GMT';
  }

  // The mockup's times on each calendar day from leaving to arriving, only those while on the road. Each is when the clock
  // where you'll be reads it: at a zone line, a time the clock reads twice is its first moment, and a time the clock skips
  // is left out (the next listed time follows). If none falls in the trip, every half hour on the road instead, so a short
  // trip still has times to pick. Each carries the zone it is read in and its label.
  function times() {
    const dep = departure(), arr = dep + trip.totalSeconds * 1000;
    const p = parts(dep, zone), last = parts(arr, here(arr));
    const days = [];
    for (let k = 0; k < 8; k++) {
      const date = new Date(Date.UTC(+p.year, p.month - 1, +p.day + k));
      days.push([date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()]);
      if (date.getUTCFullYear() === +last.year && date.getUTCMonth() === last.month - 1 && date.getUTCDate() === +last.day) break;
    }
    const onRoad = t => t > dep && t < arr;
    const clocks = [...new Set((zones || []).map(z => z.timeZone).filter(Boolean))];
    if (!clocks.length) clocks.push(zone);
    const reads = (y, m, d, h, min) => clocks.map(z => instant(y, m, d, h, min, z))
      .filter(t => onRoad(t) && instant(y, m, d, h, min, here(t)) === t).sort((a, b) => a - b)[0];
    let list = [...new Set(days.flatMap(([y, m, d]) => MEALS.map(([h, min]) => reads(y, m, d, h, min))).filter(t => t != null))].sort((a, b) => a - b);
    if (!list.length) for (let t = Math.ceil((dep + 1) / 1800000) * 1800000; onRoad(t) && list.length < 48; t += 1800000) list.push(t);
    many = days.length > 1;
    return list.map(t => {
      const z = here(t), time = clock(t, z);
      return { at: t, time, label: `${many ? `${parts(t, z).weekday} ` : ''}${time}${tag(t, z)}` };
    });
  }
  function fillTimes() {
    const select = $('stopTime'), was = select.selectedIndex >= 0 ? select.options[select.selectedIndex].textContent : null;
    const list = times();
    select.replaceChildren(...list.map(o => { const x = el('option', null, o.label); x.value = String(o.at); return x; }));
    const keep = list.findIndex(o => o.label === was), lunch = list.findIndex(o => o.time === DEFAULT_TIME);
    select.selectedIndex = keep >= 0 ? keep : lunch >= 0 ? lunch : 0;
    // Without a forecast (weather off, or it failed) the times are this device's: said once, under the fields.
    const note = !zones && !(weatherOn && loading);
    $('stopZone').textContent = note ? NO_ZONES : '';
    $('stopZone').hidden = !note;
  }

  // ---------- the box ----------
  function say(text, offRoad = false) {
    $('stopMessage').textContent = text || '';
    $('stopMessage').hidden = !text;
    $('stopMessage').classList.toggle('offroad', offRoad);
  }
  function clearResults() { answer = null; $('stopCards').replaceChildren(); $('stopWhere').textContent = ''; $('stopResults').hidden = true; }

  function reset() {
    searches++; plans++;
    trip = null; view = null; plannedAt = null; chosen = null; zone = undefined; zones = null; loading = false;
    added = new Map(); pending = null;
    closeSheet();
    clearResults(); say('');
    box.hidden = true;
  }

  // The hour the results are reached in, on the clock of the "Around" time asked for (`at`: where you'll be then, with its
  // label) and with their weekday when they have one: "12:00 and 1:00 pm", "11:45 am and 12:45 pm", "Wed 12:00 and 1:00 pm",
  // "Tue 11:45 pm and Wed 12:45 am", "11:00 am and 12:00 pm PST".
  function span({ from, to }, at) {
    const z = here(at), day = ms => (many ? `${parts(ms, z).weekday} ` : ''), a = clock(from, z), b = clock(to, z);
    const sameDay = day(from) === day(to), samePart = sameDay && a.slice(-2) === b.slice(-2);
    return `${day(from)}${samePart ? a.slice(0, -3) : a} and ${sameDay ? '' : day(to)}${b}${tag(at, z)}`;
  }
  // Nothing in the hour. A reply could later carry the nearest places outside it; this is where they would be offered.
  const nothing = (r, at) => `Nothing for "${r.query}" between ${span(r.window, at)}. Try another time.`;

  // "near Boise, ID", "40 mi past Boise, ID" and, while stopped at a stop, "at Maverik, Cedar City, UT" (#71) read as they
  // are; "mile 240" becomes "at mile 240".
  const where = near => (/^(near|at) |mi past /.test(near) ? near : /^mile /.test(near) ? `at ${near}` : `near ${near}`);

  $('stopFind').onclick = async () => {
    if (!trip || pending) return;
    const mine = ++searches, select = $('stopTime');
    const at = Number(select.value), label = select.selectedIndex >= 0 ? select.options[select.selectedIndex].textContent : '';
    const dep = departure();
    say('Looking along your route…');
    let res;
    try { res = await api.findStops(trip, { query: $('stopQuery').value, at, departure: dep, minutes: MINUTES }); } catch (err) { res = { ok: false, error: err && err.message }; }
    if (mine !== searches) return;
    const r = res && res.ok ? res.result : null;
    if (r && r.status === 'off') { reset(); return; }
    clearResults();
    if (!r) { say(`Couldn't search for places right now. ${(res && res.error) || ''}`.trim()); return; }
    if (r.status === 'none') { say(nothing(r, at)); return; }
    if (r.status !== 'ok') { say(r.message, r.status === 'off-road'); return; }
    say('');
    answer = { results: r.results, departure: dep, foundFor: { at, zone: here(at) } };
    $('stopWhere').textContent = `Around ${label} you'll be ${where(r.position.near)}. Best matches for "${r.query}" on the road ahead of there:`;
    $('stopFoot').textContent = `Places you'd reach between ${span(r.window, at)}, ranked by rating, reviews and added drive time.`;
    drawCards();
    $('stopResults').hidden = false;
  };

  // When you'd get there, in the place's own time (its UTC offset from Google; else the clock where you'll be then), with the
  // weekday when the "Around" times have one and the zone's label when it differs from the start's, so it reads against them
  // and against the stop's row once added.
  function arrives(p) {
    let local, label;
    if (p.utcOffsetMinutes == null) { const z = here(p.arrival); local = [p.arrival, z]; label = tag(p.arrival, z); }
    else {
      local = [p.arrival + p.utcOffsetMinutes * 60000, 'UTC'];
      label = p.utcOffsetMinutes * 60000 === offsetAt(p.arrival, zone) ? '' : ` ${offsetName(p.arrival, p.utcOffsetMinutes)}`;
    }
    return `Get there about ${many ? `${parts(...local).weekday} ` : ''}${clock(...local)}${label}`;
  }
  const facts = p => `adds ${p.addedMinutes} min · ${p.openAtArrival ? 'open when you arrive' : 'hours not listed'}`;
  // The Google Maps lines (canvas handoff v2, item 2) from the result's listing (core stops.js placeFacts): the rating, five
  // stars to the nearest half and the review count, read out as one hidden sentence; " · " and the price; the place type and
  // " · " and the wheelchair icon, or the icon and "Accessible entrance" with no type; the address.
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs) => { const x = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v); return x; };
  const hidden = (cls, text) => { const x = el('span', cls, text); x.setAttribute('aria-hidden', 'true'); return x; };
  const STAR = '12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26', LEFT = '12,2 8.91,8.26 2,9.27 7,14.14 5.82,21.02 12,17.77';
  function star(kind) {
    const x = svg('svg', { width: 14, height: 14, viewBox: '0 0 24 24', 'data-star': kind });
    x.append(svg('polygon', { class: 'base', points: STAR }), svg('polygon', { class: 'left', points: LEFT }));
    return x;
  }
  function wheelchair() {
    const x = svg('svg', { role: 'img', 'aria-label': 'Wheelchair-accessible entrance', width: 16, height: 16, viewBox: '0 0 24 24', class: 'stopaccess' });
    x.append(svg('circle', { cx: 11, cy: 4, r: 1.6 }), ...['M11 7.5v6h6l2.5 5', 'M11 10.5h5', 'M8.2 11.2a5.5 5.5 0 1 0 7.6 6.8'].map(d => svg('path', { d })));
    return x;
  }
  function listing(l) {
    const rating = el('div', 'stopcard-rating');
    if (l.rating) {
      const stars = hidden('stopstars');
      stars.append(...l.stars.map(star));
      rating.append(el('span', 'sr', l.label), hidden('stopcard-score', l.rating), stars, hidden('stopcard-count', `(${l.reviews})`));
    } else rating.append(el('span', 'stopcard-none', 'No reviews yet'));
    if (l.price) rating.append(hidden('stopcard-dot', '·'), el('span', 'stopcard-price', l.price));
    const out = [rating];
    if (l.type || l.accessible) {
      const type = el('div', 'stopcard-type');
      if (l.type) type.append(el('span', 'stopcard-kind', l.type));
      if (l.type && l.accessible) type.append(hidden('stopcard-dot', '·'));
      if (l.accessible) type.append(wheelchair());
      if (!l.type) type.append(hidden('stopcard-accwords', 'Accessible entrance'));
      out.push(type);
    }
    out.push(el('div', 'stopcard-address', l.address));
    return out;
  }
  function drawCards() {
    $('stopCards').replaceChildren(...answer.results.map((p, i) => {
      const card = el('div', 'stopcard' + (p.best ? ' best' : ''));
      const head = el('div', 'stopcard-head'), name = el('h3', 'stopcard-name', p.name);
      name.id = `stopName${i}`;
      head.append(name);
      if (p.best) head.append(el('span', 'stopbest', 'Best pick'));
      const line = el('p', 'stopcard-line');
      line.append(el('strong', 'stopcard-when', arrives(p)), ' · ', el('span', 'stopcard-facts', facts(p)));
      card.append(head, ...(p.listing ? listing(p.listing) : []), line);
      if (p.nearFuelStop) card.append(el('p', 'stopcard-combo', `Within a mile of your ${p.nearFuelStop.name} fill-up: one stop instead of two.`));
      const on = added.has(p.id), button = el('button', 'stopadd', on ? 'Added to your trip' : 'Add to trip');
      button.type = 'button'; button.dataset.id = p.id;
      button.setAttribute('aria-pressed', String(on)); button.setAttribute('aria-describedby', name.id);
      button.onclick = () => (added.has(p.id) ? remove(p.id) : add(p));
      card.append(button);
      return card;
    }));
  }

  // ---------- add, remove and the fill-up: a re-plan with the new list of extra stops, at the departure on screen ----------
  // While the re-plan runs, the trip stays on screen (app.js swaps it when ready); the pressed control and the stop's row say
  // so, and their buttons take no second press. A trip app.js already has (removing the stop just added, or undoing a skip) is
  // drawn during the dispatch, so there is nothing to wait for and nothing is marked busy.
  // A stop's fillUp is sent only when it is false or 'always': on is the planner's default, so a stop's trip with its fill-up is
  // one input.
  const BUSY = { add: ['.stopadd, .stopremove', 'Adding…'], remove: ['.stopadd, .stopremove', 'Removing…'], fill: ['.stopfill', 'Updating…'] };
  function replan(list, focus, mode) {
    if (!trip || pending) return;
    const mine = pending = { list, focus, mode };
    const extraStops = list.map(s => ({ ...Object.fromEntries(RECORD.map(k => [k, s[k]])), ...((s.fillUp === false || s.fillUp === 'always') && { fillUp: s.fillUp }) }));
    document.dispatchEvent(new CustomEvent('fuelway:replan', { detail: { extraStops, departure: new Date(departure()).toISOString() } }));
    if (pending !== mine) return;
    document.querySelectorAll(BUSY[mode][0]).forEach(b => {
      if (b.dataset.id !== focus) return;
      b.disabled = true; b.textContent = BUSY[mode][1];
      b.closest('.stopcard, .stop').setAttribute('aria-busy', 'true');
    });
  }
  function add(p) {
    if (added.size >= MAX_STOPS) { say(`A trip can have at most ${MAX_STOPS} added stops.`); return; }
    replan([...added.values(), { ...p, foundFor: answer && answer.foundFor, addedAt: null }], p.id, 'add');
  }
  function remove(id) { replan([...added.values()].filter(s => s.id !== id), id, 'remove'); }
  // The stop's fill-up in the trip on screen: 'filled', 'none', 'over-half' (#77), or null.
  const fillStatus = id => { const x = trip && trip.stops.find(s => s.kind === 'stop' && s.id === id); return x && x.fillUp ? x.fillUp.status : null; };
  function toggleFill(id) {
    const overHalf = fillStatus(id) === 'over-half';
    replan([...added.values()].map(s => {
      if (s.id !== id) return s;
      const { fillUp, ...rest } = s;
      return overHalf ? { ...rest, fillUp: 'always' } : fillUp === false ? rest : { ...rest, fillUp: false };
    }), id, 'fill');
  }
  const fillText = id => (fillStatus(id) === 'over-half' ? 'Fill up anyway' : added.has(id) && added.get(id).fillUp === false ? 'Fill up here' : 'Skip the fill-up');

  // Each extra-stop row gets Remove and, unless no station was found (then on and off plan the same trip), the fill-up toggle.
  function addRowButtons() {
    for (const row of view.rows || []) {
      if (row.kind !== 'stop' || !row.el) continue;
      const s = added.get(row.id), name = s ? s.name : 'this stop', actions = el('div', 'stopactions');
      if (fillStatus(row.id) !== 'none') {
        const f = el('button', 'stopfill', fillText(row.id));
        f.type = 'button'; f.dataset.id = row.id; f.setAttribute('aria-label', `${fillText(row.id)} at ${name}`);
        f.onclick = () => toggleFill(row.id);
        actions.append(f);
      }
      const b = el('button', 'stopremove', 'Remove');
      b.type = 'button'; b.dataset.id = row.id; b.setAttribute('aria-label', `Remove ${name}`);
      b.onclick = () => remove(row.id);
      actions.append(b);
      row.el.append(actions);
    }
  }
  // ---------- an added stop whose time moved (#78) ----------
  const arrival = id => { const x = trip && trip.stops.find(s => s.kind === 'stop' && s.id === id); return x ? departure() + x.arriveAfterSeconds * 1000 : null; };
  const into = id => trip.stops.find(s => s.kind === 'stop' && s.id === id).arriveAfterSeconds;
  const dur = sec => { const m = Math.round(sec / 60), h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${m}m`; }; // as app.js's
  const dayOf = (ms, z) => { const p = parts(ms, z); return `${p.year}-${p.month}-${p.day}`; };
  // "Town, ST" from a US address ("1 Main St, Barstow, CA 92311, USA"); else nothing, and the card shows the name alone.
  const town = address => { const p = String(address || '').split(', '); const st = p.length >= 3 && /^([A-Z]{2}) \d/.exec(p.at(-2)); return st ? `${p.at(-3)}, ${st[1]}` : ''; };
  // The meal the "Around" time was for, on the clock it was read on: "Your dinner stop".
  const meal = ({ at, zone: z }) => { const h = +parts(at, z).hour; return h >= 5 && h < 11 ? 'breakfast' : h >= 11 && h < 16 ? 'lunch' : h >= 16 && h < 22 ? 'dinner' : null; };

  // Every added stop's row says so, and a kept one why it is still there.
  function markMine() {
    for (const row of (view && view.rows) || []) {
      if (row.kind !== 'stop' || !row.el) continue;
      const line = row.el.querySelector(':scope > .stopmine') || row.el.insertBefore(el('p', 'stopmine'), row.el.querySelector(':scope > .stopactions'));
      line.textContent = added.has(row.id) && added.get(row.id).kept ? 'You added this · kept for the place' : 'You added this';
    }
  }

  // After a leave-time change from `back`: the unsettled stops it moved more than 30 minutes from where they were added.
  function askIfMoved(back) {
    if (asking || pending || !trip) return;
    const ids = [...added.values()].filter(s => !s.kept && s.addedAt != null && arrival(s.id) != null && Math.abs(arrival(s.id) - s.addedAt) > MOVED).map(s => s.id);
    if (ids.length) openSheet(ids, back);
  }
  // Times as everywhere else (plan 5.7): each on its own clock, labelled when its zone differs from the start's, with the
  // weekday when the trip spans days or the two fall on different days.
  function card(s) {
    const at = arrival(s.id), z = here(at), was = s.foundFor;
    const days = many || (was && dayOf(at, z) !== dayOf(was.at, was.zone));
    const when = (ms, tz) => `${days ? `${parts(ms, tz).weekday} ` : ''}${clock(ms, tz)}${tag(ms, tz)}`;
    const c = el('div', 'stopsheet-card'), place = town(s.address);
    const now = el('p', 'stopsheet-now', 'Now '), b = el('strong', null, when(at, z));
    now.append(b, `, ${dur(into(s.id))} into the trip.`);
    c.append(el('h3', null, place ? `${s.name} · ${place}` : s.name), now);
    if (was) c.append(el('p', 'stopsheet-was', `You picked it for around ${when(was.at, was.zone)}.`));
    return c;
  }
  function openSheet(ids, back) {
    const sheet = $('stopSheet'), stops = ids.map(id => added.get(id)), one = ids.length === 1;
    const m = one && stops[0].foundFor && meal(stops[0].foundFor);
    $('stopSheetTitle').textContent = one ? `Your ${m ? `${m} stop` : 'stop'} no longer fits its time` : `${ids.length} of your stops no longer fit their times`;
    $('stopSheetCards').replaceChildren(...stops.map(card));
    $('stopKeep').textContent = one ? 'Keep it here' : 'Keep them here';
    $('stopDrop').textContent = one ? 'Remove it' : 'Remove them';
    $('stopBack').textContent = `Go back to ${parts(back, zone).weekday} ${clock(back, zone)}`;
    asking = { ids, back, focus: document.activeElement };
    sheet.showModal();
    $('stopSheetTitle').focus();
    // The back gesture is Go back: an entry in the history for it to take away.
    history.pushState({ fuelwaySheet: true }, '');
  }
  // Closes the sheet; the keyboard goes back where it was, unless `focus` says where.
  function closeSheet(byHistory = false) {
    const was = asking;
    asking = null;
    if (!was) return;
    if ($('stopSheet').open) $('stopSheet').close();
    if (!byHistory && history.state && history.state.fuelwaySheet) history.back();
    return was;
  }
  // Keep: settled where they are now; nothing is planned or asked.
  $('stopKeep').onclick = () => {
    const was = closeSheet();
    if (!was) return;
    for (const id of was.ids) if (added.has(id)) added.set(id, { ...added.get(id), kept: true });
    markMine();
    if (was.focus && was.focus.isConnected) was.focus.focus();
  };
  // Remove: one re-plan without them, as the row's Remove does.
  $('stopDrop').onclick = () => {
    const was = closeSheet();
    if (!was) return;
    replan([...added.values()].filter(s => !was.ids.includes(s.id)), was.ids[0], 'remove');
  };
  // Go back: the departure before, exactly (Now included), set by weather.js as its picker would; nothing else changes.
  function goBack(byHistory) {
    const was = closeSheet(byHistory);
    if (!was) return;
    document.dispatchEvent(new CustomEvent('fuelway:set-departure', { detail: { departure: was.back } }));
    if (was.focus && was.focus.isConnected) was.focus.focus();
  }
  $('stopBack').onclick = () => goBack(false);
  $('stopSheet').addEventListener('cancel', e => { e.preventDefault(); goBack(false); }); // Escape
  window.addEventListener('popstate', () => { if (asking) goBack(true); });

  // After a re-plan: the keyboard goes back to the control pressed, or, when that is gone, the stop's other control, its card
  // or the box.
  function refocus(mine) {
    const byId = sel => [...document.querySelectorAll(sel)].find(b => b.dataset.id === mine.focus);
    const target = (mine.mode === 'fill' && (byId('#stops .stopfill') || byId('#stops .stopremove'))) || byId('#stopCards .stopadd');
    (target || $('stopQuery')).focus();
  }

  // ---------- events ----------
  // A plan from the form is a fresh trip: its stops and results go, even if one of this file's re-plans had failed.
  document.addEventListener('submit', e => { if (e.target && e.target.id === 'planner') pending = null; }, true);
  // A fresh plan starts with a clear: everything goes. This file's own re-plans keep the trip on screen, with no clear.
  document.addEventListener('fuelway:cleared', reset);
  // A re-plan that failed leaves the trip as it was: the buttons come back and one message says why.
  document.addEventListener('fuelway:replan-failed', e => {
    const mine = pending;
    if (!mine) return;
    pending = null;
    document.querySelectorAll('[aria-busy="true"]').forEach(x => x.removeAttribute('aria-busy'));
    document.querySelectorAll('.stopremove').forEach(b => { b.disabled = false; b.textContent = 'Remove'; });
    document.querySelectorAll('.stopfill').forEach(b => { b.disabled = false; b.textContent = fillText(b.dataset.id); });
    if (answer) drawCards();
    const p = (answer && answer.results.find(r => r.id === mine.focus)) || added.get(mine.focus);
    const name = p ? p.name : 'the stop';
    const what = { add: `add ${name} to your trip`, remove: `remove ${name} from your trip`, fill: `change the fill-up at ${name}` }[mine.mode];
    say(`Couldn't ${what}. ${(e.detail && e.detail.error) || ''}`.trim());
    refocus(mine);
  });
  document.addEventListener('fuelway:planned', async e => {
    const mine = pending;
    pending = null;
    if (!mine) reset();
    const n = ++plans, t = e.detail;
    if (!(await switchedOn) || n !== plans) return;
    trip = t; view = e.view || {};
    // Until weather.js announces this trip's departure: a fresh plan may still get a forecast; a re-plan keeps the last zones.
    if (announced && announced.trip === t) take(announced);
    else if (!mine) loading = weatherOn;
    if (!mine) plannedAt = Date.now();
    // The trip is the truth: keep the records of the extra stops it really has, in the order sent.
    const ids = new Set((t.stops || []).filter(s => s.kind === 'stop').map(s => s.id));
    if (mine) added = new Map(mine.list.filter(s => ids.has(s.id)).map(s => [s.id, s]));
    // The stop just added: where it lands now, the start of its 30 minutes (#78).
    if (mine && mine.mode === 'add' && added.has(mine.focus)) added.set(mine.focus, { ...added.get(mine.focus), addedAt: arrival(mine.focus) });
    addRowButtons();
    markMine();
    box.hidden = false;
    fillTimes();
    if (answer) drawCards();
    if (mine) refocus(mine);
  });
  // weather.js announces each draw, a departure change included. Results found for another departure no longer hold.
  // A departure from weather.js: its time, the start's zone and the forecast's zones (none without a forecast).
  function take(d) { chosen = d.departure; zone = d.zone; zones = d.zones || null; loading = !!d.loading; }
  document.addEventListener('fuelway:departure', e => {
    const d = e.detail;
    if (!d) return;
    announced = d;
    if (d.trip !== trip) return;
    const before = chosen;
    take(d);
    if (box.hidden) return;
    fillTimes();
    if (before != null && chosen !== before) askIfMoved(before);
    if (answer && answer.departure !== chosen) { clearResults(); say(''); }
  });
  document.addEventListener('fuelway:weather-cleared', () => { chosen = null; announced = null; zones = null; loading = false; });
})();
