'use strict';
// Weather on the trip map (plan 5.5): a departure picker, one sentence with a button to switch to a better departure,
// balloons on the map, the bad stretch of road drawn thick, a weather tag on each stop row, and Google's source line.
// Each stop row also gains its arrival time, in that place's own time zone, for the chosen departure, with the zone's short
// name when it differs from the start's (plan 5.7; core weatherscore.js gives each point its localZone and zoneLabel).
// Self-contained like sendtophone.js: app.js announces 'fuelway:planned' (the trip, plus event.view with the map and the
// stop rows) and 'fuelway:cleared'. Choosing a departure never re-plans the trip (the fuel plan doesn't depend on it, and
// re-planning repeats billed searches): every candidate is already scored in the one weatherFor result, so the screen
// just redraws from it. Everything drawn here lives in this file's own Leaflet layer group, the #weather box and the
// times and tags it adds to the rows, so taking the feature out takes all of it out.
// With the weather switch off nothing is asked for or drawn, and #weather stays hidden.
// When the weather goes away (a new plan, a clear, the switch off) this file announces 'fuelway:weather-cleared'
// (Stops along the way listens for it).
// The departure picker (Leave on, At) is there once a trip is planned, whatever the weather: the departure sets the whole
// trip's times, not only its weather (#65). It offers "Now" first, then every half hour still ahead to 6 pm on the fifth day,
// where the weather's candidate departures (and so its forecast) end (#79). "Now" is the moment the trip was planned, or the
// moment it was chosen again; it is the default, and a re-plan keeps it. Until a forecast is ready, or when there is none, the
// times are in this device's zone (the start's zone comes with its forecast) and the rows' times come from the trip. With a
// forecast, a departure that is not one of its candidates is scored by one more weatherFor call with that departure (the
// forecasts are cached, so it asks Google nothing); the better-time button still offers only a candidate.
// Quiet when the weather is quiet (plan 9.5), by the departure's worst level: clear all the way keeps the sentence (ending
// with the trip's low and high temperature) and the source line but draws no balloons, legend or row tags; some weather (or no forecast somewhere) shows the legend, and a
// balloon and a row tag only where a point isn't clear, the start and the arrival included; postpone shows everything.
// Hook for Stops along the way (stops.js): every draw, with a forecast or without, announces 'fuelway:departure' (detail:
// { trip, departure, zone, zones, loading }; zone undefined: this device's; zones: each forecast point's { secondsFromStart,
// mile, timeZone }, or null without a forecast; loading: a forecast may still come), and stops.js's re-plans carry that
// departure back in trip.departure, which start() keeps.
(() => {
  const api = window.fuelway;
  const $ = id => document.getElementById(id);
  const box = $('weather');
  const switchedOn = Promise.resolve().then(() => api.getFeatures()).then(f => !!f && f.weather === true, () => false);

  const PLAIN = 'Weather forecasts are not available for this trip right now.';
  // Without a forecast the half hours run to 6 pm on the fifth day, where core weatherscore.js's candidates end; with one,
  // to its own last candidate.
  const HALF = 1800000, DAYS = 5, LAST_HOUR = 18;
  const BALLOON_KINDS = ['start', 'fuel', 'stop', 'destination']; // 'stop': an extra stop (Stops along the way)
  const SUFFIX = { start: 'start', fuel: 'fuel', stop: 'stop', destination: 'arrive' };
  // Route colours and widths from the approved mockup (docs/mockup-weather-map.dc.html).
  const ROUTE_COLOUR = { some: '#e9a23b', postpone: '#7a2e1f' };
  const GAP = 12; // between a balloon and its place
  const ICONS = { // the mockup's icons; fixed markup, no data in it
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    rain: '<path d="M7 15a4 4 0 0 1 .5-8 5 5 0 0 1 9.6 1.2A3.5 3.5 0 0 1 17 15z"/><path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/>',
    snow: '<path d="M12 2v20M3.3 7l17.4 10M20.7 7L3.3 17M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5"/>',
    wind: '<path d="M3 9h10a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7"/>',
    fog: '<path d="M4 8h16M4 12h12M8 16h12M4 20h9"/>',
  };

  let run = 0;          // bumped by every plan and clear, so a late answer for an old trip is dropped
  let state = null;     // the trip on screen: { trip, view, result, zone, chosen, group, balloons, added, plain, picked, asking }
  let nowAt = null;     // the "Now" departure (ms): when the trip was planned, or when Now was chosen again; kept by a re-plan
  const thisMinute = () => Math.floor(Date.now() / 60000) * 60000; // a departure is to the minute, as the clock shows it

  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
  const fmt = (ms, timeZone, opts) => new Intl.DateTimeFormat('en-US', { timeZone, ...opts }).format(ms).replace(/\s+/g, ' ');
  const dayKey = (ms, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  const dayLabel = (ms, timeZone) => fmt(ms, timeZone, { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', ''); // Mon Dec 7
  const clock = (ms, timeZone) => fmt(ms, timeZone, { hour: 'numeric', minute: '2-digit' }).replace(/\b(AM|PM)\b/, s => s.toLowerCase()); // 6:00 am
  const slotLabel = (ms, timeZone) => { const t = clock(ms, timeZone); return t === '12:00 pm' ? 'Noon' : t; };
  const weekday = (ms, timeZone) => fmt(ms, timeZone, { weekday: 'short' });
  // The arrival time with its day: the time alone on the departure's day, "next day" on the next, from then its weekday
  // ("Tue 4:48 am"). Each day is the calendar day in its own place's zone.
  const arrivingAt = (time, arrival, toZone, departure, fromZone) => {
    const days = Math.round((Date.parse(dayKey(arrival, toZone)) - Date.parse(dayKey(departure, fromZone))) / 864e5);
    return days === 0 ? time : days === 1 ? `${time} next day` : `${weekday(arrival, toZone)} ${time}`;
  };

  // ---------- what a point shows ----------
  // Everything at postpone; otherwise only where it isn't clear (so nothing on a clear trip).
  const loud = p => state.chosen.level === 'postpone' || p.level !== 'clear';
  const condition = p => (p.level === 'unknown' ? 'No forecast yet' : p.level === 'clear' ? p.conditionWord || 'Clear' : p.condition || p.conditionWord);
  const temp = p => (p.level !== 'unknown' && p.tempF != null ? `${Math.round(p.tempF)}°F` : null);
  function iconKind(p) {
    if (p.level === 'unknown') return null;
    const words = `${p.level === 'clear' ? '' : p.condition || ''} ${p.conditionWord || ''}`.toLowerCase();
    if (/snow|sleet|ice|freezing|blizzard|winter/.test(words)) return 'snow';
    if (/rain|shower|drizzle|thunder|storm|hail/.test(words)) return 'rain';
    if (/wind|gust/.test(words)) return 'wind';
    if (/fog|visibility|haze|mist|smoke/.test(words)) return 'fog';
    return p.dark ? 'moon' : 'sun';
  }
  function icon(p) {
    const span = el('span', 'wxb-icon'), kind = iconKind(p);
    if (!kind) { span.textContent = '?'; return span; }
    span.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[kind]}</svg>`;
    return span;
  }
  // A clear trip shows no balloons, so its sentence carries the temperatures instead: the lowest and highest, whole °F, at
  // the hours you'd be at each point. "Good to go. Dry roads the whole way · 18–41°F"; one figure when they're the same.
  // The range goes straight after core's "the whole way", before any note that follows it (". A forecast this far ahead
  // is less certain."); at the end if that wording ever changes.
  const WHOLE_WAY = 'the whole way';
  function withTemps(sentence, points) {
    const t = points.map(p => p.tempF).filter(Number.isFinite).map(Math.round);
    if (!t.length) return sentence;
    const lo = Math.min(...t), hi = Math.max(...t), range = ` · ${lo === hi ? lo : `${lo}–${hi}`}°F`;
    const at = sentence.indexOf(WHOLE_WAY);
    if (at < 0) return `${sentence.replace(/\.$/, '')}${range}`;
    const end = at + WHOLE_WAY.length, rest = sentence.slice(end).replace(/^\./, '');
    return `${sentence.slice(0, end)}${range}${rest ? `.${rest}` : ''}`;
  }
  const shortName = p => String((p.kind !== 'stop' && p.town) || p.name || p.place || '').split(',')[0]; // an extra stop goes by its own name
  const balloonName = p => (SUFFIX[p.kind] ? `${shortName(p)} · ${SUFFIX[p.kind]}` : p.place.charAt(0).toUpperCase() + p.place.slice(1));
  const localTime = p => {
    const z = p.localZone || state.zone;
    return `${weekday(p.arrival, z)} ${p.localTime || clock(p.arrival, z)}${p.zoneLabel ? ` ${p.zoneLabel}` : ''}`;
  };

  // ---------- the box ----------
  function show(mode, message = '') {
    box.hidden = false; box.dataset.state = mode;
    const ready = mode === 'ready';
    $('wxPicker').hidden = !state;
    ['wxVerdict', 'wxSource'].forEach(id => { $(id).hidden = !ready; });
    box.querySelector('.wxlegend').hidden = !ready;
    if (!ready) $('wxNote').hidden = true;
    $('wxMessage').textContent = message; $('wxMessage').hidden = !message;
  }

  // Removes what draw() added to the map and the rows.
  function undraw() {
    if (state.group) { state.group.remove(); state.group = null; }
    if (state.view.map) state.view.map.off('zoomend moveend resize', layout);
    state.added.forEach(x => x.remove());
    state.added = []; state.balloons = [];
  }

  function reset() {
    run++;
    if (state) undraw();
    state = null; box.hidden = true; delete box.dataset.state;
    document.dispatchEvent(new CustomEvent('fuelway:weather-cleared'));
  }

  // ---------- the departures offered ----------
  // "Now", then each half hour after it up to `end`, and the chosen departure if it is none of those (a re-plan keeps it).
  function offered(end, keep) {
    const list = [nowAt];
    for (let t = Math.floor(nowAt / HALF) * HALF + HALF; t <= end; t += HALF) list.push(t);
    if (Number.isFinite(keep) && !list.includes(keep)) list.push(keep);
    return list.sort((a, b) => a - b);
  }
  // Without a forecast: 6 pm on the fifth day in this device's zone. With one: its last candidate.
  const lastOffered = () => {
    if (!state.plain) return state.result.candidates.at(-1).departure;
    const d = new Date(nowAt);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + DAYS - 1, LAST_HOUR).getTime();
  };
  // The trip's own times for a departure, without a forecast (the same anchors as core's timeline: each stop's
  // arriveAfterSeconds, the trip's totalSeconds).
  function timesAt(trip, departure) {
    const stops = trip.stops || [], at = [0, ...stops.map(s => s.arriveAfterSeconds), trip.totalSeconds];
    const kinds = ['start', ...stops.map(s => (s.kind === 'stop' ? 'stop' : 'fuel')), 'destination'];
    return { departure, points: kinds.map((kind, i) => ({ kind, arrival: departure + at[i] * 1000 })) };
  }
  // A forecast result's scoring of a departure: one of its candidates, or the departure it was asked for; null if neither.
  const scored = (result, departure) => result.candidates.find(c => c.departure === departure)
    || (result.chosen && result.chosen.departure === departure ? result.chosen : null);
  const usable = result => !!(result && result.status === 'ok' && result.candidates.length);
  async function forecast(trip, departure) {
    let res;
    try { res = await api.weatherFor({ ...trip, departure: new Date(departure).toISOString() }); } catch (err) { res = { ok: false, error: err && err.message }; }
    return res && res.ok ? res.result : null;
  }

  // The picker without a forecast, at the departure kept (else Now), in this device's zone.
  function plain(trip, view, kept) {
    state = { trip, view, result: null, zone: undefined, chosen: timesAt(trip, Number.isFinite(kept) ? kept : nowAt), group: null, balloons: [], added: [], plain: true, picked: false };
  }

  // keep: a re-plan (a stop added or removed) leaves the last trip's weather on screen until this one's is ready.
  async function start(trip, view, keep = false) {
    const mine = run;
    if (!(await switchedOn) || mine !== run) return;
    // A trip re-planned with a departure (Stops along the way does this when a stop is added or removed) keeps it, so the
    // driver's choice in the picker survives the re-plan; a fresh trip leaves Now.
    const asked = trip.departure ? Date.parse(trip.departure) : nowAt;
    if (!keep) { plain(trip, view, asked); draw('loading', 'Checking the weather along your route…'); }
    let result = await forecast(trip, asked);
    if (mine !== run) return;
    // A departure picked while the forecast loaded is kept: scored by asking again for it (from the cached forecasts).
    const kept = state && state.plain && state.picked ? state.chosen.departure : asked;
    if (usable(result) && !scored(result, kept)) {
      const again = await forecast(trip, kept);
      if (mine !== run) return;
      if (usable(again)) result = again;
    }
    const chosen = usable(result) ? scored(result, kept) : null;
    // A kept forecast is swapped in one go. Only when there is nothing to swap in does the weather go.
    if (keep && !chosen) reset(); else if (state) undraw();
    if (result && result.status === 'off') { reset(); return; }
    if (!chosen) {
      if (!state) plain(trip, view, kept);
      draw('failed', (result && result.message) || PLAIN);
      return;
    }
    state = { trip, view, result, zone: result.candidates[0].points[0].timeZone, chosen, group: null, balloons: [], added: [] };
    draw();
  }

  // mode, message: how the box shows a trip without a forecast (loading or failed).
  function draw(mode, message) {
    const { result, chosen, zone } = state;
    // Picker: the days offered, and the times on the chosen day.
    const day = dayKey(chosen.departure, zone), days = new Map();
    offered(lastOffered(), chosen.departure).forEach(t => { const k = dayKey(t, zone); if (!days.has(k)) days.set(k, []); days.get(k).push(t); });
    $('wxDay').replaceChildren(...[...days].map(([k, ts]) => { const o = el('option', null, dayLabel(ts[0], zone)); o.value = k; return o; }));
    $('wxDay').value = day;
    $('wxTime').replaceChildren(...days.get(day).map(t => {
      const o = el('option', null, t === nowAt ? 'Now' : slotLabel(t, zone));
      o.value = String(t);
      if (t === nowAt) o.dataset.now = '';
      return o;
    }));
    $('wxTime').value = String(chosen.departure);
    state.days = days;
    if (state.plain) {
      show(mode, message);
      markRows();
      document.dispatchEvent(new CustomEvent('fuelway:departure', { detail: { trip: state.trip, departure: chosen.departure, zone, zones: null, loading: mode === 'loading' } }));
      return;
    }

    const end = chosen.points.at(-1), endZone = end.localZone || zone;
    const arriving = arrivingAt(`${end.localTime || clock(end.arrival, endZone)}${end.zoneLabel ? ` ${end.zoneLabel}` : ''}`, end.arrival, endZone, chosen.departure, zone);
    $('wxWhen').textContent = `Leaving ${dayLabel(chosen.departure, zone)} ${slotLabel(chosen.departure, zone)} · arriving ${arriving}`.toUpperCase();
    $('wxSentence').textContent = chosen.level === 'clear' ? withTemps(chosen.sentence, chosen.points) : chosen.sentence;
    $('wxSwitch').textContent = chosen.switchLabel || '';
    $('wxSwitch').hidden = !chosen.switchLabel;

    const notes = [];
    if (result.missing.length) notes.push(`No forecast yet ${joinAnd(result.missing.map(stretch))}.`);
    if (result.alertsNote) notes.push(result.alertsNote);
    $('wxNote').textContent = notes.join(' ');
    show('ready');
    $('wxNote').hidden = !notes.length;
    box.querySelector('.wxlegend').hidden = chosen.level === 'clear';

    markRows();
    if (state.view.map && window.L) { drawRoute(); drawBalloons(); }
    const zones = chosen.points.map(p => ({ secondsFromStart: p.secondsFromStart, mile: p.mile, timeZone: p.localZone }));
    document.dispatchEvent(new CustomEvent('fuelway:departure', { detail: { trip: state.trip, departure: chosen.departure, zone, zones, loading: false } }));
  }

  const stretch = s => (Math.round(s.fromMile) === Math.round(s.toMile) ? `at mile ${Math.round(s.fromMile)}` : `between mile ${Math.round(s.fromMile)} and ${Math.round(s.toMile)}`);
  const joinAnd = list => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]);

  // ---------- choosing a departure: on screen only, never a re-plan ----------
  // A candidate, or a departure already scored, is drawn at once from the result here. Another (a half hour off the
  // candidates, or Now) is scored by asking weatherFor for it: the forecasts are cached, so Google is asked nothing.
  function choose(departure) {
    if (!state) return;
    const known = state.plain ? timesAt(state.trip, departure) : scored(state.result, departure);
    if (known) { take(known); return; }
    const mine = run, asking = state.asking = {};
    forecast(state.trip, departure).then(result => {
      if (mine !== run || !state || state.asking !== asking) return;
      const pick = usable(result) && scored(result, departure);
      // Nothing for it: the picker goes back to the departure on screen, and says so.
      if (!pick) { state.asking = null; undraw(); draw(); $('wxMessage').textContent = 'Couldn\'t check the weather for that time. Try again.'; $('wxMessage').hidden = false; return; }
      state.result = result;
      take(pick);
    });
    function take(pick) {
      const wasOnSwitch = document.activeElement === $('wxSwitch');
      state.chosen = pick; state.picked = true; state.asking = null;
      undraw(); draw(box.dataset.state, $('wxMessage').textContent);
      if (wasOnSwitch && $('wxSwitch').hidden) $('wxTime').focus(); // the button went away; keep the keyboard nearby
    }
  }
  // Choosing Now again is leaving at this moment.
  const chooseNow = () => { nowAt = thisMinute(); choose(nowAt); };
  // A new day keeps the time of day, or takes the next one offered that day (Now's minutes are off the half hours).
  $('wxDay').onchange = e => {
    if (!state) return;
    const hm = t => fmt(t, state.zone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const list = state.days.get(e.target.value) || [], want = hm(state.chosen.departure);
    const pick = list.find(t => hm(t) >= want) ?? list.at(-1);
    if (pick === nowAt) chooseNow(); else if (pick != null) choose(pick);
  };
  $('wxTime').onchange = e => { const o = e.target.selectedOptions[0]; if (o && 'now' in o.dataset) chooseNow(); else choose(Number(e.target.value)); };
  $('wxSwitch').onclick = () => { if (state && state.chosen.better) choose(state.chosen.better.departure); };
  // Hook for Stops along the way (stops.js): 'fuelway:set-departure' (detail: { departure }, ms) sets that departure exactly as
  // the picker would, so its "Go back" restores the one before (Now, at its kept instant, comes back as Now).
  document.addEventListener('fuelway:set-departure', e => { const t = e.detail && e.detail.departure; if (Number.isFinite(t)) choose(t); });

  // ---------- stop rows: the arrival time first, a weather tag last ----------
  function markRows() {
    // Fuel and extra-stop rows carry their index within their kind; the forecast points keep the trip's order within each kind.
    const points = state.chosen.points, ofKind = kind => points.filter(p => p.kind === kind);
    for (const row of state.view.rows || []) {
      const p = row.kind === 'start' ? points[0] : row.kind === 'destination' ? points.at(-1) : row.kind === 'fuel' || row.kind === 'stop' ? ofKind(row.kind)[row.index] : null;
      if (!p || !row.el) continue;
      const time = el('div', 'wxclock', localTime(p));
      row.el.prepend(time); state.added.push(time);
      if (state.plain || !loud(p)) continue;
      const t = el('span', `wxtag lvl-${p.level}`, [condition(p), temp(p)].filter(Boolean).join(' · '));
      row.el.append(t); state.added.push(t);
    }
  }

  // A re-planned trip's rows keep the room their time and tag take until its forecast is drawn, so the page doesn't shrink.
  // With a forecast on screen, a tag's room is kept only if it shows tags (a clear trip shows none).
  function holdRows(view) {
    const tags = state.plain || state.chosen.points.some(loud);
    for (const row of view.rows || []) {
      if (!row.el) continue;
      const time = el('div', 'wxclock', '…');
      row.el.prepend(time); state.added.push(time);
      if (tags) { const t = el('span', 'wxtag wxhold', '…'); row.el.append(t); state.added.push(t); }
    }
  }

  // ---------- the map ----------
  function group() {
    if (!state.group) state.group = L.layerGroup().addTo(state.view.map);
    return state.group;
  }

  // The stretches at "some" or "postpone": each point stands for the road half-way to its neighbours; neighbours at the
  // same level join up. Drawn over the route line: a white casing, the level's colour, and a dashed mark on postpone.
  function drawRoute() {
    const { trip, chosen } = state, pts = trip.points || [], miles = trip.routeMiles;
    if (pts.length < 2 || !(miles > 0)) return;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + L.latLng(pts[i - 1]).distanceTo(L.latLng(pts[i])));
    const scale = miles / cum.at(-1);
    const at = mile => {
      const d = mile / scale; let i = 1;
      while (i < cum.length - 1 && cum[i] < d) i++;
      const f = cum[i] > cum[i - 1] ? Math.min(1, Math.max(0, (d - cum[i - 1]) / (cum[i] - cum[i - 1]))) : 0;
      return { i, ll: [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f] };
    };
    const slice = (from, to) => { const a = at(from), b = at(to); return [a.ll, ...pts.slice(a.i, b.i), b.ll]; };
    const points = chosen.points, stretches = [];
    points.forEach((p, i) => {
      if (!ROUTE_COLOUR[p.level]) return;
      const from = i ? (points[i - 1].mile + p.mile) / 2 : 0, to = i < points.length - 1 ? (p.mile + points[i + 1].mile) / 2 : miles;
      const last = stretches.at(-1);
      if (last && last.level === p.level && last.to >= from) last.to = to; else stretches.push({ level: p.level, from, to });
    });
    const line = (lls, style, cls) => L.polyline(lls, { ...style, className: `wx-route ${cls}`, interactive: false, lineCap: 'round', lineJoin: 'round' }).addTo(group());
    for (const s of stretches) {
      const lls = slice(s.from, s.to);
      line(lls, { color: '#fffefa', weight: 13, opacity: 1 }, 'wx-casing');
      line(lls, { color: ROUTE_COLOUR[s.level], weight: 11, opacity: 1 }, `wx-${s.level}`);
      if (s.level === 'postpone') line(lls, { color: '#ffffff', weight: 2, opacity: 1, dashArray: '5 7' }, 'wx-mark');
    }
    // Keep the trip's own start, fuel and end dots on top of the thick stretch (their order only; nothing else changes).
    if (stretches.length) state.view.map.eachLayer(l => { if (l instanceof L.CircleMarker) l.bringToFront(); });
  }

  // One balloon over the start, each fuel stop, each extra stop and the destination, plus the worst moment when it is
  // somewhere else; below postpone, only those that aren't clear.
  function drawBalloons() {
    const points = state.chosen.points;
    const worst = state.chosen.level === 'clear' ? null : points.find(p => p.level === state.chosen.level);
    const shown = points.filter(p => (BALLOON_KINDS.includes(p.kind) || p === worst) && loud(p));
    state.balloons = shown.map(p => {
      const b = el('div', `wxb lvl-${p.level}`);
      const words = el('div', 'wxb-words');
      words.append(el('div', 'wxb-cond', condition(p)));
      if (temp(p)) words.append(el('div', 'wxb-temp', temp(p)));
      const row = el('div', 'wxb-row'); row.append(icon(p), words);
      b.append(el('div', 'wxb-name', balloonName(p)), el('div', 'wxb-time', localTime(p)), row);
      L.marker([p.lat, p.lng], { icon: L.divIcon({ html: b, className: 'wxb-pin', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(group());
      return { el: b, latlng: L.latLng(p.lat, p.lng) };
    });
    state.view.map.on('zoomend moveend resize', layout);
    layout();
  }

  // Balloon placement: each balloon may sit on any of a fixed set of spots around its place (above, below, beside, the
  // corners, each slid along its side, at three distances), nearest first. A depth-first search along the route takes the
  // first arrangement where every balloon is on the map, clear of the map's controls and route label, and none overlaps
  // another, preferring spots that leave the other
  // places' dots uncovered. If there is none, each balloon takes the spot that overlaps least. Re-run after every zoom
  // or move, so the balloons stay apart after the fuel plan's own zoom to the route.
  const MAX_STEPS = 20000;
  function layout() {
    if (!state || !state.balloons.length) return;
    const map = state.view.map, size = map.getSize(), n = state.balloons.length;
    const anchors = state.balloons.map(b => map.latLngToContainerPoint(b.latlng));
    const dots = anchors.map(a => ({ l: a.x - 6, r: a.x + 6, t: a.y - 6, b: a.y + 6 }));
    const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
    const outside = r => Math.max(0, -r.l) + Math.max(0, r.r - size.x) + Math.max(0, -r.t) + Math.max(0, r.b - size.y);
    const frame = map.getContainer().getBoundingClientRect();
    const blocks = [...map.getContainer().querySelectorAll('.leaflet-control'), ...map.getContainer().parentElement.querySelectorAll('.maplabel')]
      .filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return { l: r.left - frame.left, r: r.right - frame.left, t: r.top - frame.top, b: r.bottom - frame.top }; });
    const spots = state.balloons.map(({ el: b }, i) => {
      const a = anchors[i], w = b.offsetWidth, h = b.offsetHeight, list = [];
      [GAP, GAP * 3, GAP * 6].forEach((g, ring) => [
        [-w / 2, -h - g], [-w / 2, g], [g, -h / 2], [-w - g, -h / 2], [g, -h - g], [-w - g, -h - g], [g, g], [-w - g, g],
        [-w + 16, -h - g], [-16, -h - g], [-w + 16, g], [-16, g], [g, -h + 12], [g, -12], [-w - g, -h + 12], [-w - g, -12],
      ].forEach(([dx, dy], k) => {
        const r = { l: a.x + dx, t: a.y + dy, r: a.x + dx + w, b: a.y + dy + h };
        const covers = dots.some((d, j) => j !== i && overlap(r, d) > 0);
        list.push({ dx, dy, r, out: outside(r) + blocks.reduce((sum, x) => sum + overlap(r, x), 0), rank: (covers ? 1000 : 0) + ring * 100 + k });
      }));
      return list.sort((x, y) => x.rank - y.rank);
    });
    const pick = [];
    let steps = 0;
    const fit = i => {
      if (i === n) return true;
      for (const c of spots[i]) {
        if (++steps > MAX_STEPS) return false;
        if (c.out > 0 || pick.slice(0, i).some(p => overlap(p.r, c.r) > 0)) continue;
        pick[i] = c;
        if (fit(i + 1)) return true;
      }
      return false;
    };
    if (!fit(0)) spots.forEach((list, i) => {
      pick[i] = list.reduce((best, c) => {
        const score = c.out * 1e6 + pick.slice(0, i).reduce((s, p) => s + overlap(p.r, c.r), 0);
        return !best || score < best.score ? { ...c, score } : best;
      }, null);
    });
    state.balloons.forEach(({ el: b }, i) => { b.style.transform = `translate(${Math.round(pick[i].dx)}px, ${Math.round(pick[i].dy)}px)`; });
  }

  document.addEventListener('fuelway:cleared', reset);
  document.addEventListener('fuelway:planned', e => {
    if (e.replan && state) { run++; holdRows(e.view || {}); start(e.detail, e.view || {}, true); return; }
    reset(); nowAt = thisMinute(); start(e.detail, e.view || {});
  });
})();
