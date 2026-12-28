'use strict';
/*
 * GLUE CHECK (3.11) — fail fast on a missing or ambiguous step definition BEFORE the scenario gate pays the
 * app-boot cost.
 *
 * WHY: scenario-gate.cjs boots (and may rebuild) the real app + DB and only then runs cucumber, so a scenario
 * whose glue was never written surfaced as "undefined step(s)" AFTER a full, slow app boot. cucumber's own
 * `--dry-run` compiles the change's feature(s) and matches every step against the registered step definitions
 * WITHOUT booting the app or executing any step or hook, so a missing (undefined) or ambiguous step definition
 * is caught in ~1s, with the exact step list, before the gate spends a minute standing the app up.
 *
 * This is an EARLY-FAIL optimisation ONLY. The real gate still enforces glue in full, so if the dry run cannot
 * produce a parseable report (deps not installed, config error, a crash), glueCheck returns ran:false and the
 * caller falls through to the real run rather than failing the change for a reason that may not be true.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// Pure: turn a cucumber dry-run JSON report into the de-duplicated lists of unglued (undefined) and ambiguous
// steps. Backgrounds and hook (Before/After) / hidden steps are not developer glue and are skipped — the same
// exclusions scenario-gate.cjs applies to the real run.
function classifyDryRun(report) {
  const unglued = new Set();
  const ambiguous = new Set();
  for (const feat of report || []) {
    for (const el of (feat.elements || [])) {
      if (el.type === 'background' || (el.keyword || '').trim().toLowerCase() === 'background') continue;
      for (const s of (el.steps || [])) {
        if (s.hidden) continue;
        const kw = (s.keyword || '').trim().toLowerCase();
        if (kw === 'before' || kw === 'after') continue;
        const st = (s.result && s.result.status) || 'undefined';
        const label = `${(s.keyword || '').trim()} ${s.name || ''}`.trim();
        if (st === 'undefined') unglued.add(label);
        else if (st === 'ambiguous') ambiguous.add(label);
      }
    }
  }
  return { unglued: [...unglued], ambiguous: [...ambiguous] };
}

// Turn the classified lists into gate reasons (empty when the glue is complete).
function reasonsFor({ unglued, ambiguous }) {
  const reasons = [];
  if (unglued.length) {
    reasons.push(`glue check (before the gate): ${unglued.length} step(s) have no step definition — write the glue before the gate boots the app: ${unglued.map((s) => `"${s}"`).join(', ')}`);
  }
  if (ambiguous.length) {
    reasons.push(`glue check (before the gate): ${ambiguous.length} step(s) match more than one step definition (ambiguous) — resolve the overlap: ${ambiguous.map((s) => `"${s}"`).join(', ')}`);
  }
  return reasons;
}

// Run cucumber --dry-run scoped to the change's feature(s) and return { ran, reasons }. ran:false means no
// parseable report was produced, so the caller must NOT fail the change — the real run decides.
function glueCheck({ here, featurePaths, baseEnv }) {
  fs.mkdirSync(path.join(here, 'reports'), { recursive: true });
  const dryOut = path.join('reports', 'glue-dryrun.json');
  const dryPath = path.join(here, dryOut);
  fs.rmSync(dryPath, { force: true });

  const env = { ...baseEnv };
  env.ACCEPTANCE_FEATURE_PATHS = featurePaths.join(path.delimiter);
  delete env.ACCEPTANCE_NAME_FILTERS; // glue completeness is a property of ALL the change's steps
  // Belt-and-braces: --dry-run runs no hooks, but never let a stray config boot or rebuild the app here.
  env.ACCEPTANCE_MANAGE_APP = 'attach';

  spawnSync('npx', ['cucumber-js', '--dry-run', '--format', `json:${dryOut}`], {
    cwd: here,
    encoding: 'utf8',
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
    shell: process.platform === 'win32',
  });

  let report = null;
  try {
    const txt = fs.existsSync(dryPath) ? fs.readFileSync(dryPath, 'utf8') : '';
    if (txt.trim()) report = JSON.parse(txt);
  } catch { /* unparseable — fall through to the real run */ }
  if (!report) return { ran: false, reasons: [] };
  return { ran: true, reasons: reasonsFor(classifyDryRun(report)) };
}

module.exports = { classifyDryRun, reasonsFor, glueCheck };
