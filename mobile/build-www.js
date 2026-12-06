// Builds mobile/www from the shared desktop UI (../src/renderer) + the phone bridge.
// Usage: node build-www.js   (reads the built-in key from ../fuelway-key.txt if present)
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const www = path.join(__dirname, 'www');
fs.rmSync(www, { recursive: true, force: true });
fs.cpSync(path.join(root, 'src', 'renderer'), www, { recursive: true });

let key = '';
try { key = fs.readFileSync(path.join(root, 'fuelway-key.txt'), 'utf8').replace(/\s+/g, ''); } catch { /* no built-in key */ }

esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'bridge.js')],
  bundle: true, format: 'iife', platform: 'browser', target: ['chrome90', 'safari15'],
  outfile: path.join(www, 'bridge.js'),
  define: { __FUELWAY_KEY__: JSON.stringify(key) },
  logLevel: 'warning',
});

let html = fs.readFileSync(path.join(www, 'index.html'), 'utf8');
html = html
  .replace('<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">')
  // Phone CSP: Google APIs are reached through Capacitor's native HTTP; tiles are plain images.
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: https://tile.googleapis.com; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://*.googleapis.com">`)
  .replace('<script src="app.js"></script>', '<script src="bridge.js"></script>\n<script src="app.js"></script>');
if (!html.includes('bridge.js') || !html.includes('viewport-fit=cover')) throw new Error('index.html patch failed');
fs.writeFileSync(path.join(www, 'index.html'), html);
console.log(`www built${key ? ' with built-in key' : ' (no built-in key)'}`);
