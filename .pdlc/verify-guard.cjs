#!/usr/bin/env node
/**
 * PDLC verify guard (3.10). Verify checks; it is not a second implementation phase. Two rules it must keep, made
 * visible here because a real 3.10 story broke both and still wrote PASS:
 *
 *   1. Verify does not change the plan. A changed proposal, design, spec scenario, ADR or task text is a plan
 *      change: it goes back to apply (and to the developer), never "corrected to match the code" inside verify.
 *      Ticking or unticking a task's checkbox is not a plan change.
 *   2. A review must cover the final code. When verify fixes a small defect, the code review (and the adversarial
 *      review, when its result exists) written before that fix no longer covers what will ship: re-run it.
 *
 *   node .pdlc/verify-guard.cjs mark <change>    at the start of verify: fingerprints the plan and the changed files
 *   node .pdlc/verify-guard.cjs check <change>   before verify writes PASS
 *
 * Exit 0 = OK, 1 = a rule is broken (it says which and what to do), 2 = could not run (no mark, no change, no git).
 * State: <changeRoot>/.verify-guard.json (fingerprints only, no content). Never edits anything else.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const CHANGE_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const REPO = (() => {
  for (let d = process.cwd(); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'openspec'))) return d;
    if (path.dirname(d) === d) return process.cwd();
  }
})();
const norm = (p) => p.split(path.sep).join('/');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
const read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
function git(args) {
  try { return execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); } catch { return null; }
}

/** The plan: every artifact that states WHAT to build. tasks.md checkboxes are progress, not plan. */
function planFiles(changeRoot) {
  const out = {};
  const add = (abs, text) => { out[norm(path.relative(REPO, abs))] = sha(text); };
  for (const name of ['proposal.md', 'design.md', 'adr.md', 'tasks.md']) {
    const b = read(path.join(changeRoot, name));
    if (b === null) continue;
    let t = b.toString('utf8').replace(/\r\n/g, '\n');
    if (name === 'tasks.md') t = t.replace(/^(\s*[-*]\s+)\[[ xX]\]/gm, '$1[ ]');
    add(path.join(changeRoot, name), t);
  }
  for (const sub of ['specs', 'adr']) {
    const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.md$/i.test(e.name)) add(p, fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')); } };
    walk(path.join(changeRoot, sub));
  }
  return out;
}

/** Code files that differ from HEAD (modified, added, untracked), outside openspec/. */
function codeFiles() {
  const st = git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (st === null) return null;
  const out = {};
  const parts = st.split('\0').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i].slice(0, 2); let file = parts[i].slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++;   // rename/copy: the next entry is the source path
    file = norm(file);
    if (/^openspec\//.test(file) || code.includes('D')) continue;
    const b = read(path.join(REPO, file));
    if (b !== null) out[file] = sha(b);
  }
  return out;
}

function main() {
  const [cmd, change] = process.argv.slice(2);
  if (!['mark', 'check'].includes(cmd) || !change || !CHANGE_RE.test(change)) {
    console.error('usage: node .pdlc/verify-guard.cjs <mark|check> <change>');
    return 2;
  }
  const active = path.join(REPO, 'openspec', 'changes', change);
  const changeRoot = fs.existsSync(active) ? active : path.join(REPO, 'openspec', 'changes', 'archive', change);
  if (!fs.existsSync(changeRoot)) { console.error(`could not run: openspec/changes/${change} not found`); return 2; }
  const stateFile = path.join(changeRoot, '.verify-guard.json');
  const code = codeFiles();
  if (code === null) { console.error('could not run: not a git repository'); return 2; }

  if (cmd === 'mark') {
    fs.writeFileSync(stateFile, JSON.stringify({ at: new Date().toISOString(), plan: planFiles(changeRoot), code }, null, 1) + '\n');
    console.log(`[verify-guard] marked: ${Object.keys(planFiles(changeRoot)).length} plan file(s), ${Object.keys(code).length} changed code file(s)`);
    return 0;
  }

  let mark;
  try { mark = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { console.error(`could not run: no mark - run \`node .pdlc/verify-guard.cjs mark ${change}\` at the start of verify`); return 2; }
  const problems = [];
  const planNow = planFiles(changeRoot);
  const planChanged = [...new Set([...Object.keys(mark.plan || {}), ...Object.keys(planNow)])].filter((f) => (mark.plan || {})[f] !== planNow[f]).sort();
  if (planChanged.length) {
    problems.push(`PLAN CHANGED DURING VERIFY: ${planChanged.join(', ')}. Verify does not change the plan. Undo these edits and list the change under "Back to apply" (the developer approves a plan change there); verify cannot PASS.`);
  }
  const byVerify = Object.keys(code).filter((f) => (mark.code || {})[f] !== code[f]).sort();
  if (byVerify.length) {
    const newest = Math.max(...byVerify.map((f) => { try { return fs.statSync(path.join(REPO, f)).mtimeMs; } catch { return 0; } }));
    for (const [file, label, skill] of [['.code-review-result', 'code review', 'openspec-code-review'], ['.adversarial-review-result', 'adversarial review', 'adversarial-code-review']]) {
      let t = null; try { t = fs.statSync(path.join(changeRoot, file)).mtimeMs; } catch { /* absent */ }
      if (t === null && file === '.adversarial-review-result') continue;   // the gate is off for this project
      if (t === null || t < newest) {
        problems.push(`STALE ${label.toUpperCase()}: verify changed ${byVerify.slice(0, 5).join(', ')}${byVerify.length > 5 ? ', ...' : ''} after the ${label} ran${t === null ? ' (no result file)' : ''}. Re-run the ${skill} skill on the final code, then run this check again.`);
      }
    }
  }
  if (!problems.length) {
    console.log(`[verify-guard] OK - the plan is unchanged${byVerify.length ? `; verify changed ${byVerify.length} code file(s) and the reviews ran after that` : '; verify changed no code'}`);
    return 0;
  }
  for (const p of problems) console.log(`[verify-guard] ${p}`);
  return 1;
}

if (require.main === module) process.exitCode = main();
module.exports = { planFiles, codeFiles };
