#!/usr/bin/env node
/**
 * archive-gate-check.cjs - at archive, EVERY gate's result must be green, not just .verify-result (3.14).
 *
 * WHY: archive hard-blocks only on .verify-result, which the verify agent writes by hand. If verify records PASS
 * while a sub-gate's OWN result file is FAIL - an agent slip, or a gate that failed on a re-run after verify had
 * already computed its verdict - the story archives with a red gate, silently. Observed live on a 3.13 story:
 * .verify-result said PASS and the change archived while .review-coverage-result (FAIL: 650 problems) and
 * .test-sql-result (FAIL) both sat red on disk. This check re-reads every <change>/.<gate>-result file and refuses
 * archive unless each one is PASS / NOT-APPLICABLE / SKIPPED. It RE-RUNS NOTHING - it only enforces what the gates
 * already recorded, so a red gate can no longer be waved through by a wrong .verify-result. It complements the
 * existing step-2 .verify-result check and the spec-code-sync precondition; it does not replace them.
 *
 * A gate result file is a dotfile ending in `-result` (e.g. .coverage-result, .scenario-test-result,
 * .review-coverage-result, .test-sql-result, .code-review-result, .adversarial-review-result, .secrets-gate-result,
 * .skills-gate-result, .spec-code-sync-result, .rollback-result, .verify-result). A gate that did not run leaves no
 * file - a MISSING file is not a failure here (whether a gate SHOULD have run is the verify gate's job). An EMPTY
 * file, or one whose first line is not PASS / NOT-APPLICABLE / SKIPPED (so FAIL, error, or anything else), blocks.
 * The bug-lane result (.bug-gate-result) has its own RED->GREEN format and enforcement, so it is left to the bug gate.
 *
 * Writes <changeRoot>/.archive-gate-result: PASS | FAIL: <reasons>. Never hand-written.
 * Usage: node .pdlc/archive-gate-check.cjs <change>   Exit 0 = PASS, 1 = FAIL (block archive), 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
// first-line verdicts that mean the gate is satisfied (PASS, NOT-APPLICABLE / N/A, SKIPPED, in any case)
const OK = /^(pass|not[-\s]?applicable|n\/a|skipped)\b/i;
// WAIVED is a conscious disposition, but valid ONLY on a change with no code (3.15 #4b) - see the loop below.
const WAIVED = /^waived\b/i;
// result files that are NOT a simple PASS/FAIL gate verdict - never block on these here
const NOT_A_VERDICT = new Set(['.archive-gate-result', '.bug-gate-result']);

function main() {
  const change = process.argv[2];
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) {
    console.error('usage: node .pdlc/archive-gate-check.cjs <change>');
    process.exit(2);
  }
  const active = path.join(REPO, 'openspec', 'changes', change);
  const archived = path.join(REPO, 'openspec', 'changes', 'archive', change);
  const changeRoot = fs.existsSync(active) ? active : archived;
  if (!fs.existsSync(changeRoot)) { console.error(`could not run: openspec/changes/${change} not found`); process.exit(2); }

  const resultFile = path.join(changeRoot, '.archive-gate-result');
  const write = (s) => fs.writeFileSync(resultFile, s + '\n', 'utf8');

  let entries;
  try { entries = fs.readdirSync(changeRoot); } catch (e) { console.error(`could not run: ${e.message}`); process.exit(2); }
  const resultFiles = entries
    .filter((f) => /^\.[a-z0-9][a-z0-9-]*-result$/i.test(f) && !NOT_A_VERDICT.has(f))
    .sort();

  // #4b: a gate may be WAIVED only on a change with NO code. We prove "no code" from an already-recorded
  // result - review-coverage writes NOT-APPLICABLE when "this change touches no implementation files (only
  // the plan)" - so no fresh diff is computed here (archive-gate stays re-read-only; §18). Unknown = has code.
  let reviewCov;
  const changeHasCode = () => {
    if (reviewCov === undefined) {
      try { reviewCov = (fs.readFileSync(path.join(changeRoot, '.review-coverage-result'), 'utf8').split(/\r?\n/)[0] || '').trim(); }
      catch { reviewCov = ''; }
    }
    return !/^not[-\s]?applicable/i.test(reviewCov);   // no code ONLY when review-coverage recorded NOT-APPLICABLE
  };

  const problems = [];
  // The verify result is the anchor. Archive's own step 2 also checks it; re-assert it here so this gate is
  // self-contained and a missing verify result can never slip through on an otherwise-quiet change folder.
  if (!resultFiles.includes('.verify-result')) {
    problems.push('.verify-result is missing - the change has not passed verify (run /opsx:verify first)');
  }
  for (const f of resultFiles) {
    let first = '';
    try { first = (fs.readFileSync(path.join(changeRoot, f), 'utf8').split(/\r?\n/)[0] || '').trim(); }
    catch { problems.push(`${f} could not be read`); continue; }
    if (!first) { problems.push(`${f} is empty - the gate recorded no verdict`); continue; }
    if (OK.test(first)) continue;
    const gate = f.replace(/^\./, '').replace(/-result$/, '');
    if (WAIVED.test(first)) {
      if (!changeHasCode()) continue;   // waive valid: the change has no implementation files
      problems.push(`${gate} is WAIVED but the change contains code (${f}): a gate may be waived only on a change with no implementation files (3.15 #4b) - run the gate or fix the code`);
      continue;
    }
    problems.push(`${gate} did not pass (${f}): ${first.slice(0, 160)}`);
  }

  const changeRel = path.relative(REPO, changeRoot).replace(/\\/g, '/');
  console.log(`Archive gate check - ${changeRel} (${resultFiles.length} gate result file(s))`);
  if (problems.length) {
    problems.forEach((p) => console.log(`  - ${p}`));
    write(`FAIL: ${problems.length} gate(s) not green: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; ...' : ''}`);
    console.log('Archive gate check: FAIL');
    process.exit(1);
  }
  write('PASS');
  console.log('Archive gate check: PASS');
  process.exit(0);
}

if (require.main === module) main();
module.exports = { OK, WAIVED };
