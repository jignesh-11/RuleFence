#!/usr/bin/env node
/**
 * spec-code-sync-check.cjs - the change's SPEC and its CODE must still agree, in BOTH directions (3.12).
 *
 * WHY. The coverage gate (coverage-check.cjs) checks spec -> code: every planned task and spec scenario cites
 * where it is implemented. It does NOT catch the reverse - CODE that changed app behaviour the spec no longer
 * describes - and verify is forbidden to edit the plan (verify-guard.cjs), so a mid-flow change that was never
 * written back leaves spec and code out of sync. Archive then only compares delta-spec <-> main-spec, never
 * code <-> spec, so it can freeze that drift into the living spec that external QA later reads. This gate closes
 * both gaps: it reads the change's delta spec (its #### Scenario: behaviour) and the change's code diff, and FAILS
 * when they have drifted apart in either direction. It runs at the END of verify (after every fix/loop round,
 * before PASS) and as an ARCHIVE PRECONDITION (before the delta -> main sync and the directory move), because the
 * archived spec + code are what external QA consumes and they must agree.
 *
 * CONSERVATIVE BY DESIGN - it must never false-fail a well-formed change, so it only fails on clear signals:
 *   (S1) spec-without-code: the delta adds or modifies >=1 scenario, but the change's diff touches NO app-behaviour
 *        code at all - the spec describes behaviour nothing implements.
 *   (S2) code-without-spec: the diff changes app-behaviour code, but the change has NO delta scenario at all - the
 *        code moved and the spec describes none of it. A deliberately spec-less change (a pure refactor) records
 *        the exemption (see spec-sync-allow below).
 *   (S3) reverse per-file drift: a changed app-behaviour file that NO row in coverage.md cites - neither a task
 *        nor a scenario - so the plan is silent about code this change altered. Only runs when coverage.md exists
 *        (it is the citation map); when it is absent the coverage gate owns that direction and this check is
 *        skipped, so a legacy change with no coverage.md is never failed by S3.
 * NOT-APPLICABLE when the change has neither a delta scenario nor an app-behaviour code change (a plan-only,
 * docs-only or config-only change: nothing to keep in sync).
 *
 * APP-BEHAVIOUR CODE is the stack's own source - *.cs *.cshtml *.razor *.vb (ASP.NET) and *.js *.ts *.jsx *.tsx
 * *.vue (front-end logic) by default - MINUS tests, generated code, vendored assets, the plan (openspec/**), the
 * PDLC mechanism (.pdlc/**) and the test lanes. Styling, data, config and docs are never behaviour.
 *
 * STACK DETECTION (3.13 - stack-neutral, RELEASE-CONVENTION §17). The default list is .NET/JS, so before 3.13 a
 * PHP/Go/Python/etc. change was invisible: a pure-PHP change false-FAILED S1 ("nothing implements it"), and a mixed
 * change silently PASSED with its non-.NET code unchecked. The gate now reads the repo's OWN manifests (composer.json
 * -> php, go.mod -> go, pyproject.toml/requirements.txt -> py, Gemfile -> rb, pom.xml/build.gradle -> java/kt,
 * Cargo.toml -> rs; *.csproj/*.sln/package.json map only to already-default extensions) to build ONE app-behaviour
 * set = the default .NET/JS extensions PLUS every detected stack. That set is used by all three checks: S1
 * (implementation), S2 and S3 (must carry a scenario). Detection AND enforcement are AUTOMATIC and zero-config -
 * there is no opt-in list, because spec↔code sync is mandatory for every stack (external QA generates its test cases
 * from the archived spec + tasks for all of them, so the guarantee must hold everywhere). A .NET/JS repo has no extra
 * manifest, so its set is the default list and every branch is byte-identical to 3.12; a repo that also uses
 * PHP/Go/Python has that code held to the same spec↔code rule as .NET. The audited escape hatches are unchanged:
 * spec_code_sync.exclude drops a path from the behaviour set, and spec-sync-allow.txt / spec_code_sync.allow exempt a
 * deliberately spec-less file. (This is the one deliberate exception to §20 "backward-compatible by default": a
 * previously-invisible stack starts being enforced on upgrade, because the QA guarantee requires it - a scenario-less
 * change uses the allow-list, exactly as .NET already does.)
 *
 * EXEMPTION (audited, like coverage's `pre-existing`): `<changeRoot>/spec-sync-allow.txt`, one path glob per line
 * (# comments allowed). A behaviour file matching a glob there is exempt from S2 and S3 - the author declares that
 * it is deliberately not described by a scenario (infrastructure, a pure refactor). It is a visible, committed
 * record, never a silent skip.
 *
 * THE DIFF is exactly what coverage-check uses (its resolveBase + changedLines, imported here) so both gates share
 * one definition of "what this change touched". Override the base with `--base <ref>`.
 *
 * Writes <changeRoot>/.spec-code-sync-result: PASS | NOT-APPLICABLE | FAIL: <reasons>. Never hand-written.
 * Usage: node .pdlc/spec-code-sync-check.cjs <change> [--base <ref>]   Exit 0 = PASS / NOT-APPLICABLE, 1 = FAIL, 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const cov = require('./coverage-check.cjs');   // resolveBase, changedLines, parseScenarios, parseCoverage, norm

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;

// Default app-behaviour extensions (the .NET + front-end stack). 3.13 stack detection adds a repo's other stacks on
// top of these from its manifests; the defaults are always present so the .NET/JS behaviour is unchanged.
const DEFAULT_EXT = ['cs', 'cshtml', 'razor', 'vb', 'js', 'ts', 'jsx', 'tsx', 'vue'];
// A repo's own manifest -> the source extension(s) that stack's app behaviour lives in (3.13, §17). Only stacks
// OUTSIDE the default set are listed: *.csproj/*.sln/package.json map only to already-default extensions, so they
// would add nothing and are not scanned for. Detection reads EXISTENCE only (content is never parsed).
const MANIFEST_EXT = [
  { file: 'composer.json', ext: ['php'] },
  { file: 'go.mod', ext: ['go'] },
  { file: 'pyproject.toml', ext: ['py'] },
  { file: 'requirements.txt', ext: ['py'] },
  { file: 'Pipfile', ext: ['py'] },
  { file: 'Gemfile', ext: ['rb'] },
  { file: 'pom.xml', ext: ['java', 'kt'] },
  { file: 'build.gradle', ext: ['java', 'kt'] },
  { file: 'build.gradle.kts', ext: ['java', 'kt'] },
  { file: 'Cargo.toml', ext: ['rs'] },
];
// Build the app-behaviour extension regex from a list of bare extensions (alphanumerics only, defensively stripped).
const extRe = (exts) => new RegExp(`\\.(${[...new Set(exts.map((e) => String(e).replace(/[^a-z0-9]/gi, '').toLowerCase()).filter(Boolean))].join('|')})$`, 'i');
const DEFAULT_RE = extRe(DEFAULT_EXT);
// Not behaviour to keep in sync with a scenario: tests, generated code, vendored/minified assets, the plan, the
// PDLC mechanism and the test lanes. (openspec/ and .pdlc/ are the plan and the tooling, never the app.)
const NOT_BEHAVIOUR = [
  /(^|\/)openspec\//i, /(^|\/)\.pdlc\//i, /(^|\/)acceptance-tests\//i, /(^|\/)qa-tests\//i,
  /(^|\/)tests?\//i, /(^|\/)__tests__\//i, /(^|\/)node_modules\//i, /(^|\/)obj\//i, /(^|\/)bin\//i,
  /(^|\/)migrations?\//i, /(^|\/)wwwroot\/(lib|vendor)\//i,
  // .NET test-project folders: a path segment containing a dot that ends in (qualifier)?tests - MyApp.Tests/,
  // Web.IntegrationTests/Support/FakeClock.cs. The required dot keeps Latest/ and App.Contest/ OUT (real app dirs).
  /(^|\/)[^/]*\.(unit|integration|functional|acceptance|component|e2e|smoke)?tests?\//i,
  /\.(test|spec|tests)\.[a-z]+$/i, /[._-]tests?\.(cs|vb|js|ts)$/i, /tests?\.(cs|vb)$/i,
  /\.designer\.cs$/i, /\.g\.cs$/i, /\.generated\.[a-z]+$/i, /\.min\.(js|css)$/i,
];

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

function isBehaviour(file, re = DEFAULT_RE) {
  const f = norm(file);
  if (!re.test(f)) return false;
  return !NOT_BEHAVIOUR.some((rx) => rx.test(f));
}

// Detect the stacks this repo uses from its own manifests (3.13, §17 stack-neutral). Walks from the gate's cwd UP
// to the git repo root (a `.git` dir or, in a worktree/submodule, a `.git` file), checking manifests at each level -
// so a subfolder-openspec layout (openspec under a module dir, manifests at the repo root) is covered. Pure
// filesystem existence checks, NO subprocess and nothing recursive (vendored node_modules/*/composer.json is never
// seen), so the cost is a few stat() calls and there is NO cycle-performance cost (§18). Returns { all, detected }:
// `all` = DEFAULT_EXT plus every detected stack's extensions; `detected` = only the ones a manifest added (used to
// WARN and to keep the .NET/JS path provably a no-op - a repo with no extra manifest returns detected: []).
function detectExtensions(repoDir) {
  const all = new Set(DEFAULT_EXT);
  const detected = new Set();
  let dir = path.resolve(repoDir);
  for (let i = 0; i < 40; i++) {                                     // bounded walk to the repo root
    for (const m of MANIFEST_EXT) {
      try { if (fs.existsSync(path.join(dir, m.file))) m.ext.forEach((e) => { all.add(e); detected.add(e); }); } catch { /* ignore */ }
    }
    let atRoot = false;
    try { atRoot = fs.existsSync(path.join(dir, '.git')); } catch { /* ignore */ }
    if (atRoot) break;                                               // stop at (and including) the git repo root
    const parent = path.dirname(dir);
    if (parent === dir) break;                                       // filesystem root - stop
    dir = parent;
  }
  return { all: [...all], detected: [...detected] };
}

/** A tiny glob (`*` and `**`, no regex) matched against a repo-relative path. */
function globToRe(glob) {
  const esc = String(glob).trim().replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*');
  return new RegExp(`^${esc}$`, 'i');
}
function readAllow(changeRoot) {
  try {
    return fs.readFileSync(path.join(changeRoot, 'spec-sync-allow.txt'), 'utf8')
      .split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean).map(globToRe);
  } catch { return []; }
}

// The top-level `spec_code_sync:` config block (allow / infra / exclude / code_roots, all default empty) is read by
// coverage-check and shared here as cov.readSpecCodeSyncConfig, so both gates read ONE definition. code_roots is
// applied inside cov.changedLines (field fix #2); allow / infra / exclude are mapped to globs in main() below.

function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  const bi = args.indexOf('--base');
  const baseArg = bi >= 0 ? args[bi + 1] : (process.env.PDLC_COVERAGE_BASE || '');
  const dryRun = args.includes('--dry-run');   // 3.12 field fix #3: print the verdict but write no result file / run-log
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change) || (bi >= 0 && !baseArg)) {
    console.error('usage: node .pdlc/spec-code-sync-check.cjs <change> [--base <ref>] [--dry-run]');
    process.exit(2);
  }
  const active = path.join(REPO, 'openspec', 'changes', change);
  const archived = path.join(REPO, 'openspec', 'changes', 'archive', change);
  const changeRoot = fs.existsSync(active) ? active : archived;
  if (!fs.existsSync(changeRoot)) { console.error(`could not run: openspec/changes/${change} not found`); process.exit(2); }
  if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: REPO, encoding: 'utf8' }).status !== 0) {
    console.error('could not run: not a git repository (the check needs the change\'s diff)'); process.exit(2);
  }
  try { if (!dryRun) require('./pdlc-log.cjs').logGateOnExit(REPO, change, 'spec-code-sync', '.spec-code-sync-result'); } catch { /* run logger absent */ }
  const changeRel = norm(path.relative(REPO, changeRoot));
  const resultFile = path.join(changeRoot, '.spec-code-sync-result');
  const write = (s) => { if (!dryRun) fs.writeFileSync(resultFile, s + '\n', 'utf8'); };
  if (dryRun) console.log('(dry-run: no .spec-code-sync-result file and no run-log entry are written)');

  // The change's diff - exactly coverage-check's view of "what this change touched".
  let base; let diff;
  try { base = cov.resolveBase(changeRel, baseArg); diff = cov.changedLines(base.sha); }
  catch (e) { console.error(`could not run: ${e.message}`); process.exit(2); }

  const scenarios = cov.parseScenarios(changeRoot);                 // ADDED/MODIFIED scenarios, REMOVED excluded
  const scfg = cov.readSpecCodeSyncConfig(REPO);                    // project-level allow/infra/exclude/code_roots escape hatches (3.12)
  const projExclude = scfg.exclude.map(globToRe);
  const infraGlobs = scfg.infra.map(globToRe);

  // 3.13 stack detection - AUTOMATIC and ZERO-CONFIG. The gate reads this repo's own manifests (composer.json,
  // go.mod, pyproject.toml, Gemfile, pom.xml/build.gradle, Cargo.toml, …) and treats that stack's source as app
  // behaviour, both COUNTED as implementation (S1) and ENFORCED to carry a scenario (S2/S3), every run, with nothing
  // for a team to set. spec↔code sync is mandatory for EVERY stack - external QA generates its test cases from the
  // archived spec + tasks for all of them, so the guarantee must hold everywhere, not opt-in. A .NET/JS repo detects
  // only the default extensions, so it is byte-identical to 3.12; a repo that also uses PHP/Go/Python has that code
  // checked too. The audited escape hatches are unchanged: spec_code_sync.exclude (drop a path from behaviour),
  // spec_code_sync.allow / <change>/spec-sync-allow.txt (exempt a deliberately spec-less file).
  const det = detectExtensions(REPO);
  const behRe = extRe(det.all);                                     // the one behaviour set: defaults ∪ auto-detected stacks
  const isBeh = (f) => isBehaviour(f, behRe) && !projExclude.some((re) => re.test(f));
  const files = [...diff.keys()].map(norm);
  const behaviour = files.filter(isBeh).sort();                     // app-behaviour: both S1 implementation and S2/S3 enforced
  const infra = files.filter((f) => infraGlobs.some((re) => re.test(f)));
  const allow = [...readAllow(changeRoot), ...scfg.allow.map(globToRe)];  // per-change + project-level exemptions (S2/S3)
  const exempt = (f) => allow.some((re) => re.test(f));

  console.log(`Spec-code sync check - ${changeRel}`);
  console.log(`Diff base: ${base.why}`);
  console.log(`${scenarios.length} delta scenario(s), ${behaviour.length} app-behaviour file(s)${infra.length ? `, ${infra.length} infra file(s)` : ''} changed`);
  if (det.detected.length) console.log(`Detected stacks (auto-enforced for spec-sync): ${det.detected.join(', ')}`);

  if (!scenarios.length && !behaviour.length) {
    write('NOT-APPLICABLE: the change has no delta scenario and changes no app-behaviour code - nothing to keep in sync');
    console.log('Spec-code sync: NOT-APPLICABLE');
    process.exit(0);
  }

  const problems = [];

  // (S1) spec-without-code: the spec describes behaviour, but no app code changed to implement it. The behaviour set
  // includes every detected stack, so a PHP/Go/Python change counts as implementation and never false-fails here.
  // Infra-as-code (declared under spec_code_sync.infra) also counts, so an infra-only change with scenarios passes.
  if (scenarios.length && !behaviour.length && !infra.length) {
    problems.push(`the delta spec adds or modifies ${scenarios.length} scenario(s) but this change touches no app-behaviour code - the spec describes behaviour nothing implements. Implement it (back to apply), remove the scenario, or - if the work is infrastructure (Bicep/Terraform/ARM) - declare its paths under spec_code_sync.infra in openspec/config.yaml so it counts as implementation.`);
  }

  // (S2) code-without-spec: app code changed, but the change describes none of it with a scenario. The behaviour set
  // includes every detected stack, so a PHP/Go/Python change is held to the same rule as .NET - add a scenario, or
  // declare a deliberately spec-less file in spec-sync-allow.txt.
  if (behaviour.length && !scenarios.length) {
    const unexempt = behaviour.filter((f) => !exempt(f));
    if (unexempt.length) {
      problems.push(`this change modifies app-behaviour code (${unexempt.slice(0, 5).join(', ')}${unexempt.length > 5 ? ', ...' : ''}) but has no delta scenario - the code changed behaviour the spec describes none of. Add a scenario (back to apply), or, for a deliberately spec-less change, list the file(s) in ${changeRel}/spec-sync-allow.txt.`);
    }
  }

  // (S3) reverse per-file drift: an app file the plan is silent about (behaviour set = every detected stack). Needs
  // coverage.md as the citation map; when it is absent the coverage gate owns this direction, so this check is
  // skipped (never fails a legacy change).
  const covFile = path.join(changeRoot, 'coverage.md');
  if (scenarios.length && behaviour.length && fs.existsSync(covFile)) {
    const rows = cov.parseCoverage(fs.readFileSync(covFile, 'utf8'));
    const citedFiles = new Set();
    for (const r of rows) for (const c of (r.cites || [])) citedFiles.add(norm(c.file));
    const silent = behaviour.filter((f) => !citedFiles.has(f) && !exempt(f));
    for (const f of silent) {
      problems.push(`\`${f}\` changed app behaviour but no task or scenario in the plan cites it - the plan is silent about code this change altered. Cite it from the task or scenario it implements in ${changeRel}/coverage.md, or, if it is deliberately not described, list it in ${changeRel}/spec-sync-allow.txt.`);
    }
  }

  if (problems.length) {
    problems.forEach((p) => console.log(`  - ${p}`));
    write(`FAIL: ${problems.length} drift problem(s): ${problems.slice(0, 2).join(' | ')}${problems.length > 2 ? ' | ...' : ''}`);
    console.log('Spec-code sync: FAIL');
    process.exit(1);
  }
  write('PASS');
  console.log('Spec-code sync: PASS');
  process.exit(0);
}

if (require.main === module) main();
module.exports = { isBehaviour, globToRe, detectExtensions, extRe, DEFAULT_EXT };
