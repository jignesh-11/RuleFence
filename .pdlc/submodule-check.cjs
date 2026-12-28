#!/usr/bin/env node
'use strict';
/*
 * submodule-check.cjs (3.11) — WARN when a git submodule carries its OWN PDLC install, and when that copy's
 * version DRIFTS from the root install.
 *
 * WHY: a repo that vendors other repos as git submodules can end up with a second (third, ...) .pdlc/ +
 * pdlc-version inside a submodule — installed there before it was vendored, or upgraded in one place but not the
 * others. The PDLC in a submodule belongs to that submodule's own repo and must be upgraded there, not from the
 * superproject; and a submodule left on an older PDLC silently runs different gates/skills than the root. This is
 * a report-only diagnostic (never fails anything, exit 0 always): it prints each submodule PDLC copy it finds and
 * flags any whose pdlc-version differs from the root's, so the drift is visible at install / upgrade time.
 *
 * USAGE:  node .pdlc/submodule-check.cjs            (scans $PWD)
 *         node .pdlc/submodule-check.cjs <repo-root>
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// Pure: given the root version and the PDLC copies found in submodules, build the warning lines. A copy is
// { path, version } where version is the submodule's pdlc-version text, or null when .pdlc/ is present but
// pdlc-version is missing (still a copy, version unknown).
function driftWarnings(rootVersion, copies) {
  const warnings = [];
  let drift = false;
  for (const c of copies) {
    const v = c.version || 'unknown';
    warnings.push(`PDLC is also installed in submodule "${c.path}" (version ${v}) — a submodule carries its own PDLC; upgrade it in that submodule's own repository, not from here.`);
    if (c.version && rootVersion && c.version !== rootVersion) {
      drift = true;
      warnings.push(`  version drift: the root install is ${rootVersion} but submodule "${c.path}" is ${c.version} — they will run different gates and skills until both are upgraded.`);
    }
  }
  return { warnings, drift };
}

// List submodule paths from .gitmodules (via git when available, falling back to a plain parse so the check
// works even without a git binary).
function submodulePaths(root) {
  const g = spawnSync('git', ['config', '--file', '.gitmodules', '--get-regexp', 'path'], { cwd: root, encoding: 'utf8' });
  if (g.status === 0 && g.stdout.trim()) {
    return g.stdout.trim().split(/\r?\n/).map((l) => l.replace(/^submodule\.[^\s]+\.path\s+/, '').trim()).filter(Boolean);
  }
  try {
    const text = fs.readFileSync(path.join(root, '.gitmodules'), 'utf8');
    return [...text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]);
  } catch { return []; }
}

// A submodule holds a PDLC copy when it has a .pdlc/ dir or a pdlc-version file.
function pdlcCopies(root, paths) {
  const copies = [];
  for (const rel of paths) {
    const sub = path.join(root, rel);
    const hasDir = fs.existsSync(path.join(sub, '.pdlc'));
    const verFile = path.join(sub, 'pdlc-version');
    const hasVer = fs.existsSync(verFile);
    if (!hasDir && !hasVer) continue;
    let version = null;
    try { version = hasVer ? fs.readFileSync(verFile, 'utf8').trim() : null; } catch { /* unreadable */ }
    copies.push({ path: rel.split(path.sep).join('/'), version });
  }
  return copies;
}

function readRootVersion(root) {
  try { return fs.readFileSync(path.join(root, 'pdlc-version'), 'utf8').trim(); } catch { return null; }
}

function main() {
  const root = path.resolve(process.argv[2] || process.cwd());
  const rootVersion = readRootVersion(root);
  const copies = pdlcCopies(root, submodulePaths(root));
  if (!copies.length) {
    console.log('[submodule-check] no PDLC copies found in submodules.');
    process.exit(0);
  }
  const { warnings } = driftWarnings(rootVersion, copies);
  console.log('[submodule-check] WARNINGS (report-only — nothing failed):');
  for (const w of warnings) console.log(`  - ${w}`);
  process.exit(0);
}

if (require.main === module) main();
module.exports = { driftWarnings, submodulePaths, pdlcCopies, readRootVersion };
