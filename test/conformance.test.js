'use strict';
// Engineering standard v2, rule 9.2: CI and test config still meet the rules visible in them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const ci = read('.github/workflows/ci.yml');
const scripts = JSON.parse(read('package.json')).scripts;
const testFiles = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort();

// Recorded in projects.md of the engineering standard; raise them, never lower them.
const LINE_FLOOR = 97;
const BRANCH_FLOOR = 84;

// Each `run:` command in the workflow, a multi-line block joined into one string.
function runCommands(yaml) {
  const lines = yaml.split('\n');
  const out = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!m) return;
    if (!/^[|>]/.test(m[2])) { out.push(m[2]); return; }
    const block = [];
    for (let j = i + 1; j < lines.length; j++) {
      const indent = lines[j].match(/^\s*/)[0].length;
      if (lines[j].trim() && indent <= m[1].length) break;
      block.push(lines[j].trim());
    }
    out.push(block.join('\n'));
  });
  return out;
}

const gateScripts = () => Object.entries(scripts).filter(([name]) => /^(test|lint)/.test(name));

test('conformance (4.1): CI runs on push to main, on pull requests and weekly', () => {
  const on = ci.match(/^on:\n((?:[ \t]+.*\n|\n)*)/m);
  assert.ok(on, 'workflow has no top-level on: block');
  const triggers = on[1];
  assert.match(triggers, /^\s+push:\s*\n\s+branches:\s*\[[^\]]*\bmain\b[^\]]*\]/m, 'no push trigger on main');
  assert.match(triggers, /^\s+pull_request:/m, 'no pull_request trigger');
  assert.match(triggers, /^\s+schedule:\s*\n\s+-\s*cron:/m, 'no schedule trigger');
});

test('conformance (4.3): CI fails below the recorded line and branch coverage floors', () => {
  assert.match(ci, /run:\s*npm run test:ci:core\b/, 'CI does not run test:ci:core');
  const script = scripts['test:ci:core'];
  const rc = fs.existsSync(path.join(ROOT, '.c8rc.json')) ? JSON.parse(read('.c8rc.json')) : {};
  const flag = name => { const m = script.match(new RegExp(`--${name}[ =](\\d+(?:\\.\\d+)?)`)); return m ? Number(m[1]) : undefined; };
  const checks = /--check-coverage\b/.test(script) || rc['check-coverage'] === true;
  assert.ok(/\bc8\b/.test(script) && checks, 'test:ci:core has no c8 coverage check');
  const lines = flag('lines') ?? rc.lines;
  const branches = flag('branches') ?? rc.branches;
  assert.ok(lines >= LINE_FLOOR, `line floor ${lines} is below the recorded ${LINE_FLOOR}`);
  assert.ok(branches >= BRANCH_FLOOR, `branch floor ${branches} is below the recorded ${BRANCH_FLOOR}`);
});

test('conformance (5.1): no CI step or test/lint script discards a failure', () => {
  assert.doesNotMatch(ci, /continue-on-error/, 'a step uses continue-on-error');
  const commands = [
    ...runCommands(ci).map(c => ['ci.yml run', c]),
    ...gateScripts().map(([name, c]) => [`npm script ${name}`, c]),
  ];
  assert.ok(commands.length > 0);
  for (const [where, cmd] of commands) {
    assert.doesNotMatch(cmd, /\|\||\bset \+e\b|;\s*(true|:|exit 0)\s*$|\bexit 0\b/m, `${where} discards its exit status: ${cmd}`);
  }
});

test('conformance (5.2): test retries are off everywhere', () => {
  assert.doesNotMatch(ci, /retr(y|ies)|rerun/i, 'ci.yml retries something');
  for (const [name, cmd] of Object.entries(scripts)) {
    assert.doesNotMatch(cmd, /--test-(retries|rerun-failures)|\bretr(y|ies)\b/, `npm script ${name} retries tests`);
  }
  for (const file of testFiles) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.doesNotMatch(src, /\b(test|it|describe|suite)(\.\w+)?\s*\([^)]*\{[^}]*\bretr(y|ies)\s*:/, `${file} gives a test a retry option`);
  }
});

test('conformance (5.4): no focused tests, and every skip names its reason and an issue', () => {
  const skip = /\.(skip|todo)\s*\(|\b(skip|todo)\s*:/;
  const reason = /\/[/*].*[A-Za-z]{3}.*#\d+/;
  for (const file of testFiles) {
    const lines = fs.readFileSync(path.join(__dirname, file), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const where = `${file}:${i + 1}`;
      assert.doesNotMatch(line, /\.only\s*\(|\bonly\s*:\s*true\b/, `${where} is a focused test`);
      if (skip.test(line)) {
        assert.ok(reason.test(line) || reason.test(lines[i - 1] || ''), `${where} skips a test without a reason and issue (#N) in a comment`);
      }
    });
  }
});
