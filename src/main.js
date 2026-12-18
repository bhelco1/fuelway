'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { planFullTrip, testKey } = require('./core/trip');
const { createTileSession } = require('./core/google');
const { weatherFor } = require('./core/weather');
const { findStops } = require('./core/stops');
const features = require('./core/features');
const { createCarsApi } = require('./core/cars');
const { suggestPlaces, pickPlace } = require('./core/places'); // Place picker

const configPath = () => path.join(app.getPath('userData'), 'config.json');

function readConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch { return {}; }
}
function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
}
// Key built into the app at build time (from fuelway-key.txt), so friends don't need their own.
function bundledKey() {
  try { return fs.readFileSync(path.join(__dirname, 'bundled-key.txt'), 'utf8').trim(); } catch { return ''; }
}
function savedKey() {
  const cfg = readConfig();
  if (cfg.keyEnc && safeStorage.isEncryptionAvailable()) {
    try { return safeStorage.decryptString(Buffer.from(cfg.keyEnc, 'base64')); } catch { return ''; }
  }
  return cfg.key || '';
}
// A key saved in Settings wins; otherwise use the built-in one.
const getKey = () => savedKey() || bundledKey();
function setKey(key) {
  const cfg = readConfig();
  delete cfg.key; delete cfg.keyEnc;
  if (key) {
    if (safeStorage.isEncryptionAvailable()) cfg.keyEnc = safeStorage.encryptString(key).toString('base64');
    else cfg.key = key;
  }
  writeConfig(cfg);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1320, height: 900, minWidth: 380, minHeight: 600,
    title: 'Fuelway', backgroundColor: '#f5f5ed',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Links (Google Maps directions etc.) open in the person's normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
}

ipcMain.handle('settings:get', () => {
  const own = savedKey(), k = getKey(), cfg = readConfig();
  return { hasKey: !!k, builtIn: !own && !!k, keyHint: own ? '••••' + own.slice(-4) : '', lastInputs: cfg.lastInputs || null };
});
ipcMain.handle('settings:setKey', async (_e, key) => {
  key = String(key || '').trim();
  if (!key) { setKey(''); return { ok: true }; }
  try { await testKey(key); setKey(key); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
// Saved cars (plan 9.4), kept in the config beside lastInputs.
const cars = createCarsApi({
  read: () => readConfig().cars || null,
  write: state => { const cfg = readConfig(); cfg.cars = state; writeConfig(cfg); },
  lastInputs: () => readConfig().lastInputs || null,
});
ipcMain.handle('cars:get', () => cars.getCars());
ipcMain.handle('cars:save', (_e, draft, id) => cars.saveCar(draft, id));
ipcMain.handle('cars:delete', (_e, id) => cars.deleteCar(id));
ipcMain.handle('cars:choose', (_e, id) => cars.chooseCar(id));
ipcMain.handle('features:get', () => ({ ...features }));
ipcMain.handle('clipboard:write', (_e, text) => { clipboard.writeText(String(text || '')); return true; });
let tileSession = null; // { key, session, expiry }
ipcMain.handle('map:session', async () => {
  const key = getKey();
  if (!key) return { ok: false, error: 'No API key.' };
  const now = Date.now() / 1000;
  if (!tileSession || tileSession.key !== key || tileSession.expiry - now < 3600) {
    try { tileSession = { key, ...(await createTileSession(key)) }; }
    catch (err) { tileSession = null; return { ok: false, error: err.message }; }
  }
  return { ok: true, session: tileSession.session, key };
});
ipcMain.handle('trip:plan', async (e, input) => {
  const cfg = readConfig(); cfg.lastInputs = input; writeConfig(cfg);
  try {
    const result = await planFullTrip(input, { apiKey: getKey(), progress: msg => e.sender.send('trip:progress', msg) });
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err.message || 'Something went wrong planning this trip.' };
  }
});
// Weather for a planned trip (the trip object planTrip returned); the key stays in this process.
ipcMain.handle('weather:for', async (_e, trip) => {
  try { return { ok: true, result: await weatherFor(trip, { apiKey: getKey(), features }) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'Something went wrong getting the weather.' }; }
});
// Places to stop at along the way (plan 5.4), for a planned trip; the key stays in this process.
ipcMain.handle('stops:find', async (_e, trip, request) => {
  try { return { ok: true, result: await findStops(trip, request, { apiKey: getKey(), features }) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'Something went wrong finding places to stop.' }; }
});
// Place picker: suggestions as you type and the place picked; the key stays in this process.
ipcMain.handle('places:suggest', async (_e, text, sessionToken) => {
  try { return { ok: true, result: await suggestPlaces(text, sessionToken, { apiKey: getKey(), features }) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'Could not get suggestions.' }; }
});
ipcMain.handle('places:details', async (_e, placeId, sessionToken) => {
  try { return { ok: true, result: await pickPlace(placeId, sessionToken, { apiKey: getKey(), features }) }; }
  catch (err) { return { ok: false, error: (err && err.message) || 'Could not look up that place.' }; }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
