'use strict';
// Copies the built-in key from fuelway-key.txt into src/bundled-key.txt, where src/main.js reads it.
// Runs before each desktop build (predist:mac, predist:win). Never prints the key.
// Usage: node scripts/bundle-key.js [project folder]   (the folder argument is for tests)
const fs = require('fs');
const path = require('path');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const bundled = path.join(root, 'src', 'bundled-key.txt');

let key = '';
try { key = fs.readFileSync(path.join(root, 'fuelway-key.txt'), 'utf8').trim(); } catch { /* no key file */ }

if (key) {
  fs.writeFileSync(bundled, key, { mode: 0o600 });
  console.log('Built-in key copied into src/bundled-key.txt');
} else {
  // A keyless build is legitimate (a friend brings their own key), so warn and carry on.
  // Remove any key left by an earlier build so it isn't bundled by mistake.
  fs.rmSync(bundled, { force: true });
  console.warn('Warning: fuelway-key.txt is missing or empty: the app will ask for a key in Settings');
}
