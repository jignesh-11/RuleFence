#!/usr/bin/env node
/**
 * test-sql-check.cjs - risky test SQL (3.11, item C11).
 *
 * WHY: a test that runs an UPDATE, DELETE or TRUNCATE with no WHERE clause changes or wipes rows the test did not
 * create - shared data other people depend on (a lost product configuration on a shared database is exactly how a
 * team's work disappeared). This gate scans the TEST files THIS change touched and refuses a statement that is
 * destructive without a filter, so the damage is caught before the suite ever runs.
 *
 * THE DIFF is resolved by coverage-check.cjs (the same base, the same changed-file set) as every other 3.11 gate.
 * Only files that look like test code are scanned (an acceptance-tests / qa-tests / tests / step-definitions path, a
 * *.sql file, or a test/spec/steps/fixture/seed basename). A statement is read from the risky verb on an ADDED line
 * to the next `;`, so a WHERE on a later line still counts. An intentional statement is exempted with
 * `pdlc-test-sql-allow` anywhere in it (in a code comment, or `-- pdlc-test-sql-allow` in SQL).
 *
 * Writes <changeRoot>/.test-sql-result: PASS | NOT-APPLICABLE | FAIL: <reasons>. Never hand-written.
 * Usage: node .pdlc/test-sql-check.cjs <change> [--base <ref>]   Exit 0 = PASS / NOT-APPLICABLE, 1 = FAIL, 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;

let cov = null;
try { cov = require('./coverage-check.cjs'); } catch { /* reported at run time */ }

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

// A changed file worth scanning for test SQL: test directories, *.sql, or a test/spec/steps/fixture/seed basename.
const TEST_PATH = /(^|\/)(acceptance-tests|qa-tests|tests?|e2e|integration[-_]?tests?|step[-_]?definitions?|features?|fixtures?|seeds?)\//i;
const TEST_NAME = /(^|[\/._-])(tests?|spec|steps?|fixtures?|seeds?)[._-]|\.sql$/i;
const isTestFile = (rel) => TEST_PATH.test(rel) || TEST_NAME.test(rel.split('/').pop());

const ALLOW = /pdlc-test-sql-allow/i;

/** The statement beginning on `fromLine` (0-based), gathered to the next `;` or a blank line, capped at 25 lines. */
function statementFrom(lines, fromLine) {
  const parts = [];
  for (let i = fromLine; i < lines.length && i < fromLine + 25; i++) {
    parts.push(lines[i]);
    if (/;/.test(lines[i])) break;
    if (i > fromLine && !lines[i].trim()) break;
  }
  return parts.join('\n');
}

/** The 1-based line numbers this change added to a file, from coverage-check's {all, ranges} entry. null = every
 *  line (a new or untracked file). undefined entry = nothing added. */
function addedLineNumbers(entry, lineCount) {
  if (!entry) return new Set();
  if (entry.all) return null;
  const s = new Set();
  for (const [a, b] of entry.ranges || []) for (let i = a; i <= b && i <= lineCount; i++) s.add(i);
  return s;
}

/** Risky statements that START on one of the file's added lines (1-based; `added` null = every line). [{line, rule}]. */
function riskyStatements(text, added) {
  const lines = text.split(/\r?\n/);
  const nums = added === null ? Array.from({ length: lines.length }, (_, i) => i + 1) : [...added];
  const found = [];
  for (const ln of nums) {
    const i = ln - 1;
    if (i < 0 || i >= lines.length) continue;
    const line = lines[i];
    // a destructive verb must START on this added line (so we report the line the change introduced)
    const isDelete = /\bdelete\s+from\s+["`\[]?[\w.$#]+/i.test(line);
    const isTruncate = /\btruncate\s+(table\s+)?["`\[]?[\w.$#]+/i.test(line);
    const isUpdate = /\bupdate\s+["`\[]?[\w.$#]+/i.test(line) && !/\bon\s+update\b/i.test(line);
    if (!isDelete && !isTruncate && !isUpdate) continue;
    const stmt = statementFrom(lines, i);
    if (ALLOW.test(stmt) || ALLOW.test(line)) continue;
    if (isTruncate) { found.push({ line: ln, rule: 'truncate' }); continue; }
    if (isDelete && !/\bwhere\b/i.test(stmt)) { found.push({ line: ln, rule: 'delete-without-where' }); continue; }
    // UPDATE must actually be an UPDATE ... SET statement (not the word "update" in prose), and lack a WHERE
    if (isUpdate && /\bset\b/i.test(stmt) && !/\bwhere\b/i.test(stmt)) found.push({ line: ln, rule: 'update-without-where' });
  }
  return found;
}

function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  const bi = args.indexOf('--base');
  const baseArg = bi >= 0 ? args[bi + 1] : (process.env.PDLC_COVERAGE_BASE || '');
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change) || (bi >= 0 && !baseArg)) {
    console.error('usage: node .pdlc/test-sql-check.cjs <change> [--base <ref>]');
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
  try { require('./pdlc-log.cjs').logGateOnExit(REPO, change, 'test-sql', '.test-sql-result'); } catch { /* run logger absent */ }

  const changeRel = norm(path.relative(REPO, changeRoot));
  const resultFile = path.join(changeRoot, '.test-sql-result');
  const write = (s) => fs.writeFileSync(resultFile, s + '\n', 'utf8');

  let base; let diff;
  try { base = cov.resolveBase(changeRel, baseArg); diff = cov.changedLines(base.sha); }
  catch (e) { console.error(`could not run: ${e.message}`); process.exit(2); }

  const testFiles = [...diff.keys()].map(norm).filter((f) => !f.startsWith('openspec/') && isTestFile(f)).sort();
  console.log(`Test SQL check - ${changeRel}`);
  console.log(`Diff base: ${base.why}`);

  if (!testFiles.length) {
    write('NOT-APPLICABLE: this change touched no test files');
    console.log('Test SQL: NOT-APPLICABLE - no test files changed.');
    process.exit(0);
  }

  const problems = [];
  for (const f of testFiles) {
    let text; try { text = fs.readFileSync(path.join(REPO, f), 'utf8'); } catch { continue; }
    const entry = diff.get(f) || diff.get(f.replace(/\//g, path.sep));
    const added = addedLineNumbers(entry, text.split(/\r?\n/).length);
    for (const r of riskyStatements(text, added)) problems.push(`${f}:${r.line} ${r.rule}`);
  }

  console.log(`${testFiles.length} test file(s) scanned`);
  if (problems.length) {
    problems.forEach((p) => console.log(`  RISKY: ${p}`));
    write(`FAIL: ${problems.length} risky statement(s): ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? '; ...' : ''}`);
    console.log('Test SQL: FAIL - scope each statement to the data the test created (a WHERE on a test-created id/marker),');
    console.log('or, if it is genuinely safe, put `pdlc-test-sql-allow` on the line.');
    process.exit(1);
  }
  write('PASS');
  console.log('Test SQL: PASS');
  process.exit(0);
}

if (require.main === module) main();
module.exports = { riskyStatements, isTestFile, addedLineNumbers };
