/* Generic, stack-agnostic browser helpers shared by every generated spec — no app knowledge, config-driven only.
 * These work for ANY web app (React/Next/Blazor/PHP/Magento/SaaS): they just open contexts at qa.base_url with a
 * role's captured session (or none). App-specific integration (impersonation, seeding) lives elsewhere
 * (e.g. support/identities.js) and is imported only by specs that need it. */
const { loadQaConfig } = require('./qa-config');

const qa = loadQaConfig();

// Resolve a role's storageState path. `role` names come from qa.auth.sessions in config; 'default' maps to state_path.
function stateFor(role) {
  return (role && qa.auth.sessions[role]) || qa.auth.sessions.default || qa.auth.state_path;
}

// An authenticated context for the given role (defaults to the config's default session).
async function authedContext(browser, role = 'default') {
  return browser.newContext({ storageState: stateFor(role), baseURL: qa.base_url });
}

// { ctx, page } authenticated as `role`. Caller closes ctx (use try/finally).
async function authedPage(browser, role = 'default') {
  const ctx = await authedContext(browser, role);
  return { ctx, page: await ctx.newPage() };
}

// A fresh ANONYMOUS context — no session. Note: on hosts with seamless SSO the app may still auto-authenticate.
async function anonPage(browser) {
  const ctx = await browser.newContext({ baseURL: qa.base_url });
  return { ctx, page: await ctx.newPage() };
}

// A GUARANTEED-anonymous HTTP request via Node's own fetch — no Playwright context, no stored session, and
// (unlike a Playwright request context, which can inherit config storageState or a host's seamless/integrated
// SSO) no way to auto-authenticate. Use for authorization-boundary API cases: an unauthenticated caller should
// be bounced to sign-in (3xx) and never served the JSON. `pathOrUrl` may be absolute or app-relative (resolved
// against api_url, falling back to base_url). Returns the standard fetch Response. `redirect:'manual'` by default
// so the sign-in redirect is observable rather than followed.
async function anonApiGet(pathOrUrl, init = {}) {
  const base = qa.api_url || qa.base_url;
  const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : base.replace(/\/$/, '') + pathOrUrl;
  return fetch(url, { redirect: 'manual', ...init });
}

module.exports = { authedContext, authedPage, anonPage, anonApiGet, stateFor };
