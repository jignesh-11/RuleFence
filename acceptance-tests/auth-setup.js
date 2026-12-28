// One-time manual authentication for SSO-protected pages.
// Opens a REAL browser at the app; YOU log in (Microsoft Entra / MFA — the tool never types your
// password and never sees it). The session is saved to .auth/state.json (git-ignored) as soon as the
// browser is actually signed in; the @browser scenarios reuse it.
//
//   cd acceptance-tests && npm run auth        (or: node acceptance-tests/auth-setup.js)
//
// Re-run whenever the saved session expires.
//
// TWO DEFECTS THIS FILE USED TO HAVE, both worth stating because they cost real sessions:
//
//  1. It blocked on `process.stdin.once('data')` with no TTY check. `/opsx:test-setup` documents this exact
//     command, so any non-interactive run — CI, a scheduled sweep, an agent driving the pipeline — followed the
//     documented path straight into an indefinite hang with no output. The QA lane's capture-session.cjs polls
//     for readiness instead and has always worked; two capture scripts, two designs, and the documented one was
//     the broken one. It now detects a non-interactive run and exits immediately with the reason.
//
//  2. It saved the storage state UNCONDITIONALLY once ENTER was pressed. Press ENTER early, or at a login page,
//     and it happily wrote a signed-out state over a previously good one — so the next run failed because of
//     what this run did, and the working session was gone. It now refuses to save unless the browser is
//     actually on the app, and leaves any existing file untouched when it is not.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { isSignedIn } = require('./support/auth');
const { loadAcceptanceConfig } = require('./support/acceptance-config');

const cfg = (() => { try { return loadAcceptanceConfig() || {}; } catch { return {}; } })();
const auth = cfg.auth || {};

// Same default as the rest of the lane (cucumber.cjs / hooks.js / world.js) — a differing default here opened
// the login window at the wrong origin whenever ACCEPTANCE_BASE_URL was not set.
const baseUrl = process.env.ACCEPTANCE_BASE_URL || cfg.baseUrl || 'http://localhost:5001';
const probePath = auth.probe_path || '/';
const signedOut = String(auth.signed_out_contains || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const maxWaitMs = Number(process.env.ACCEPTANCE_AUTH_MAX_WAIT_MS || auth.max_wait_ms || 10 * 60 * 1000);

const stateDir = path.join(__dirname, '.auth');
const statePath = path.join(stateDir, 'state.json');

const nonInteractive = process.env.ACCEPTANCE_NON_INTERACTIVE === '1'
  || process.env.CI === 'true' || process.env.CI === '1' || !process.stdin.isTTY;

(async () => {
  if (nonInteractive) {
    console.error(
      '\n[auth-setup] This run is not interactive (no TTY, or CI/ACCEPTANCE_NON_INTERACTIVE is set), and this\n' +
      'script needs a human to complete a sign-in in a visible browser. Refusing to open a window nobody can\n' +
      'see and wait forever.\n\n' +
      `Run it from a terminal:  node acceptance-tests/auth-setup.js\n` +
      `Existing session (untouched): ${statePath}\n`);
    process.exit(2);
  }

  fs.mkdirSync(stateDir, { recursive: true });
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  const target = new URL(probePath, baseUrl).toString();
  await page.goto(target, { waitUntil: 'domcontentloaded' }).catch(() => {});

  console.log('\n============================================================');
  console.log(' Log in in the browser window that just opened.');
  console.log(` Watching ${target} — the session saves ITSELF once you are signed in.`);
  console.log(' Press ENTER to save early, or Ctrl+C to abort without touching the saved session.');
  console.log('============================================================\n');

  // Whichever comes first: the page reaching a signed-in state, or the human pressing ENTER. Polling is the
  // primary signal — pressing ENTER is only a manual override, never the thing that decides "signed in".
  let pressedEnter = false;
  const enter = new Promise((resolve) => process.stdin.once('data', () => { pressedEnter = true; resolve(); }));
  const deadline = Date.now() + maxWaitMs;
  let ready = false;
  while (Date.now() < deadline && !pressedEnter) {
    ready = isSignedIn(page.url(), baseUrl, signedOut);
    if (ready) break;
    await Promise.race([page.waitForTimeout(1500), enter]);
  }
  if (!ready) ready = isSignedIn(page.url(), baseUrl, signedOut);

  if (!ready) {
    console.error(
      `\n[auth-setup] Not saving: the browser is at ${page.url()}, which is not a signed-in page on ${baseUrl}.\n` +
      `${fs.existsSync(statePath) ? `The existing ${statePath} has been LEFT UNTOUCHED` : 'No session file was written'} ` +
      `— overwriting it with a signed-out session would break the next run for a reason this run created.\n` +
      'Complete the sign-in and run again.\n');
    await browser.close();
    process.exit(1);
  }

  await context.storageState({ path: statePath });
  console.log(`\nSaved authenticated session -> ${statePath}\n(git-ignored; reused by @browser scenarios)\n`);
  await browser.close();
  process.exit(0);
})();
