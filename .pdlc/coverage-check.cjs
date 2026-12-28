#!/usr/bin/env node
/**
 * coverage-check.cjs - every planned task and every spec scenario is implemented, and says where (3.10).
 *
 * WHY: developers reported apply finishing 50-65% of the plan while ticking every task. Ticks are claims; a verify
 * round then found the gaps, one round trip per gap. Apply now writes <changeRoot>/coverage.md, citing for every
 * task and every spec scenario WHERE it is implemented (`path:line`), or marking it open. This script checks the
 * citations mechanically, so a tick without code behind it fails at the end of apply instead of in verify:
 *   - every task in tasks.md and every `#### Scenario:` in specs/** has exactly one row;
 *   - a `done` row cites at least one `path:line`, the file exists, the line exists, and the line is part of THIS
 *     change's diff (within a few lines of a changed line, or anywhere in a new file), so unrelated code cannot
 *     be cited; citations into openspec/ (the plan itself) do not count;
 *   - an `n/a` row (tasks only, for work with no source line such as "run the build") gives a reason;
 *   - a `pre-existing` row (tasks only, 3.11) is the OUT-OF-DIFF disposition: the task relies on or verifies code
 *     this change did not touch, so its `path:line` is accepted even though it is outside the diff - but only with
 *     a reason and a real, existing file:line. A plain `done` citing out-of-diff code still fails, so this is a
 *     deliberate, audited exception, not a way to pass unimplemented work off as done;
 *   - a `live-proof` row (tasks only, 3.13) is for work only a LIVE run or deployment can prove, not code (e.g. a
 *     step run on a TEST environment after deploy). It needs a reason and carries no `path:line` (it is not code);
 *     the named sign-off at archive is its accountability. It removes the biggest real-world coverage override -
 *     a change held `open` on a deploy-only step - without passing unwritten code off as done;
 *   - a `carried` row (scenarios only, 3.13) is a scenario copied UNCHANGED into a MODIFIED or RENAMED requirement:
 *     OpenSpec spec deltas restate a WHOLE requirement, so editing or removing one scenario copies every other
 *     scenario of that requirement into the delta, and this change implements nothing for those copies. It is
 *     accepted ONLY when the scenario text is byte-for-byte (whitespace-folded) the SAME scenario in the living
 *     spec at HEAD - a reworded scenario differs and must be `done` or `open`, so new work cannot hide as carried;
 *   - nothing is `open`, and a done/pre-existing/live-proof task is ticked in tasks.md.
 * Behaviour is still proven by the tests, the scenario gate and verify. This only removes "ticked but not done".
 *
 * coverage.md (any extra text around the table is ignored):
 *   | Item | Status | Evidence |
 *   |---|---|---|
 *   | Task 1.1 | done | `src/Orders/OrderService.cs:42`, `src/Orders/OrderController.cs:17-30` |
 *   | Task 2.3 | n/a | build-and-test task, proven by the build and the test run |
 *   | Task 2.4 | live-proof | the sync is run on the TEST environment after deploy; no code line to cite |
 *   | Scenario: Approver sees the vendor limit | done | `src/Views/Approvals/Index.cshtml:88` |
 *   | Scenario: Cache clearing works for admins | carried | unchanged copy; identical to the living spec at HEAD |
 *   | Task 3.1 | open | the export endpoint is not written yet |
 *
 * THE DIFF is everything changed since this change began: the parent of the commit that first added the change
 * folder, compared with the working tree, plus untracked files, plus the same inside git submodules. When the folder
 * was never committed (some teams commit only their code and keep openspec/changes local), the change began when
 * its folder was created: the base is the last commit before the oldest file in it. Override with `--base <ref>`.
 *
 * coverage.md must also carry the readiness check's line (apply step 6b), e.g.
 *   Readiness check: ready - 6 tasks, 9 scenarios, no gaps
 * so a skipped readiness check is visible here instead of passing silently.
 *
 * Writes <changeRoot>/.coverage-result: PASS | NOT-APPLICABLE | FAIL: <reasons>. Never hand-written.
 * Usage: node .pdlc/coverage-check.cjs <change> [--base <ref>]   Exit 0 = PASS / NOT-APPLICABLE, 1 = FAIL, 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const TOLERANCE = 5;                 // a cited line may sit this close to a changed line
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function git(args, cwd = REPO) {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout : null;
}

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');
const stripMd = (s) => String(s).replace(/<!--[\s\S]*?-->/g, '').replace(/[`*_]/g, '').trim();

/**
 * The top-level `spec_code_sync:` block in openspec/config.yaml (3.12 field fixes). Returns RAW string lists;
 * callers map globs as needed. ALL lists DEFAULT EMPTY, so an absent block (or empty lists) behaves exactly as
 * before - no caller changes behaviour until a team opts in:
 *   allow[]      - globs merged with the per-change spec-sync-allow.txt exemptions (S2/S3).
 *   infra[]      - globs that count as implementation for S1 (infra-as-code is not BEHAVIOUR_EXT, but it IS work).
 *   exclude[]    - extra non-behaviour globs, dropped from the app-behaviour set entirely.
 *   code_roots[] - repo-root-relative folders the change's diff ALSO covers, for a subfolder-openspec project whose
 *                  app code lives OUTSIDE the openspec subfolder (field fix #2). Empty -> changedLines is unchanged.
 * (3.13 stack detection needs no config: spec-code-sync reads the repo's manifests at runtime and enforces every
 * detected stack automatically - there is no behaviour_ext opt-in.)
 * Shared by coverage-check and spec-code-sync so both read one definition. Only the top-level `spec_code_sync:`
 * mapping is read here; the `features.spec_code_sync` flag is a separate scalar read elsewhere.
 */
function readSpecCodeSyncConfig(repo) {
  const cfg = { allow: [], infra: [], exclude: [], code_roots: [] };
  let lines;
  try { lines = fs.readFileSync(path.join(repo, 'openspec', 'config.yaml'), 'utf8').split(/\r?\n/); }
  catch { return cfg; }
  const start = lines.findIndex((l) => /^spec_code_sync:\s*(#.*)?$/.test(l));
  if (start === -1) return cfg;
  let key = null;
  const push = (k, raw) => {
    let v = String(raw).trim();
    if (/^["']/.test(v)) { const m = v.match(/^["'](.*?)["']/); v = m ? m[1] : v.replace(/^["']|["']$/g, ''); }
    else { v = v.replace(/\s+#.*$/, '').trim(); }
    if (v && cfg[k]) cfg[k].push(v);
  };
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line) && !/^\s*#/.test(line)) break;      // next top-level key ends the block
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;  // comment / blank
    const sub = line.match(/^\s+(allow|infra|exclude|code_roots):\s*(.*)$/);
    if (sub) {
      key = sub[1];
      const rest = sub[2].replace(/\s+#.*$/, '').trim();
      if (rest.startsWith('[')) { rest.replace(/^\[/, '').replace(/\].*$/, '').split(',').forEach((s) => push(key, s)); key = null; }
      continue;
    }
    const item = line.match(/^\s+-\s+(.+)$/);
    if (item && key) push(key, item[1]);
  }
  return cfg;
}

/* ---------- the plan ---------- */
function parseTasks(text) {
  const tasks = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const m = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/);
    if (!m) return;
    const body = stripMd(m[2]);
    if (!body) return;                                   // a template placeholder, not a task
    const id = (body.match(/^(\d+(?:\.\d+)*)\.?(?=\s|$)/) || [])[1];
    tasks.push({ key: id || body, label: id ? `Task ${id}` : `Task "${body.slice(0, 60)}"`, ticked: m[1] !== ' ', line: i + 1 });
  });
  return tasks;
}

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p)); else if (/\.md$/i.test(e.name)) out.push(p);
  }
  return out;
}

function parseScenarios(changeRoot) {
  const names = [];
  for (const f of listFiles(path.join(changeRoot, 'specs'))) {
    let removed = false;
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const sec = line.match(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\b/i);
      if (sec) removed = /^removed$/i.test(sec[1]);
      const m = line.match(/^####\s+Scenario(?:\s+Outline)?:\s*(.+?)\s*$/i);
      if (m && !removed) names.push(stripMd(m[1]));
    }
  }
  return names;
}

// --- carried scenarios (3.13) -------------------------------------------------------------------------------
// A scenario copied UNCHANGED into a MODIFIED/RENAMED requirement. OpenSpec restates a whole requirement, so
// removing or editing one scenario copies every other scenario of that requirement into the delta; parseScenarios
// counts them, yet a scenario passes only as `done` with an in-diff line, which an unchanged copy cannot have.
// `carried` is accepted ONLY when the scenario text equals (whitespace-folded) the SAME scenario in the living
// spec at HEAD, so a reworded scenario still has to be `done` or `open` and no new behaviour hides here.
const normBody = (ls) => ls.join('\n').replace(/\s+/g, ' ').trim();

/** name -> whitespace-folded body (lines between `#### Scenario:` and the next heading) for a PLAIN spec. */
function scenarioBodyMap(text) {
  const map = new Map();
  let name = null; let body = [];
  const flush = () => { if (name !== null && !map.has(name)) map.set(name, normBody(body)); name = null; body = []; };
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^####\s+Scenario(?:\s+Outline)?:\s*(.+?)\s*$/i);
    if (m) { flush(); name = stripMd(m[1]); continue; }
    if (name !== null) { if (/^#{1,4}\s/.test(line)) flush(); else body.push(line); }
  }
  flush();
  return map;
}

/** Scenarios in THIS change's spec deltas (REMOVED sections skipped): name -> { capability, body }. */
function deltaScenarioBlocks(changeRoot) {
  const out = new Map();
  const specsDir = path.join(changeRoot, 'specs');
  for (const f of listFiles(specsDir)) {
    const capability = norm(path.relative(specsDir, f)).split('/')[0];
    let removed = false; let name = null; let body = [];
    const flush = () => { if (name !== null && !out.has(name)) out.set(name, { capability, body: normBody(body) }); name = null; body = []; };
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const sec = line.match(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\b/i);
      if (sec) { flush(); removed = /^removed$/i.test(sec[1]); continue; }
      const m = line.match(/^####\s+Scenario(?:\s+Outline)?:\s*(.+?)\s*$/i);
      if (m) { flush(); name = removed ? null : stripMd(m[1]); continue; }
      if (name !== null) { if (/^#{1,4}\s/.test(line)) flush(); else body.push(line); }
    }
    flush();
  }
  return out;
}

/** The same scenario in the living spec at HEAD, cached per capability. The prefix (git's --show-prefix) makes
 *  this resolve correctly when openspec lives in a SUBFOLDER - `git show HEAD:<path>` is always repo-root-relative. */
function livingScenarioBody(cache, prefix, capability, name) {
  if (!cache.has(capability)) {
    const text = git(['show', `HEAD:${prefix}openspec/specs/${capability}/spec.md`]);
    cache.set(capability, text === null ? null : scenarioBodyMap(text));
  }
  const m = cache.get(capability);
  if (m === null) return { miss: 'no-file' };
  return m.has(name) ? { body: m.get(name) } : { miss: 'no-scenario' };
}

/* ---------- coverage.md ---------- */
function parseCoverage(text) {
  const rows = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!/^\s*\|/.test(line)) return;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.length < 2 || /^:?-+:?$/.test(cells[0])) return;
    const item = stripMd(cells[0]);
    let kind = null; let key = null;
    let m;
    if ((m = item.match(/^Task\s+(.+)$/i))) {
      kind = 'task';
      key = (m[1].match(/^(\d+(?:\.\d+)*)\.?(?=\s|$)/) || [])[1] || m[1].replace(/^"|"$/g, '').trim();
    } else if ((m = item.match(/^Scenario(?:\s+Outline)?:\s*(.+)$/i))) {
      kind = 'scenario'; key = m[1].trim();
    } else return;                                       // header row or prose
    const evidence = cells.slice(2).join('|');
    const cites = [];
    // Path parsing is space- and quote-aware (3.12 field fix #1). The cited path may contain spaces, so the path
    // part is any non-backtick run up to the trailing `:line` - `[^`]`, not the old `[^`\s]`, which stopped at the
    // first space and truncated `Some Folder/My File.cs:42` down to `File.cs:42`. A path that needs quoting can be
    // wrapped in matching ' or " INSIDE the backticks; that wrapper is stripped after matching. For an unquoted,
    // unspaced citation this parses byte-for-byte as before (no whitespace to cross, no wrapper to strip).
    const re = /`([^`]+?):(\d+)(?:-(\d+))?`/g;
    let c;
    while ((c = re.exec(evidence))) {
      let file = c[1].trim();
      const q = file.match(/^(['"])([\s\S]*)\1$/);
      if (q) file = q[2];
      cites.push({ file: norm(file), from: Number(c[2]), to: Number(c[3] || c[2]) });
    }
    rows.push({ kind, key, status: stripMd(cells[1] || '').toLowerCase(), evidence: stripMd(evidence), cites, line: i + 1 });
  });
  return rows;
}

/* ---------- the change's diff ---------- */
function resolveBase(changeRel, explicit) {
  if (explicit) {
    const sha = git(['rev-parse', '--verify', `${explicit}^{commit}`]);
    if (!sha) throw new Error(`--base ${explicit} is not a commit`);
    return { sha: sha.trim(), why: `--base ${explicit}` };
  }
  const added = (git(['log', '--format=%H', '--diff-filter=A', '--', changeRel]) || '').trim().split('\n').filter(Boolean);
  if (added.length) {
    const first = added[added.length - 1];
    const parent = git(['rev-parse', '--verify', `${first}^`]);
    return { sha: parent ? parent.trim() : EMPTY_TREE, why: `parent of ${first.slice(0, 10)}, the commit that first added the change folder` };
  }
  // Never committed: the change began when its folder was created. A team that commits only its code would otherwise
  // get HEAD, which already contains the change's own commits, and every citation into them would fail.
  const born = folderCreated(path.join(REPO, changeRel));
  if (born) {
    const before = (git(['rev-list', '-1', `--before=${new Date(born).toISOString()}`, 'HEAD']) || '').trim();
    const when = new Date(born).toISOString().slice(0, 16).replace('T', ' ');
    return before
      ? { sha: before, why: `${before.slice(0, 10)}, the last commit before the change folder was created (${when} UTC; the folder is not committed)` }
      : { sha: EMPTY_TREE, why: `the empty tree (no commit before the change folder was created, ${when} UTC)` };
  }
  const head = git(['rev-parse', '--verify', 'HEAD']);
  return { sha: head ? head.trim() : EMPTY_TREE, why: 'HEAD (the change folder is not committed yet)' };
}

/** When the change folder was created: its oldest file (birth time where the file system keeps one, else mtime). */
function folderCreated(dir) {
  let t = Infinity;
  const walk = (d) => {
    let entries = []; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      try { const st = fs.statSync(p); const b = st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, st.mtimeMs) : st.mtimeMs; if (b < t) t = b; } catch { /* gone */ }
    }
  };
  walk(dir);
  return Number.isFinite(t) ? t : null;
}

function addDiff(map, diffText, prefix) {
  let file = null;
  for (const line of String(diffText || '').split('\n')) {
    let m;
    if ((m = line.match(/^\+\+\+ (?:b\/)?(.+)$/))) { file = m[1] === '/dev/null' ? null : prefix + m[1].replace(/\t.*$/, ''); continue; }
    if (file && (m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/))) {
      const start = Number(m[1]); const count = m[2] === undefined ? 1 : Number(m[2]);
      const entry = map.get(file) || { all: false, ranges: [] };
      entry.ranges.push([start, Math.max(start, start + count - 1)]);
      map.set(file, entry);
    }
  }
}

function addUntracked(map, cwd, prefix) {
  for (const f of (git(['ls-files', '--others', '--exclude-standard', '-z'], cwd) || '').split('\0').filter(Boolean)) {
    map.set(prefix + norm(f), { all: true, ranges: [] });
  }
}

function changedLines(base) {
  const map = new Map();
  // --relative: report paths relative to the current directory (REPO = process.cwd()), not the git root. When the
  // openspec project lives in a SUBFOLDER of a larger git repo and the gate runs from that subfolder, git would
  // otherwise print root-relative paths (sub/dir/file) while coverage.md and `git ls-files` (which is already
  // cwd-relative) use subfolder-relative paths - so every tracked file missed the diff map and the gate failed a
  // complete change. At the repo root --relative is a no-op, so this is safe everywhere.
  addDiff(map, git(['diff', '-U0', '--no-color', '--no-ext-diff', '--relative', base]), '');
  addUntracked(map, REPO, '');
  // Submodules: the parent shows a submodule as one line, so look inside each one (3.9 lesson from the rollback
  // gate). Their base is the commit the parent recorded at `base`.
  const subs = (git(['ls-files', '-s']) || '').split('\n').filter((l) => /^160000 /.test(l)).map((l) => norm(l.split('\t')[1]));
  for (const sub of subs) {
    const cwd = path.join(REPO, sub);
    if (!fs.existsSync(path.join(cwd, '.git'))) continue;
    const rec = base === EMPTY_TREE ? null : (git(['ls-tree', base, '--', sub]) || '').split(/\s+/)[2];
    const subBase = rec && git(['cat-file', '-e', `${rec}^{commit}`], cwd) !== null ? rec : 'HEAD';
    addDiff(map, git(['diff', '-U0', '--no-color', '--no-ext-diff', '--relative', subBase], cwd), `${sub}/`);
    addUntracked(map, cwd, `${sub}/`);
  }
  // code_roots (3.12 field fix #2): a subfolder-openspec project whose app code lives OUTSIDE the openspec
  // subfolder. The --relative diff above only sees changes under cwd, so that code is invisible and spec-sync S1
  // hard-fails. Each repo-root-relative folder listed under spec_code_sync.code_roots is ALSO diffed from the git
  // top level and folded into the map, keyed root-relative (these files are outside cwd). This ADDS to the view
  // and never removes the --relative subfolder matching. DEFAULT EMPTY -> this block is skipped and the map is
  // byte-identical to today; a team opts in only when openspec is nested with code elsewhere.
  const roots = readSpecCodeSyncConfig(REPO).code_roots;
  if (roots.length) {
    const top = (git(['rev-parse', '--show-toplevel']) || '').trim();
    if (top) for (const r of roots) {
      const rel = norm(r).replace(/^\/+|\/+$/g, '');
      if (!rel || rel.split('/').includes('..')) continue;    // never escape the repo
      addDiff(map, git(['diff', '-U0', '--no-color', '--no-ext-diff', base, '--', rel], top), '');
      for (const f of (git(['ls-files', '--others', '--exclude-standard', '-z', '--', rel], top) || '').split('\0').filter(Boolean)) {
        map.set(norm(f), { all: true, ranges: [] });
      }
    }
  }
  return map;
}

function lineCount(file) {
  const text = fs.readFileSync(file, 'utf8');
  const n = text.split('\n').length;
  return text.endsWith('\n') ? n - 1 : n;
}

// allowOutOfDiff (3.11 N2): keep every safety check (inside the repo, not the plan, file + line exist) but skip
// the "must be in THIS change's diff" check - used only for a row the author explicitly dispositioned as
// `pre-existing`, where the evidence legitimately points at code the change did not touch.
function checkCite(c, diff, changeRel, allowOutOfDiff = false) {
  if (path.isAbsolute(c.file) || /^[a-z]:/i.test(c.file) || c.file.split('/').includes('..')) return 'is not a path inside this repository';
  if (c.file.startsWith('openspec/') || c.file.startsWith(`${changeRel}/`)) return 'points into openspec/ (the plan), not at the implementation';
  const abs = path.join(REPO, c.file);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return 'file does not exist';
  if (c.from < 1 || c.to < c.from) return 'has an invalid line number';
  const n = lineCount(abs);
  if (c.to > n) return `line ${c.to} is past the end of the file (${n} lines)`;
  if (allowOutOfDiff) return null;
  const d = diff.get(c.file);
  if (!d) return 'file is not changed by this change';
  if (d.all) return null;
  const hit = d.ranges.some(([a, b]) => a <= c.to + TOLERANCE && b >= c.from - TOLERANCE);
  return hit ? null : `line ${c.from} is not near anything this change modified in that file`;
}

/* ---------- main ---------- */
function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  const bi = args.indexOf('--base');
  const baseArg = bi >= 0 ? args[bi + 1] : (process.env.PDLC_COVERAGE_BASE || '');
  const dryRun = args.includes('--dry-run');   // 3.12 field fix #3: print the verdict but write no result file / run-log
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change) || (bi >= 0 && !baseArg)) {
    console.error('usage: node .pdlc/coverage-check.cjs <change> [--base <ref>] [--dry-run]');
    process.exit(2);
  }
  const active = path.join(REPO, 'openspec', 'changes', change);
  const archived = path.join(REPO, 'openspec', 'changes', 'archive', change);
  const changeRoot = fs.existsSync(active) ? active : archived;
  if (!fs.existsSync(changeRoot)) { console.error(`could not run: openspec/changes/${change} not found`); process.exit(2); }
  if (git(['rev-parse', '--is-inside-work-tree']) === null) { console.error('could not run: not a git repository (the check needs the change\'s diff)'); process.exit(2); }
  try { if (!dryRun) require('./pdlc-log.cjs').logGateOnExit(process.cwd(), change, 'coverage', '.coverage-result'); } catch { /* run logger absent */ }
  const changeRel = norm(path.relative(REPO, changeRoot));
  const resultFile = path.join(changeRoot, '.coverage-result');
  const write = (s) => { if (!dryRun) fs.writeFileSync(resultFile, s + '\n', 'utf8'); };
  if (dryRun) console.log('(dry-run: no .coverage-result file and no run-log entry are written)');

  const tasksFile = path.join(changeRoot, 'tasks.md');
  const tasks = fs.existsSync(tasksFile) ? parseTasks(fs.readFileSync(tasksFile, 'utf8')) : [];
  const scenarios = parseScenarios(changeRoot);
  if (!tasks.length && !scenarios.length) {
    write('NOT-APPLICABLE: no tasks and no spec scenarios to cover');
    console.log('Coverage: NOT-APPLICABLE - the change has no tasks and no spec scenarios.');
    process.exit(0);
  }

  const covFile = path.join(changeRoot, 'coverage.md');
  if (!fs.existsSync(covFile)) {
    write(`FAIL: no coverage.md - write ${changeRel}/coverage.md citing where each of the ${tasks.length} task(s) and ${scenarios.length} scenario(s) is implemented`);
    console.log(`Coverage: FAIL - ${changeRel}/coverage.md does not exist.`);
    process.exit(1);
  }

  let base; let diff;
  try { base = resolveBase(changeRel, baseArg); diff = changedLines(base.sha); } catch (e) { console.error(`could not run: ${e.message}`); process.exit(2); }

  const covText = fs.readFileSync(covFile, 'utf8');
  const rows = parseCoverage(covText);
  const problems = [];
  // The readiness check (apply step 6b) records its result here; without the line it was skipped or not reported.
  if (!/^[\s>*_-]*readiness check[*_]*:[*_]*[ \t]*[^\s*_:]/im.test(covText)) {
    problems.push('coverage.md has no "Readiness check: ..." line - run the readiness check (apply step 6b) before implementing and record its result there (for example "Readiness check: ready - 6 tasks, 9 scenarios, no gaps")');
  }
  const seen = new Map();
  for (const r of rows) {
    const id = `${r.kind}:${r.key}`;
    if (seen.has(id)) { problems.push(`coverage.md line ${r.line}: ${r.kind} "${r.key}" is listed twice`); continue; }
    seen.set(id, r);
  }
  const taskByKey = new Map(tasks.map((t) => [t.key, t]));
  const scenarioSet = new Set(scenarios);
  const deltaBlocks = deltaScenarioBlocks(changeRoot);              // scenario text, for the `carried` disposition (3.13)
  const headPrefix = (git(['rev-parse', '--show-prefix']) || '').trim();
  const livingCache = new Map();

  for (const t of tasks) if (!seen.has(`task:${t.key}`)) problems.push(`${t.label} has no row in coverage.md`);
  for (const s of scenarios) if (!seen.has(`scenario:${s}`)) problems.push(`Scenario "${s}" has no row in coverage.md`);

  let done = 0; let na = 0; let open = 0; let preexisting = 0; let liveproof = 0; let carried = 0;
  for (const r of seen.values()) {
    const what = r.kind === 'task' ? (taskByKey.get(r.key) || {}).label || `Task ${r.key}` : `Scenario "${r.key}"`;
    if (r.kind === 'task' && !taskByKey.has(r.key)) { problems.push(`coverage.md line ${r.line}: ${what} is not a task in tasks.md`); continue; }
    if (r.kind === 'scenario' && !scenarioSet.has(r.key)) { problems.push(`coverage.md line ${r.line}: ${what} is not a scenario in this change's specs`); continue; }
    if (r.status === 'open') { open++; problems.push(`${what} is open: ${r.evidence || 'no reason given'}`); continue; }
    if (['n/a', 'na', 'not applicable'].includes(r.status)) {
      if (r.kind === 'scenario') { problems.push(`${what} is marked n/a - a scenario is behaviour, so cite where it is implemented or mark it open`); continue; }
      if (r.evidence.replace(/\s+/g, ' ').length < 10) { problems.push(`${what} is n/a without a reason`); continue; }
      na++;
    } else if (['pre-existing', 'preexisting', 'pre existing'].includes(r.status)) {
      // N2 (3.11) - OUT-OF-DIFF DISPOSITION. A task whose evidence is code this change did NOT touch (it relies on
      // or verifies pre-existing behaviour) would otherwise fail "not near anything this change modified". Marking
      // it `pre-existing` accepts an out-of-diff citation - but ONLY with a reason and a real file:line, and only
      // for a task (a scenario is behaviour: cite the change's code or mark it open). A plain `done` citing
      // out-of-diff code still fails, so this cannot be used to pass unimplemented work off as done.
      if (r.kind === 'scenario') { problems.push(`${what} is marked pre-existing - a scenario is behaviour, so cite where THIS change implements it or mark it open`); continue; }
      if (!r.cites.length) { problems.push(`${what} is pre-existing but cites no \`path:line\` - cite the existing code it relies on`); continue; }
      // prose with the path:line citations removed (parseCoverage has already stripped the backticks).
      const reason = r.evidence.replace(/\S+:\d+(?:-\d+)?/g, '').replace(/\s+/g, ' ').trim();
      if (reason.length < 10) { problems.push(`${what} is pre-existing without a reason - say why the evidence is code this change did not touch`); continue; }
      const bad = r.cites.map((c) => [c, checkCite(c, diff, changeRel, true)]).filter(([, why]) => why);
      if (bad.length) { bad.forEach(([c, why]) => problems.push(`${what}: \`${c.file}:${c.from}\` ${why}`)); continue; }
      preexisting++;
    } else if (['live-proof', 'liveproof', 'live proof', 'live'].includes(r.status)) {
      // #4 (3.13) - LIVE-PROOF DISPOSITION. A task that ONLY a live run or deployment can prove, not code (e.g.
      // "run it on TEST after deploy"). Without this it is marked `open` and the whole change archives on a manual
      // coverage override - the single biggest override cause in real use (redhorse F&O deploy steps). It is accepted
      // WITH a reason and ticked, and surfaced in the summary (never a silent pass); the named sign-off at archive is
      // its accountability. It carries no path:line (it is not code). Tasks only - a scenario is behaviour, so cite
      // where it is implemented or mark it open.
      if (r.kind === 'scenario') { problems.push(`${what} is marked live-proof - a scenario is behaviour, so cite where it is implemented or mark it open`); continue; }
      if (r.evidence.replace(/\s+/g, ' ').trim().length < 10) { problems.push(`${what} is live-proof without a reason - say what live run or deploy proves it (and who runs it)`); continue; }
      liveproof++;
    } else if (['carried', 'carried-over', 'carried over', 'unchanged'].includes(r.status)) {
      // CARRIED (3.13) - a scenario copied UNCHANGED into a MODIFIED/RENAMED requirement. OpenSpec restates the
      // whole requirement, so editing or removing one scenario drags every other scenario of that requirement into
      // the delta and this change implements nothing for those copies. Accepted ONLY when the scenario text is
      // byte-for-byte (whitespace-folded) the SAME scenario in the living spec at HEAD: a reworded scenario differs
      // and must be `done` or `open`, so new work cannot hide. Scenarios only (a task uses pre-existing).
      if (r.kind !== 'scenario') { problems.push(`${what} is marked carried - carried is only for an UNCHANGED spec scenario; a task is done, pre-existing, live-proof, n/a or open`); continue; }
      const blk = deltaBlocks.get(r.key);
      if (!blk) { problems.push(`${what} is carried but its scenario text was not found in this change's spec deltas`); continue; }
      const liv = livingScenarioBody(livingCache, headPrefix, blk.capability, r.key);
      if (liv.miss === 'no-file') { problems.push(`${what} is carried but capability "${blk.capability}" has no living spec at HEAD - a brand-new scenario must be done, not carried`); continue; }
      if (liv.miss === 'no-scenario') { problems.push(`${what} is carried but no scenario of that name is in the living spec at HEAD - a new or renamed scenario must be done, not carried`); continue; }
      if (liv.body !== blk.body) { problems.push(`${what} is carried but its text differs from the living spec at HEAD - this change edited it, so cite where it is implemented (done) or mark it open`); continue; }
      carried++;
    } else if (r.status === 'done') {
      if (!r.cites.length) { problems.push(`${what} is done but cites no \`path:line\``); continue; }
      const bad = r.cites.map((c) => [c, checkCite(c, diff, changeRel)]).filter(([, why]) => why);
      if (bad.length) { bad.forEach(([c, why]) => problems.push(`${what}: \`${c.file}:${c.from}\` ${why}`)); continue; }
      done++;
    } else { problems.push(`coverage.md line ${r.line}: ${what} has status "${r.status}" - use done, carried, pre-existing, live-proof, n/a or open`); continue; }
    if (r.kind === 'task' && !taskByKey.get(r.key).ticked) problems.push(`${what} is ${r.status} in coverage.md but not ticked in tasks.md`);
  }

  const summary = `${tasks.length} task(s), ${scenarios.length} scenario(s): ${done} done, ${carried} carried, ${preexisting} pre-existing, ${liveproof} live-proof, ${na} n/a, ${open} open`;
  console.log(`Coverage check - ${changeRel}`);
  console.log(`Diff base: ${base.why}`);
  console.log(summary);
  if (problems.length) {
    problems.forEach((p) => console.log(`  - ${p}`));
    write(`FAIL: ${problems.length} problem(s) (${summary}): ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '; ...' : ''}`);
    console.log('Coverage: FAIL');
    process.exit(1);
  }
  write('PASS');
  console.log('Coverage: PASS');
  process.exit(0);
}

if (require.main === module) main();
// resolveBase / changedLines / norm are exported so review-coverage-check.cjs reviews exactly the files this
// change's diff base covers - one definition of "what this change touched", shared by both gates.
module.exports = { parseTasks, parseScenarios, parseCoverage, resolveBase, changedLines, norm, readSpecCodeSyncConfig };
