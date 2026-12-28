#!/usr/bin/env node
/**
 * review-coverage-check.cjs - the first review was COMPLETE (3.11, item A1).
 *
 * WHY: a reviewer that stops at the first findings makes verify send work back round after round - each round
 * starts fresh and finds the next few. The contractor time-log change took six verify rounds for this reason.
 * 3.11 asks the reviewer to review the WHOLE diff once and record it in <changeRoot>/review-coverage.md:
 *   - a row per changed file, ticked once that file has been reviewed;
 *   - the existing endpoints / actions / screens this change newly exposes to a role or path (the exposure list);
 *   - every finding in ONE list, each with an id, severity, file:line and a fix-or-decision.
 * This script checks mechanically what a script can: that every file this change touched is listed AND ticked,
 * that a findings list is present, and (item A2) that no finding is still an unanswered `decision`. It does not
 * judge the findings - it refuses a review that skipped files or left a decision open.
 *
 * DECISIONS (A2): each finding is marked `fix` (apply can do it without asking) or `decision` (needs the
 * developer). Verify asks every `decision` in ONE round and records the answer by rewriting the disposition to
 * `decision -> fix: <answer>`, which turns it into a fix; the loop then runs only on fixes. A finding whose
 * disposition still reads `decision` with no `-> fix` is an open decision the loop must not run on, so it blocks PASS.
 *
 * THE DIFF is resolved by coverage-check.cjs (the same base, the same changed-file set), so "what this change
 * touched" means one thing across both gates. Files under openspec/ (the plan itself) are not implementation and
 * are not required to be reviewed here.
 *
 * review-coverage.md (any extra text around the tables is ignored). A file is "reviewed" when its path appears
 * on a line that also carries a ticked box `[x]`; `[ ]` means listed-but-not-reviewed:
 *   ## Files reviewed
 *   | File | Reviewed | Notes |
 *   |---|---|---|
 *   | `src/Orders/OrderController.cs` | [x] | the new contractor action, lines 40-120 |
 *   | `src/Orders/OrderService.cs`    | [x] | full file |
 *   ## Findings
 *   | ID | Severity | Location | Fix or decision |
 *   |---|---|---|---|
 *   | F1 | high | `src/Orders/OrderController.cs:52` | fix: replace the block-list with an allow-list |
 *   (or a single line "No findings." when the review found none)
 *
 * Writes <changeRoot>/.review-coverage-result: PASS | NOT-APPLICABLE | FAIL: <reasons>. Never hand-written.
 * Usage: node .pdlc/review-coverage-check.cjs <change> [--base <ref>]   Exit 0 = PASS / NOT-APPLICABLE, 1 = FAIL, 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;

// The same diff base and changed-file set coverage-check.cjs uses - one definition of "what this change touched".
let cov = null;
try { cov = require('./coverage-check.cjs'); } catch { /* reported at run time */ }
// 3.15: governance marker tells us whether the A3 open-HIGH rule enforces on THIS change (created on 3.15)
// or is grandfathered (in-flight, created earlier). Absent helper -> treat as pre-3.15 (never newly block).
let gov = null;
try { gov = require('./governance.cjs'); } catch { /* pre-3.15 repo: no open-HIGH enforcement */ }

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

// A changed file is NOT the change's reviewable app code - and so must not force a review-coverage FAIL - when it is
// the PDLC's own installed machinery or generated/vendored output. A PDLC upgrade (or a stale diff base) can pull
// all five adapter trees into one change's diff (~650 files), which forced a false FAIL on a real 3.13 story; and
// node_modules / dist / lock files are never hand-reviewed. openspec/ (the plan) is excluded separately. (3.14)
const NOT_REVIEWABLE = [
  /^(\.agents|\.claude|\.cursor|\.opencode|\.codex|\.pdlc|glossary)\//,    // PDLC installed machinery
  /^(AGENTS\.md|pdlc-version)$/,
  /(^|\/)(node_modules|vendor|dist|build)\//,                             // generated / vendored output
  /\.min\.(js|css)$/, /\.map$/,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock)$/, // lock files
];
const notReviewable = (f) => NOT_REVIEWABLE.some((re) => re.test(f));

/** A changed file counts as "mentioned" on a line when its exact path appears there - not as a prefix of a
 *  longer path token (so `src/a.js` does not match `src/a.js.map`), with an optional :line suffix allowed. */
function fileMentioned(line, file) {
  const esc = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_./-])${esc}(?![A-Za-z0-9_./-])`).test(norm(line));
}
const isTicked = (line) => /\[[xX]\]/.test(line);
const isUnticked = (line) => /\[ \]/.test(line);

/** The findings section is present AND not empty: a `## Findings` heading followed by at least one finding row
 *  or an explicit statement that there were none. An absent or empty section is the "dripping reviewer" tell. */
function findingsPresent(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*findings\b/i.test(l));
  if (start === -1) return { ok: false, why: 'no "## Findings" section' };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { if (/^#{1,6}\s+/.test(lines[i])) { end = i; break; } }
  for (let i = start + 1; i < end; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (/\bno findings\b|\bnone\b/i.test(l)) return { ok: true };
    if (l.startsWith('|')) {
      const cells = l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (/^:?-+:?$/.test(cells[0])) continue;                 // separator row
      if (/^(id|finding|#)$/i.test(cells[0])) continue;        // header row
      if (cells[0]) return { ok: true };                       // a real finding row
    }
  }
  return { ok: false, why: 'the Findings section is empty - list every finding, or state "No findings."' };
}

/** After the decision round (item A2) no finding may still be an unanswered `decision`: verify asks every decision
 *  in one round and records the answer, rewriting the disposition to `decision -> fix: ...`. Returns the id (or a
 *  short label) of every finding row whose disposition cell still reads `decision` without that `-> fix` (also
 *  `=> fix`) resolution - the open decisions the loop must not run on. */
function openDecisions(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*findings\b/i.test(l));
  if (start === -1) return [];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { if (/^#{1,6}\s+/.test(lines[i])) { end = i; break; } }
  const open = [];
  for (let i = start + 1; i < end; i++) {
    const l = lines[i].trim();
    if (!l.startsWith('|')) continue;
    const cells = l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (/^:?-+:?$/.test(cells[0])) continue;                 // separator row
    if (/^(id|finding|#)$/i.test(cells[0])) continue;        // header row
    const disp = [...cells].reverse().find((c) => c) || '';  // disposition = the last non-empty cell
    if (/\bdecision\b/i.test(disp) && !/decision\b[^|]*(->|=>)\s*fix/i.test(disp)) open.push(cells[0] || disp.slice(0, 40));
  }
  return open;
}

/** Every finding in the Findings section, table-row OR bullet form. The old openDecisions read only table
 *  rows (`| ... |`), so an open decision written as a bullet (`- F1 (high): decision ...`) slipped past the
 *  gate - the T3 hole. parseFindings reads both. Returns [{ label, severity, dispo }], where dispo is the
 *  disposition text: a table's last non-empty cell, or the whole bullet line. */
function parseFindings(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*findings\b/i.test(l));
  if (start === -1) return [];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { if (/^#{1,6}\s+/.test(lines[i])) { end = i; break; } }
  const sevRe = /\b(critical|high|major|medium|low|minor)\b/i;
  const out = [];
  for (let i = start + 1; i < end; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (l.startsWith('|')) {
      const cells = l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (/^:?-+:?$/.test(cells[0])) continue;                 // separator row
      if (/^(id|finding|#)$/i.test(cells[0])) continue;        // header row
      if (!cells[0]) continue;
      const sevCell = cells.find((c) => c.length <= 12 && sevRe.test(c));
      const sev = ((sevCell && sevRe.exec(sevCell)) || sevRe.exec(l) || [''])[0].toLowerCase();
      out.push({ label: cells[0], severity: sev, dispo: [...cells].reverse().find((c) => c) || '' });
    } else if (/^[-*+]\s+/.test(l)) {
      const body = l.replace(/^[-*+]\s+/, '');
      out.push({ label: (body.match(/^(\S+)/) || ['', ''])[1], severity: (sevRe.exec(body) || [''])[0].toLowerCase(), dispo: body });
    }
  }
  return out;
}

const SEV_HIGH = /^(critical|high|major)$/;
// A disposition is RESOLVED when the finding will be fixed, or is consciously closed. "no fix applied",
// "cannot fix", "unfixed" are explicitly NOT resolved - those are the parked-open-HIGH cases A3 must catch.
function isResolved(d) {
  if (/\bno(?:t)?\s+fix|cannot\s+fix|without\s+(?:a\s+)?fix|never\s+fix|unfixed\b/i.test(d)) return false;
  return /(->|=>)\s*fix/i.test(d)
    || /(^|\s)fix(?:ed)?\s*[:\-]/i.test(d)
    || /\bfixed\b/i.test(d)
    || /\b(false[-\s]?positive|rejected|wont[-\s]?fix|won'?t[-\s]?fix|accepted(?:[-\s]as[-\s]risk)?|by[-\s]?design|not[-\s]?a[-\s]?bug)\b/i.test(d);
}
const isDeferral = (d) => /\b(defer|deferred|follow[-\s]?up|parked|later|open|next[-\s]?change)\b/i.test(d);
// A named accountable owner or a tracked ticket - not agent free-text.
function hasAccountability(d) {
  return /\b[A-Z][A-Z0-9]{1,}-\d+\b/.test(d)              // ticket id e.g. ORBIT-123, JIRA-9
    || /(^|\s)#\d+\b/.test(d)                             // #123
    || /@[A-Za-z][\w.-]+/.test(d)                         // @handle
    || /<[^@\s>]+@[^@\s>]+>/.test(d)                      // <email>
    || /\b(by|owner|assignee|approved by|accepted by)\b\s*[:=]?\s*[A-Z][a-z]+/.test(d); // by Alice
}
/** A3 (3.15): a HIGH/critical finding may ship only if fixed/closed, or deferred naming a PERSON or a TICKET.
 *  Returns the labels of HIGH findings still open with agent free-text (or nothing) - which block PASS. */
function openHighUnaccountable(findings) {
  const bad = [];
  for (const f of findings) {
    if (!SEV_HIGH.test(f.severity || '')) continue;
    if (isResolved(f.dispo)) continue;
    if (isDeferral(f.dispo) && hasAccountability(f.dispo)) continue;
    bad.push(`${f.label} (${f.severity})`);
  }
  return bad;
}

function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  const bi = args.indexOf('--base');
  const baseArg = bi >= 0 ? args[bi + 1] : (process.env.PDLC_COVERAGE_BASE || '');
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change) || (bi >= 0 && !baseArg)) {
    console.error('usage: node .pdlc/review-coverage-check.cjs <change> [--base <ref>]');
    process.exit(2);
  }
  const active = path.join(REPO, 'openspec', 'changes', change);
  const archived = path.join(REPO, 'openspec', 'changes', 'archive', change);
  const changeRoot = fs.existsSync(active) ? active : archived;
  if (!fs.existsSync(changeRoot)) { console.error(`could not run: openspec/changes/${change} not found`); process.exit(2); }
  if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: REPO, encoding: 'utf8' }).status !== 0) {
    console.error('could not run: not a git repository (the check needs the change\'s diff)'); process.exit(2);
  }
  if (!cov || !cov.resolveBase || !cov.changedLines) {
    console.error('could not run: .pdlc/coverage-check.cjs is missing or too old (no resolveBase/changedLines export)'); process.exit(2);
  }
  try { require('./pdlc-log.cjs').logGateOnExit(REPO, change, 'review-coverage', '.review-coverage-result'); } catch { /* run logger absent */ }

  const changeRel = norm(path.relative(REPO, changeRoot));
  const resultFile = path.join(changeRoot, '.review-coverage-result');
  const write = (s) => fs.writeFileSync(resultFile, s + '\n', 'utf8');

  let base; let diff;
  try { base = cov.resolveBase(changeRel, baseArg); diff = cov.changedLines(base.sha); }
  catch (e) { console.error(`could not run: ${e.message}`); process.exit(2); }

  // Files this change touched that a reviewer must have reviewed: everything but the plan (openspec/).
  const changedFiles = [...diff.keys()].map(norm).filter((f) => !f.startsWith('openspec/') && !notReviewable(f)).sort();

  console.log(`Review coverage check - ${changeRel}`);
  console.log(`Diff base: ${base.why}`);

  if (!changedFiles.length) {
    write('NOT-APPLICABLE: this change touches no implementation files (only the plan)');
    console.log('Review coverage: NOT-APPLICABLE - no implementation files changed.');
    process.exit(0);
  }

  const covFile = path.join(changeRoot, 'review-coverage.md');
  if (!fs.existsSync(covFile)) {
    write(`FAIL: no review-coverage.md - the reviewer must write ${changeRel}/review-coverage.md listing each of the ${changedFiles.length} changed file(s) as reviewed, with a findings list`);
    console.log(`Review coverage: FAIL - ${changeRel}/review-coverage.md does not exist.`);
    process.exit(1);
  }

  const text = fs.readFileSync(covFile, 'utf8');
  const docLines = text.split(/\r?\n/);
  const problems = [];

  for (const f of changedFiles) {
    let ticked = false; let listed = false;
    for (const line of docLines) {
      if (!fileMentioned(line, f)) continue;
      if (isTicked(line)) { ticked = true; break; }
      if (isUnticked(line)) listed = true;
    }
    if (ticked) continue;
    if (listed) problems.push(`\`${f}\` is listed in review-coverage.md but not ticked [x] as reviewed`);
    else problems.push(`\`${f}\` is a changed file but is not listed as reviewed in review-coverage.md`);
  }

  const findings = findingsPresent(text);
  if (!findings.ok) problems.push(`review-coverage.md has ${findings.why}`);
  else {
    const governed = !!(gov && gov.governanceAtLeast(change, '3.15'));
    if (governed) {
      // 3.15: read findings in BOTH table and bullet form (T3), and enforce A3 open-HIGH.
      const parsed = parseFindings(text);
      const openDec = parsed.filter((f) => /\bdecision\b/i.test(f.dispo) && !/decision\b[^|]*(->|=>)\s*fix/i.test(f.dispo)).map((f) => f.label);
      if (openDec.length) problems.push(`${openDec.length} finding(s) still marked \`decision\` and unanswered (${openDec.slice(0, 5).join(', ')}): verify asks every decision in one round and records the answer as \`decision -> fix: ...\` before PASS`);
      const openHigh = openHighUnaccountable(parsed);
      if (openHigh.length) problems.push(`${openHigh.length} HIGH/critical finding(s) open without a fix or an accountable deferral (${openHigh.slice(0, 5).join(', ')}): a HIGH may ship only if fixed, or deferred naming a person or an Orbit ticket id - agent free-text is not enough (A3, 3.15)`);
    } else {
      // pre-3.15 / in-flight change: unchanged behaviour - open decisions in table rows only, no A3.
      const open = openDecisions(text);
      if (open.length) problems.push(`${open.length} finding(s) still marked \`decision\` and unanswered (${open.slice(0, 5).join(', ')}): verify asks every decision in one round and records the answer as \`decision -> fix: ...\` before PASS`);
    }
  }

  console.log(`${changedFiles.length} changed file(s) to review`);
  if (problems.length) {
    problems.forEach((p) => console.log(`  - ${p}`));
    write(`FAIL: ${problems.length} problem(s): ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; ...' : ''}`);
    console.log('Review coverage: FAIL');
    process.exit(1);
  }
  write('PASS');
  console.log('Review coverage: PASS');
  process.exit(0);
}

if (require.main === module) main();
module.exports = { findingsPresent, fileMentioned, openDecisions, parseFindings, openHighUnaccountable, isResolved, hasAccountability };
