#!/usr/bin/env node
/*
 * BUG GATE — the ENFORCED per-bug red→green proof for the /opsx:bug lane.
 *
 * WHY THIS EXISTS: a story change proves "the new behaviour is true". A BUG change must prove something stronger —
 * that the behaviour was ACTUALLY BROKEN and is now fixed. The only evidence that carries is a scenario observed
 * FAILING before the fix and PASSING after. This script makes that observation itself and writes the verdict, so
 * "fixed" can never be asserted by the agent. It is the bug-lane analogue of scenario-gate.cjs.
 *
 *   node acceptance-tests/bug-gate.cjs <change> --phase red      (BEFORE any fix)
 *   node acceptance-tests/bug-gate.cjs <change> --phase green    (AFTER the fixes)
 *
 * Bugs are declared by tagging scenarios in the change's spec.md:  @bug-BUG-11532
 * Every bug in orbit-link.yaml must have at least one such scenario.
 *
 * RED   passes when EVERY declared bug has >=1 scenario and ALL of that bug's scenarios FAIL.
 *       A bug whose scenario already passes is reported LOUDLY — it means the bug is already fixed, the scenario
 *       does not capture it, or it was mis-reported. That must be resolved before writing code.
 * GREEN passes when EVERY declared bug's scenarios PASS **and that bug was previously observed RED**. A bug with
 *       no recorded red phase cannot go green — that is the whole point.
 *
 * Outputs (written by THIS script, never by the agent):
 *   <changeRoot>/.bug-gate-result      — "PASS" or "FAIL: <reasons>"  (the archivable verdict)
 *   <changeRoot>/.bug-gate-state.json  — durable per-bug red/green observations
 *   <changeRoot>/.bug-gate-report.md   — the human-readable matrix
 */
'use strict';

// Shared VERBATIM with extract.cjs, scenario-gate.cjs and check-scenario-mechanism.cjs — see extract.cjs.
const TAG_LINE = /^@\S+(?:[ \t]+@\S+)*$/;

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { applyToEnv } = require('./support/acceptance-config');

const here = __dirname;
const repoRoot = path.resolve(here, '..');

// Deliberately dependency-free: this gate's fail-fast guards (no bugs declared, no @bug- scenario) must be able
// to run BEFORE `npm install` has populated acceptance-tests/node_modules. `glob` bought us two file lookups.
function findFiles(root, filename) {
  const out = [];
  (function walk(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === filename) out.push(p);
    }
  })(root);
  return out;
}

function die(msg, code = 2) { console.error(`[bug-gate] ${msg}`); process.exit(code); }

const change = process.argv[2];
const phaseIdx = process.argv.indexOf('--phase');
const phase = phaseIdx > 0 ? String(process.argv[phaseIdx + 1] || '').toLowerCase() : '';
if (!change || !['red', 'green'].includes(phase)) {
  die('usage: node acceptance-tests/bug-gate.cjs <change> --phase red|green');
}

const changeRoot = path.join(repoRoot, 'openspec', 'changes', change);
if (!fs.existsSync(changeRoot)) die(`change not found: openspec/changes/${change}`);

const resultFile = path.join(changeRoot, '.bug-gate-result');
const stateFile = path.join(changeRoot, '.bug-gate-state.json');
const reportFile = path.join(changeRoot, '.bug-gate-report.md');

function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; }
}

function finish(pass, reasons, rows, state) {
  const result = pass ? 'PASS' : `FAIL: ${reasons.join('; ')}`;
  if (state) fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8');
  // The RESULT file is the archivable verdict and only means something after a green run: a red run records
  // evidence but must never leave a PASS lying around that archive could mistake for "fixed".
  fs.writeFileSync(resultFile, (phase === 'green' ? result : `RED-PHASE ${pass ? 'RECORDED' : result}`) + '\n', 'utf8');

  const lines = [`# Bug Gate Report — ${change}`, '', `Phase: **${phase}** · Result: **${pass ? 'PASS' : 'FAIL'}**`,
    '', 'Produced by bug-gate.cjs from a real run — not authored.', '',
    '| Bug | Scenarios | This run | RED seen | GREEN seen | Verdict |',
    '|-----|-----------|----------|----------|------------|---------|'];
  for (const r of rows) {
    const s = (state && state[r.bug]) || {};
    lines.push(`| ${r.bug} | ${r.total} | ${r.passed}/${r.total} passed | ${s.red_at ? '✔' : '—'} | ${s.green_at ? '✔' : '—'} | ${r.verdict} |`);
  }
  if (!pass) lines.push('', `Reasons: ${reasons.join('; ')}`);
  fs.writeFileSync(reportFile, lines.join('\n') + '\n', 'utf8');

  console.error(`[bug-gate] ${phase.toUpperCase()}: ${result}`);
  process.exit(pass ? 0 : 1);
}

// ---- 1. Which bugs does this change claim? (orbit-link.yaml is the contract) ----
const linkPath = path.join(changeRoot, 'orbit-link.yaml');
let declaredBugs = [];
if (fs.existsSync(linkPath)) {
  const txt = fs.readFileSync(linkPath, 'utf8');
  // Minimal YAML read — the `number:` entries under `bugs:`, minus anything under `descoped:`.
  const nums = (s) => [...s.matchAll(/^\s*-?\s*number:\s*["']?([A-Za-z0-9_-]+)["']?/gm)].map((m) => m[1]);
  const [bugsBlock, descopedBlock = ''] = txt.split(/^descoped:/m);
  const descoped = new Set(nums(descopedBlock));
  // Subtract descoped even if it is ALSO still listed under bugs:. De-scoping is meant to remove the entry, but
  // a half-done edit (added to descoped, not removed from bugs) would otherwise block the whole batch forever
  // with a "no scenario" error naming a bug the team has already, deliberately, dropped.
  declaredBugs = nums(bugsBlock).filter((b) => !descoped.has(b));
  if (descoped.size) console.error(`[bug-gate] ${descoped.size} bug(s) de-scoped, excluded: ${[...descoped].join(', ')}`);
}
if (declaredBugs.length === 0) {
  finish(false, ['no bugs declared — orbit-link.yaml is missing or has no bugs: entries (run the bug picker first)'], [], null);
}

// ---- 2. Which scenarios are tagged for each bug? ----
const specFiles = findFiles(path.join(repoRoot, 'openspec', 'changes', change, 'specs'), 'spec.md');
const tagged = {};                       // bug -> count of declared scenarios
for (const rel of specFiles) {
  const lines = fs.readFileSync(rel, 'utf8').split(/\r?\n/);
  let pending = '';
  for (const line of lines) {
    const t = line.trim();
    // ACCUMULATE consecutive tag lines (same fix as extract.cjs and scenario-gate.cjs — a third copy of the
    // same parser). Overwriting meant a scenario tagged for TWO bugs across two lines was credited to only the
    // last one, so the per-bug tally below was wrong and a bug could be reported as having no scenario at all.
    // Same TAG_LINE as extract.cjs and scenario-gate.cjs. This parser must agree with the extractor exactly:
    // it decides which bugs are considered declared, while the extractor decides which tags the executed
    // feature actually carries. When they disagree a bug is reported as having no scenario, or is credited with
    // one it does not cover.
    if (TAG_LINE.test(t)) { pending = pending ? `${pending} ${t}` : t; continue; }
    if (/^####\s+Scenario(?:\s+Outline)?:/i.test(line)) {
      for (const m of pending.matchAll(/@bug-([A-Za-z0-9_-]+)/g)) tagged[m[1]] = (tagged[m[1]] || 0) + 1;
      pending = '';
      continue;
    }
    pending = '';
  }
}
const missing = declaredBugs.filter((b) => !tagged[b]);
if (missing.length) {
  finish(false, [`${missing.length} bug(s) have NO @bug-<number> scenario in spec.md — a bug with no scenario cannot be proved fixed: ${missing.join(', ')}`], [], null);
}

// ---- 3. Extract + run ONLY this change's bug scenarios ----
// Capture the extractor's result instead of discarding it. It discarded both the exit status and stderr, so a
// CRASHED extractor was reported as "spec.md missing a # Feature heading" — sending the user to rewrite a spec
// that was fine. The commonest real cause is that `npm install` was never run in acceptance-tests/.
const extract = spawnSync('node', ['extract.cjs'], { cwd: here, encoding: 'utf8' });
process.stderr.write(extract.stderr || '');
if (extract.status !== 0) {
  const missingDep = /Cannot find module|MODULE_NOT_FOUND/i.test(`${extract.stderr || ''}${extract.stdout || ''}`);
  finish(false, [missingDep
    ? `the extractor could not start — acceptance-tests dependencies are not installed. Run \`npm install\` in acceptance-tests/ (or /opsx:test-setup), then re-run this gate.`
    : `the extractor failed (exit ${extract.status}) — see its output above. The spec was NOT the problem.`], [], null);
}
const featureFiles = findFiles(path.join(here, '.extracted', 'openspec', 'changes', change, 'specs'), 'spec.feature');
if (featureFiles.length === 0) finish(false, [`extractor produced no .feature for ${change} (spec.md missing a "# " Feature heading?)`], [], null);

fs.mkdirSync(path.join(here, 'reports'), { recursive: true });
const jsonOut = path.join('reports', `bug-gate-${change}-${phase}.json`);
// base_url / manage_app / headed come from openspec/config.yaml (env wins) — not a hardcoded port.
const env = applyToEnv({ ...process.env });
env.ACCEPTANCE_FEATURE_PATHS = featureFiles.join(path.delimiter);

const useShell = process.platform === 'win32';
const tagExpr = '@bug-' + declaredBugs.join(' or @bug-');
// Under `shell: true` (Windows, where `npx` is a .cmd and cannot be spawned directly) Node joins argv into a
// single command LINE, which the shell then RE-SPLITS on whitespace. A batch of two or more bugs produces the
// expression `@bug-A or @bug-B`, so cucumber received `--tags @bug-A` plus two stray positional arguments and
// tried to open `@bug-B` as a feature FILE — the run died with ENOENT before a single scenario executed.
// The effect was that the bug lane worked for exactly ONE bug and broke for a BATCH, which is the opposite of
// what this lane exists to do. Quote it so the shell keeps the expression as one argument.
const tagArg = useShell ? `"${tagExpr}"` : tagExpr;
const run = spawnSync('npx', ['cucumber-js', '--tags', tagArg,
  '--format', 'progress', '--format', useShell ? `"json:${jsonOut}"` : `json:${jsonOut}`],
{ cwd: here, encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'], env, shell: useShell });

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
const jsonPath = path.join(here, jsonOut);
let report = null;
for (let i = 0; i < 60 && !report; i++) {
  try { const txt = fs.existsSync(jsonPath) ? fs.readFileSync(jsonPath, 'utf8') : ''; if (txt.trim()) report = JSON.parse(txt); } catch { /* still flushing */ }
  if (!report) sleepSync(1000);
}
if (!report) finish(false, [`cucumber produced no JSON (exit ${run.status}). App up at ${env.ACCEPTANCE_BASE_URL}? glue present?`], [], null);

// ---- 4. Per-bug tally ----
const tally = {};                        // bug -> {total, passed}
for (const feat of report) {
  for (const el of feat.elements || []) {
    if (el.type === 'background' || el.keyword === 'Background') continue;
    const tags = (el.tags || []).map((t) => t.name).join(' ');
    const bugs = [...tags.matchAll(/@bug-([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    if (!bugs.length) continue;
    const steps = (el.steps || []).filter((s) => !s.hidden && !['before', 'after'].includes((s.keyword || '').trim().toLowerCase()));
    const ok = steps.length > 0 && steps.every((s) => (s.result && s.result.status) === 'passed');
    for (const b of bugs) {
      tally[b] = tally[b] || { total: 0, passed: 0 };
      tally[b].total++;
      if (ok) tally[b].passed++;
    }
  }
}

// ---- 5. Verdict ----
const state = loadState();
const stamp = new Date().toISOString();
const rows = [];
const reasons = [];

for (const bug of declaredBugs) {
  const t = tally[bug] || { total: 0, passed: 0 };
  let verdict;
  if (t.total === 0) {
    verdict = 'NOT EXECUTED';
    reasons.push(`${bug}: declared scenario(s) never executed`);
  } else if (phase === 'red') {
    if (t.passed === 0) {
      verdict = 'RED (as required)';
      state[bug] = { ...(state[bug] || {}), red_at: stamp };
    } else {
      verdict = 'ALREADY PASSING';
      reasons.push(`${bug}: ${t.passed}/${t.total} scenario(s) PASS in the red phase — the bug is already fixed, the scenario does not capture it, or it was mis-reported. Resolve before coding.`);
    }
  } else {                                  // green
    const sawRed = !!(state[bug] && state[bug].red_at);
    if (t.passed === t.total && sawRed) {
      verdict = 'RED→GREEN';
      state[bug] = { ...(state[bug] || {}), green_at: stamp };
    } else if (t.passed !== t.total) {
      verdict = 'STILL FAILING';
      reasons.push(`${bug}: ${t.total - t.passed} of ${t.total} scenario(s) still failing`);
    } else {
      verdict = 'NO RED PHASE';
      reasons.push(`${bug}: passes now but was never observed FAILING — run --phase red first; a fix with no red phase is not proven`);
    }
  }
  rows.push({ bug, total: t.total, passed: t.passed, verdict });
}

finish(reasons.length === 0, reasons, rows, state);
