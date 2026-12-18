'use strict';
const $ = id => document.getElementById(id);
const money = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const api = window.fuelway;
// The tank, MPG and fuel type come from the car chosen in Saved cars (cars.js), not from these fields.
const FIELDS = ['origin', 'destination', 'reserve', 'startFraction', 'backupPrice', 'stopMinutes'];
const getField = k => $(k).value.trim();
const setField = (k, v) => { $(k).value = v; };
const FUEL_NAMES = { regular: 'regular', midgrade: 'mid-grade', premium: 'premium', diesel: 'diesel' };

// ---------- map ----------
let map = null, layer = null, tiles = null;
if (window.L) {
  map = L.map('map').setView([39.5, -98.35], 4);
  layer = L.layerGroup().addTo(map);
} else $('maplabel').textContent = 'Map unavailable. Your fuel plan still works.';

// Google roadmap tiles (Map Tiles API). Without them the route still draws on a plain background.
let tilesLoading = null;
function loadTiles() {
  if (!map || tiles) return Promise.resolve();
  return tilesLoading || (tilesLoading = loadTilesOnce().finally(() => { tilesLoading = null; }));
}
async function loadTilesOnce() {
  let s;
  try { s = await api.mapSession(); } catch (err) { s = { ok: false, error: 'Map unavailable: ' + ((err && err.message) || 'unknown error') }; }
  if (!s.ok) { $('maplabel').textContent = s.error; return; }
  tiles = L.tileLayer(`https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(s.session)}&key=${encodeURIComponent(s.key)}`,
    { maxZoom: 20, attribution: 'Map data © Google' }).addTo(map);
}

const say = (s, err = false) => { $('status').textContent = s; $('status').className = err ? 'error' : ''; };
api.onProgress(msg => say(msg));

// ---------- settings ----------
async function refreshSettings() {
  const s = await api.getSettings();
  const badge = $('keyBadge');
  if (s.hasKey) { badge.textContent = '●   Live prices on'; badge.className = 'badge'; }
  else { badge.textContent = '⚠   Add your Google API key to start'; badge.className = 'badge warn'; }
  $('keyState').textContent = s.builtIn ? 'Using the key built into this app. You only need to enter one to use your own instead.'
    : s.hasKey ? 'Saved key: ' + s.keyHint : 'No key saved yet.';
  return s;
}
function openSettings() { $('apiKey').value = ''; $('settings').hidden = false; $('apiKey').focus(); }
$('openSettings').onclick = openSettings;
$('keyBadge').onclick = () => { if ($('keyBadge').classList.contains('warn')) openSettings(); };
$('closeSettings').onclick = () => { $('settings').hidden = true; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('settings').hidden = true; });
$('settingsForm').onsubmit = async e => {
  e.preventDefault();
  const btn = $('saveKey'); btn.disabled = true; $('keyState').textContent = 'Testing key with Google…';
  let res;
  try { res = await api.setKey($('apiKey').value); }
  catch (err) { res = { ok: false, error: (err && err.message) || 'Could not save the key.' }; }
  finally { btn.disabled = false; }
  if (res.ok) { recent.clear(); await refreshSettings(); $('settings').hidden = true; if (tiles) { tiles.remove(); tiles = null; } loadTiles(); say('Key saved. You\'re ready to plan.'); }
  else $('keyState').textContent = res.error;
};

// ---------- results ----------
function clearResults() {
  ['distance', 'count', 'total', 'totalTime'].forEach(id => $(id).textContent = '—');
  $('countNote').hidden = true;
  $('saved').hidden = true; $('saved').textContent = '';
  $('timeNote').textContent = 'Driving plus fuel stops';
  $('duration').textContent = 'Your route, by road'; $('range').textContent = 'With a reserve built in';
  $('gallons').textContent = "Using each station's price";
  $('stops').replaceChildren(); $('purchase').textContent = '';
  if (layer) layer.clearLayers();
  recent.clear();
  document.dispatchEvent(new CustomEvent('fuelway:cleared'));
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function ago(iso) {
  if (!iso) return '';
  const h = (Date.now() - Date.parse(iso)) / 3600000;
  if (h < 1) return 'updated under an hour ago';
  if (h < 48) return `updated ${Math.round(h)} h ago`;
  return `updated ${Math.round(h / 24)} days ago`;
}
function row(number, title, detail, right, sub, extra) {
  const r = el('div', 'stop'); const body = el('div');
  const h = el('h3', null, title); if (extra && extra.pill) h.append(extra.pill);
  body.append(h);
  if (extra && extra.time) body.append(el('span', 'legtime', extra.time));
  body.append(el('p', 'help', detail));
  if (extra && extra.links) extra.links.forEach(([text, href], i) => { const a = el('a', null, text); a.href = href; a.target = '_blank'; a.rel = 'noopener'; if (i) a.style.marginLeft = '14px'; body.append(a); });
  const cost = el('div', 'cost', right); cost.append(el('small', null, sub));
  r.append(el('div', 'num', number), body, cost); $('stops').append(r);
  return body;
}
const tip = text => el('span', null, text); // Leaflet treats strings as HTML; elements are safe
const dur = sec => { const m = Math.round(sec / 60), h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${m}m`; };
const PRICE_NOTE = { station: 'Station price', nearby: 'No listed price — nearby average', backup: 'No prices nearby — your backup price' };

function render(t, input) {
  // The planner's stops are fuel stops and, when the trip has them, extra stops (kind 'stop'), in trip order. Only fuel
  // stops are numbered and priced. An extra stop may also be a fill-up (plan 5.6): its gallons and cost are in the trip's
  // totals, the FUEL STOPS card counts it (#60), and it lasts the longer of its own minutes and a fuel stop's.
  const fuel = t.stops.filter(s => s.kind !== 'stop'), extras = t.stops.filter(s => s.kind === 'stop');
  const filled = s => !!(s.fillUp && s.fillUp.status === 'filled'), fills = extras.filter(filled), bought = fuel.length + fills.length;
  const minutes = s => (filled(s) ? Math.max(s.minutes, t.stopMinutes) : s.minutes);
  $('distance').textContent = Math.round(t.miles).toLocaleString() + ' mi';
  $('duration').textContent = `${dur(t.drivingSeconds)} of driving`;
  $('totalTime').textContent = dur(t.totalSeconds);
  const parts = [];
  if (fuel.length) parts.push(`${fuel.length} × ${t.stopMinutes} min fuel stop${fuel.length === 1 ? '' : 's'}`);
  if (extras.length === 1) parts.push(`a ${minutes(extras[0])} min stop`);
  else if (extras.length) parts.push(`${extras.length} other stops (${dur(extras.reduce((a, s) => a + minutes(s) * 60, 0))})`);
  $('timeNote').textContent = parts.length ? 'Includes ' + parts.join(' and ') : 'No fuel stops needed';
  $('count').textContent = bought;
  $('countNote').textContent = `including ${fills.length} at ${fills.length === 1 ? 'a food stop' : 'food stops'}`;
  $('countNote').hidden = !fills.length;
  // The tank's range above the reserve, or the longest stretch between fills when a food stop just past the reserve point
  // fills up (#61) and makes one longer.
  const fillMiles = [0, ...t.stops.filter(s => s.kind !== 'stop' || filled(s)).map(s => s.mile)];
  const longest = Math.max(t.rangeMi - t.reserveMi, ...fillMiles.slice(1).map((m, i) => m - fillMiles[i]));
  $('range').textContent = `Up to ${Math.floor(longest)} mi between stops`;
  $('total').textContent = money(t.pumpCost);
  $('gallons').textContent = bought ? `${t.gallonsBought.toFixed(1)} gal bought${t.allPricesListed ? ' · all live prices' : ''}` : 'No fuel stops needed';
  // What you saved (plan 9.3; removable: these two lines, see README). The core sends savings only when there is one to show.
  $('saved').textContent = t.savings ? `$${Math.round(t.savings.saved).toLocaleString('en-US')} less than typical prices near your stops` : '';
  $('saved').hidden = !t.savings;
  $('maplabel').textContent = `${t.from.address} → ${t.to.address}`;

  // The stop rows feature files may add to (fuelway:planned's view.rows): index counts within each kind.
  const rows = [{ kind: 'start', el: row('A', 'Leave from ' + t.from.name, t.from.address, (input.tank * input.startFraction).toFixed(1) + ' gal', 'Starting fuel') }];
  let f = 0, x = 0;
  t.stops.forEach((s, i) => {
    const time = `🕑 ${s.legEstimated ? '~' : ''}${dur(s.legSeconds)} ${i ? 'from last stop' : 'from start'} · ${dur(s.arriveAfterSeconds)} into the trip`;
    const links = [['Directions ↗', `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}&travelmode=driving`]];
    if (s.kind === 'stop') {
      // A food stop that fills up just past the reserve point is the fuel stop (#61): the driver arrives a little under it.
      const under = s.arrivalFraction < t.reserveMi / t.rangeMi - 1e-9
        ? ` · arrive with ${s.arrivalGallons.toFixed(1)} gal (${Math.round(s.arrivalFraction * 100)}%, just under your reserve)` : '';
      const detail = `${minutes(s)} min stop · adds ${Math.round(s.detourSeconds / 60)} min of driving${under}${s.address ? '\n' + s.address : ''}`;
      const body = row('+', s.name, detail, `${minutes(s)} min`, 'Your stop', { links, time });
      const f = s.fillUp;
      if (f) body.querySelector('.help').after(el('p', 'fillup', f.status === 'filled'
        ? `Fill up at ${f.station.name} (${f.distanceMiles.toFixed(1)} mi) · ${money(f.price)}/gal · ${f.gallons.toFixed(1)} gal · ${money(f.cost)}`
        : f.status === 'over-half' ? 'Tank still over half full, no fill-up needed' : 'No gas within a mile of here'));
      rows.push({ kind: 'stop', index: x++, id: s.id, el: body });
      return;
    }
    const live = s.priceSource === 'station';
    const pill = el('span', 'pill ' + (live ? 'live' : 'est'), live ? money(s.price) + '/gal' : 'est. ' + money(s.price) + '/gal');
    const detail = `Mile ${s.mile.toFixed(0)} • ${s.legMiles.toFixed(0)} mi since last fill • arrive with ${s.arrivalGallons.toFixed(1)} gal (${Math.round(s.arrivalFraction * 100)}%) • fill ${s.gallons.toFixed(1)} gal\n${s.address}`;
    if (s.mapsUri) links.push(['Station on Google Maps ↗', s.mapsUri]);
    const n = f++;
    rows.push({ kind: 'fuel', index: n, el: row(n + 1, s.name, detail, money(s.cost), live ? 'Station price, ' + ago(s.updateTime) : PRICE_NOTE[s.priceSource], { pill, links, time }) });
  });
  const lastTime = `🕑 ${dur(t.finalLegSeconds)} ${t.stops.length ? 'from last stop' : 'drive'} · ${dur(t.totalSeconds)} total trip time`;
  rows.push({ kind: 'destination', el: row('B', 'Arrive at ' + t.to.name, t.to.address, t.arrivalGallons.toFixed(1) + ' gal', `Left in tank (${Math.round(t.arrivalFraction * 100)}%)`, { time: lastTime }) });
  $('purchase').textContent = bought
    ? `You'll spend about ${money(t.pumpCost)} on ${t.gallonsBought.toFixed(1)} gallons of ${FUEL_NAMES[input.fuel] || input.fuel} at the stops above. The trip burns ${t.gallonsUsed.toFixed(1)} gallons in all, including what you start with.`
    : `You can make it on what's in the tank. The trip burns about ${t.gallonsUsed.toFixed(1)} gallons.`;

  if (layer) {
    const line = L.polyline(t.points, { color: '#216451', weight: 5 }).addTo(layer);
    map.fitBounds(line.getBounds(), { padding: [25, 25] });
    L.circleMarker([t.from.lat, t.from.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#183b36', fillOpacity: 1 }).addTo(layer).bindTooltip(tip('Start: ' + t.from.name));
    L.circleMarker([t.to.lat, t.to.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#183b36', fillOpacity: 1 }).addTo(layer).bindTooltip(tip('Destination: ' + t.to.name));
    fuel.forEach((s, i) => L.circleMarker([s.lat, s.lng], { radius: 10, color: '#fff', weight: 3, fillColor: '#d4893f', fillOpacity: 1 })
      .addTo(layer).bindTooltip(tip(`Stop ${i + 1}: ${s.name} · ${money(s.price)}/gal`)));
    extras.forEach(s => L.circleMarker([s.lat, s.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#216451', fillOpacity: 1 })
      .addTo(layer).bindTooltip(tip(`Your stop: ${s.name}${filled(s) ? ` · fill up at ${s.fillUp.station.name}` : ''}`)));
  }
  return rows;
}

// ---------- planning ----------
$('planner').onsubmit = async e => {
  e.preventDefault();
  const s = await api.getSettings();
  if (!s.hasKey) { openSettings(); say('Add your Google API key first.', true); return; }
  // Saved cars: the chosen car; with none, Add your car first asks for one and Save carries on with it, Cancel stops.
  const car = await window.fuelwayCars.forPlan();
  if (!car) return;
  const input = Object.fromEntries(FIELDS.map(k => [k, getField(k)]));
  ['reserve', 'startFraction', 'stopMinutes'].forEach(k => input[k] = Number(input[k]));
  Object.assign(input, car);
  if (window.fuelwayPlaces) Object.assign(input, await window.fuelwayPlaces.forPlan()); // Place picker: picks, a GPS destination
  input.backupPrice = Number(input.backupPrice) || 0;
  if (here) input.originLatLng = here;
  await plan(input);
};
let lastPlanned = null; // inputs of the trip on screen, for fuelway:replan

// Recent trips by their planner input, so a re-plan back to one of them (removing the stop just added) shows it at once,
// with no new (billed) Google calls. Up to 5, each for 30 minutes (prices move); emptied by a plan from the form and a key
// change. No extra stops and an empty list plan the same trip. With the openHours switch on, the planner passes over
// stations closed at the departure (#96), so the departure is part of the key (#106): the same instant, or none. With it
// off the planner only copies the departure onto the trip (trip.js), so it is left out and a hit gets the one asked for now.
const RECENT = 5, RECENT_MS = 30 * 60 * 1000;
const recent = new Map();
// A hit is shown at once, in the same task as the request (nothing busy), so recall reads the switch already known; until
// it is known (no trip is on screen yet) the departure counts.
let dated = true;
const byDeparture = Promise.resolve().then(() => api.getFeatures()).then(f => !!f && f.openHours === true, () => false)
  .then(on => { dated = on; return on; });
const instant = d => (typeof d === 'string' && Number.isFinite(Date.parse(d)) ? Date.parse(d) : null);
const recentKey = (input, withDeparture) => JSON.stringify(Object.entries({ ...input, extraStops: input.extraStops || [], departure: withDeparture ? instant(input.departure) : null })
  .sort(([a], [b]) => (a < b ? -1 : 1)));
async function remember(input, trip) {
  const key = recentKey(input, await byDeparture);
  recent.delete(key);
  recent.set(key, { trip, at: Date.now() });
  if (recent.size > RECENT) recent.delete(recent.keys().next().value);
}
function recall(input) {
  const hit = recent.get(recentKey(input, dated));
  if (!hit || Date.now() - hit.at > RECENT_MS) return null;
  const trip = { ...hit.trip };
  delete trip.departure;
  return typeof input.departure === 'string' && Number.isFinite(Date.parse(input.departure)) ? { ...trip, departure: input.departure } : trip;
}

// Shows a planned trip and tells the feature files. keep: it replaces a trip still on screen, in this same task.
function show(trip, input, keep) {
  if (keep) { $('stops').replaceChildren(); $('purchase').textContent = ''; if (layer) layer.clearLayers(); }
  const rows = render(trip, input);
  lastPlanned = input;
  // detail is the trip; view is what feature files may draw on: the Leaflet map (in their own layer group) and the stop rows.
  // replan is true when the trip replaces one still on screen (no fuelway:cleared came before it).
  const planned = new CustomEvent('fuelway:planned', { detail: trip });
  planned.view = { map, rows };
  planned.replan = keep;
  document.dispatchEvent(planned);
  // Fill-ups at food stops count as fuel stops (#60) and are named by the food stop: "3 fuel stops (1 at Pizza Place)", or
  // "(at Pizza Place)" when every fill is at a food stop.
  const fills = trip.stops.filter(s => s.kind === 'stop' && s.fillUp && s.fillUp.status === 'filled').map(s => s.name);
  const count = trip.stops.filter(s => s.kind !== 'stop').length + fills.length;
  const names = n => (n.length < 3 ? n.join(' and ') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`);
  const where = !fills.length ? '' : ` (${fills.length === count ? '' : fills.length + ' '}at ${names(fills)})`;
  say(`Trip ready: ${count} fuel stop${count === 1 ? '' : 's'}${where}.`);
}

// A fresh plan clears the screen first. A re-plan (keep) shows a recent trip with the same input at once; otherwise it leaves
// the trip on screen until the new one is ready and swaps it in, so nothing goes blank; if it fails the old trip stays and
// 'fuelway:replan-failed' tells the feature that asked.
async function plan(input, { keep = false } = {}) {
  const known = keep && recall(input);
  if (known) { show(known, input, true); return; }
  if (!keep) lastPlanned = null;
  const controls = $('planner').querySelectorAll('input,select,button');
  const was = { text: $('status').textContent, error: $('status').className === 'error' };
  controls.forEach(c => c.disabled = true);
  if (keep) say('Updating your trip…');
  else { clearResults(); $('maplabel').textContent = 'Planning your route…'; }
  try {
    loadTiles(); // retry the map if it failed earlier (e.g. an API was just enabled)
    const res = await api.planTrip(input);
    if (!res.ok) throw new Error(res.error);
    await remember(input, res.result);
    show(res.result, input, keep);
  } catch (err) {
    const error = (err && err.message) || 'Something went wrong. Please try again.';
    if (!keep) { $('maplabel').textContent = 'No fuel plan yet'; say(error, true); return; }
    say(was.text, was.error);
    document.dispatchEvent(new CustomEvent('fuelway:replan-failed', { detail: { error } }));
  } finally { controls.forEach(c => c.disabled = false); }
}
// Feature files ask for a re-plan of the trip on screen with extra inputs, e.g. { departure }.
document.addEventListener('fuelway:replan', e => { if (lastPlanned) plan({ ...lastPlanned, ...e.detail }, { keep: true }); });

// ---------- current location (phones only) ----------
let here = null;
$('origin').addEventListener('input', () => { here = null; });
window.fuelwayHere = { get: () => here, set: at => { here = at; } }; // for the place picker's swap (places.js)
if (api.getLocation) {
  $('locate').hidden = false;
  $('locate').onclick = async () => {
    say('Finding your location…');
    const res = await api.getLocation();
    if (!res.ok) { say(res.error, true); return; }
    here = { lat: res.lat, lng: res.lng };
    $('origin').value = 'Current location';
    say('Starting from your current location.');
  };
}

// ---------- start ----------
refreshSettings().then(s => {
  if (s.hasKey) loadTiles();
  if (s.lastInputs) FIELDS.forEach(k => { const v = s.lastInputs[k]; if (v != null && v !== 0 && !((k === 'origin' || k === 'destination') && v === 'Current location')) setField(k, v); });
  if (!s.hasKey) openSettings();
});
