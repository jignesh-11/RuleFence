/* Playwright config for the QA lane. Reads the qa: block from openspec/config.yaml (via qa-config) so the
 * whole suite is driven by config — point base_url at any running site (any stack) and run. Parallel + fast. */
const { defineConfig, devices } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { loadQaConfig } = require('./support/qa-config');

const qa = loadQaConfig();

// Ensure the storageState file exists before `use.storageState` is read (global-setup fills it for real).
try {
  fs.mkdirSync(path.dirname(qa.auth.state_path), { recursive: true });
  if (!fs.existsSync(qa.auth.state_path)) fs.writeFileSync(qa.auth.state_path, JSON.stringify({ cookies: [], origins: [] }));
} catch { /* ignore */ }

module.exports = defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.js',
  fullyParallel: true,          // SPEED: run test cases concurrently
  workers: qa.workers,
  timeout: qa.test_timeout_ms,  // per-test budget. Raise via qa.test_timeout_ms (or QA_TEST_TIMEOUT)
  expect: { timeout: qa.action_timeout_ms },
  forbidOnly: true,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'reports/qa-results.json' }],   // machine result — the qa-execute gate reads this
  ],
  globalSetup: require.resolve('./support/global-setup'),
  use: {
    baseURL: qa.base_url,
    headless: !qa.headed,
    launchOptions: { slowMo: Number(process.env.QA_SLOWMO) || 0 },   // slow each action for a headed watch
    actionTimeout: qa.action_timeout_ms,   // fail-fast: no long hangs on a bad selector
    navigationTimeout: 30000,
    storageState: qa.auth.state_path,       // reuse the one sign-in across every worker
    screenshot: qa.evidence.screenshots === 'on-failure' ? 'only-on-failure' : 'off',
    trace: qa.evidence.trace === 'on-failure' ? 'retain-on-failure' : 'off',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
