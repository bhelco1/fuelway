'use strict';
// Play the drive (plan 5.5): a car follows the route by trip time, waits at each stop (fuel or extra) for its minutes, and
// carries a bubble with the local time (labelled with its zone where that differs from the start's, plan 5.7), the nearest named place, the condition, the temperature and "after dark".
// A play/pause button, 1x/2x/4x (the whole trip in about 16, 8 and 4 seconds) and a slider over the trip's time.
// Self-contained: it makes no requests and only listens to weather.js's 'fuelway:weather' (detail: { trip, chosen, view })
// and 'fuelway:weather-cleared', and to app.js's 'fuelway:cleared'. It fades the balloons with the 'wx-faded' class on
// #map, which the weather block of styles.css styles. It draws in its own Leaflet layer group and the #wxDrive box, so
// taking out this file, its script tag, #wxDrive and its block in styles.css takes all of it out.
// The clock: one requestAnimationFrame loop, running only while playing. stop() cancels it, and every pause, arrival,
// slider move, clear and new plan goes through stop(). Progress comes from performance.now(), so a slow frame never
// slows the trip down.
(() => {
  const api = window.fuelway;
  const $ = id => document.getElementById(id);
  const box = $('wxDrive'), playBtn = $('wxPlay'), scrubber = $('wxScrub');
  const switchedOn = Promise.resolve().then(() => api.getFeatures()).then(f => !!f && f.weather === true && f.weatherDrive === true, () => false);

  const STEPS = 1000; // slider positions over the whole trip
  const FULL_TRIP_MS = 16000; // at 1x
  const STRIP = { clear: '#3f7f6b', some: '#e9a23b', postpone: '#7a2e1f', unknown: '#dde4dc' }; // from the mockup's strip
  const CAR = '<svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14l1.6-4.6A2 2 0 0 1 6.5 8h11a2 2 0 0 1 1.9 1.4L21 14v4H3z"/><circle cx="7.5" cy="18" r="1.6"/><circle cx="16.5" cy="18" r="1.6"/></svg>';
  const ICONS = { // the same icons as weather.js's balloons, from the mockup; fixed markup, no data in it
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    rain: '<path d="M7 15a4 4 0 0 1 .5-8 5 5 0 0 1 9.6 1.2A3.5 3.5 0 0 1 17 15z"/><path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/>',
    snow: '<path d="M12 2v20M3.3 7l17.4 10M20.7 7L3.3 17M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5"/>',
    wind: '<path d="M3 9h10a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7"/>',
    fog: '<path d="M4 8h16M4 12h12M8 16h12M4 20h9"/>',
  };

  let drive = null; // { trip, chosen, map, total, path, anchors, group, marker, car, bubble, t, playing, speed, frame, base }
  let speed = 1;
  let generation = 0; // bumped by every clear, so a draw announced before it can't bring an old car back

  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
  const fmt = (ms, timeZone, opts) => new Intl.DateTimeFormat('en-US', { timeZone, ...opts }).format(ms).replace(/\s+/g, ' ');
  const clock = (ms, timeZone) => fmt(ms, timeZone, { hour: 'numeric', minute: '2-digit' }).replace(/\b(AM|PM)\b/, s => s.toLowerCase());
  const dayKey = (ms, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  // The arrival time with its day, as in weather.js's arrivingAt (a copy, so this file stays removable on its own):
  // "4:48 am" on the departure's day, "4:48 am next day" on the next, "Tue 4:48 am" from then on.
  const arrivingAt = (time, arrival, toZone, departure, fromZone) => {
    const days = Math.round((Date.parse(dayKey(arrival, toZone)) - Date.parse(dayKey(departure, fromZone))) / 864e5);
    return days === 0 ? time : days === 1 ? `${time} next day` : `${fmt(arrival, toZone, { weekday: 'short' })} ${time}`;
  };
  // A time's zone label, as core timeline.js's zoneTag gives it (a copy, so this file stays removable on its own): the zone's
  // short name, after a space, when its offset at that instant differs from the start zone's; else nothing.
  const offset = (ms, timeZone) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
      .formatToParts(ms).map(x => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60000) * 60000;
  };
  const tag = (ms, timeZone, startZone) => (offset(ms, timeZone) === offset(ms, startZone) ? ''
    : ` ${new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(ms).find(x => x.type === 'timeZoneName').value}`);
  const shortName = p => String(p.town || p.name || p.place || '').split(',')[0];
  const capital = s => s.charAt(0).toUpperCase() + s.slice(1);

  // What a forecast point shows, as weather.js shows it on its balloons.
  const condition = p => (p.level === 'unknown' ? 'No forecast yet' : p.level === 'clear' ? p.conditionWord || 'Clear' : p.condition || p.conditionWord);
  const temp = p => (p.level !== 'unknown' && p.tempF != null ? `${Math.round(p.tempF)}°F` : '');
  function iconKind(p) {
    if (p.level === 'unknown') return null;
    const words = `${p.level === 'clear' ? '' : p.condition || ''} ${p.conditionWord || ''}`.toLowerCase();
    if (/snow|sleet|ice|freezing|blizzard|winter/.test(words)) return 'snow';
    if (/rain|shower|drizzle|thunder|storm|hail/.test(words)) return 'rain';
    if (/wind|gust/.test(words)) return 'wind';
    if (/fog|visibility|haze|mist|smoke/.test(words)) return 'fog';
    return p.dark ? 'moon' : 'sun';
  }

  // ---------- where the car is at a trip time ----------
  // Trip time to route mile: drive between anchors, stand still between arriving at a stop and leaving it (the next leg's
  // start), the same anchors core's timeline uses for the forecast points: each stop at its route position (routeMile, #32).
  function anchorsOf(trip) {
    const stops = trip.stops || [], list = [{ mile: 0, seconds: 0 }];
    stops.forEach((s, i) => {
      const next = stops[i + 1];
      list.push({ mile: s.routeMile, seconds: s.arriveAfterSeconds, stop: i });
      list.push({ mile: s.routeMile, seconds: next ? next.arriveAfterSeconds - next.legSeconds : trip.totalSeconds - trip.finalLegSeconds, stop: i });
    });
    list.push({ mile: trip.routeMiles, seconds: trip.totalSeconds });
    return list;
  }
  function mileAt(t) {
    const a = drive.anchors;
    let i = 1;
    while (i < a.length - 1 && a[i].seconds < t) i++;
    const p = a[i - 1], q = a[i];
    return q.seconds > p.seconds ? p.mile + (q.mile - p.mile) * Math.min(1, Math.max(0, (t - p.seconds) / (q.seconds - p.seconds))) : q.mile;
  }
  // The stop the car is standing at, if any (its index in trip.stops, fuel and extra stops alike); the bubble then shows that
  // stop and its forecast.
  function stoppedAt(t) {
    const a = drive.anchors;
    for (let i = 1; i < a.length - 1; i += 2) if (t >= a[i].seconds && t <= a[i + 1].seconds) return a[i].stop;
    return null;
  }
  // The route's own geometry, measured once, scaled to the trip's miles (as weather.js draws its stretches).
  function pathOf(trip) {
    const pts = trip.points || [], cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + L.latLng(pts[i - 1]).distanceTo(L.latLng(pts[i])));
    return { pts, cum, scale: cum.at(-1) > 0 ? trip.routeMiles / cum.at(-1) : 1 };
  }
  function latLngAt(mile) {
    const { pts, cum, scale } = drive.path;
    if (pts.length < 2) return L.latLng(pts[0] || [drive.trip.from.lat, drive.trip.from.lng]);
    const d = mile / scale;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const f = cum[i] > cum[i - 1] ? Math.min(1, Math.max(0, (d - cum[i - 1]) / (cum[i] - cum[i - 1]))) : 0;
    return L.latLng(pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f);
  }
  // The forecast point nearest in trip time: its place name (core's naming), its zone and its weather.
  const nearest = t => drive.chosen.points.reduce((best, p) => (Math.abs(p.secondsFromStart - t) < Math.abs(best.secondsFromStart - t) ? p : best));

  // ---------- drawing ----------
  function build(detail) {
    const { trip, chosen, view } = detail;
    const map = view.map;
    drive = { trip, chosen, map, total: trip.totalSeconds, t: 0, playing: false, frame: 0, base: null };
    drive.anchors = anchorsOf(trip);
    drive.path = pathOf(trip);
    drive.car = el('div', 'wxcar'); drive.car.innerHTML = CAR;
    drive.bubble = el('div', 'wxbub');
    drive.bubble.hidden = true;
    const top = el('div', 'wxbub-time'), row = el('div', 'wxbub-row'), icon = el('div', 'wxbub-icon'), words = el('div', 'wxbub-words');
    words.append(el('div', 'wxbub-cond'), el('div', 'wxbub-temp'));
    row.append(icon, words);
    drive.bubble.append(top, row, el('div', 'wxbub-place'));
    const pin = el('div'); pin.append(drive.car, drive.bubble);
    drive.group = L.layerGroup().addTo(map);
    drive.marker = L.marker(latLngAt(0), { icon: L.divIcon({ html: pin, className: 'wxcar-pin', iconSize: [0, 0] }), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(drive.group);
    map.on('zoomend moveend resize', place);
    box.hidden = false;
    setPlaying(false);
    labels();
    show();
  }

  function teardown() {
    stop();
    if (drive) {
      drive.map.off('zoomend moveend resize', place);
      drive.group.remove();
      drive.map.getContainer().classList.remove('wx-faded');
    }
    drive = null;
    box.hidden = true;
    scrubber.value = '0'; scrubber.removeAttribute('aria-valuetext');
    setPlaying(false);
  }

  // Start and end clocks under the slider, and the strip of weather levels over trip time.
  function labels() {
    const { chosen } = drive, first = chosen.points[0], last = chosen.points.at(-1);
    const fromZone = first.localZone, toZone = last.localZone || fromZone, arrive = chosen.departure + drive.total * 1000;
    $('wxDriveFrom').textContent = `${clock(chosen.departure, fromZone)} · ${shortName(first)}`;
    $('wxDriveTo').textContent = `${arrivingAt(clock(arrive, toZone) + tag(arrive, toZone, fromZone), arrive, toZone, chosen.departure, fromZone)} · ${shortName(last)}`;
    const pts = chosen.points, strip = $('wxStrip');
    strip.replaceChildren(...pts.map((p, i) => {
      const from = i ? (pts[i - 1].secondsFromStart + p.secondsFromStart) / 2 : 0;
      const to = i < pts.length - 1 ? (p.secondsFromStart + pts[i + 1].secondsFromStart) / 2 : drive.total;
      const s = el('div'); s.style.flex = `${Math.max(0, to - from)} 1 0`; s.style.background = STRIP[p.level] || STRIP.unknown;
      return s;
    }));
  }

  // Puts the car and its bubble at drive.t, fades the balloons while it is on the road, and moves the slider.
  function show() {
    const { t, total, chosen, bubble } = drive;
    drive.marker.setLatLng(latLngAt(mileAt(t)));
    const onRoad = t > 0 && t < total;
    drive.map.getContainer().classList.toggle('wx-faded', onRoad);
    scrubber.value = String(Math.round(t / total * STEPS));
    // Forecast points keep the trip's order within each kind, so a stop is the k-th point of its kind (fuel or extra).
    const stop = stoppedAt(t), stops = drive.trip.stops || [], s = stop != null ? stops[stop] : null, stopKind = s && s.kind === 'stop' ? 'stop' : 'fuel';
    const k = s ? stops.slice(0, stop).filter(q => (q.kind === 'stop' ? 'stop' : 'fuel') === stopKind).length : -1;
    const p = s ? chosen.points.filter(q => q.kind === stopKind)[k] || nearest(t) : nearest(t);
    const start = chosen.points[0].localZone, zone = p.localZone || start, at = chosen.departure + t * 1000;
    const when = `${fmt(at, zone, { weekday: 'short' })} ${clock(at, zone)}${tag(at, zone, start)}`;
    const where = !s ? capital(p.place) : stopKind === 'stop' ? `Your stop · ${s.minutes} min · ${capital(p.place)}`
      : `Fuel stop ${k + 1} · ${drive.trip.stopMinutes} min · ${capital(p.place)}`;
    bubble.className = `wxbub lvl-${p.level}`;
    bubble.querySelector('.wxbub-time').textContent = when.toUpperCase() + (p.dark ? ' · AFTER DARK' : '');
    bubble.querySelector('.wxbub-cond').textContent = condition(p);
    bubble.querySelector('.wxbub-temp').textContent = temp(p);
    bubble.querySelector('.wxbub-place').textContent = where;
    const kind = iconKind(p), icon = bubble.querySelector('.wxbub-icon');
    if (kind) icon.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[kind]}</svg>`;
    else icon.textContent = '?';
    scrubber.setAttribute('aria-valuetext', [`${when}${p.dark ? ' after dark' : ''}`, condition(p), temp(p), where].filter(Boolean).join(', '));
    bubble.hidden = !onRoad && !drive.playing;
    place();
  }

  // The bubble sits above the car (below it near the top of the map), slid sideways to stay on the map.
  function place() {
    if (!drive || drive.bubble.hidden) return;
    const { map, bubble } = drive, size = map.getSize(), c = map.latLngToContainerPoint(drive.marker.getLatLng());
    const w = bubble.offsetWidth, h = bubble.offsetHeight, edge = 8, gap = 30;
    const left = Math.min(Math.max(edge, c.x - w / 2), size.x - w - edge);
    const top = c.y - gap - h >= edge ? c.y - gap - h : Math.min(c.y + gap, size.y - h - edge);
    bubble.style.transform = `translate(${Math.round(left - c.x)}px, ${Math.round(top - c.y)}px)`;
  }

  // ---------- the clock ----------
  function stop() {
    if (drive && drive.frame) cancelAnimationFrame(drive.frame);
    if (drive) { drive.frame = 0; drive.base = null; }
  }
  function tick(now) {
    drive.frame = 0;
    const t = drive.base.t + (now - drive.base.now) / (FULL_TRIP_MS / speed) * drive.total;
    if (t >= drive.total) { drive.t = drive.total; drive.playing = false; stop(); setPlaying(false); show(); return; }
    drive.t = t; show();
    drive.frame = requestAnimationFrame(tick);
  }
  function play() {
    stop();
    if (drive.t >= drive.total) drive.t = 0;
    drive.playing = true; setPlaying(true); show();
    drive.base = { now: performance.now(), t: drive.t };
    drive.frame = requestAnimationFrame(tick);
  }
  function pause() { stop(); drive.playing = false; setPlaying(false); show(); }
  function setPlaying(on) {
    playBtn.textContent = on ? 'Pause' : drive && drive.t >= drive.total ? 'Play again' : 'Play the drive';
  }

  playBtn.onclick = () => { if (drive) (drive.playing ? pause : play)(); };
  box.querySelectorAll('[data-speed]').forEach(b => {
    b.onclick = () => {
      speed = Number(b.dataset.speed);
      box.querySelectorAll('[data-speed]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      if (drive && drive.playing) { stop(); drive.base = { now: performance.now(), t: drive.t }; drive.frame = requestAnimationFrame(tick); } // on from here, at the new speed
    };
  });
  scrubber.addEventListener('input', () => {
    if (!drive) return;
    stop(); drive.playing = false;
    drive.t = Number(scrubber.value) / STEPS * drive.total;
    setPlaying(false); show();
  });

  // ---------- events ----------
  document.addEventListener('fuelway:weather', async e => {
    const mine = generation;
    if (!(await switchedOn) || mine !== generation || !e.detail || !e.detail.view || !e.detail.view.map || !window.L) return;
    if (drive && drive.trip === e.detail.trip) { drive.chosen = e.detail.chosen; labels(); show(); return; } // a new departure: same place in the trip
    teardown(); build(e.detail);
  });
  const clear = () => { generation++; teardown(); };
  document.addEventListener('fuelway:weather-cleared', clear);
  document.addEventListener('fuelway:cleared', clear);
})();
