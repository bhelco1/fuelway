'use strict';
// Open when you get there (plan 9.2): each fuel stop row whose station lists its hours, and a food stop row whose fill-up
// station does, says whether it is open when the car gets there: "open when you get there", or "closed when you get there ·
// opens 5:00 am" in the station's own time. Hours not listed: nothing.
// The arrival is the departure chosen above the map plus the row's time into the trip, so a new Leave on or At changes the
// lines with no re-plan. Self-contained like stops.js: it listens to app.js's 'fuelway:planned' (the trip, plus event.view
// with the stop rows) and 'fuelway:cleared', and reads the departure from weather.js's 'fuelway:departure' (detail:
// { trip, departure }); with weather off it uses the trip's departure, or else the moment the trip was planned.
// openAt is a copy of core hours.js, so this file stays removable on its own.
// Find an open station: a fuel stop row closed when you get there also has a button that re-plans the trip once for that
// departure (app.js's 'fuelway:replan', detail { departure }, marked fresh so it is not a recent trip planned for another
// departure); the planner then passes over stations closed on arrival. A row still closed after that, for the same departure,
// says "· no open station nearby" and has no button. A food stop's fill-up gets no button: its station is chosen without hours.
// With the openHours switch off nothing is drawn.
(() => {
  const api = window.fuelway;
  const switchedOn = Promise.resolve().then(() => api.getFeatures()).then(f => !!f && f.openHours === true, () => false);
  const WEEK = 7 * 1440;

  let trip = null, rows = [], plannedAt = null, chosen = null, announced = null, plans = 0;
  let asked = null, tried = null; // the departure (ms) of this file's re-plan while it runs, and of the last one that came back

  // ---------- hours (a copy of core hours.js) ----------
  const known = p => !!p && !!p.currentOpeningHours && Array.isArray(p.currentOpeningHours.periods) && Number.isFinite(p.utcOffsetMinutes);
  const localMinute = (p, ms) => { const d = new Date(ms + p.utcOffsetMinutes * 60000); return d.getUTCDay() * 1440 + d.getUTCHours() * 60 + d.getUTCMinutes(); };
  const at = t => t.day * 1440 + (t.hour || 0) * 60 + (t.minute || 0);
  const periods = p => p.currentOpeningHours.periods.slice(0, 50).filter(x => x && x.open);
  function openAt(p, ms) {
    if (!known(p)) return null;
    const m = localMinute(p, ms);
    for (const x of periods(p)) {
      if (!x.close) return true;
      const o = at(x.open);
      let c = at(x.close);
      if (c <= o) c += WEEK;
      if ((m >= o && m < c) || (m + WEEK >= o && m + WEEK < c)) return true;
    }
    return false;
  }
  function nextOpen(p, ms) {
    const m = localMinute(p, ms);
    let best = null;
    for (const x of periods(p)) { const wait = ((at(x.open) - m) % WEEK + WEEK) % WEEK || WEEK; if (best === null || wait < best) best = wait; }
    return best === null ? null : (Math.floor(ms / 60000) + best) * 60000;
  }

  // ---------- the lines ----------
  // A time in the station's own clock, as Add a stop shows a place's: "5:00 am"; with the weekday when it is a day or more away.
  const fmt = (ms, opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(ms).replace(/\s+/g, ' ').replace(/\b(AM|PM)\b/, s => s.toLowerCase());
  const local = (p, ms, from) => `${ms - from >= 864e5 ? `${fmt(ms + p.utcOffsetMinutes * 60000, { weekday: 'short' })} ` : ''}${fmt(ms + p.utcOffsetMinutes * 60000, { hour: 'numeric', minute: '2-digit' })}`;
  function line(place, arrival) {
    const open = openAt(place, arrival);
    if (open === null) return null;
    if (open) return { text: 'open when you get there', closed: false };
    const opens = nextOpen(place, arrival);
    return { text: `closed when you get there${opens === null ? '' : ` · opens ${local(place, opens, arrival)}`}`, closed: true };
  }
  const departure = () => chosen ?? (trip.departure ? Date.parse(trip.departure) : plannedAt);
  function draw() {
    document.querySelectorAll('.stop .openhours, .stop .openfind').forEach(x => x.remove());
    if (!trip) return;
    const fuel = trip.stops.filter(s => s.kind !== 'stop'), extras = trip.stops.filter(s => s.kind === 'stop');
    for (const r of rows) {
      const s = r.kind === 'fuel' ? fuel[r.index] : r.kind === 'stop' ? extras[r.index] : null;
      if (!s || !r.el) continue;
      const place = s.kind === 'stop' ? s.fillUp && s.fillUp.status === 'filled' && s.fillUp.station : s;
      const said = place && line(place, departure() + s.arriveAfterSeconds * 1000);
      if (!said) continue;
      const p = document.createElement('p');
      p.className = 'openhours' + (said.closed ? ' closed' : '');
      p.textContent = said.text;
      (r.el.querySelector('.fillup') || r.el.querySelector('.help')).after(p);
      if (!said.closed || s.kind === 'stop') continue;
      if (tried === departure()) { p.textContent += ' · no open station nearby'; continue; }
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'textbutton openfind'; b.textContent = 'Find an open station'; b.disabled = asked !== null;
      b.setAttribute('aria-label', `Find an open station instead of ${s.name}`);
      b.onclick = find;
      p.after(b);
    }
  }
  function find() {
    if (!trip || asked !== null) return;
    asked = departure();
    document.querySelectorAll('.stop .openfind').forEach(b => { b.disabled = true; });
    const ask = new CustomEvent('fuelway:replan', { detail: { departure: new Date(asked).toISOString() } });
    ask.fresh = true;
    document.dispatchEvent(ask);
  }

  // ---------- events ----------
  document.addEventListener('fuelway:cleared', () => { trip = null; rows = []; chosen = null; announced = null; asked = null; tried = null; plans++; });
  document.addEventListener('fuelway:planned', async e => {
    const n = ++plans, t = e.detail;
    if (asked !== null) { tried = asked; asked = null; }
    if (!e.replan || plannedAt == null) plannedAt = Date.now();
    if (!(await switchedOn) || n !== plans) return;
    trip = t; rows = (e.view && e.view.rows) || [];
    chosen = announced && announced.trip === t ? announced.departure : null;
    draw();
  });
  document.addEventListener('fuelway:departure', e => {
    const d = e.detail;
    if (!d) return;
    announced = d;
    if (d.trip !== trip) return;
    chosen = d.departure;
    draw();
  });
  document.addEventListener('fuelway:replan-failed', () => { if (asked === null) return; asked = null; if (trip) draw(); });
  document.addEventListener('fuelway:weather-cleared', () => { chosen = null; announced = null; if (trip) draw(); });
})();
