#!/usr/bin/env node
/**
 * rollback-gate.cjs - a change that touches migrations or deployment must say how to undo it.
 *
 * Every schema PROMPTS for a rollback strategy ("Migration Plan: steps to deploy, rollback strategy
 * (if applicable)"), but until 3.9 nothing checked the answer, so "N/A", an empty heading or the
 * template's own comment passed verify on a change that altered a database. This script decides
 * whether the change needs a rollback plan and, if it does, whether one is actually written down.
 *
 * TRIGGERED when any of these touch a migration / schema / deployment path (defaults below, plus
 * `rollback.paths` in .pdlc/agent-policy.yaml):
 *   - files changed in the working tree or untracked (the same scope verify's code review uses),
 *     INCLUDING inside git submodules: their uncommitted and untracked files and their commits not yet
 *     recorded in the parent repo, prefixed with the submodule path (3.9 pilot: an EF migration inside an
 *     API submodule was invisible, because the parent repo shows a submodule as one line)
 *   - file paths named in the change's tasks.md (covers work already committed during apply)
 *   - a changed file whose content is a migration class (EF MigrationBuilder, ActiveRecord::Migration, ...)
 *   - explicit schema-change statements in the artifacts (ALTER TABLE, Add-Migration, "add the migration
 *     X", ...), read from design.md, proposal.md, tasks.md AND specs/** (a minimalist change has only
 *     specs and tasks). Negated wording ("no new migration is needed") and HTML comments do not count.
 *
 * SATISFIED by a section in design.md, proposal.md, tasks.md or a spec headed "Rollback", "Rollback Plan",
 * "Migration Plan" or "Deployment ... Rollback" whose body is not a placeholder, has at least 15 words
 * and names an undo action (roll back, revert, down migration, restore, feature flag, ...).
 * With `rollback.rehearsal: required`, the section must also carry a "Rehearsed:" line saying when and
 * how the rollback was actually exercised. By default it is CHECKED, NOT REHEARSED - and verify says so.
 *
 * Writes <changeRoot>/.rollback-gate-result: PASS | NOT-APPLICABLE | FAIL: <reasons>. Never hand-written.
 * Usage: node .pdlc/rollback-gate.cjs <change>    Exit 0 = PASS / NOT-APPLICABLE, 1 = FAIL, 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;

// Stack-neutral defaults. Globs: `*` = within a path segment, `**` = any depth. Matched against
// forward-slash repo-relative paths, case-insensitively.
const DEFAULT_PATHS = [
  '**/migrations/**', '**/migrate/**', '**/db/migrate/**', '**/alembic/**', '**/prisma/migrations/**',
  '**/flyway/**', '**/liquibase/**', '**/*.sql', '**/*.dacpac', '**/*.sqlproj',
  '**/dockerfile', '**/docker-compose*.yml', '**/docker-compose*.yaml',
  '.github/workflows/**', '**/azure-pipelines*.yml', '**/.gitlab-ci*.yml', '**/jenkinsfile',
  '**/k8s/**', '**/kubernetes/**', '**/helm/**', '**/charts/**',
  '**/*.tf', '**/*.bicep', '**/deploy/**', '**/deployment/**', '**/infra/**',
];
const ARTIFACT_TRIGGER = /\b(ALTER\s+TABLE|CREATE\s+TABLE|DROP\s+(TABLE|COLUMN|INDEX)|Add-Migration|dotnet\s+ef\s+migrations|rails\s+db:migrate|alembic\s+revision|prisma\s+migrate|database\s+migration|schema\s+migration|data\s+migration|EF\s+(Core\s+)?migration)\b/i;
// Plain wording: "Add the migration AddPdlcSmokePings", "create a new EF migration", "apply the migration".
// Not when negated: "no new migration is needed", "does not add a migration", "doesn't need any migration".
const MIGRATION_VERB = /(?<!\b(?:no|not|without|never|any)\s+|n't\s+)\b(?:add|adds|added|adding|create|creates|created|creating|new|generate|generates|generated|write|writes|apply|applies|applied|run|runs)\s+(?:an?\s+|the\s+)?(?:new\s+)?(?:ef\s+(?:core\s+)?|database\s+|db\s+|sql\s+)?migrations?\b/i;
// A changed source file that IS a migration, wherever it lives: a migration CLASS, not a mention of one
// (this very file names these types; a comment or a string must not make a change look like a migration).
const MIGRATION_CODE = /\bclass\s+\w+\s*:\s*Migration\b|\(\s*MigrationBuilder\s+\w+\s*\)|\bclass\s+\w+\s+extends\s+Migration\b|<\s*ActiveRecord::Migration\b|\bclass\s+\w+\s*\(\s*migrations\.Migration\s*\)|\bclass\s+\w+\s+implements\s+MigrationInterface\b/;
const CODE_FILE = /\.(cs|vb|fs|ts|js|mjs|cjs|py|rb|php|java|kt|go)$/i;
// The PDLC's own files are never the change's application code.
const PDLC_OWN = /^(\.pdlc|\.claude|\.cursor|\.opencode|\.codex|\.agents|openspec)\//;
const HEADING = /^(#{2,4})\s*(rollback(\s+plan|\s+strategy)?|migration\s+plan|deploy(ment)?\b[^\n]*rollback|rollback\b[^\n]*)\s*$/im;
const UNDO = /\b(roll(ing|ed)?\s*-?back|revert|down\s+migration|down\(\)|migrate\s+(down|to)\b|database\s+update\s+\S+|restore|backup|snapshot|feature\s+flag|toggle\s+off|disable|undo|previous\s+(version|release|build)|re-?deploy|blue.?green|swap\s+slots?)\b/i;
const PLACEHOLDER = /^\s*(n\/?a|none|tbd|todo|not\s+applicable|no\s+rollback(\s+needed)?|-+|\.+)\s*\.?\s*$/i;

function policy() {
  const out = { mode: 'enforce', rehearsal: 'optional', paths: [] };
  const p = path.join(REPO, '.pdlc', 'agent-policy.yaml');
  if (!fs.existsSync(p)) return out;
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => /^rollback:\s*(#.*)?$/.test(l));
  if (start === -1) return out;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]) && !lines[i].startsWith('#')) break;
    const m = lines[i].replace(/\s+#.*$/, '').match(/^ {2}(mode|rehearsal|paths):\s*(.*)$/);
    if (!m) continue;
    if (m[1] === 'paths') {
      out.paths = m[2].trim().replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    } else out[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function globToRe(g) {
  const s = g.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '\u0001').replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?').replace(/\u0001/g, '.*');
  return new RegExp(`^${s}$`);
}

function git(cmd, cwd = REPO) {
  try { return execSync(`git ${cmd}`, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}
const lines = (s) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** Initialised submodules, recursively: [{ rel: repo-relative path, parent: repo-relative path of its parent ('' = REPO) }]. */
function submodules() {
  const out = [];
  for (const l of lines(git('submodule status --recursive'))) {
    const m = l.match(/^([-+U]?)[0-9a-f]{7,40}\s+(\S+)/);
    if (!m || m[1] === '-') continue;                     // '-' = not initialised: nothing on disk to look at
    out.push(m[2].replace(/\\/g, '/'));
  }
  return out.map((rel) => ({ rel, parent: out.filter((p) => rel.startsWith(`${p}/`)).sort((a, b) => b.length - a.length)[0] || '' }));
}

/** Files changed inside one submodule: uncommitted, untracked, and commits the parent has not recorded yet. */
function submoduleFiles(sub, fresh) {
  const dir = path.join(REPO, sub.rel);
  const out = new Set();
  for (const f of lines(git('diff --name-only HEAD', dir))) if (fresh(`${sub.rel}/${f}`)) out.add(f);
  for (const f of lines(git('ls-files --others --exclude-standard', dir))) if (fresh(`${sub.rel}/${f}`)) out.add(f);
  // Commits made inside the submodule that the parent repo has not recorded (its gitlink still points earlier).
  const name = sub.parent ? sub.rel.slice(sub.parent.length + 1) : sub.rel;
  const recorded = (git(`ls-tree HEAD -- "${name}"`, path.join(REPO, sub.parent)).match(/\b([0-9a-f]{40})\b/) || [])[1];
  const head = git('rev-parse HEAD', dir).trim();
  if (recorded && head && recorded !== head) for (const f of lines(git(`diff --name-only ${recorded} ${head}`, dir))) out.add(f);
  return [...out].map((f) => `${sub.rel}/${f}`);
}

function changedFiles(changeRoot) {
  const files = new Set();
  // Working-tree files count only if touched since the change was created: a busy tree full of older,
  // unrelated SQL or pipeline edits must not make every change look like a migration.
  let since = 0;
  try {
    const created = (fs.readFileSync(path.join(changeRoot, '.openspec.yaml'), 'utf8').match(/created:\s*(\d{4}-\d{2}-\d{2})/) || [])[1];
    if (created) since = Date.parse(`${created}T00:00:00`) - 24 * 3600 * 1000;
  } catch { /* no metadata: count everything */ }
  const fresh = (f) => { try { return fs.statSync(path.join(REPO, f)).mtimeMs >= since; } catch { return true; } };   // deleted = changed
  for (const l of git('diff --name-only HEAD').split(/\r?\n/)) if (l.trim() && fresh(l.trim())) files.add(l.trim());
  for (const l of git('ls-files --others --exclude-standard').split(/\r?\n/)) if (l.trim() && fresh(l.trim())) files.add(l.trim());
  // The parent repo shows a changed submodule as ONE line (its path); the files that changed are inside it.
  const subs = submodules();
  for (const s of subs) { files.delete(s.rel); for (const f of submoduleFiles(s, fresh)) files.add(f); }
  const tasks = path.join(changeRoot, 'tasks.md');
  if (fs.existsSync(tasks)) {
    for (const m of fs.readFileSync(tasks, 'utf8').matchAll(/`([^`\s]+\.[A-Za-z0-9]+|[^`\s]*\/[^`\s]*)`/g)) files.add(m[1]);
  }
  // The change's own planning files are not the change's code.
  // Nor is an extracted PDLC install / upgrade package, or a third-party vendor folder.
  return [...files].map((f) => f.replace(/\\/g, '/')).filter((f) => !f.startsWith('openspec/'))
    .filter((f) => !/^pdlc-(setup|upgrade)-v[^/]+\//.test(f) && !/(^|\/)(node_modules|\.scannerwork)\//.test(f));
}

function sections(text) {
  const out = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(HEADING);
    if (!h) continue;
    const level = h[1].length;
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      const n = lines[j].match(/^(#{1,6})\s/);
      if (n && n[1].length <= level) break;
      body.push(lines[j]);
    }
    out.push({ heading: lines[i].trim(), body: body.join('\n').replace(/<!--[\s\S]*?-->/g, '').trim() });
  }
  return out;
}

function main() {
  const change = process.argv[2];
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) {
    console.error('usage: node .pdlc/rollback-gate.cjs <change>');
    process.exit(2);
  }
  const changeRoot = path.join(REPO, 'openspec', 'changes', change);
  if (!fs.existsSync(changeRoot)) { console.error(`could not run: openspec/changes/${change} not found`); process.exit(2); }
  try { require('./pdlc-log.cjs').logGateOnExit(process.cwd(), change, 'rollback', '.rollback-gate-result'); } catch { /* run logger absent */ }
  const pol = policy();
  const resultFile = path.join(changeRoot, '.rollback-gate-result');
  const write = (s) => fs.writeFileSync(resultFile, s + '\n', 'utf8');

  if (pol.mode === 'off') { console.log('Rollback gate: rollback.mode is off - not checked'); process.exit(0); }

  const specFiles = [];
  const walk = (d) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.md$/i.test(e.name)) specFiles.push(p); } } catch { /* no specs */ } };
  walk(path.join(changeRoot, 'specs'));
  const artifacts = [...['design.md', 'proposal.md', 'tasks.md'].map((f) => path.join(changeRoot, f)), ...specFiles]
    .filter((p) => fs.existsSync(p))
    .map((p) => ({ f: path.relative(changeRoot, p).replace(/\\/g, '/'), p, text: fs.readFileSync(p, 'utf8') }));

  const patterns = [...DEFAULT_PATHS, ...pol.paths].map(globToRe);
  const changed = changedFiles(changeRoot);
  const hits = changed.filter((f) => patterns.some((re) => re.test(f.toLowerCase())));
  const codeHits = changed.filter((f) => !hits.includes(f) && CODE_FILE.test(f) && !PDLC_OWN.test(f)).filter((f) => {
    try { const p = path.join(REPO, f); return fs.statSync(p).size < 512 * 1024 && MIGRATION_CODE.test(fs.readFileSync(p, 'utf8')); } catch { return false; }
  });
  // Template guidance lives in HTML comments; it must never be read as the change describing a migration.
  const prose = (t) => t.replace(/<!--[\s\S]*?-->/g, '').replace(HEADING, '');
  const stated = artifacts.filter((a) => ARTIFACT_TRIGGER.test(prose(a.text)) || MIGRATION_VERB.test(prose(a.text)));
  const triggers = [...hits.slice(0, 8).map((f) => `touches ${f}`), ...codeHits.slice(0, 4).map((f) => `${f} is a database migration`),
    ...stated.map((a) => `${a.f} describes a schema/data migration`)];

  if (!triggers.length) {
    console.log(`Rollback gate - ${change}: NOT-APPLICABLE (no migration, schema or deployment file in this change)`);
    write('NOT-APPLICABLE');
    process.exit(0);
  }

  const failures = [];
  const candidates = artifacts.flatMap((a) => sections(a.text).map((s) => ({ ...s, f: a.f })));
  const good = candidates.filter((s) => !PLACEHOLDER.test(s.body) && s.body.split(/\s+/).filter(Boolean).length >= 15 && UNDO.test(s.body));
  if (!candidates.length) {
    failures.push('no "Rollback" / "Migration Plan" section in design.md, proposal.md, tasks.md or a spec - add a "## Rollback" section saying how to undo this change (e.g. the down migration and the command that runs it)');
  } else if (!good.length) {
    const why = candidates.map((s) => `${s.f} "${s.heading.replace(/^#+\s*/, '')}" is ${!s.body || PLACEHOLDER.test(s.body) ? 'empty or a placeholder' : s.body.split(/\s+/).filter(Boolean).length < 15 ? 'too short to be a plan' : 'missing an undo action (roll back, revert, down migration, restore, feature flag...)'}`);
    failures.push(...why);
  } else if (pol.rehearsal === 'required' && !good.some((s) => /^\s*[-*]?\s*\**rehearsed\**\s*:\s*\S.{10,}/im.test(s.body))) {
    failures.push('rollback.rehearsal is required, but no rollback section has a "Rehearsed:" line saying when and how it was exercised');
  }

  const head = `Rollback gate - ${change}: required (${triggers.join('; ')})`;
  if (failures.length) {
    const verdict = pol.mode === 'report' ? 'FAIL (report-only)' : 'FAIL';
    console.log([head, ...failures.map((f) => `  FAIL: ${f}`), verdict].join('\n'));
    write(`${verdict}: ${failures.join('; ')}`);
    process.exit(pol.mode === 'report' ? 0 : 1);
  }
  const how = pol.rehearsal === 'required' ? 'rehearsed' : 'checked, not rehearsed';
  console.log(`${head}\n  ok: ${good[0].f} "${good[0].heading.replace(/^#+\s*/, '')}" (${how})\nPASS`);
  write(`PASS (${how})`);
  process.exit(0);
}

module.exports = {};
if (require.main === module) main();
