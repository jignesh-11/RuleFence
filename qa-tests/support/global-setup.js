/* One-time auth for the whole QA run. Interactive + password-safe: if the configured session isn't valid,
 * a VISIBLE browser opens and the human signs in; we save the storage state and reuse it for every worker.
 * The tool never sees or types a password. Tech-agnostic: works for any web login (SSO or form). */
const { chromium } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { loadQaConfig } = require('./qa-config');

function sameOrigin(url, base) {
  try { return new URL(url).origin === new URL(base).origin; } catch { return false; }
}
function probeUrl(qa) { return new URL(qa.auth.probe_path || '/', qa.base_url).toString(); }

async function sessionLooksAuthed(qa) {
  if (!fs.existsSync(qa.auth.state_path)) return false;
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ storageState: qa.auth.state_path });
    const page = await ctx.newPage();
    await page.goto(probeUrl(qa), { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    const onApp = sameOrigin(page.url(), qa.base_url);
    const readySel = !qa.auth.ready_selector || (await page.locator(qa.auth.ready_selector).count().catch(() => 0)) > 0;
    return onApp && readySel;
  } catch { return false; }
  finally { await browser.close(); }
}

module.exports = async function globalSetup() {
  const qa = loadQaConfig();
  fs.mkdirSync(path.dirname(qa.auth.state_path), { recursive: true });
  if (!fs.existsSync(qa.auth.state_path)) fs.writeFileSync(qa.auth.state_path, JSON.stringify({ cookies: [], origins: [] }));

  if (qa.auth.mode === 'none') return;
  if (await sessionLooksAuthed(qa)) { console.log('[qa] reusing saved session:', qa.auth.state_path); return; }
  if (qa.auth.mode !== 'interactive') { console.log('[qa] no valid session; auth.mode is not "interactive" — proceeding unauthenticated.'); return; }

  // NOBODY THERE TO SIGN IN? SAY SO IN A SECOND, DO NOT WAIT TEN MINUTES.
  // Opening a visible browser and polling for a human is right at a developer's desk and wrong everywhere else.
  // Unattended — CI, a scheduled sweep, an agent driving the pipeline — it stalls for the full ten minutes and
  // then proceeds unauthenticated, so the reader sees a ten-minute pause followed by every case failing on
  // assertions that were never the problem. Observed live during PDLC v3.6 validation.
  const nonInteractive = process.env.QA_NON_INTERACTIVE === '1' || process.env.CI === 'true'
    || process.env.CI === '1' || !process.stdout.isTTY;
  if (nonInteractive) {
    throw new Error(
      `[qa] no valid session at ${qa.auth.state_path}, and this run is not interactive — refusing to open a ` +
      `browser nobody can see. Capture a session first:\n` +
      `    node qa-tests/capture-session.cjs\n` +
      `then re-run. (Set QA_NON_INTERACTIVE=0 and run from a terminal to sign in inline; auth.mode: none to ` +
      `run unauthenticated on purpose.)`
    );
  }

  console.log('\n============================================================');
  console.log('  QA LOGIN — a browser window is open. Sign in if prompted.');
  console.log('  The run starts automatically once you are signed in.');
  console.log('  (The tool never sees or types your password.)');
  console.log('============================================================\n');

  const browser = await chromium.launch({ headless: false });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(probeUrl(qa), { waitUntil: 'domcontentloaded' }).catch(() => {});

  const deadline = Date.now() + 10 * 60 * 1000;
  let signedIn = false;
  while (Date.now() < deadline) {
    const onApp = sameOrigin(page.url(), qa.base_url);
    const readyUrl = !qa.auth.ready_url_contains || page.url().includes(qa.auth.ready_url_contains);
    const readySel = !qa.auth.ready_selector || (await page.locator(qa.auth.ready_selector).count().catch(() => 0)) > 0;
    if (onApp && readyUrl && readySel) { signedIn = true; break; }
    await page.waitForTimeout(1500);
  }

  // ONLY SAVE A SESSION WE ACTUALLY GOT. This used to save unconditionally, so a timeout — or the human simply
  // closing the window — overwrote a previously good state file with an empty, signed-out one. The next run then
  // failed for a reason the run before it created, and the original session was gone.
  if (!signedIn) {
    await browser.close();
    throw new Error(
      `[qa] sign-in did not complete within 10 minutes. The existing ${qa.auth.state_path} has been left ` +
      `untouched rather than overwritten with a signed-out session. Re-run and complete the sign-in, or capture ` +
      `one with: node qa-tests/capture-session.cjs`
    );
  }
  await ctx.storageState({ path: qa.auth.state_path });
  console.log('[qa] session saved:', qa.auth.state_path);
  await browser.close();
};
