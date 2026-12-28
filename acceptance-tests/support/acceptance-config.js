/* Loads the `acceptance:` block from openspec/config.yaml and applies env overrides + defaults.
 *
 * WHY THIS EXISTS: config.yaml declared base_url / headed / slowmo_ms / manage_app / app_csproj, and NOTHING
 * read them. Every runner fell back to a hardcoded `http://localhost:5001` — one project's port baked into a
 * runner that is supposed to work on any project — so a project on :3000 could set base_url correctly and
 * still have the harness look at the wrong port and fail. Same defect class as `app_csproj` being inert.
 *
 * Precedence everywhere: ENV (per-run override) > config.yaml > shipped default.
 * Mirrors qa-tests/support/qa-config.js so both lanes behave the same way.
 */
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');

// Parse with whichever YAML package is installed; fall back to a narrow scan so a project with neither still
// gets its settings rather than silently reverting to the shipped defaults.
function parseAcceptanceBlock() {
  let text;
  try { text = fs.readFileSync(path.join(repoRoot, 'openspec', 'config.yaml'), 'utf8'); }
  catch { return {}; }

  for (const mod of ['yaml', 'js-yaml']) {
    try {
      const y = require(mod);
      const doc = y.parse ? y.parse(text) : y.load(text);
      if (doc && doc.acceptance) return doc.acceptance;
      if (doc) return {};
    } catch { /* try the next parser */ }
  }

  // No parser available — read the scalars we need straight out of the acceptance block.
  const after = text.split(/^acceptance:\s*$/m)[1];
  if (!after) return {};
  const end = after.search(/^\S/m);
  const block = end === -1 ? after : after.slice(0, end);
  const scalar = (key) => {
    const m = block.match(new RegExp(`^\\s+${key}:\\s*(.+?)\\s*(?:#.*)?$`, 'm'));
    return m ? m[1].replace(/^["']|["']$/g, '') : undefined;
  };
  const out = {};
  for (const k of ['base_url', 'app_csproj', 'runner_dir', 'browser_tag']) {
    const v = scalar(k); if (v !== undefined) out[k] = v;
  }
  for (const k of ['headed', 'manage_app']) {
    const v = scalar(k); if (v !== undefined) out[k] = v === 'true';
  }
  const slow = scalar('slowmo_ms'); if (slow !== undefined) out.slowmo_ms = Number(slow);

  // The nested `auth:` sub-block. This scanner only ever read FLAT scalars, so without it every
  // acceptance.auth.* setting is invisible whenever no YAML parser is installed — and neither `yaml` nor
  // `js-yaml` is a declared dependency of this lane, so that is the normal case, not an edge case. Honouring
  // auth.probe_path in the parsed path while ignoring it here would have reproduced the exact defect this
  // change exists to fix: a documented setting that silently does nothing.
  const authBlock = block.split(/^\s{2}auth:\s*$/m)[1];
  if (authBlock) {
    const end = authBlock.search(/^\s{0,2}\S/m);
    const ab = end === -1 ? authBlock : authBlock.slice(0, end);
    const sub = (key) => {
      const m = ab.match(new RegExp(`^\\s+${key}:\\s*(.+?)\\s*(?:#.*)?$`, 'm'));
      return m ? m[1].replace(/^["']|["']$/g, '') : undefined;
    };
    const auth = {};
    for (const k of ['probe_path', 'ready_selector', 'ready_url', 'ready_url_contains',
      'signed_out_contains', 'max_wait_ms', 'mode']) {
      const v = sub(k); if (v !== undefined) auth[k] = v;
    }
    if (Object.keys(auth).length) out.auth = auth;
  }
  return out;
}

function loadAcceptanceConfig() {
  const cfg = parseAcceptanceBlock() || {};
  const env = process.env;

  // manage_app keeps its string vocabulary (1 / rebuild / attach / watch); `true` in config means "1".
  let manageApp = env.ACCEPTANCE_MANAGE_APP;
  if (manageApp === undefined || manageApp === '') {
    manageApp = cfg.manage_app === true ? '1' : (typeof cfg.manage_app === 'string' ? cfg.manage_app : '');
  }

  return {
    baseUrl: env.ACCEPTANCE_BASE_URL || cfg.base_url || 'http://localhost:5001',
    headed: env.ACCEPTANCE_HEADED !== undefined && env.ACCEPTANCE_HEADED !== ''
      ? env.ACCEPTANCE_HEADED === '1' || env.ACCEPTANCE_HEADED === 'true'
      : !!cfg.headed,
    slowMoMs: Number(env.ACCEPTANCE_SLOWMO || cfg.slowmo_ms || 0) || 0,
    manageApp,
    browserTag: env.ACCEPTANCE_BROWSER_TAG || cfg.browser_tag || '@browser',
    runnerDir: cfg.runner_dir || 'acceptance-tests',
    appCsproj: env.ACCEPTANCE_APP_CSPROJ || cfg.app_csproj || '',
    services: Array.isArray(cfg.services) && cfg.services.length ? cfg.services : null,
    auth: cfg.auth && typeof cfg.auth === 'object' ? cfg.auth : {},
  };
}

/* Put the resolved values back onto an env object for a CHILD process (cucumber), without clobbering anything
 * the caller set explicitly. This is what makes `acceptance.base_url` reach the hooks and world. */
function applyToEnv(env, cfg = loadAcceptanceConfig()) {
  if (!env.ACCEPTANCE_BASE_URL) env.ACCEPTANCE_BASE_URL = cfg.baseUrl;
  if (!env.ACCEPTANCE_MANAGE_APP && cfg.manageApp) env.ACCEPTANCE_MANAGE_APP = cfg.manageApp;
  if (env.ACCEPTANCE_HEADED === undefined || env.ACCEPTANCE_HEADED === '') {
    if (cfg.headed) env.ACCEPTANCE_HEADED = '1';
  }
  if (!env.ACCEPTANCE_SLOWMO && cfg.slowMoMs) env.ACCEPTANCE_SLOWMO = String(cfg.slowMoMs);
  if (!env.ACCEPTANCE_APP_CSPROJ && cfg.appCsproj) env.ACCEPTANCE_APP_CSPROJ = cfg.appCsproj;
  if (!env.ACCEPTANCE_SERVICES && cfg.services) env.ACCEPTANCE_SERVICES = JSON.stringify(cfg.services);

  // acceptance.auth.* — the block /opsx:test-setup writes. NONE of this was read by anything, so a project
  // that correctly set auth.probe_path still got the hardcoded '/Invoices' probe and Microsoft-only sign-in
  // detection belonging to a different product. Reported by a portal with its own login, where the setting
  // meant to fix it was silently inert.
  const auth = cfg.auth || {};
  if (!env.ACCEPTANCE_AUTH_PROBE && auth.probe_path) env.ACCEPTANCE_AUTH_PROBE = auth.probe_path;
  if (!env.ACCEPTANCE_AUTH_READY_SELECTOR && auth.ready_selector) {
    env.ACCEPTANCE_AUTH_READY_SELECTOR = auth.ready_selector;
  }
  if (!env.ACCEPTANCE_AUTH_READY_URL && (auth.ready_url || auth.ready_url_contains)) {
    env.ACCEPTANCE_AUTH_READY_URL = auth.ready_url || auth.ready_url_contains;
  }
  if (!env.ACCEPTANCE_AUTH_SIGNED_OUT && auth.signed_out_contains) {
    env.ACCEPTANCE_AUTH_SIGNED_OUT = Array.isArray(auth.signed_out_contains)
      ? auth.signed_out_contains.join(',') : String(auth.signed_out_contains);
  }
  if (!env.ACCEPTANCE_AUTH_MAX_WAIT_MS && auth.max_wait_ms) {
    env.ACCEPTANCE_AUTH_MAX_WAIT_MS = String(auth.max_wait_ms);
  }
  return env;
}

module.exports = { loadAcceptanceConfig, applyToEnv };
