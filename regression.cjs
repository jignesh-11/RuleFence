#!/usr/bin/env node
/*
 * /opsx:regression — ONE regression gate across BOTH test lanes, app booted once.
 *
 * After a sprint (or nightly / pre-release), a developer's changes may have broken an EARLIER story. This runner
 * re-runs the accumulated standing suites so nothing silently breaks:
 *   1. Builds and boots the app ONCE (the RUNNER owns it, so it persists across both suite processes).
 *   2. scenario-test: the full acceptance suite — every synced-spec scenario across EVERY archived story.
 *   3. QA: the @regression suite — every QA-incremental case — against the SAME running app (attach mode).
 *   4. Aggregates ONE verdict and tears the app down.
 *
 * TECH-AGNOSTIC: this runner makes NO assumption about the stack. All app lifecycle — build command, start
 * command, health URL, multi-service ordering — is delegated to acceptance-tests/support/app-server.js, which is
 * driven by `acceptance.services` in openspec/config.yaml (any stack: Node, Python, Java, .NET, separate API +
 * frontend). The /opsx:regression command reads that config and passes it in via env before invoking this script,
 * exactly as /opsx:scenario-test does. Nothing here is project- or framework-specific.
 *
 *   node regression.cjs [--scope full|smoke] [--change <name>]
 *     --scope full  (default) → all scenarios + all @regression   (post-sprint / nightly / pre-release)
 *     --scope smoke           → @p1 only in both lanes            (fast PR / merge gate)
 *     --change <name>         → scope to ONE story's synced spec + its @change tag (targeted re-verify)
 *
 *   env (normally set for you by the /opsx:regression command, read from openspec/config.yaml):
 *     ACCEPTANCE_BASE_URL   — where the tests point (default http://localhost:5001)
 *     ACCEPTANCE_SERVICES   — JSON service list for any stack; omit to use the .NET fallback
 *     ACCEPTANCE_APP_CSPROJ — .NET fallback only: which project to build/run
 *
 * Preconditions: the IDE must NOT hold the build (close it, or run in CI); a valid auth session captured per lane
 * (acceptance-tests/.auth/state.json and qa-tests/.qa/*.json). Output: <repo>/.regression-result.
 */
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const repoRoot = __dirname;
const node = process.execPath;
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
const scope = opt('--scope', 'full');
const change = opt('--change', '');
const smoke = scope === 'smoke';
const baseUrl = process.env.ACCEPTANCE_BASE_URL || 'http://localhost:5001';
const accDir = path.join(repoRoot, 'acceptance-tests');
const qaDir = path.join(repoRoot, 'qa-tests');

// App lifecycle is the acceptance lane's job — reuse it rather than re-implement a stack-specific boot here.
const { ensureAppUp, stopApp } = require('./acceptance-tests/support/app-server');

function run(label, cmd, args, cwd, env) {
  console.error(`\n[regression] ── ${label} ──`);
  return spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit', shell: false }).status === 0;
}

function finish(pass, reasons) {
  const verdict = pass ? 'PASS' : `FAIL: ${reasons.join(', ')}`;
  fs.writeFileSync(path.join(repoRoot, '.regression-result'), verdict + '\n');
  console.error(`[regression] ${verdict}`);
  process.exit(pass ? 0 : 1);
}

(async () => {
  console.error(`[regression] scope=${scope}${change ? ' change=' + change : ' (all archived stories)'} → boot app once → scenario-test + QA → aggregate`);

  // 1. Build + boot, owned by THIS runner so the app survives across both suite processes.
  //    ACCEPTANCE_MANAGE_APP=1 → stop anything on the port, run the service's build, then start (regression must
  //    test the LATEST code). ACCEPTANCE_STOP_APP=1 → stopApp() really tears down instead of leaving it for reuse.
  process.env.ACCEPTANCE_MANAGE_APP = '1';
  process.env.ACCEPTANCE_STOP_APP = '1';
  process.env.ACCEPTANCE_BASE_URL = baseUrl;
  console.error('\n[regression] ── build + boot app ──');
  try {
    await ensureAppUp(baseUrl);
  } catch (e) {
    // A boot failure is terminal — neither lane can run. Surface the REAL reason (no lifecycle configured, bad
    // start command, port held by an IDE, DB unreachable) instead of a generic "app did not boot".
    try { await stopApp(); } catch { /* teardown is best-effort */ }
    finish(false, [`app did not boot — ${(e && e.message) || e}`]);
  }
  console.error(`[regression] app up at ${baseUrl}`);

  const results = {};
  try {
    // 2. scenario-test acceptance suite — ATTACH (this runner owns the app; the suite must not restart it).
    run('extract specs → features', node, [path.join(accDir, 'extract.cjs')], accDir, {});
    const cucArgs = [path.join(accDir, 'node_modules', '@cucumber', 'cucumber', 'bin', 'cucumber.js')];
    // Regression targets ARCHIVED, implemented features only: run the SYNCED specs (openspec/specs/**), NOT active
    // in-progress change deltas, and exclude demo/sample specs (@beta/@demo). smoke narrows to @p1.
    const tagExpr = [smoke ? '@p1' : null, 'not @beta', 'not @demo'].filter(Boolean).join(' and ');
    cucArgs.push('--tags', tagExpr);
    const accEnv = { ACCEPTANCE_MANAGE_APP: 'attach', ACCEPTANCE_BASE_URL: baseUrl };
    accEnv.ACCEPTANCE_FEATURE_PATHS = change
      ? path.join('.extracted', 'openspec', 'specs', change, 'spec.feature')
      : path.join('.extracted', 'openspec', 'specs', '**', '*.feature');
    results.scenario = run('scenario-test acceptance suite', node, cucArgs, accDir, accEnv);

    // 3. QA regression suite — same running app.
    const grep = change ? `@change-${change}` : (smoke ? '@p1' : '@regression');
    results.qa = run('QA regression suite', node,
      [path.join(qaDir, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', '--reporter=line', '--grep', grep],
      qaDir, { QA_AUTH_MODE: 'none', QA_WORKERS: '1', QA_BASE_URL: baseUrl });
  } finally {
    // 4. teardown — stop whatever this runner started (no-op if it attached to an already-running app).
    try { await stopApp(); } catch { /* teardown is best-effort */ }
  }

  // 5. aggregate — PASS only when BOTH lanes pass.
  console.error(`\n[regression] scenario=${results.scenario ? 'PASS' : 'FAIL'}  qa=${results.qa ? 'PASS' : 'FAIL'}`);
  finish(results.scenario && results.qa,
    [!results.scenario && 'scenario-test', !results.qa && 'qa-regression'].filter(Boolean));
})();
