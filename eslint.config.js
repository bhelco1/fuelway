'use strict';
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: ['node_modules/', 'dist/', 'coverage/', 'test-results/', 'mobile/www/', 'mobile/android/', 'mobile/node_modules/', 'src/renderer/vendor/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' },
  },
  {
    // Node: Electron's main and preload, the build scripts, the tests and this file.
    files: ['**/*.js'],
    ignores: ['src/core/**', 'mobile/bridge-core.js', 'src/renderer/**', 'mobile/bridge.js'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // Runs in Node tests, in Electron's main process and, bundled, on the phone: no DOM, no Node-only globals.
    files: ['src/core/**/*.js', 'mobile/bridge-core.js'],
    languageOptions: { globals: { ...globals['shared-node-browser'], ...globals.commonjs } },
  },
  {
    // L is Leaflet, loaded by its own <script> tag in index.html.
    files: ['src/renderer/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, L: 'readonly' } },
  },
  {
    // __FUELWAY_KEY__ is replaced at bundle time by esbuild's define in build-www.js.
    files: ['mobile/bridge.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.browser, __FUELWAY_KEY__: 'readonly' } },
  },
  {
    // Functions passed to Playwright's page.evaluate run in the browser page.
    files: ['test/ui.test.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
];
