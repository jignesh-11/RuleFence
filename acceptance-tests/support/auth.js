// Interactive sign-in for the acceptance lane, done INSIDE the test's own browser context (live session).
// We navigate to a protected page; if the app says "not signed in", we wait for YOU to sign in in that same
// window, then continue. The tool never types or sees your password.
//
// EVERYTHING HERE IS CONFIGURABLE, because the previous version had one product's login flow baked in: it
// probed `/Invoices` and only recognised "signed out" by looking for Microsoft SSO. On a portal with its own
// login neither is true, and `acceptance.auth.probe_path` — the key that should have fixed it — was read by
// nothing. That contradicted /opsx:test-setup's own rule: "never carry over another project's feature
// step-definitions, selectors, or stack defaults."
const fs = require('fs');
const path = require('path');

const stateDir = path.join(__dirname, '..', '.auth');
const statePath = path.join(stateDir, 'state.json');

// Signed-out markers. The default list covers Microsoft Entra plus the common self-hosted shapes; a project
// with its own identity provider sets acceptance.auth.signed_out_contains (comma-separated).
const DEFAULT_SIGNED_OUT = [
  'login.microsoftonline.com', '/MicrosoftIdentity/', '/signin-oidc',
  'login.windows.net', '/account/login', '/auth/login', '/login', '/signin',
];

function csv(v, fallback) {
  const s = String(v == null ? '' : v).trim();
  return s ? s.split(',').map((x) => x.trim()).filter(Boolean) : fallback;
}

function isSignedIn(url, origin, signedOut) {
  const s = String(url);
  if (!s.startsWith(origin)) return false;                 // bounced to an external IdP
  const rest = s.slice(origin.length).toLowerCase();
  return !signedOut.some((m) => {
    const needle = String(m).toLowerCase();
    // Host markers (an external IdP) match anywhere in the URL. Path markers must match a whole SEGMENT:
    // startsWith alone reported "/login-history" as signed-out, so an app with a page like that would have
    // looked perpetually logged out and hung on the interactive prompt forever. Caught by the unit check.
    if (needle.includes('://') || !needle.startsWith('/')) return s.toLowerCase().includes(needle);
    if (rest === needle) return true;
    return ['/', '?', '#'].some((sep) => rest.startsWith(needle + sep));
  });
}

/**
 * Ensure `page`'s context is authenticated against the app. Interactive login only if needed.
 *
 * Config (env wins; /opsx:test-setup writes the acceptance.auth block):
 *   ACCEPTANCE_AUTH_PROBE          protected path to probe            default '/'
 *   ACCEPTANCE_AUTH_READY_SELECTOR CSS that exists ONLY when signed in and rendered
 *   ACCEPTANCE_AUTH_READY_URL      substring the URL must contain when signed in
 *   ACCEPTANCE_AUTH_SIGNED_OUT     comma-separated signed-out markers
 *   ACCEPTANCE_AUTH_MAX_WAIT_MS    ceiling on the interactive wait     default 10 min
 */
async function ensureLoggedIn(page, baseUrl) {
  const origin = new URL(baseUrl).origin;
  const probe = process.env.ACCEPTANCE_AUTH_PROBE || '/';
  const readySelector = process.env.ACCEPTANCE_AUTH_READY_SELECTOR || '';
  const readyUrl = process.env.ACCEPTANCE_AUTH_READY_URL || '';
  const signedOut = csv(process.env.ACCEPTANCE_AUTH_SIGNED_OUT, DEFAULT_SIGNED_OUT);
  const maxWaitMs = Number(process.env.ACCEPTANCE_AUTH_MAX_WAIT_MS) || 10 * 60 * 1000;

  await page.goto(new URL(probe, baseUrl).toString(), { waitUntil: 'domcontentloaded' }).catch(() => {});

  // WAIT FOR THE APP TO RENDER BEFORE JUDGING ANYTHING.
  //
  // The old code read page.url() immediately after `domcontentloaded` and decided from that. For Angular —
  // or React, Vue, any SPA — that runs before the framework has booted, before the router has run, and
  // before the auth guard has redirected: it concludes "we are on the app, signed in" while nothing has
  // rendered. Give the app a chance to settle first. A readiness signal is the reliable answer; without one
  // configured, fall back to a short settle so at least the router has run. (The qa: lane already had
  // ready_url_contains; this lane had no equivalent.)
  if (readySelector) {
    await page.waitForSelector(readySelector, { timeout: 15000 }).catch(() => {});
  } else if (readyUrl) {
    await page.waitForURL((u) => String(u).includes(readyUrl), { timeout: 15000 }).catch(() => {});
  } else {
    // Deliberately NOT 'networkidle': a polling app (DevExtreme grids, websockets) never goes idle and
    // would burn the whole timeout on every run.
    await page.waitForTimeout(1500);
  }

  const signedIn = () => {
    if (readySelector) return page.locator(readySelector).count().then((n) => n > 0).catch(() => false);
    if (readyUrl) return Promise.resolve(String(page.url()).includes(readyUrl));
    return Promise.resolve(isSignedIn(page.url(), origin, signedOut));
  };

  if (await signedIn()) {
    await saveState(page);
    return;
  }

  console.log('\n============================================================');
  console.log('  LOGIN REQUIRED — sign in in the browser window that is open.');
  console.log(`  Probed: ${new URL(probe, baseUrl).toString()}`);
  console.log(`  Now at: ${page.url()}`);
  if (!readySelector && !readyUrl) {
    console.log('  TIP: set acceptance.auth.ready_selector (or ready_url) so the harness can tell');
    console.log('       "signed in" from "not rendered yet" without guessing from the URL.');
  }
  console.log(`  Waiting up to ${Math.round(maxWaitMs / 60000)} min. The test continues automatically.`);
  console.log('============================================================\n');

  // BOUNDED wait with a hard ceiling and no-progress detection.
  //
  // The old code called waitForURL with a 10-minute timeout and no other stopping condition. On a page
  // gated by a one-time passcode that became an unbounded retry loop: the URL never matched, nothing
  // recognised the OTP challenge, and a real run captured 50-60 screenshots before it had to be killed by
  // hand. A screen that needs a human to type a code is not a transient state to retry through — it is a
  // stop, and it must say so.
  const started = Date.now();
  let lastUrl = page.url();
  let sameUrlFor = 0;
  while (Date.now() - started < maxWaitMs) {
    await page.waitForTimeout(2000);
    if (await signedIn()) { await saveState(page); return; }

    const url = page.url();
    if (url === lastUrl) sameUrlFor += 2000; else { sameUrlFor = 0; lastUrl = url; }

    // A one-time code cannot be waited out — surface it instead of spinning.
    if (sameUrlFor >= 60000 && await looksLikeOneTimeCode(page)) {
      throw new Error(
        `[auth] this screen is asking for a ONE-TIME CODE and cannot be completed by waiting: ${url}\n` +
        '       Enter the code in the open browser window and re-run, or point acceptance.auth.probe_path at a\n' +
        '       path that does not trigger step-up authentication. The harness stopped rather than retrying,\n' +
        '       because retrying a code prompt just fills reports/ with screenshots.');
    }
  }
  throw new Error(
    `[auth] not signed in after ${Math.round(maxWaitMs / 60000)} min at ${page.url()}\n` +
    '       If the app IS signed in, the harness cannot tell: set acceptance.auth.ready_selector to an element\n' +
    '       that exists only when signed in, or acceptance.auth.ready_url to a substring of a signed-in URL.');
}

async function looksLikeOneTimeCode(page) {
  try {
    const text = (await page.locator('body').innerText({ timeout: 2000 })).toLowerCase();
    return /one[- ]?time (code|passcode|password)|otp\b|verification code|authenticator|2fa|two[- ]factor|enter the code/
      .test(text);
  } catch { return false; }
}

async function saveState(page) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    await page.context().storageState({ path: statePath });
  } catch { /* best effort — a failed save just means the next run signs in again */ }
}

module.exports = { ensureLoggedIn, statePath, isSignedIn };
