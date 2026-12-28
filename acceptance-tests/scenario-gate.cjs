#!/usr/bin/env node
/*
 * SCENARIO GATE — the ENFORCED acceptance gate for the OpenSpec PDLC.
 *
 * WHY THIS EXISTS: the PDLC commands used to say "run the suite" and "write .scenario-test-result",
 * trusting the agent to do both. An autonomous agent can satisfy that by WRITING a PASS file without
 * ever running anything ("fake green"). This script closes that gap: it EXECUTES the real suite for a
 * change and writes the verdict ITSELF from the actual cucumber output. The agent must NOT hand-write
 * .scenario-test-result — only this script writes it, and its exit code is the source of truth.
 *
 * A change is PASS only when ALL of these hold (any failure => FAIL, exit 1):
 *   1. The change's spec.md declares scenarios in the extractable "#### Scenario:" format (>0).
 *   2. extract.cjs produced a .feature for the change (spec is actually runnable).
 *   3. cucumber EXECUTED every declared scenario (executed count >= declared count, 0 missing).
 *   4. Every executed scenario PASSED — 0 failed, 0 undefined, 0 pending, 0 ambiguous steps.
 *   5. Every @browser scenario declared in the spec actually ran in the browser and PASSED
 *      (real Playwright execution — "delivered only after successful browser testing").
 *
 * USAGE:  node acceptance-tests/scenario-gate.cjs <change-name>
 *   env:  ACCEPTANCE_BASE_URL (default http://localhost:5001), ACCEPTANCE_MANAGE_APP, ACCEPTANCE_HEADED, ...
 *   (all ACCEPTANCE_* env is passed through to the harness hooks that boot/attach the app + auth.)
 *
 * FIX-LOOP RE-RUN (3.10):  node acceptance-tests/scenario-gate.cjs <change> --only failed
 *                          node acceptance-tests/scenario-gate.cjs <change> --only "<scenario name>" [--only ...]
 *   Runs ONLY the scenarios that did not pass in the last run (or the named ones), and keeps a running app
 *   attached instead of rebuilding it: app-server.js rebuilds only when the source changed since it booted the
 *   app, so a stale binary is never tested. A partial run NEVER records PASS. It writes
 *   "FAIL: partial run ..." and exits 3 when every re-run scenario passed (1 when some still fail), so one
 *   FULL run (no --only) is always needed to record PASS, and that run catches a fix that broke another scenario.
 *   Exit codes: 0 PASS (full run only) · 1 FAIL · 2 usage/setup error · 3 partial run green, full run still due.
 *
 * OUTPUT (written by THIS script, never by the agent):
 *   <changeRoot>/.scenario-test-result       — exactly "PASS" or "FAIL: <reasons>"
 *   <changeRoot>/.scenario-test-report.md     — per-scenario table from the real run
 *   <changeRoot>/.scenario-test-state.json    — last status per scenario (what `--only failed` re-runs)
 *   acceptance-tests/reports/gate-<change>.json — raw cucumber json (evidence; gate-<change>.partial.json for --only)
 */
'use strict';

// Shared VERBATIM with extract.cjs, bug-gate.cjs and check-scenario-mechanism.cjs — see extract.cjs for why
// this is a token test and not a character class. If this regex and the extractor's ever diverge, this gate
// counts tags the executed feature does not carry, and fails changes for a reason that is not true.
const TAG_LINE = /^@\S+(?:[ \t]+@\S+)*$/;

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { globSync } = require('glob');
const { applyToEnv } = require('./support/acceptance-config');

const here = __dirname;                       // acceptance-tests/
const repoRoot = path.resolve(here, '..');

function die(msg, code = 2) { console.error(`[scenario-gate] ${msg}`); process.exit(code); }

const change = process.argv[2];
if (!change) die('usage: node scenario-gate.cjs <change-name> [--only failed | --only "<scenario name>"]');

// `--only failed` / `--only "<name>"` (repeatable): a partial fix-loop re-run, see the header.
const onlyArgs = [];
for (let i = 3; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--only' && i + 1 < process.argv.length) onlyArgs.push(process.argv[++i]);
  else if (a.startsWith('--only=')) onlyArgs.push(a.slice('--only='.length));
  else console.error(`[scenario-gate] ignoring unknown argument "${a}"`);
}
const partial = onlyArgs.length > 0;
const onlyFailed = onlyArgs.includes('failed');
const onlyNames = onlyArgs.filter((a) => a !== 'failed' && a.trim()).map((a) => a.trim());

// An ARCHIVED change is still a legitimate target: the QA lane re-runs scenario-test to credit its reused cases,
// and a regression sweep re-checks shipped work. Looking only in the active folder made both impossible.
// (qa-tests/qa-gate.cjs resolves the same way — keep the two in step.)
const activeRoot = path.join(repoRoot, 'openspec', 'changes', change);
const archivedRoot = path.join(repoRoot, 'openspec', 'changes', 'archive', change);
const changeRoot = fs.existsSync(activeRoot) ? activeRoot : archivedRoot;
if (!fs.existsSync(changeRoot)) {
  die(`change not found in openspec/changes/${change} or openspec/changes/archive/${change}`);
}
const isArchived = changeRoot === archivedRoot;
if (isArchived) console.error(`[scenario-gate] "${change}" is archived — running from openspec/changes/archive/`);
// Every path below must be derived from changeRoot, never rebuilt from the ACTIVE folder — resolving changeRoot
// but then globbing "openspec/changes/<change>/specs" made an archived run fail with "no spec.md under this
// change" AND overwrite the archived PASS record with that FAIL.
const changeRel = path.relative(repoRoot, changeRoot).split(path.sep).join('/');

const resultFile = path.join(changeRoot, '.scenario-test-result');
const reportFile = path.join(changeRoot, '.scenario-test-report.md');
const stateFile = path.join(changeRoot, '.scenario-test-state.json');

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return null; }
}

// Record the last status of every scenario that ran. A FULL run replaces the list (a scenario removed from the
// spec must not linger); a PARTIAL run merges into it. `--only failed` reads this to decide what to re-run.
function writeState(rows) {
  if (!rows.length) return;
  const at = new Date().toISOString();
  const prev = readState();
  const scenarios = partial && prev && prev.scenarios ? { ...prev.scenarios } : {};
  for (const r of rows) {
    const failedBefore = scenarios[r.name] && scenarios[r.name].status !== 'PASS';
    // Two rows can share a name (outline examples): one failing row keeps the name failing.
    if (failedBefore && scenarios[r.name].at === at) continue;
    scenarios[r.name] = { status: r.status, run: partial ? 'partial' : 'full', at };
  }
  const state = { change, scenarios, last_full: partial ? (prev && prev.last_full) || null : { at } };
  try { fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8'); } catch { /* best effort */ }
}

// Write the machine verdict + report, then exit with the matching code. This is the ONLY writer of these files.
// A partial run (--only) can never write PASS: its result is "FAIL: partial run ...", exit 3 when every re-run
// scenario passed (a full run is still due) and 1 when some still fail.
function finish(pass, reasons, rows, wallMs) {
  if (partial && pass) { reasons = [partialGreenReason()]; pass = false; }
  const result = pass ? 'PASS' : `FAIL: ${reasons.join('; ')}`;
  fs.writeFileSync(resultFile, result + '\n', 'utf8');
  writeState(rows);

  const lines = [];
  lines.push(`# Scenario Test Report — ${change}`);
  lines.push('');
  if (partial) lines.push(`**Partial run** (\`--only ${onlyArgs.join(' --only ')}\`): it can never record PASS.`, '');
  lines.push(`Result: **${pass ? 'PASS' : 'FAIL'}**  ·  produced by scenario-gate.cjs (executed run, not authored)`);
  if (!pass) lines.push('', `Reasons: ${reasons.join('; ')}`);
  lines.push('', `Wall-clock: ${(wallMs / 1000).toFixed(1)}s`, '');
  lines.push('| # | Scenario | Mechanism (tags) | Status | Steps (pass/total) |');
  lines.push('|---|----------|------------------|--------|--------------------|');
  rows.forEach((r, i) => lines.push(`| ${i + 1} | ${r.name} | ${r.tags || '-'} | ${r.status} | ${r.passed}/${r.total} |`));
  lines.push('');
  fs.writeFileSync(reportFile, lines.join('\n'), 'utf8');

  console.error(`[scenario-gate] ${result}`);
  console.error(`[scenario-gate] wrote ${path.relative(repoRoot, resultFile)} and ${path.relative(repoRoot, reportFile)}`);
  if (partialGreen) process.exit(3);
  process.exit(pass ? 0 : 1);
}

let partialGreen = false;
function partialGreenReason() {
  partialGreen = true;
  return `partial run (--only ${onlyArgs.join(' --only ')}): every re-run scenario passed, but PASS is recorded only by a FULL run. Run the gate again without --only`;
}

// ---- 1. Parse the change's spec.md — count DECLARED scenarios + which are @browser. ----
const specFiles = globSync(`${changeRel}/specs/**/spec.md`, { cwd: repoRoot, posix: true });
if (specFiles.length === 0) finish(false, [`no spec.md under this change (${changeRel}/specs/**/spec.md)`], [], 0);

let declared = 0, declaredBrowser = 0, looksMalformed = 0;
const declaredNames = [];
for (const rel of specFiles) {
  const lines = fs.readFileSync(path.join(repoRoot, rel), 'utf8').split(/\r?\n/);
  let pendingTags = '';
  for (const line of lines) {
    const t = line.trim();
    // ACCUMULATE consecutive tag lines (same fix as extract.cjs — this parser is a third copy of it).
    // Overwriting meant a scenario written as `@browser` on one line and `@bug-NNN` on the next was counted as
    // NOT a browser scenario, so `declaredBrowser` was understated and the "all @browser scenarios passed"
    // check below silently guarded fewer scenarios than the spec declared.
    // Same TAG_LINE as extract.cjs — every token must start with "@". A character class such as [\w@ .:-]
    // matches an ordinary sentence ending in a full stop, which then gets consumed as tags and re-tags the
    // scenario that follows; and any divergence from the extractor's regex makes this count disagree with the
    // feature file it is checked against.
    if (TAG_LINE.test(t)) { pendingTags = pendingTags ? `${pendingTags} ${t}` : t; continue; }
    if (/^####\s+Scenario(?:\s+Outline)?:/i.test(line)) {
      declared++;
      declaredNames.push(line.replace(/^####\s+Scenario(?:\s+Outline)?:\s*/i, '').trim());
      if (/@browser/.test(pendingTags)) declaredBrowser++;
      pendingTags = '';
      continue;
    }
    // A "Scenario:" that is NOT a level-4 heading is invisible to the extractor — flag the malformed spec.
    if (/scenario(?:\s+outline)?:/i.test(t) && !/^####\s+/.test(line) && !/^\s*(#|Given|When|Then|And|But|\|)/i.test(line)) looksMalformed++;
    pendingTags = '';
  }
}
if (declared === 0) {
  const hint = looksMalformed > 0
    ? `spec has ${looksMalformed} scenario-like line(s) but 0 in the required "#### Scenario:" format — the extractor sees NONE, so nothing can run`
    : 'spec.md declares 0 scenarios in the required "#### Scenario:" format';
  finish(false, [hint], [], 0);
}

// ---- 1b. Spec-accuracy gate: every requirement has a scenario (COVERAGE) and every UI scenario is @browser
// (MECHANISM — an HTTP test false-greens while the UI could be broken). Fail fast with the offending list.
const mech = spawnSync(process.execPath, ['check-scenario-mechanism.cjs', change], { cwd: here, stdio: ['ignore', 'inherit', 'inherit'] });
if (mech && mech.status === 1) {
  finish(false, ['spec-accuracy failed — an untested requirement and/or a UI scenario not @browser (see the list above). Add a scenario per requirement; make UI scenarios @browser with rendered/widget assertions, or tag @server-only. See DEVEXTREME-BROWSER-TESTING.md'], [], 0);
}

// ---- 2. extract spec.md -> .feature, then confirm THIS change produced a feature. ----
// An archived change is excluded from a bulk extract by design, so opt THIS one back in by name.
const extract = spawnSync('node', ['extract.cjs'], {
  cwd: here,
  encoding: 'utf8',
  env: { ...process.env, ACCEPTANCE_EXTRACT_CHANGE: isArchived ? change : '' },
});
process.stderr.write(extract.stderr || '');
// Check the exit status too, not just the output. A CRASHED extractor also produces no features, and blaming the
// spec for that sends the user off to rewrite a file that was never the problem. The commonest real cause is that
// `npm install` was never run in acceptance-tests/.
if (extract.status !== 0) {
  const missingDep = /Cannot find module|MODULE_NOT_FOUND/i.test(`${extract.stderr || ''}${extract.stdout || ''}`);
  finish(false, [missingDep
    ? 'the extractor could not start — acceptance-tests dependencies are not installed. Run `npm install` in acceptance-tests/ (or /opsx:test-setup), then re-run this gate.'
    : `the extractor failed (exit ${extract.status}) — see its output above. The spec was NOT the problem.`], [], 0);
}
const featureFiles = globSync(`.extracted/${changeRel}/specs/**/spec.feature`, { cwd: here, posix: true });
if (featureFiles.length === 0) {
  finish(false, [`extractor produced no .feature for ${change} (spec.md missing a "# " Feature heading, or scenarios malformed)`], [], 0);
}

// ---- 2a. GLUE CHECK (3.11): before booting the app, confirm every step in this change's feature(s) has glue.
// cucumber --dry-run matches each step against the step definitions WITHOUT booting the app or running any step
// or hook, so a missing / ambiguous step definition fails here in ~1s instead of after a full app boot. It is an
// early-fail optimisation only: when the dry run cannot produce a report we say nothing and let the real run
// below decide, so this never fails a change for a reason that is not true.
{
  const { glueCheck } = require('./glue-check.cjs');
  const g = glueCheck({ here, featurePaths: featureFiles, baseEnv: applyToEnv({ ...process.env }) });
  if (g.ran && g.reasons.length) finish(false, g.reasons, [], 0);
}

// ---- 2b. Partial run (--only): decide which scenarios to re-run. ----
// A declared name becomes an anchored pattern; an outline's <placeholders> match whatever its examples put there.
const nameRx = (n) => `^${n.split(/<[^>]+>/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`;
const targets = [];
if (partial) {
  const unknown = onlyNames.filter((n) => !declaredNames.includes(n));
  if (unknown.length) die(`--only names a scenario this change's spec does not declare: ${unknown.map((u) => `"${u}"`).join(', ')}`);
  targets.push(...onlyNames);
  if (onlyFailed) {
    const state = readState();
    if (!state || !state.last_full) die('--only failed needs an earlier FULL run of this gate to know what failed. Run it once without --only.');
    for (const n of declaredNames) {
      const rx = new RegExp(nameRx(n));
      const seen = Object.entries(state.scenarios || {}).filter(([k]) => rx.test(k));
      // A scenario that never ran (new since the last run, or its glue was missing) has not passed either.
      if ((!seen.length || seen.some(([, v]) => v.status !== 'PASS')) && !targets.includes(n)) targets.push(n);
    }
  }
  if (!targets.length) {
    console.error('[scenario-gate] nothing failed in the last run, so there is nothing to re-run. Run the gate WITHOUT --only to record PASS.');
    process.exit(3);
  }
  console.error(`[scenario-gate] partial run: ${targets.length} of ${declared} scenario(s): ${targets.map((t) => `"${t}"`).join(', ')}`);
}

// ---- 3+4+5. RUN cucumber against ONLY this change's feature(s), capture real JSON. ----
fs.mkdirSync(path.join(here, 'reports'), { recursive: true });
const jsonOut = path.join('reports', partial ? `gate-${change}.partial.json` : `gate-${change}.json`);
// Never read a report left by an EARLIER run: if this run dies before writing one, the gate must say so, not
// judge the old file.
fs.rmSync(path.join(here, jsonOut), { force: true });
const callerSetManageApp = !!process.env.ACCEPTANCE_MANAGE_APP;
// Resolve base_url / manage_app / headed / slowmo / app_csproj from openspec/config.yaml (env still wins) and
// pass them to the cucumber child. Previously this defaulted to a hardcoded localhost:5001, so a project that
// set `acceptance.base_url` to its own port was ignored and the run probed the wrong address.
const env = applyToEnv({ ...process.env });

// Scope the run to ONLY this change's feature(s) via the config env override (positional paths are unreliable).
env.ACCEPTANCE_FEATURE_PATHS = featureFiles.join(path.delimiter);
delete env.ACCEPTANCE_NAME_FILTERS;
if (partial) {
  env.ACCEPTANCE_NAME_FILTERS = JSON.stringify(targets.map(nameRx));
  // A fix loop must not rebuild the app on every re-run. Attach instead; app-server.js still rebuilds when the
  // source changed since it booted the app, so the run never tests a stale binary. An explicit
  // ACCEPTANCE_MANAGE_APP from the caller is respected as given.
  if (!callerSetManageApp && /^(1|rebuild|true)$/i.test(env.ACCEPTANCE_MANAGE_APP || '')) {
    env.ACCEPTANCE_MANAGE_APP = 'attach';
    console.error('[scenario-gate] partial run: attaching to the running app (rebuilt only if the source changed since it booted).');
  }
}

const t0 = Date.now();
const run = spawnSync(
  'npx',
  ['cucumber-js', '--format', 'progress', '--format', `json:${jsonOut}`],
  { cwd: here, encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'], env, shell: process.platform === 'win32' },
);
const wallMs = Date.now() - t0;

const jsonPath = path.join(here, jsonOut);
if (!fs.existsSync(jsonPath)) {
  finish(false, [`cucumber produced no JSON report (the run did not complete — exit ${run.status}). App up at ${env.ACCEPTANCE_BASE_URL}? glue present?`], [], wallMs);
}

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
// cucumber's json formatter can finish flushing a beat after the process exits (async finalizer during
// teardown), so poll the file until it is present and parses — up to ~60s — before giving up.
let report = null, parseErr = '';
for (let i = 0; i < 60 && !report; i++) {
  try { const txt = fs.existsSync(jsonPath) ? fs.readFileSync(jsonPath, 'utf8') : ''; if (txt.trim()) report = JSON.parse(txt); }
  catch (e) { parseErr = e.message; }
  if (!report) sleepSync(1000);
}
if (!report) finish(false, [`could not parse cucumber JSON: ${parseErr || 'empty report'}`], [], wallMs);

// Flatten scenarios across the feature(s).
const rows = [];
let failed = 0, undef = 0, pending = 0, ambiguous = 0, browserPassed = 0;
for (const feat of report || []) {
  for (const el of feat.elements || []) {
    if (el.type === 'background' || el.keyword === 'Background') continue; // skip backgrounds (across cucumber-js versions)
    const steps = (el.steps || []).filter((s) => {
      if (s.hidden) return false;                       // hook steps (Before/After) are marked hidden
      const kw = (s.keyword || '').trim().toLowerCase();
      return kw !== 'before' && kw !== 'after';
    });
    let total = 0, passed = 0, worst = 'passed';
    for (const s of steps) {
      const st = (s.result && s.result.status) || 'undefined';
      total++;
      if (st === 'passed') passed++;
      else {
        if (st === 'undefined') undef++;
        else if (st === 'pending') pending++;
        else if (st === 'ambiguous') ambiguous++;
        else if (st === 'failed') failed++;
        if (worst === 'passed') worst = st;
      }
    }
    const tags = (el.tags || []).map((t) => t.name).join(' ');
    const scenarioPassed = worst === 'passed' && total > 0;
    if (!scenarioPassed && worst === 'passed') worst = 'empty'; // scenario with no steps proves nothing
    rows.push({ name: el.name || '(unnamed)', tags, status: scenarioPassed ? 'PASS' : worst.toUpperCase(), passed, total });
    if (scenarioPassed && /@browser/.test(tags)) browserPassed++;
  }
}

const executed = rows.length;
const executedPassed = rows.filter((r) => r.status === 'PASS').length;

// ---- Strict verdict. ----
const reasons = [];
if (executed === 0) reasons.push('cucumber executed 0 scenarios (glue missing or feature empty)');
if (partial) {
  const notRun = targets.filter((t) => !rows.some((r) => new RegExp(nameRx(t)).test(r.name)));
  if (notRun.length) reasons.push(`${notRun.length} of the ${targets.length} re-run scenario(s) never ran: ${notRun.map((t) => `"${t}"`).join(', ')}`);
} else if (executed < declared) reasons.push(`only ${executed} of ${declared} declared scenarios executed — ${declared - executed} never ran`);
if (executedPassed < executed) reasons.push(`${executed - executedPassed} scenario(s) did not pass`);
if (failed) reasons.push(`${failed} failed step(s)`);
if (undef) reasons.push(`${undef} undefined step(s) — glue not written`);
if (pending) reasons.push(`${pending} pending step(s) — hollow/TODO glue`);
if (ambiguous) reasons.push(`${ambiguous} ambiguous step(s)`);
// (A partial run checks only what it re-ran; the full run that must follow it checks every @browser scenario.)
if (!partial && declaredBrowser > 0 && browserPassed < declaredBrowser)
  reasons.push(`browser testing incomplete: ${browserPassed} of ${declaredBrowser} @browser scenario(s) passed — a task is delivered only after ALL its browser scenarios pass`);

finish(reasons.length === 0, reasons, rows, wallMs);
