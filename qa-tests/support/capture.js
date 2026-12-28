/* Shared interactive-login capture. Opens a VISIBLE browser, waits for the human to sign in as the given
 * role, and saves that role's storage state. The tool never sees or types a password. Tech-agnostic. */
const { chromium } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

function sameOrigin(url, base) { try { return new URL(url).origin === new URL(base).origin; } catch { return false; } }

async function captureRole(qa, role) {
  const statePath = qa.auth.sessions[role];
  if (!statePath) throw new Error(`unknown role "${role}" — add it under qa.auth.sessions in openspec/config.yaml`);
  const probe = new URL(qa.auth.probe_path || '/', qa.base_url).toString();

  console.log('\n============================================================');
  console.log(`  SIGN IN as the "${role}" account — a browser window is open.`);
  console.log('  The run continues automatically once you are signed in.');
  console.log('  (The tool never sees or types your password.)');
  console.log('============================================================\n');

  const browser = await chromium.launch({ headless: false });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(probe, { waitUntil: 'domcontentloaded' }).catch(() => {});

  // Being ON the app's origin is NOT proof of being signed in — it is true the instant the window opens, and on
  // a single-page app the redirect to the login screen happens a moment later. Relying on it saved an EMPTY
  // session while printing "session ready". Readiness now requires actual stored credentials.
  const hasSession = async () => {
    try {
      const s = await ctx.storageState();
      const origins = (s.origins || []).filter((o) => (o.localStorage || []).length > 0);
      return (s.cookies || []).length > 0 || origins.length > 0;
    } catch { return false; }
  };

  const deadline = Date.now() + 10 * 60 * 1000;
  let ready = false;
  while (Date.now() < deadline) {
    const onApp = sameOrigin(page.url(), qa.base_url);
    const readyUrl = !qa.auth.ready_url_contains || page.url().includes(qa.auth.ready_url_contains);
    const readySel = !qa.auth.ready_selector || (await page.locator(qa.auth.ready_selector).count().catch(() => 0)) > 0;
    // eslint-disable-next-line no-await-in-loop
    if (onApp && readyUrl && readySel && (await hasSession())) { ready = true; break; }
    await page.waitForTimeout(1500);
  }

  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  await ctx.storageState({ path: statePath });
  await browser.close();

  // Belt and braces: never report success over an empty file. A silently empty session is worse than a failure —
  // every later run authenticates as nobody and the tests fail somewhere far away from the real cause.
  let saved = { cookies: [], origins: [] };
  try { saved = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { /* treated as empty below */ }
  const cookies = (saved.cookies || []).length;
  const stored = (saved.origins || []).reduce((n, o) => n + (o.localStorage || []).length, 0);
  if (!ready || (cookies === 0 && stored === 0)) {
    throw new Error(
      `no session was captured for "${role}" — the saved file has 0 cookies and 0 stored values. `
      + 'Sign in fully before the window closes. If your app signs in without cookies or localStorage, set '
      + '`qa.auth.ready_selector` (or `ready_url_contains`) in openspec/config.yaml so readiness can be detected.',
    );
  }
  console.log(`[capture] "${role}" session ready — ${cookies} cookie(s), ${stored} stored value(s).\n`);
}

module.exports = { captureRole };
