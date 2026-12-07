'use strict';
// The desktop build's key step (scripts/bundle-key.js), run against a temporary project folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'bundle-key.js');
const PLACEHOLDER = 'test-placeholder';

test('desktop build: key copied trimmed over an old one, never printed; no key removes a stale one and warns', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fuelway-key-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  const keyFile = path.join(root, 'fuelway-key.txt');
  const bundled = path.join(root, 'src', 'bundled-key.txt');
  const run = () => spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });

  fs.writeFileSync(bundled, 'old-placeholder');
  fs.writeFileSync(keyFile, `  ${PLACEHOLDER}\n\n`);
  let r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(bundled, 'utf8'), PLACEHOLDER);
  assert.ok(!(r.stdout + r.stderr).includes(PLACEHOLDER), 'the key was printed');

  fs.rmSync(keyFile);
  r = run();
  assert.equal(r.status, 0, 'a keyless build should carry on');
  assert.ok(!fs.existsSync(bundled), 'a stale bundled key from an earlier build was kept');
  assert.match(r.stderr, /fuelway-key\.txt is missing or empty: the app will ask for a key in Settings/);
});
