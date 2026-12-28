/* Suite lifecycle. SPEED-FIRST: for @browser scenarios we launch ONE Chromium, open ONE context,
 * and sign in ONCE — then every scenario just opens a fresh page in that shared context. The browser
 * and login are reused across the whole run instead of being rebuilt per scenario. */
const { BeforeAll, AfterAll, Before, After, setDefaultTimeout, Status } = require('@cucumber/cucumber');
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { ensureAppUp, stopApp } = require('./app-server');
const { ensureLoggedIn } = require('./auth');
const { loadAcceptanceConfig } = require('./acceptance-config');

setDefaultTimeout(90 * 1000);

// Shared across the whole run — created lazily on the first @browser scenario, torn down in AfterAll.
// ONE browser, ONE context, ONE tab (page), ONE login for the entire suite: a single window that
// stays open and is reused by every scenario — no per-scenario open/close, no re-login.
let sharedBrowser = null;
let sharedContext = null;
let sharedPage = null;
let loggedIn = false;

// Long timeout: first boot / manage_app rebuild compiles the app (can take minutes). Attaches instantly if already live.
BeforeAll({ timeout: 14 * 60 * 1000 }, async function () {
  if (process.env.ACCEPTANCE_NO_APP) {
    console.error('[app] ACCEPTANCE_NO_APP set — skipping app boot (file:// / no-app run).');
    return;
  }
  const baseUrl = loadAcceptanceConfig().baseUrl;
  await ensureAppUp(baseUrl, { bootTimeoutMs: 12 * 60 * 1000 });
});

AfterAll(async function () {
  if (sharedPage) await sharedPage.close().catch(() => {});
  if (sharedContext) await sharedContext.close().catch(() => {});
  if (sharedBrowser) await sharedBrowser.close().catch(() => {});
  await stopApp();
});

Before(async function (scenario) {
  const tags = (scenario.pickle.tags || []).map((t) => t.name);
  const isBrowser = tags.includes('@browser');
  const needsAuth = tags.includes('@auth');
  const baseUrl = loadAcceptanceConfig().baseUrl;

  // Launch the browser + context + tab ONCE for the whole run (reused by every subsequent scenario).
  // Both @browser and @http/@logic scenarios need access to page for page.request API.
  if (!sharedBrowser) {
    // ACCEPTANCE_SLOWMO (ms) slows each action so a headed run is easy to watch.
    sharedBrowser = await chromium.launch({
      headless: this.headless,
      slowMo: Number(process.env.ACCEPTANCE_SLOWMO) || 0,
    });
    // USE THE SAVED SESSION WHENEVER IT EXISTS — not only for @auth scenarios.
    //
    // This used to require `@auth`, which broke every app that keeps its token in localStorage rather than
    // a cookie: those scenarios got a clean anonymous context and landed on the login page at step one, with
    // nothing in the output explaining why. Reported from a real Angular portal — all 18 browser scenarios
    // failed that way. Worse, `@auth` is a tag no spec template ever emits and nothing asks for, so the
    // condition was effectively never true.
    //
    // Loading a saved session is harmless when it is not needed, so the default is now to load it. `@auth`
    // still controls the INTERACTIVE sign-in prompt below — that is the part that should stay opt-in,
    // because it stops the run and waits for a human.
    const statePath = path.join(__dirname, '..', '.auth', 'state.json');
    const ctxOpts = fs.existsSync(statePath) ? { storageState: statePath } : {};
    if (ctxOpts.storageState) console.log('[auth] reusing the saved session from .auth/state.json');
    sharedContext = await sharedBrowser.newContext(ctxOpts);
    sharedPage = await sharedContext.newPage();
    // FAIL FAST: cap every action/wait so a missing selector or empty grid surfaces in seconds,
    // not the Playwright default 30s — a wrong selector must never turn a suite into a 10-min crawl.
    sharedPage.setDefaultTimeout(Number(process.env.ACCEPTANCE_ACTION_TIMEOUT) || 12000);
    sharedPage.setDefaultNavigationTimeout(Number(process.env.ACCEPTANCE_NAV_TIMEOUT) || 30000);
  }

  this.browser = sharedBrowser;
  this.context = sharedContext;
  this.page = sharedPage; // same tab every scenario — one window, smooth; needed for page.request API too

  // Sign in ONCE — on the first @auth scenario only; the session then lives in the shared context.
  if (needsAuth && !loggedIn) {
    await ensureLoggedIn(this.page, baseUrl);
    loggedIn = true;
  }
  this.authenticated = loggedIn;
});

After({ tags: '@browser' }, async function (scenario) {
  try {
    if (this.page && scenario.result && scenario.result.status === Status.FAILED) {
      const dir = path.join(__dirname, '..', 'reports');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `fail-${Date.now()}.png`);
      await this.page.screenshot({ path: file, fullPage: true });
      this.attach(`screenshot saved: ${file}`);

      // CAP RETENTION. Nothing ever deleted these: six gate runs while iterating on step definitions left
      // 70 PNGs / 5.2 MB sitting in a project directory that was not even ignored. Keep the most recent N
      // (they are the ones anybody looks at) and drop the rest. ACCEPTANCE_KEEP_SCREENSHOTS overrides; 0
      // disables pruning for someone who genuinely wants the full history of a session.
      const keep = process.env.ACCEPTANCE_KEEP_SCREENSHOTS == null
        ? 20 : Number(process.env.ACCEPTANCE_KEEP_SCREENSHOTS);
      if (keep > 0) {
        const shots = fs.readdirSync(dir)
          .filter((f) => /^fail-\d+\.png$/.test(f))
          .sort();                                    // timestamped names sort oldest-first
        for (const stale of shots.slice(0, Math.max(0, shots.length - keep))) {
          try { fs.unlinkSync(path.join(dir, stale)); } catch { /* best effort */ }
        }
      }
    }
  } catch { /* ignore screenshot errors */ }
  // Keep the shared tab + context + login alive for the next scenario — nothing is closed here.
});
