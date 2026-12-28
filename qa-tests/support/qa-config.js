/* Loads the `qa:` block from openspec/config.yaml and applies env overrides + defaults.
 * Everything the QA lane needs is here so the harness stays tech-agnostic — it only ever talks to
 * base_url / api_url over the browser + HTTP; it never knows or cares what the app is built in. */
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const qaTestsDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(qaTestsDir, '..');

// Browser workers for this machine: 2 / 3 / 4 / 6 at 16 / 24 / 32 / more GB of RAM, and 2 when memory is tight now.
// Falls back to the old fixed 6 only if the PDLC's resource guard is missing.
function defaultWorkers() {
  try {
    const g = require(path.join(repoRoot, '.pdlc', 'resource-guard.cjs'));
    return g.qaWorkers(require('os').totalmem(), g.memoryTight());
  } catch { return 6; }
}

function loadQaConfig() {
  let qa = {};
  try {
    const doc = yaml.load(fs.readFileSync(path.join(repoRoot, 'openspec', 'config.yaml'), 'utf8')) || {};
    qa = doc.qa || {};
  } catch (e) {
    console.error('[qa] could not read the qa: block from openspec/config.yaml —', e.message);
  }
  const auth = qa.auth || {};
  const baseUrl = process.env.QA_BASE_URL || qa.base_url || 'http://localhost:5001';
  const apiUrl = process.env.QA_API_URL || qa.api_url || baseUrl;
  const rawState = auth.state_path || '.qa/state.json';
  const abs = (p) => (path.isAbsolute(p) ? p : path.join(qaTestsDir, p));
  const statePath = abs(rawState);
  // Named role sessions for multi-identity tests (capture each with capture-session.cjs). "default" always maps
  // to state_path; extra roles come from qa.auth.sessions: { superadmin: .qa/superadmin.json, ... }.
  const sessions = { default: statePath };
  for (const [role, p] of Object.entries(auth.sessions || {})) sessions[role] = abs(p);
  const evidence = qa.evidence || {};
  const ai = qa.ai || {};
  const heal = qa.heal || {};
  const visual = qa.visual || {};
  const reuse = qa.reuse || {};

  return {
    engine: process.env.QA_ENGINE || qa.engine || 'playwright',   // playwright | assisted | both
    ai: {
      resolution: ai.resolution || 'cached',
      vision_fallback: ai.vision_fallback !== false,
      model: ai.model || 'provider-agnostic',
    },
    heal: {
      locator_fallback: heal.locator_fallback !== false,          // rule-based fallback on by default
      mode: heal.mode || 'source',                                // source | off
      review: heal.review || 'required',                          // Zero Silent Commits
    },
    visual: {
      // DEPTH, not presence: @visual cases ALWAYS run. enabled adds the deep computed-style + geometry layer;
      // when false the case still runs a base render/content check. ai_diff adds the (advisory) AI-vision capture.
      enabled: process.env.QA_VISUAL_ENABLED != null ? process.env.QA_VISUAL_ENABLED === '1' : visual.enabled !== false,
      ai_diff: process.env.QA_VISUAL_AI_DIFF != null ? process.env.QA_VISUAL_AI_DIFF === '1' : !!visual.ai_diff,
    },
    reuse: {
      // How @covered-by-scenario-test cases are verified: rerun = RE-EXECUTE scenario-test now for a fresh verdict
      // (default; like the archive re-run, not trusting a possibly-stale file); result = trust the stored result (fast).
      scenario_test: process.env.QA_REUSE_SCENARIO || reuse.scenario_test || 'rerun',
    },
    base_url: baseUrl,
    api_url: apiUrl,
    auth: {
      mode: process.env.QA_AUTH_MODE || auth.mode || 'interactive',
      state_path: statePath,
      sessions,                                  // { default, <role>: <abs path>, ... }
      probe_path: auth.probe_path || '/',        // a PROTECTED page, so we can tell signed-in from not
      ready_url_contains: auth.ready_url_contains || null,
      ready_selector: auth.ready_selector || null,
    },
    data: qa.data || {},                          // feature test data (e.g. companyCarId, otherEmployeeUserId)
    scope: process.env.QA_SCOPE || qa.scope || 'delta-smoke',
    // Default scaled to the machine (3.10): a fixed 6 browsers on a 16-24 GB machine, beside a build and an app,
    // filled the memory. qa.workers / QA_WORKERS still win. See .pdlc/resource-guard.cjs qaWorkers().
    workers: Number(process.env.QA_WORKERS || qa.workers || defaultWorkers()),
    headed: process.env.QA_HEADED ? process.env.QA_HEADED === '1' : !!qa.headed,
    action_timeout_ms: Number(process.env.QA_ACTION_TIMEOUT || qa.action_timeout_ms || 8000),
    // Whole-test budget, distinct from action_timeout_ms (a single locator/assertion). It was hardcoded
    // to 30s in playwright.config.js with no path from config.yaml, so an app that needs longer to reach
    // a testable state simply could not pass and nothing in the config could help. Default unchanged.
    test_timeout_ms: Number(process.env.QA_TEST_TIMEOUT || qa.test_timeout_ms || 30000),
    evidence: {
      screenshots: evidence.screenshots || 'on-failure',
      trace: evidence.trace || 'on-failure',
    },
  };
}

module.exports = { loadQaConfig };
