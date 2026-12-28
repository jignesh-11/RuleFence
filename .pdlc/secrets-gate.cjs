#!/usr/bin/env node
/**
 * secrets-gate.cjs - no credential ships inside a change.
 *
 * Until 3.9 the only secrets check was the AI's own code review - a judgement, not a scan. This script
 * scans the files THIS change touched, deterministically, at verify:
 *   - with gitleaks when it is on PATH (the full rule set; `secrets.engine: gitleaks` makes it mandatory);
 *   - otherwise with a built-in set of high-confidence patterns (cloud keys, tokens, private keys,
 *     credential-bearing connection strings). Fewer rules than gitleaks, and the result says which ran.
 * A secret's VALUE is never printed, logged or written - only file, line, rule and a 4-character prefix.
 *
 * Scope: working-tree changes and untracked files touched since the change was created (the same scope
 * as verify's code review), plus the change's own planning artifacts - a key pasted into a proposal is
 * published to the task backend and the archive just as surely as one in code.
 * In a TRACKED file only the lines this change added are judged (git diff against HEAD; an edited, copied or
 * moved line counts as added). New files and the change's artifacts are judged in full. A line that was
 * already in the file is not this change's doing: the 3.9 pilot's verify failed on an old docs line it never
 * touched. Secrets that already exist are found by the one-time baseline scan (--full) and the CI scan.
 *
 * Allow a known false positive with `pdlc-secrets-allow` (or gitleaks' `gitleaks:allow`) on that line, or
 * list file globs in `secrets.allow`. Never allow a real credential: remove it and rotate it.
 *
 * Writes <changeRoot>/.secrets-gate-result: PASS (<engine>) | FAIL: <findings> . Never hand-written.
 * Usage: node .pdlc/secrets-gate.cjs <change>    Exit 0 = PASS, 1 = FAIL, 2 = could not run.
 *        node .pdlc/secrets-gate.cjs --full      One-time BASELINE scan of the whole working tree (run by the
 *        install / upgrade prompts). Report-only: lists file, line and rule, never a value; writes no result
 *        file and never fails. Git history is the CI scan's job (see TEST-SETUP-GUIDE.md).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, spawnSync } = require('child_process');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const ALLOW_MARK = /pdlc-secrets-allow|gitleaks:allow/;
const SKIP_EXT = /\.(png|jpe?g|gif|ico|bmp|webp|pdf|zip|gz|7z|dll|exe|pdb|so|dylib|woff2?|ttf|eot|mp4|mp3|lock)$/i;
const MAX_BYTES = 2 * 1024 * 1024;
// Content the PDLC ships: its skills document secret FORMATS with examples (a private-key header, a connection
// string). Right after an upgrade those files are changed in the working tree (the upgrade is not committed for
// you), and scanning them failed the next verify on the PDLC's own documentation. A tool's settings.json is NOT
// excluded: that is where a pasted token really ends up.
// Also the extracted install / upgrade package itself (its payload holds the same examples) and third-party
// vendor folders - the first company upgrade's baseline listed 14 such hits out of 25.
const PDLC_SHIPPED = /^(\.pdlc\/|\.(claude|cursor|opencode|codex|agents)\/(skills|commands|agents)\/|pdlc-(setup|upgrade)-v[^/]+\/)|(^|\/)(node_modules|\.scannerwork)\//;
// Values that are obviously not a real secret in an assignment.
const PLACEHOLDER = /^(\*+|x+|\.+|<[^>]*>|\{[^}]*\}|\$\{[^}]*\}|\$\([^)]*\)|%[^%]*%|changeme|change_me|password|secret|your[_-]?\w*|example\w*|dummy\w*|test\w*|sample\w*|placeholder|redacted|null|none|empty|todo|tbd)$/i;

const RULES = [
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: 'aws-access-key-id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})\b/ },
  { id: 'gitlab-token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'stripe-live-key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'azure-devops-pat', re: /\b[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}\b/ },
  { id: 'azure-storage-key', re: /AccountKey=[A-Za-z0-9+/]{40,}={0,2}/ },
  { id: 'azure-sas-signature', re: /[?&]sig=[A-Za-z0-9%+/]{30,}={0,2}/ },
  { id: 'openai-or-anthropic-key', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  {
    id: 'connection-string-password',
    re: /\b(?:password|pwd)\s*=\s*([^;'"\s<>{}]{6,})/i,
    value: 1,
  },
  {
    id: 'credential-assignment',
    re: /["']?\b(?:api[_-]?key|apikey|secret|client[_-]?secret|access[_-]?token|auth[_-]?token|token|passwd|password)\b["']?\s*[:=]\s*["']([A-Za-z0-9/+_.=-]{16,})["']/i,
    value: 1,
    entropy: 3.5,
    identifier: true,
  },
];
// A code NAME, not a secret: "AdminInvalidPassword", "passwordRequiresDigit", "INVALID_PASSWORD". Only the
// generic credential-assignment rule uses it (the vendor-specific rules have exact formats). Trade-off, stated:
// a hard-coded passphrase written as words in PascalCase would pass here too - gitleaks and the CI scan remain.
const IDENTIFIER = /^(?:[A-Z][a-z]+){2,}$|^[a-z]+(?:[A-Z][a-z]+)+$|^[A-Z]+(?:_[A-Z]+)+$|^[a-z]+(?:_[a-z]+)+$/;

function entropy(s) {
  const f = {};
  for (const c of s) f[c] = (f[c] || 0) + 1;
  return Object.values(f).reduce((h, n) => h - (n / s.length) * Math.log2(n / s.length), 0);
}

function policy() {
  const out = { mode: 'enforce', engine: 'auto', allow: [] };
  const p = path.join(REPO, '.pdlc', 'agent-policy.yaml');
  if (!fs.existsSync(p)) return out;
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => /^secrets:\s*(#.*)?$/.test(l));
  if (start === -1) return out;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]) && !lines[i].startsWith('#')) break;
    const m = lines[i].replace(/\s+#.*$/, '').match(/^ {2}(mode|engine|allow):\s*(.*)$/);
    if (!m) continue;
    if (m[1] === 'allow') out.allow = m[2].trim().replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    else out[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
  }
  return out;
}

function globToRe(g) {
  const s = g.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '\u0001').replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?').replace(/\u0001/g, '.*');
  return new RegExp(`^${s}$`);
}

function git(cmd) {
  try { return execSync(`git ${cmd}`, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

// N6 (3.11): a git-ignored DEV file (a local .env, a backup, a scratch file) is never committed, so it cannot leak
// a PUBLISHED secret - do not scan it (the gate's whole purpose is published secrets). A TRACKED file is published
// even when it matches an ignore rule, so it is never skipped here.
// 3.14: the same reasoning for a canonical LOCAL-ONLY file a team often forgets to git-ignore - ASP.NET's
// launchSettings.json / appsettings.Development.json (local connection strings) and VS *.user files - but ONLY while
// it is UNTRACKED (not committed, so not published; a committed one is still scanned). Removes the recurring
// launchSettings.json false-positive developers were waiving by hand, with no config.
const LOCAL_ONLY = /(^|\/)(launchSettings\.json|appsettings\.Development\.json|appsettings\.[^/]*\.local\.json)$|\.user$/i;
const ignoredCache = {};
function ignoredDevFile(rel) {
  if (rel in ignoredCache) return ignoredCache[rel];
  const ignored = Boolean(git(`check-ignore -- "${rel}"`).trim());
  const tracked = Boolean(git(`ls-files -- "${rel}"`).trim());
  return (ignoredCache[rel] = (ignored || LOCAL_ONLY.test(rel)) && !tracked);
}

function scope(changeRoot, allow) {
  let since = 0;
  try {
    const created = (fs.readFileSync(path.join(changeRoot, '.openspec.yaml'), 'utf8').match(/created:\s*(\d{4}-\d{2}-\d{2})/) || [])[1];
    if (created) since = Date.parse(`${created}T00:00:00`) - 24 * 3600 * 1000;
  } catch { /* scan everything changed */ }
  const files = new Set();
  const add = (f) => {
    const rel = f.trim().replace(/\\/g, '/');
    if (!rel) return;
    const abs = path.join(REPO, rel);
    let st;
    try { st = fs.statSync(abs); } catch { return; }            // deleted: nothing left to leak
    if (!st.isFile() || st.size > MAX_BYTES || SKIP_EXT.test(rel) || st.mtimeMs < since || PDLC_SHIPPED.test(rel)) return;
    if (allow.some((re) => re.test(rel.toLowerCase()))) return;
    if (ignoredDevFile(rel)) return;                           // N6: a git-ignored, untracked dev file is never published
    files.add(rel);
  };
  git('diff --name-only HEAD').split(/\r?\n/).forEach(add);
  git('ls-files --others --exclude-standard').split(/\r?\n/).forEach(add);
  // The change's own artifacts, whatever their age - except the gates' generated evidence files.
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (!/^\.(skills-executed|[a-z-]+-result)$/.test(e.name)) {
        const rel = path.relative(REPO, p).replace(/\\/g, '/');
        if (!allow.some((re) => re.test(rel.toLowerCase())) && !SKIP_EXT.test(rel) && !ignoredDevFile(rel)) files.add(rel);
      }
    }
  };
  walk(changeRoot);
  return [...files];
}

/** Line numbers this change added to a TRACKED file (git diff against HEAD). null = judge every line. */
function addedLines(rel, changeRel) {
  if (rel.startsWith(`${changeRel}/`)) return null;                 // the change's own artifacts: all of it
  if (!git(`ls-files -- "${rel}"`).trim()) return null;              // new / untracked file: all of it
  const out = new Set();
  for (const m of git(`diff -U0 HEAD -- "${rel}"`).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]); const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) out.add(start + i);
  }
  return out;
}

const redact = (v) => `${String(v).slice(0, 4)}…(${String(v).length} chars)`;

function builtin(files, linesOf = () => null) {
  const findings = [];
  for (const rel of files) {
    let text;
    try { text = fs.readFileSync(path.join(REPO, rel), 'utf8'); } catch { continue; }
    if (text.includes('\u0000')) continue;                         // binary
    const only = linesOf(rel);
    text.split(/\r?\n/).forEach((line, i) => {
      if (only && !only.has(i + 1)) return;
      if (ALLOW_MARK.test(line)) return;
      for (const r of RULES) {
        const m = line.match(r.re);
        if (!m) continue;
        const value = r.value ? m[r.value] : m[0];
        if (r.value && PLACEHOLDER.test(value)) continue;
        if (r.entropy && entropy(value) < r.entropy) continue;
        if (r.identifier && IDENTIFIER.test(value)) continue;
        findings.push({ file: rel, line: i + 1, rule: r.id, preview: redact(value) });
        break;
      }
    });
  }
  return findings;
}

function gitleaks(files) {
  const probe = spawnSync('gitleaks', ['version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (probe.status !== 0) return null;
  // Scan a copy of exactly the in-scope files, so pre-existing secrets elsewhere in the repo do not
  // fail this change (they are a different problem, for a full-repo scan in CI).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdlc-secrets-'));
  try {
    for (const rel of files) {
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(REPO, rel), dst);
    }
    const report = path.join(os.tmpdir(), `pdlc-gitleaks-${process.pid}.json`);
    const common = ['--report-format', 'json', '--report-path', report, '--exit-code', '3', '--redact', '--no-banner'];
    let r = spawnSync('gitleaks', ['dir', tmp, ...common], { encoding: 'utf8', shell: process.platform === 'win32' });
    if (r.status !== 0 && r.status !== 3) {                     // gitleaks < 8.19 has no `dir`
      r = spawnSync('gitleaks', ['detect', '--no-git', '--source', tmp, ...common], { encoding: 'utf8', shell: process.platform === 'win32' });
    }
    if (r.status !== 0 && r.status !== 3) return { error: `gitleaks exited ${r.status}` };
    let raw = [];
    try { raw = JSON.parse(fs.readFileSync(report, 'utf8')); } catch { raw = []; }
    try { fs.rmSync(report); } catch { /* ignore */ }
    return raw.map((f) => ({
      file: path.relative(tmp, path.resolve(tmp, f.File || '')).replace(/\\/g, '/'),
      line: f.StartLine, rule: f.RuleID, preview: 'redacted by gitleaks',
    })).filter((f) => {
      let line = '';
      try { line = fs.readFileSync(path.join(REPO, f.file), 'utf8').split(/\r?\n/)[f.line - 1] || ''; } catch { /* ignore */ }
      return !ALLOW_MARK.test(line);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** --full: one-time baseline scan of the whole working tree. Report-only, never fails, writes nothing. */
function fullScan() {
  const pol = policy();
  const allow = pol.allow.map(globToRe);
  const files = [...new Set([...git('ls-files').split(/\r?\n/), ...git('ls-files --others --exclude-standard').split(/\r?\n/)])]
    .map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean)
    .filter((rel) => !SKIP_EXT.test(rel) && !allow.some((re) => re.test(rel.toLowerCase())) && !PDLC_SHIPPED.test(rel))
    .filter((rel) => { try { const st = fs.statSync(path.join(REPO, rel)); return st.isFile() && st.size <= MAX_BYTES; } catch { return false; } });
  let engine = 'built-in patterns'; let findings = null;
  if (pol.engine !== 'builtin') { const g = gitleaks(files); if (g && !g.error) { findings = g; engine = 'gitleaks'; } }
  if (!findings) findings = builtin(files);
  console.log(`Secrets baseline scan (one-time, report-only): ${files.length} file(s) in the working tree scanned with ${engine} - ` +
    `${findings.length ? `${findings.length} possible secret(s)` : 'nothing found'}.`);
  for (const f of findings) console.log(`  FOUND: ${f.file}:${f.line} ${f.rule} [${f.preview}]`);
  if (findings.length) {
    console.log('For each real credential: remove it, ROTATE it (it may already be in git history, backups or a task backend),\n' +
      'and load it from configuration or a secret store. For a false positive: add pdlc-secrets-allow on that line or the\n' +
      'file to secrets.allow in .pdlc/agent-policy.yaml.');
  }
  console.log('This scan does not read git history. Set up the CI history scan once (TEST-SETUP-GUIDE.md, "Secrets").');
  process.exit(0);
}

function main() {
  if (process.argv[2] === '--full') return fullScan();
  const change = process.argv[2];
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) {
    console.error('usage: node .pdlc/secrets-gate.cjs <change>');
    process.exit(2);
  }
  const changeRoot = path.join(REPO, 'openspec', 'changes', change);
  if (!fs.existsSync(changeRoot)) { console.error(`could not run: openspec/changes/${change} not found`); process.exit(2); }
  try { require('./pdlc-log.cjs').logGateOnExit(process.cwd(), change, 'secrets', '.secrets-gate-result'); } catch { /* run logger absent */ }
  const pol = policy();
  if (pol.mode === 'off') { console.log('Secrets gate: secrets.mode is off - not scanned'); process.exit(0); }
  const resultFile = path.join(changeRoot, '.secrets-gate-result');

  const files = scope(changeRoot, pol.allow.map(globToRe));
  const changeRel = path.relative(REPO, changeRoot).replace(/\\/g, '/');
  const lineCache = {};
  const linesOf = (rel) => (rel in lineCache ? lineCache[rel] : (lineCache[rel] = addedLines(rel, changeRel)));
  let engine = 'built-in patterns';
  let findings = null;
  if (pol.engine !== 'builtin') {
    const g = gitleaks(files);
    if (g && !g.error) { findings = g.filter((f) => { const only = linesOf(f.file); return !only || only.has(f.line); }); engine = 'gitleaks'; }
    else if (g && g.error) { console.error(`Secrets gate: ${g.error}`); process.exit(2); }
    else if (pol.engine === 'gitleaks') {
      fs.writeFileSync(resultFile, 'FAIL: secrets.engine is gitleaks but gitleaks is not installed\n', 'utf8');
      console.log('Secrets gate: secrets.engine is gitleaks but gitleaks is not on PATH - install it (https://github.com/gitleaks/gitleaks) or set engine: auto\nFAIL');
      process.exit(1);
    }
  }
  if (!findings) findings = builtin(files, linesOf);

  const head = `Secrets gate - ${change}: ${files.length} file(s) scanned with ${engine} (lines this change added; new files and the change's artifacts in full)`;
  if (!findings.length) {
    console.log(`${head}\nPASS`);
    fs.writeFileSync(resultFile, `PASS (${engine})\n`, 'utf8');
    process.exit(0);
  }
  const lines = findings.map((f) => `${f.file}:${f.line} ${f.rule} [${f.preview}]`);
  const verdict = pol.mode === 'report' ? 'FAIL (report-only)' : 'FAIL';
  console.log([head, ...lines.map((l) => `  FOUND: ${l}`), verdict,
    'Remove each credential from the change and ROTATE it - assume anything written to disk may already be in',
    'a commit, a backup or the task backend. Load it from configuration or a secret store instead.',
    'If a finding is NOT a secret (a false positive): put `pdlc-secrets-allow` anywhere on that line - in a code',
    'comment, or in Markdown as <!-- pdlc-secrets-allow --> inside the line (in a table, inside the last cell, so the',
    'table keeps its columns) - or add the file to secrets.allow in .pdlc/agent-policy.yaml.'].join('\n'));
  fs.writeFileSync(resultFile, `${verdict}: ${lines.join('; ')}\n`, 'utf8');
  process.exit(pol.mode === 'report' ? 0 : 1);
}

module.exports = { RULES };
if (require.main === module) main();
