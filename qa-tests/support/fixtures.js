/* QA test fixtures. Generated `.spec.js` files import { test, expect } from here so they never hard-code
 * URLs or auth. Everything is black-box against the configured test site — tech-agnostic by construction:
 *   page    — an authenticated browser page (uses the shared storageState from global-setup)
 *   api     — an authenticated APIRequestContext at api_url (for HTTP/API test cases)
 *   baseUrl — the site the browser targets
 *   apiUrl  — the API origin (== baseUrl for single-repo apps) */
const base = require('@playwright/test');
const { loadQaConfig } = require('./qa-config');

const qa = loadQaConfig();

const fs = require('fs');

const test = base.test.extend({
  baseUrl: async ({}, use) => { await use(qa.base_url); },
  apiUrl: async ({}, use) => { await use(qa.api_url); },
  data: async ({}, use) => { await use(qa.data); },        // feature test data from config
  api: async ({ playwright }, use) => {
    const ctx = await playwright.request.newContext({
      baseURL: qa.api_url,
      storageState: qa.auth.state_path, // reuse the default signed-in session's cookies for authed HTTP
    });
    await use(ctx);
    await ctx.dispose();
  },
});

// Authed HTTP context AS a named role (multi-identity tests). The role's session must be captured first:
//   node qa-tests/capture-session.cjs <role>
async function requestAs(playwright, role) {
  const state = qa.auth.sessions[role];
  if (!state || !fs.existsSync(state)) {
    throw new Error(`no captured session for role "${role}" — run:  node qa-tests/capture-session.cjs ${role}`);
  }
  return playwright.request.newContext({ baseURL: qa.api_url, storageState: state });
}

module.exports = { test, expect: base.expect, requestAs, sessions: qa.auth.sessions };
