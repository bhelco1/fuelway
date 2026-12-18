'use strict';
// Place picker (bug #100): up to 5 suggestions under Starting location and Destination as you type, from Google's
// Autocomplete (New) through window.fuelway.autocomplete, and the ⇅ button that swaps the two ends. Picking one looks up
// where it is (window.fuelway.placeDetails) and the trip is planned from that place, with no Text Search for that end.
// Billing (README, "Place picker"): each field's search has its own session token, ended by the pick's details call; a new
// token after a pick or once the field is cleared. Asks only from 3 characters, 250 ms after typing stops, never twice for
// the same text in one session, and an answer for older text never replaces the list for newer text.
// app.js asks window.fuelwayPlaces.forPlan() for the picks and a GPS destination when Plan my trip is pressed, and lends
// its GPS start (the phone's current location) through window.fuelwayHere. Removable: see README, "Place picker".
(() => {
  const $ = id => document.getElementById(id);
  const api = window.fuelway;
  const MIN_CHARS = 3, WAIT_MS = 250;
  const field = id => ({ id, input: $(id), list: $(id + 'List'), token: null, asked: new Map(), seq: 0, timer: null, items: [], active: -1, pick: null, picking: null, gps: null });
  const origin = field('origin'), destination = field('destination'), fields = [origin, destination];
  let on = false;
  const switchedOn = Promise.resolve().then(() => api.getFeatures()).then(f => !!f && f.placePicker === true, () => false);

  // The GPS position at an end: the start's is app.js's current location; the destination's only comes from a swap.
  const here = window.fuelwayHere || { get: () => null, set: () => {} };
  const gpsOf = f => (f === origin ? here.get() : f.gps);
  const setGps = (f, at) => { if (f === origin) here.set(at); else f.gps = at; };
  const newToken = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''));
  const endSession = f => { f.token = null; f.asked = new Map(); };

  function close(f) {
    f.list.hidden = true; f.list.replaceChildren(); f.items = []; f.active = -1;
    f.input.setAttribute('aria-expanded', 'false'); f.input.removeAttribute('aria-activedescendant');
  }
  function show(f, items) {
    close(f);
    if (!items.length || document.activeElement !== f.input) return;
    f.items = items;
    f.list.append(...items.map((s, i) => {
      const li = document.createElement('li');
      li.id = `${f.id}Option${i}`; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', 'false');
      const main = document.createElement('span'); main.className = 'placemain'; main.textContent = s.main;
      const secondary = document.createElement('span'); secondary.className = 'placesecondary'; secondary.textContent = s.secondary;
      li.append(main, secondary);
      li.addEventListener('mousedown', e => e.preventDefault()); // keep focus in the field, so the list stays for the click
      li.addEventListener('click', () => choose(f, i));
      return li;
    }));
    f.list.hidden = false; f.input.setAttribute('aria-expanded', 'true');
  }
  function highlight(f, i) {
    f.active = i;
    [...f.list.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
    if (i >= 0) { f.input.setAttribute('aria-activedescendant', f.list.children[i].id); f.list.children[i].scrollIntoView({ block: 'nearest' }); }
    else f.input.removeAttribute('aria-activedescendant');
  }

  async function ask(f, text) {
    if (!f.token) f.token = newToken();
    const seq = f.seq, token = f.token;
    let answer = f.asked.get(text);
    if (!answer) {
      const asked = f.asked;
      answer = Promise.resolve().then(() => api.autocomplete(text, token)).then(r => (r && r.ok && Array.isArray(r.result) ? r.result : null), () => null);
      asked.set(text, answer);
      answer.then(items => { if (!items) asked.delete(text); }); // a failed request may be asked again
    }
    const items = await answer;
    if (seq !== f.seq || f.input.value.trim() !== text) return; // typed on since: a newer list is coming
    show(f, items || []);
  }

  function typed(f) {
    if (!on) return;
    const text = f.input.value.trim();
    f.seq++; clearTimeout(f.timer); f.picking = null;
    if (f.pick && f.input.value !== f.pick.text) f.pick = null; // editing drops the pick (its session ended with the pick)
    if (f === destination) f.gps = null;
    if (text.length < MIN_CHARS) { close(f); if (!text) endSession(f); return; }
    f.timer = setTimeout(() => ask(f, text), WAIT_MS);
  }

  function choose(f, i) {
    const s = f.items[i];
    if (!s) return;
    const text = s.secondary ? `${s.main}, ${s.secondary}` : s.main, token = f.token;
    close(f); clearTimeout(f.timer); f.seq++;
    f.input.value = text; f.pick = null; setGps(f, null);
    endSession(f); // the details call below ends this search's session; the next search gets a new token
    const picking = f.picking = Promise.resolve().then(() => api.placeDetails(s.placeId, token)).then(r => (r && r.ok ? r.result : null), () => null).then(d => {
      if (f.picking !== picking) return;
      f.picking = null;
      // Without the details the text stays, and the trip looks it up as typed text.
      if (d && Number.isFinite(d.lat) && Number.isFinite(d.lng) && f.input.value === text) {
        f.pick = { text, place: { name: s.main, address: d.address || text, lat: d.lat, lng: d.lng, placeId: d.placeId || s.placeId } };
      }
    });
  }

  function keydown(f, e) {
    if (f.list.hidden) return; // Enter with the list closed submits the form as before
    const n = f.items.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight(f, (f.active + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(f, f.active <= 0 ? n - 1 : f.active - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(f, Math.max(0, f.active)); }
    else if (e.key === 'Escape') { e.preventDefault(); close(f); }
  }

  // Swap: text, picks and GPS positions change ends; a GPS start becomes a GPS destination ("Current location") and back.
  function swap() {
    fields.forEach(f => { clearTimeout(f.timer); f.seq++; f.picking = null; close(f); endSession(f); });
    [origin.input.value, destination.input.value] = [destination.input.value, origin.input.value];
    [origin.pick, destination.pick] = [destination.pick, origin.pick];
    const [a, b] = [gpsOf(origin), gpsOf(destination)];
    setGps(origin, b); setGps(destination, a);
    // The status line under Plan my trip says where the GPS position is now, in app.js's words, or nothing.
    const status = $('status');
    status.className = '';
    status.textContent = destination.gps ? 'Heading to your current location.' : here.get() ? 'Starting from your current location.' : '';
  }

  switchedOn.then(yes => {
    on = yes;
    if (!on) return;
    for (const f of fields) {
      f.input.setAttribute('role', 'combobox'); f.input.setAttribute('aria-autocomplete', 'list');
      f.input.setAttribute('aria-controls', f.list.id); f.input.setAttribute('aria-expanded', 'false');
      f.input.setAttribute('autocomplete', 'off');
      f.input.addEventListener('input', () => typed(f));
      f.input.addEventListener('keydown', e => keydown(f, e));
      f.input.addEventListener('blur', () => close(f));
    }
    // The current location replaces a pick at the start.
    if ($('locate')) $('locate').addEventListener('click', () => { origin.pick = null; origin.picking = null; endSession(origin); close(origin); });
    $('swapRow').hidden = false;
    $('swapEnds').addEventListener('click', swap);
    $('planner').addEventListener('submit', () => fields.forEach(f => { clearTimeout(f.timer); f.seq++; close(f); }));
  });

  window.fuelwayPlaces = {
    // What Plan my trip adds to the trip's input: { originPlace, destinationPlace, destinationLatLng }, each only when set.
    async forPlan() {
      if (!(await switchedOn)) return {};
      await Promise.all(fields.map(f => f.picking));
      const out = {};
      if (origin.pick) out.originPlace = origin.pick.place;
      if (destination.pick) out.destinationPlace = destination.pick.place;
      if (destination.gps) out.destinationLatLng = destination.gps;
      return out;
    },
  };
})();
