#!/usr/bin/env node
/**
 * governance.cjs - record and read which PDLC version GOVERNS a change, so a newly
 * ENFORCING rule applies only to changes CREATED on/after the version that introduced
 * it, and a change already in flight keeps the behaviour it started under.
 *
 * Written ONCE, at change creation (propose / new / ff), into the change's own
 * .openspec.yaml:
 *
 *     pdlc_governance: "3.15"
 *
 * NEVER written at apply / verify / archive. So a change created on an earlier version
 * never acquires a marker and is grandfathered to its old behaviour, while a change
 * proposed on 3.15 carries the marker and the 3.15 rules apply to it. A MISSING marker
 * reads as "pre-governance": gates do NOT newly block it. This is how §20 holds - an
 * upgrade alone can never turn a green cycle red, because in-flight work is grandfathered
 * and a brand-new story starts green under the new rules.
 *
 * The OpenSpec CLI tolerates extra keys in .openspec.yaml (same basis as sign-off.cjs).
 *
 * Usage:
 *   node .pdlc/governance.cjs <change> --stamp [--version X.Y]  write marker if absent (idempotent); default = the pdlc-version file
 *   node .pdlc/governance.cjs <change> --check --min X.Y        exit 0 if the change is governed by >= X.Y (ENFORCE), 1 if not (GRANDFATHER)
 *   node .pdlc/governance.cjs <change> --get                    print the marker ("3.15") or "none"
 * Exit: --check 0 = enforce, 1 = grandfather; other modes 0 = ok, 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;

function fail(code, msg) { console.error(msg); process.exit(code); }
// Resolve against the current working directory at CALL time (gates run from the repo
// root), so an in-process caller that require()s this module is not bound to the cwd at
// module-load time. An active change wins; an archived change (archive/<change>) is read
// too, so a gate that re-reads at archive (archive-gate, bulk-archive) still sees the marker.
function metaPath(change) {
  const base = path.join(process.cwd(), 'openspec', 'changes');
  const active = path.join(base, change, '.openspec.yaml');
  if (fs.existsSync(active)) return active;
  return path.join(base, 'archive', change, '.openspec.yaml');
}

function currentVersion() {
  try { return fs.readFileSync(path.join(process.cwd(), 'pdlc-version'), 'utf8').trim().replace(/^v/i, ''); }
  catch { return ''; }
}
function parseVer(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)/);
  return m ? [+m[1], +m[2]] : null;
}
// true when a >= b, compared as major.minor
function atLeast(a, b) {
  const pa = parseVer(a), pb = parseVer(b);
  if (!pa || !pb) return false;
  return pa[0] > pb[0] || (pa[0] === pb[0] && pa[1] >= pb[1]);
}

// Read the governance marker for a change, or null if none / change absent.
function readGovernance(change) {
  const p = metaPath(change);
  if (!fs.existsSync(p)) return null;
  const m = fs.readFileSync(p, 'utf8').match(/^pdlc_governance:\s*["']?(\d+\.\d+)["']?\s*$/m);
  return m ? m[1] : null;
}
// Is this change governed by >= min (i.e. should the rule introduced in `min` enforce)?
// A change with no marker is pre-governance -> false (grandfathered, never newly blocked).
function governanceAtLeast(change, min) {
  const g = readGovernance(change);
  return g ? atLeast(g, min) : false;
}

function stamp(change, version) {
  const p = metaPath(change);
  if (!fs.existsSync(p)) fail(2, `could not run: ${path.relative(process.cwd(), p).replace(/\\/g, '/')} not found`);
  const existing = readGovernance(change);
  if (existing) { console.log(`Governance: already ${existing} (left unchanged)`); process.exit(0); }
  const ver = String(version || '').trim().replace(/^v/i, '');
  if (!parseVer(ver)) fail(2, `could not run: no version to stamp (pass --version X.Y or add a pdlc-version file)`);
  const text = fs.readFileSync(p, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const kept = text.split(/\r?\n/);
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  kept.push(`pdlc_governance: "${ver}"`);
  fs.writeFileSync(p, kept.join(eol) + eol, 'utf8');
  console.log(`Governance stamped in ${path.relative(process.cwd(), p).replace(/\\/g, '/')}: ${ver}`);
}

function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) {
    fail(2, 'usage: node .pdlc/governance.cjs <change> --stamp [--version X.Y] | --check --min X.Y | --get');
  }
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : ''; };

  if (args.includes('--stamp')) { stamp(change, opt('--version') || currentVersion()); return; }

  if (args.includes('--get')) { console.log(readGovernance(change) || 'none'); process.exit(0); }

  if (args.includes('--check')) {
    const min = opt('--min');
    if (!parseVer(min)) fail(2, '--check requires --min X.Y');
    const g = readGovernance(change);
    if (governanceAtLeast(change, min)) {
      console.log(`Governance: change created under ${g} >= ${min} - ENFORCE the ${min} rule.`);
      process.exit(0);
    }
    console.log(`Governance: change ${g ? `created under ${g}` : 'has no marker'} < ${min} - GRANDFATHER (do not newly block).`);
    process.exit(1);
  }

  fail(2, 'usage: node .pdlc/governance.cjs <change> --stamp [--version X.Y] | --check --min X.Y | --get');
}

module.exports = { readGovernance, governanceAtLeast, atLeast, parseVer };
if (require.main === module) main();
