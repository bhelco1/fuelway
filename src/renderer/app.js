'use strict';
const $ = id => document.getElementById(id);
const money = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const api = window.fuelway;
const FIELDS = ['origin', 'destination', 'tank', 'mpg', 'fuel', 'reserve', 'startFraction', 'backupPrice', 'stopMinutes'];
// Fuel type is a set of radio buttons; everything else is a single input/select.
const getField = k => k === 'fuel' ? (document.querySelector('input[name="fuel"]:checked') || { value: 'regular' }).value : $(k).value.trim();
const setField = (k, v) => {
  if (k !== 'fuel') { $(k).value = v; return; }
  const r = document.querySelector(`input[name="fuel"][value="${String(v).replace(/[^a-z]/g, '')}"]`);
  if (r) r.checked = true;
};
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
  if (res.ok) { await refreshSettings(); $('settings').hidden = true; if (tiles) { tiles.remove(); tiles = null; } loadTiles(); say('Key saved. You\'re ready to plan.'); }
  else $('keyState').textContent = res.error;
};

// ---------- results ----------
function clearResults() {
  ['distance', 'count', 'total', 'totalTime'].forEach(id => $(id).textContent = '—');
  $('timeNote').textContent = 'Driving plus fuel stops';
  $('duration').textContent = 'Your route, by road'; $('range').textContent = 'With a reserve built in';
  $('gallons').textContent = "Using each station's price";
  $('stops').replaceChildren(); $('purchase').textContent = '';
  if (layer) layer.clearLayers();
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
  if (extra && extra.clock) body.append(el('div', 'clock', extra.clock));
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
// Clock times for a trip with a departure ("Mon 9:00 am"), in the departure's own UTC offset (the start's local time);
// null when the trip has no departure.
function clockFrom(departure) {
  const ms = Date.parse(departure || '');
  if (!Number.isFinite(ms)) return null;
  const m = /(Z|([+-])(\d{2}):(\d{2}))$/.exec(departure);
  const offset = !m ? null : m[1] === 'Z' ? 0 : (m[2] === '-' ? -1 : 1) * (Number(m[3]) * 60 + Number(m[4]));
  const fmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', ...(offset != null && { timeZone: 'UTC' }) });
  return seconds => fmt.format(ms + ((offset || 0) * 60 + seconds) * 1000).replace(/\s+/g, ' ').replace(/\b(AM|PM)\b/, s => s.toLowerCase());
}
const PRICE_NOTE = { station: 'Station price', nearby: 'No listed price — nearby average', backup: 'No prices nearby — your backup price' };

function render(t, input) {
  $('distance').textContent = Math.round(t.miles).toLocaleString() + ' mi';
  $('duration').textContent = `${dur(t.drivingSeconds)} of driving`;
  $('totalTime').textContent = dur(t.totalSeconds);
  $('timeNote').textContent = t.stops.length ? `Includes ${t.stops.length} × ${t.stopMinutes} min fuel stop${t.stops.length === 1 ? '' : 's'}` : 'No fuel stops needed';
  $('count').textContent = t.stops.length;
  $('range').textContent = `Up to ${Math.floor(t.rangeMi - t.reserveMi)} mi between stops`;
  $('total').textContent = money(t.pumpCost);
  $('gallons').textContent = t.stops.length ? `${t.gallonsBought.toFixed(1)} gal bought${t.allPricesListed ? ' · all live prices' : ''}` : 'No fuel stops needed';
  $('maplabel').textContent = `${t.from.address} → ${t.to.address}`;

  const clock = clockFrom(t.departure), at = seconds => clock && clock(seconds);
  // The stop rows feature files may add to (fuelway:planned's view.rows); row C adds kind 'stop'.
  const rows = [{ kind: 'start', el: row('A', 'Leave from ' + t.from.name, t.from.address, (input.tank * input.startFraction).toFixed(1) + ' gal', 'Starting fuel', { clock: at(0) }) }];
  t.stops.forEach((s, i) => {
    const live = s.priceSource === 'station';
    const pill = el('span', 'pill ' + (live ? 'live' : 'est'), live ? money(s.price) + '/gal' : 'est. ' + money(s.price) + '/gal');
    const detail = `Mile ${s.mile.toFixed(0)} • ${s.legMiles.toFixed(0)} mi since last fill • arrive with ${s.arrivalGallons.toFixed(1)} gal (${Math.round(s.arrivalFraction * 100)}%) • fill ${s.gallons.toFixed(1)} gal\n${s.address}`;
    const links = [['Directions ↗', `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}&travelmode=driving`]];
    if (s.mapsUri) links.push(['Station on Google Maps ↗', s.mapsUri]);
    const time = `🕑 ${s.legEstimated ? '~' : ''}${dur(s.legSeconds)} ${i ? 'from last stop' : 'from start'} · ${dur(s.arriveAfterSeconds)} into the trip`;
    rows.push({ kind: 'fuel', index: i, el: row(i + 1, s.name, detail, money(s.cost), live ? 'Station price, ' + ago(s.updateTime) : PRICE_NOTE[s.priceSource], { pill, links, time, clock: at(s.arriveAfterSeconds) }) });
  });
  const lastTime = `🕑 ${dur(t.finalLegSeconds)} ${t.stops.length ? 'from last stop' : 'drive'} · ${dur(t.totalSeconds)} total trip time`;
  rows.push({ kind: 'destination', el: row('B', 'Arrive at ' + t.to.name, t.to.address, t.arrivalGallons.toFixed(1) + ' gal', `Left in tank (${Math.round(t.arrivalFraction * 100)}%)`, { time: lastTime, clock: at(t.totalSeconds) }) });
  $('purchase').textContent = t.stops.length
    ? `You'll spend about ${money(t.pumpCost)} on ${t.gallonsBought.toFixed(1)} gallons of ${FUEL_NAMES[input.fuel] || input.fuel} at the stops above. The trip burns ${t.gallonsUsed.toFixed(1)} gallons in all, including what you start with.`
    : `You can make it on what's in the tank. The trip burns about ${t.gallonsUsed.toFixed(1)} gallons.`;

  if (layer) {
    const line = L.polyline(t.points, { color: '#216451', weight: 5 }).addTo(layer);
    map.fitBounds(line.getBounds(), { padding: [25, 25] });
    L.circleMarker([t.from.lat, t.from.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#183b36', fillOpacity: 1 }).addTo(layer).bindTooltip(tip('Start: ' + t.from.name));
    L.circleMarker([t.to.lat, t.to.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#183b36', fillOpacity: 1 }).addTo(layer).bindTooltip(tip('Destination: ' + t.to.name));
    t.stops.forEach((s, i) => L.circleMarker([s.lat, s.lng], { radius: 10, color: '#fff', weight: 3, fillColor: '#d4893f', fillOpacity: 1 })
      .addTo(layer).bindTooltip(tip(`Stop ${i + 1}: ${s.name} · ${money(s.price)}/gal`)));
  }
  return rows;
}

// ---------- planning ----------
$('planner').onsubmit = async e => {
  e.preventDefault();
  const s = await api.getSettings();
  if (!s.hasKey) { openSettings(); say('Add your Google API key first.', true); return; }
  const input = Object.fromEntries(FIELDS.map(k => [k, getField(k)]));
  ['tank', 'mpg', 'reserve', 'startFraction', 'stopMinutes'].forEach(k => input[k] = Number(input[k]));
  input.backupPrice = Number(input.backupPrice) || 0;
  if (here) input.originLatLng = here;
  await plan(input);
};
let lastPlanned = null; // inputs of the trip on screen, for fuelway:replan
async function plan(input) {
  lastPlanned = null;
  const controls = $('planner').querySelectorAll('input,select,button');
  controls.forEach(c => c.disabled = true); clearResults(); $('maplabel').textContent = 'Planning your route…';
  try {
    loadTiles(); // retry the map if it failed earlier (e.g. an API was just enabled)
    const res = await api.planTrip(input);
    if (!res.ok) { $('maplabel').textContent = 'No fuel plan yet'; say(res.error, true); return; }
    const rows = render(res.result, input);
    lastPlanned = input;
    // detail is the trip; view is what feature files may draw on: the Leaflet map (in their own layer group) and the stop rows.
    const planned = new CustomEvent('fuelway:planned', { detail: res.result });
    planned.view = { map, rows };
    document.dispatchEvent(planned);
    say(`Trip ready: ${res.result.stops.length} fuel stop${res.result.stops.length === 1 ? '' : 's'}.`);
  } catch (err) {
    say(err.message || 'Something went wrong. Please try again.', true);
  } finally { controls.forEach(c => c.disabled = false); }
}
// Feature files ask for a re-plan of the trip on screen with extra inputs, e.g. { departure }.
document.addEventListener('fuelway:replan', e => { if (lastPlanned) plan({ ...lastPlanned, ...e.detail }); });
$('print').onclick = () => window.print();
if (api.canPrint === false) $('print').hidden = true;

// ---------- current location (phones only) ----------
let here = null;
$('origin').addEventListener('input', () => { here = null; });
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
  if (s.lastInputs) FIELDS.forEach(k => { const v = s.lastInputs[k]; if (v != null && v !== 0 && !(k === 'origin' && v === 'Current location')) setField(k, v); });
  if (!s.hasKey) openSettings();
});
