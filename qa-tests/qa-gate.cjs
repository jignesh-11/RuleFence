#!/usr/bin/env node
/*
 * QA GATE — the ENFORCED executor for the QA lane (analog of acceptance-tests/scenario-gate.cjs).
 *
 * It runs the APPROVED, codegen Playwright tests for a change against the running test site, then WRITES the
 * verdict itself — the agent never hand-writes .qa-result. Black-box, tech-agnostic (only talks to the URL).
 *
 *   node qa-tests/qa-gate.cjs <change>
 *
 * COMPLETE INVENTORY + REUSE: test-cases.md lists EVERY case so QA reviews all of them. A case tagged
 * `@covered-by-scenario-test` is INCLUDED in the inventory but NOT re-executed here — its result is REUSED from
 * scenario-test's `<changeRoot>/.scenario-test-result` (no duplication, no re-coding). QA-own cases (negatives,
 * boundaries, cross-role, design) run in the Playwright lane. The verdict aggregates both.
 *
 * Gates (any failure => FAIL, exit 1):
 *   1. Verify gate: test-cases.md must have `status: approved` (set by qa-verify).
 *   2. Manifest (.qa-manifest.json) lists this change's QA-own spec files (from qa-generate).
 *   3. Playwright executes the QA-own tests; every executed test must pass (0 failed, >0 executed).
 *   4. Every @covered-by-scenario-test case is credited only if scenario-test PASSED for this change.
 *
 * Outputs (written by THIS script, never by the agent):
 *   <changeRoot>/.qa-result            — exactly "PASS" or "FAIL: <reasons>"
 *   <changeRoot>/test-cases.md         — execution lines filled per TC-ID (QA-run or REUSED)
 *   qa-tests/reports/qa-<change>.json  — raw Playwright json (evidence)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadQaConfig } = require('./support/qa-config');
const { pendingHeals } = require('./support/heal');

const qaDir = __dirname;
const repoRoot = path.resolve(qaDir, '..');
function die(msg, code = 2) { console.error(`[qa-gate] ${msg}`); process.exit(code); }
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

const change = process.argv[2];
if (!change) die('usage: node qa-tests/qa-gate.cjs <change>');

// An ARCHIVED feature is still a legitimate target — you re-run its QA suite to check a later change did not
// break it. Looking only in the active folder made that impossible ("change not found", exit 2).
const activeRoot = path.join(repoRoot, 'openspec', 'changes', change);
const archivedRoot = path.join(repoRoot, 'openspec', 'changes', 'archive', change);
const changeRoot = fs.existsSync(activeRoot) ? activeRoot : archivedRoot;
if (!fs.existsSync(changeRoot)) {
  die(`change not found in openspec/changes/${change} or openspec/changes/archive/${change}`);
}
const isArchived = changeRoot === archivedRoot;
if (isArchived) console.error(`[qa-gate] "${change}" is archived — running its suite from openspec/changes/archive/`);
const tcPath = path.join(changeRoot, 'test-cases.md');
const manifestPath = path.join(changeRoot, '.qa-manifest.json');

// RE-RUN vs FIRST RUN — decided by whether this suite was ALREADY signed off, never by where the folder sits.
// The QA lane is documented as the POST-ARCHIVE sign-off (see openspec/QA-LANE-MANUAL.md), so a change living
// under archive/ is the NORMAL first-time case. Keying "re-run" off the folder made every normal run write
// .qa-rerun-result — a filename /opsx:qa-archive never reads — and skip the approval check below.
const qaResultPath = path.join(changeRoot, '.qa-result');
const tcHeaderArchived = fs.existsSync(tcPath)
  && /^\s*status:\s*archived\b/im.test(fs.readFileSync(tcPath, 'utf8'));
const isRerun = tcHeaderArchived || fs.existsSync(qaResultPath);
// A re-run must not overwrite the verdict recorded when the suite was signed off, so it writes alongside it:
// .qa-result stays the historical record, .qa-rerun-result is today's answer.
const resultPath = isRerun ? path.join(changeRoot, '.qa-rerun-result') : qaResultPath;

let onFinish = () => {};   // set once interactive-role cleanup is known
function finish(pass, reasons, rows, wallMs) {
  try { onFinish(); } catch { /* ignore cleanup errors */ }
  const result = pass ? 'PASS' : `FAIL: ${reasons.join('; ')}`;
  fs.writeFileSync(resultPath, result + '\n', 'utf8');
  if (rows && fs.existsSync(tcPath)) fillTestCases(rows);
  console.error(`[qa-gate] ${result}`);
  console.error(`[qa-gate] wrote ${path.relative(repoRoot, resultPath)}`);
  process.exit(pass ? 0 : 1);
}

/* Turn a Playwright error into a line a human can ACT on.
 * Taking only the first line recorded the test's own description ("the first row exposes its actions directly")
 * — which says what was being checked, never what happened — so the raw JSON report had to be opened to learn
 * anything. Keep the headline AND the lines that carry the evidence (matcher, Locator, Expected, Received,
 * Timeout), with ANSI colour codes stripped. */
function describeFailure(error) {
  const raw = (error && (error.message || error.value)) || '';
  if (!raw) return 'failed (no error detail in the report)';
  // eslint-disable-next-line no-control-regex
  const clean = String(raw).replace(/\u001b\[[0-9;]*m/g, '');
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
  const headline = lines[0] || 'failed';
  const evidence = lines.slice(1).filter((l) => /^(Expected|Received|Locator|Timeout|Call log|expect\()/i.test(l));
  const parts = evidence.length ? [headline, ...evidence.slice(0, 4)] : lines.slice(0, 3);
  // De-duplicate: when the headline IS the matcher line there is nothing to add by repeating it.
  const out = parts.filter((l, i) => parts.indexOf(l) === i).join(' | ');
  return out.length > 400 ? out.slice(0, 397) + '...' : out;
}

// Rewrite each test case's "-- execution --" line with its real result, matched by TC-ID.
function fillTestCases(rows) {
  const byId = new Map(rows.map((r) => [r.tcid, r]));
  const lines = fs.readFileSync(tcPath, 'utf8').split(/\r?\n/);
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^-\s*\[[ xX]\]\s*(TC-\S+)/);
    if (m) { cur = m[1]; continue; }
    if (/--\s*execution\s*--/i.test(lines[i]) && cur && byId.has(cur)) {
      const r = byId.get(cur);
      lines[i] = `  -- execution --  Status: ${r.status}  Actual: ${r.actual}  Evidence: ${r.evidence}  Duration: ${r.ms}ms`;
      cur = null;
    }
  }
  fs.writeFileSync(tcPath, lines.join('\n'), 'utf8');
}

// ---- 1. Verify gate ----
if (!fs.existsSync(tcPath)) finish(false, ['no test-cases.md — run /opsx:qa-generate first'], null, 0);
const tcText = fs.readFileSync(tcPath, 'utf8');
// Already archived? The gate is the PRE-archive verdict tool — don't clobber the archived PASS record. Re-run the
// standing regression suite with:  npx playwright test <capability> --grep @regression
if (/^\s*status:\s*archived\b/im.test(tcText) && !isArchived) {
  console.error('[qa-gate] change is marked ARCHIVED but still sits under openspec/changes/ — finish the archive first. Leaving .qa-result untouched.');
  process.exit(0);
}
// The QA sign-off gate applies to every FIRST run, wherever the change folder lives. Only a genuine re-run of an
// already-signed-off suite is exempt (its header reads `status: archived`, so `approved` is no longer expected).
if (!isRerun && !/^\s*status:\s*approved\b/im.test(tcText)) {
  finish(false, ['test-cases.md is not approved (status: approved missing) — run /opsx:qa-verify first'], null, 0);
}

// ---- Declared inventory (parsed once) ----
// A case tagged @covered-by-scenario-test is INCLUDED for QA review but reuses scenario-test's result (not re-run).
const declared = [];
{
  let cur = null;
  for (const line of tcText.split(/\r?\n/)) {
    const m = line.match(/^-\s*\[([ xX])\]\s*(TC-\S+)/);
    if (m) { cur = { tcid: m[2], checked: m[1].toLowerCase() === 'x', blocked: false, covered: /@covered-by-scenario-test/i.test(line) }; declared.push(cur); continue; }
    if (cur && /BLOCKED\s*:/i.test(line)) cur.blocked = true;
  }
}
const ownCases = declared.filter((c) => !c.covered);       // QA executes these
const coveredCases = declared.filter((c) => c.covered);    // reused from scenario-test
const stResultPath = path.join(changeRoot, '.scenario-test-result');

// ---- 2. Manifest ----
if (!fs.existsSync(manifestPath)) finish(false, ['no .qa-manifest.json — run /opsx:qa-generate first'], null, 0);
let manifest;
try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (e) { finish(false, [`bad .qa-manifest.json: ${e.message}`], null, 0); }
const specs = (manifest.specs || []).filter((p) => fs.existsSync(path.join(qaDir, p)));
if (specs.length === 0 && ownCases.length > 0) finish(false, ['manifest lists no existing spec files for QA-own cases — re-run /opsx:qa-generate'], null, 0);

// ---- 2b. VACUOUS-ASSERTION LINT ----
// The agent cannot fake a green verdict — the runner writes it. But a generated TEST can still fake ITSELF and
// reach the same wrong outcome: query a collection on a page that never loaded, get 0 elements, and assert the
// derived array `toEqual([])`. flatMap over nothing returns [], [] equals [], PASS — for a case that inspected
// nothing. Refuse a spec that asserts over a collection without first proving the collection is non-empty.
// Escape hatch for a genuinely-empty expectation: put `qa-allow-empty:<reason>` in a comment in that file.
{
  const offenders = [];
  for (const rel of specs) {
    let src = '';
    try { src = fs.readFileSync(path.join(qaDir, rel), 'utf8'); } catch { continue; }
    if (/qa-allow-empty\s*:/i.test(src)) continue;                       // explicitly justified
    const assertsEmpty = /toEqual\(\s*\[\s*\]\s*\)|toHaveLength\(\s*0\s*\)|toStrictEqual\(\s*\[\s*\]\s*\)/.test(src);
    const iteratesAll = /\.evaluateAll\(|\.allTextContents\(|\.all\(\)/.test(src);
    const guarded = /assertNonEmpty\(|toBeGreaterThan\(\s*0\s*\)|expect\(\s*count\s*\)\.toBeGreaterThan/.test(src);
    if ((assertsEmpty || iteratesAll) && !guarded) offenders.push(rel);
  }
  if (offenders.length) {
    finish(false, [`${offenders.length} spec(s) can PASS while inspecting ZERO elements — assert the collection is `
      + `non-empty first (\`const n = await assertNonEmpty(locator, 'rows')\` from support/heal), or justify it with `
      + `a \`qa-allow-empty:<reason>\` comment: ${offenders.join(', ')}`], null, 0);
  }
}

// ---- Reused scenario-test verdict: RE-RUN it now for fresh re-verification (default), not a stale stored file. ----
const qa = loadQaConfig();
if (coveredCases.length && qa.reuse.scenario_test === 'rerun') {
  console.error(`[qa-gate] re-verifying ${coveredCases.length} reused case(s): re-running scenario-test for "${change}" (fresh, not trusting a stored result)…`);
  const sg = spawnSync(process.execPath, ['scenario-gate.cjs', change], { cwd: path.join(repoRoot, 'acceptance-tests'), stdio: ['ignore', 'inherit', 'inherit'], shell: false });
  if (!sg || (sg.status !== 0 && sg.status !== 1)) console.error(`[qa-gate] scenario-test re-run did not complete cleanly (exit ${sg && sg.status}) — judging on whatever .scenario-test-result it wrote.`);
} else if (coveredCases.length) {
  console.error('[qa-gate] reuse mode=result → trusting the STORED .scenario-test-result (may be stale). Set qa.reuse.scenario_test=rerun for fresh re-verification.');
}
const stExists = fs.existsSync(stResultPath);
const stPass = stExists && /^\s*PASS\b/.test(fs.readFileSync(stResultPath, 'utf8').trim());

// ---- 3. Run Playwright for the QA-own cases (skip if there are none) ----
const interactiveRoles = (process.env.QA_INTERACTIVE_ROLES || '').split(',').map((s) => s.trim()).filter(Boolean);
onFinish = () => {
  if (interactiveRoles.length && process.env.QA_KEEP_SESSIONS !== '1') {
    for (const r of interactiveRoles) { try { if (qa.auth.sessions[r]) fs.unlinkSync(qa.auth.sessions[r]); } catch { /* ignore */ } }
  }
};

// The per-change PRE-ARCHIVE gate runs ALL of THIS change's declared cases by DEFAULT — archive requires
// every case executed, and a change has only a handful of cases, so smoke-narrowing them just blocks the
// archive with "not executed". A quick @p1-only pass is opt-in via QA_SCOPE; the config `qa.scope` / broad
// @p1 scoping is for the standing REGRESSION sweep (regression.cjs / `--grep @regression`), not this gate.
const scope = process.env.QA_SCOPE || 'full';
const smoke = scope === 'delta-smoke' || scope === 'all-p1';
const jsonOut = path.join('reports', `qa-${change}.json`);
fs.mkdirSync(path.join(qaDir, 'reports'), { recursive: true });

let rows = [];
let wallMs = 0;
// Exit code of the Playwright runner, kept at this scope so the verdict can name the real cause when
// nothing executed. Without it the gate could only guess ("app not reachable, or scope matched nothing")
// while the true reason — a globalSetup that threw, e.g. no valid session — sat in the scrollback above.
let runnerExit = null;
if (specs.length) {
  // INTERACTIVE MODE: sign in per role now (fresh sessions), discarded after the run unless QA_KEEP_SESSIONS=1.
  if (interactiveRoles.length) {
    console.error(`[qa-gate] interactive login for role(s): ${interactiveRoles.join(', ')} — sign in as each when the window opens.`);
    const cap = spawnSync('node', ['capture-roles.cjs', ...interactiveRoles], { cwd: qaDir, stdio: 'inherit' });
    if (!cap || cap.status !== 0) finish(false, ['interactive login was not completed for all roles'], null, 0);
  }
  // Truthful engine gating: only 'playwright' is implemented; assisted/both warn loudly (ADR-qa-engine.md).
  if (qa.engine && qa.engine !== 'playwright') {
    console.error(`[qa-gate] ⚠ qa.engine="${qa.engine}" is NOT IMPLEMENTED — running the deterministic Playwright engine only.`);
  }
  const args = ['playwright', 'test', ...specs, '--reporter=line,json'];
  if (smoke) args.push('--grep', '@p1');
  // Design conformance is DEPTH-gated, not excluded: @visual cases always run; qa.visual controls how deep they go.
  console.error(`[qa-gate] design depth → visual.enabled=${qa.visual.enabled}${qa.visual.ai_diff ? ' + ai_diff' : ''} (cases always execute; depth scales with config)`);
  // UI suites on heavy pages flake under parallelism → serialize automatically unless the user set QA_WORKERS.
  const hasUi = specs.some((p) => { try { return /@ui\b/.test(fs.readFileSync(path.join(qaDir, p), 'utf8')); } catch { return false; } });
  if (hasUi && process.env.QA_WORKERS == null) { args.push('--workers=1'); console.error('[qa-gate] @ui tests present → serial (--workers=1) to avoid heavy-page flakiness; set QA_WORKERS to override'); }
  const env = { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: jsonOut };

  console.error(`[qa-gate] scope=${scope} → ${smoke ? 'P1 smoke' : 'all'}; ${specs.length} QA-own spec file(s) vs ${qa.base_url}`);

  // PREFLIGHT: is the site actually answering? Without this, an app that is down turns EVERY case into an opaque
  // "TypeError: fetch failed", and the gate reports N genuine-looking case failures — sending the reader off to
  // debug assertions that were never evaluated. Observed live: a nested scenario-test re-run could not start the
  // app ('dotnet' was not on PATH), and that real cause sat in a log file while the verdict blamed the tests.
  // A black-box lane cannot test a site it cannot reach, so say which it is.
  const probeUrl = (qa.base_url || '').replace(/\/+$/, '');
  if (probeUrl) {
    // Run the probe in a child: this file is CommonJS with no async wrapper here, so top-level await is not
    // available. ANY HTTP status proves the server answered — a 302 to sign-in is reachable, not broken.
    const probeSrc = 'fetch(process.argv[1],{redirect:"manual"}).then(r=>{console.log(r.status);process.exit(0)})'
      + '.catch(e=>{console.error(e&&e.message||String(e));process.exit(1)})';
    let probe = { status: 1, stderr: '' };
    for (let i = 0; i < 3; i++) {
      probe = spawnSync(process.execPath, ['-e', probeSrc, probeUrl], { encoding: 'utf8', timeout: 15000 });
      if (probe.status === 0) break;
      if (i < 2) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},2000)'], { timeout: 5000 });
    }
    if (probe.status !== 0) {
      finish(false, [`the application is not reachable at ${probeUrl} — every case would fail with "fetch failed" ` +
        `for a reason that has nothing to do with the tests. Start the app (or check acceptance.services and that ` +
        `the toolchain is on PATH if a gate is meant to start it), then re-run. Last error: ` +
        `${(probe.stderr || '').trim() || 'no response'}`], null, 0);
    }
    console.error(`[qa-gate] preflight: ${probeUrl} answered ${String(probe.stdout || '').trim()} — proceeding.`);
  }

  const t0 = Date.now();
  const run = spawnSync('npx', args, { cwd: qaDir, stdio: ['ignore', 'inherit', 'inherit'], env, shell: process.platform === 'win32' });
  wallMs = Date.now() - t0;
  runnerExit = run.status;

  const jsonPath = path.join(qaDir, jsonOut);
  let report = null, perr = '';
  for (let i = 0; i < 30 && !report; i++) {
    try { const t = fs.existsSync(jsonPath) ? fs.readFileSync(jsonPath, 'utf8') : ''; if (t.trim()) report = JSON.parse(t); }
    catch (e) { perr = e.message; }
    if (!report) sleepSync(1000);
  }
  if (!report) finish(false, [`no parseable Playwright JSON (run exit ${run.status}). App up at ${qa.base_url}? ${perr}`], null, wallMs);

  (function walk(suites) {
    for (const s of suites || []) {
      for (const sp of s.specs || []) {
        const tcid = (sp.title.match(/\bTC-\S+/) || ['TC-?'])[0];
        const ok = sp.ok === true;
        let ms = 0; for (const t of sp.tests || []) for (const r of t.results || []) ms += r.duration || 0;
        const err = ok ? 'as expected' : describeFailure(sp.tests?.[0]?.results?.[0]?.error);
        rows.push({ tcid, title: sp.title, status: ok ? 'PASS' : 'FAIL', actual: err, evidence: ok ? '-' : 'playwright-report', ms: Math.round(ms) });
      }
      if (s.suites) walk(s.suites);
    }
  })(report.suites);
} else {
  console.error('[qa-gate] no QA-own spec files — every declared case is @covered-by-scenario-test (reused).');
}

// ---- Verdict: aggregate QA-own (Playwright) + reused (scenario-test) ----
// PASS only when EVERY declared case is tick-marked AND accounted for: QA-own cases executed+passed, reused cases
// credited by a scenario-test PASS. 0 unchecked, 0 BLOCKED, 0 failed, 0 not-executed, scenario-test green.
const passed = new Set(rows.filter((r) => r.status === 'PASS').map((r) => r.tcid));
const failedRun = rows.filter((r) => r.status !== 'PASS').map((r) => r.tcid);
const failedSet = new Set(failedRun);
const unchecked = declared.filter((c) => !c.checked).map((c) => c.tcid);
const blocked = declared.filter((c) => c.blocked).map((c) => c.tcid);
const notExecuted = ownCases.filter((c) => !passed.has(c.tcid) && !c.blocked && !failedSet.has(c.tcid)).map((c) => c.tcid);

const reasons = [];
if (declared.length === 0) reasons.push('no test cases declared in test-cases.md');
if (ownCases.length && rows.length === 0) {
  // Distinguish "the runner ran and matched nothing" from "the runner never got going". A globalSetup throw
  // (no valid session, browsers not installed) exits non-zero with ZERO tests, and reporting that as a scope
  // problem sends the reader to the wrong place entirely.
  reasons.push(runnerExit === 0 || runnerExit === null
    ? '0 QA tests executed — the runner completed but matched no test (check scope/tags and the manifest)'
    : `0 QA tests executed — the Playwright runner exited ${runnerExit} before running anything. This is a `
      + 'SETUP failure, not a test failure: read the runner output above (a globalSetup error, e.g. no valid '
      + 'session, appears there). Fix that first; the cases below were never evaluated.');
}
if (unchecked.length) reasons.push(`${unchecked.length} case(s) not tick-marked — QA must verify them: ${unchecked.join(', ')}`);
if (blocked.length) reasons.push(`${blocked.length} BLOCKED case(s) — make testable and pass, or they cannot ship: ${blocked.join(', ')}`);
if (failedRun.length) reasons.push(`${failedRun.length} case(s) failed: ${failedRun.join(', ')}`);
if (notExecuted.length) reasons.push(`${notExecuted.length} declared QA case(s) not executed (run full scope): ${notExecuted.join(', ')}`);
if (coveredCases.length) {
  const ids = coveredCases.map((c) => c.tcid).join(', ');
  if (!stExists) reasons.push(`${coveredCases.length} case(s) reuse scenario-test but no .scenario-test-result — run /opsx:scenario-test: ${ids}`);
  else if (!stPass) reasons.push(`scenario-test is not PASS — reused case(s) cannot be credited: ${ids}`);
  else console.error(`[qa-gate] ${coveredCases.length} case(s) credited via scenario-test (reused, not re-run): ${ids}`);
}

// Surface pending source-heal proposals — NON-BLOCKING (locator drift; run judged on assertions).
const heals = pendingHeals(declared.map((d) => d.tcid));
if (heals.length) {
  const ids = [...new Set(heals.map((h) => h.tcid))].join(', ');
  console.error(`[qa-gate] NOTE: ${heals.length} heal proposal(s) pending review for ${ids} — locator drift, run judged on assertions. See qa-tests/reports/heal-proposals.jsonl`);
}

// Synthetic rows for reused cases so their -- execution -- line records the scenario-test credit.
const coveredRows = coveredCases.map((c) => ({
  tcid: c.tcid,
  status: stPass ? 'PASS' : (stExists ? 'FAIL' : '-'),
  actual: stPass ? 'reused via scenario-test' : (stExists ? 'scenario-test FAIL' : 'scenario-test not run'),
  evidence: 'scenario-test', ms: 0,
}));

finish(reasons.length === 0, reasons, rows.concat(coveredRows), wallMs);
