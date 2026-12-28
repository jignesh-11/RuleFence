#!/usr/bin/env node
/**
 * pdlc-pretool-hook.cjs - Antigravity (agy) CLI PreToolUse adapter for PDLC gates.
 *
 * Reads Antigravity's camelCase PreToolUse JSON payload on stdin and emits strict protojson on stdout:
 *   { "decision": "allow" }   or   { "decision": "deny", "reason": "..." }
 * ALWAYS exits 0: Antigravity treats non-zero exits on workspace PreToolUse hooks as errors and fails open,
 * so blocking a tool call requires exit 0 with {"decision":"deny","reason":"..."}.
 *
 * Modes (argv[2]):
 *   skills-gate   - blocks creating plan files for an uncreated change, and blocks the first write of
 *                   tasks.md until its prerequisite artifacts and mandated skills have run.
 *   session-gate  - blocks reading a PDLC lifecycle skill belonging to a different phase than one that
 *                   already ran in this conversation (one fresh session per phase).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const norm = (p) => String(p || '').replace(/\\/g, '/');

function respond(decision, reason) {
  const out = reason ? { decision, reason } : { decision };
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

function findRepoRoot(startDir) {
  let d = path.resolve(startDir || process.cwd());
  for (;;) {
    if (fs.existsSync(path.join(d, 'openspec')) && fs.existsSync(path.join(d, '.pdlc'))) return d;
    const parent = path.dirname(d);
    if (parent === d) return path.resolve(startDir || process.cwd());
    d = parent;
  }
}

function readInput() {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function openspecJson(repo, args) {
  const out = execSync(`openspec ${args} --json`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out.slice(out.indexOf('{')));
}

function handleSkillsGate(payload, repo) {
  const tc = payload.toolCall || {};
  const args = tc.args || {};
  const rawFile = args.Path || args.file_path || args.TargetFile;
  if (!rawFile) return respond('allow');
  const file = norm(path.resolve(payload.cwd || repo, String(rawFile)));
  const a = file.match(/\/openspec\/changes\/([^/]+)\/(proposal\.md|design\.md|adr\.md|tasks\.md|specs\/.+\.md)$/);
  if (!a || a[1] === 'archive' || !CHANGE_RE.test(a[1])) return respond('allow');

  const change = a[1];
  const artifact = a[2];
  const changeRoot = path.join(repo, 'openspec', 'changes', change);

  let skillsGate;
  try { skillsGate = require(path.join(repo, '.pdlc', 'skills-gate.cjs')); } catch { return respond('allow'); }
  const policy = skillsGate.loadPolicy ? skillsGate.loadPolicy(repo) : null;
  if (!policy || policy.mode === 'off') return respond('allow');

  if (!fs.existsSync(changeRoot)) {
    return respond(
      'deny',
      `PDLC skills gate blocked ${artifact}: change "${change}" was never created. Create it through the PDLC first (openspec-new-change / openspec-propose, which runs \`openspec new change\`), then write its artifacts.`
    );
  }

  // Only enforce skill audit on the FIRST write of tasks.md.
  if (artifact !== 'tasks.md') return respond('allow');
  if (fs.existsSync(path.join(changeRoot, 'tasks.md'))) return respond('allow');

  try {
    const st = openspecJson(repo, `status --change "${change}"`);
    const t = (st.artifacts || []).find((x) => x.id === 'tasks' || x.outputPath === 'tasks.md');
    if (t && t.status === 'blocked') {
      return respond(
        'deny',
        `PDLC skills gate blocked tasks.md: schema (${st.schemaName}) says tasks comes after ${(t.missingDeps || t.requires || []).join(', ')}, which do not exist yet. Create those artifacts first through their skills, then write tasks.md.`
      );
    }
  } catch { /* CLI unavailable: fall through to skills check */ }

  let res;
  const started = Date.now();
  try {
    res = skillsGate.run({ repo, change, phase: 'propose', hookTranscript: payload.transcriptPath || null, write: true });
  } catch {
    return respond('allow');
  }
  if (res && res.verdict === 'FAIL') {
    try {
      require(path.join(repo, '.pdlc', 'pdlc-log.cjs')).gateResult(repo, change, 'skills-audit', 'fail', {
        duration_s: Math.round((Date.now() - started) / 1000),
      });
    } catch { /* logger optional */ }
    return respond(
      'deny',
      `PDLC skills gate blocked tasks.md: the plan is not complete until its mandated skills have run.\n${res.text}\nRun each missing skill (and its pinned role) now, then write tasks.md again.`
    );
  }
  return respond('allow');
}

function unquoteAgyArg(v) {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  return v;
}

function earlierAgyPhases(transcriptPath, familyOf) {
  const seen = [];
  let lines;
  try { lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/); } catch { return seen; }
  for (const line of lines) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type !== 'PLANNER_RESPONSE' || !Array.isArray(e.tool_calls)) continue;
    for (const tc of e.tool_calls) {
      if (!tc || (tc.name !== 'read_file' && tc.name !== 'view_file')) continue;
      const p = norm(unquoteAgyArg((tc.args && (tc.args.Path || tc.args.AbsolutePath)) || ''));
      const m = p.match(/(?:^|\/)\.(?:agents|claude|codex|cursor|opencode)\/skills\/([^/]+)\/SKILL\.md$/i);
      if (!m) continue;
      const f = familyOf(m[1]);
      if (f) seen.push({ family: f, how: m[1] });
    }
  }
  return seen;
}

function handleSessionGate(payload, repo) {
  const tc = payload.toolCall || {};
  const args = tc.args || {};
  const p = norm(args.Path || args.AbsolutePath || '');
  const m = p.match(/(?:^|\/)\.(?:agents|claude|codex|cursor|opencode)\/skills\/([^/]+)\/SKILL\.md$/i);
  if (!m) return respond('allow');

  let sg;
  try { sg = require(path.join(repo, '.pdlc', 'session-gate.cjs')); } catch { return respond('allow'); }
  const incoming = sg.familyOf(m[1]);
  if (!incoming) return respond('allow');
  if (sg.policyOff(repo)) return respond('allow');

  const transcript = payload.transcriptPath;
  if (!transcript || !fs.existsSync(transcript)) return respond('allow');

  const ALLOWED_BEFORE = { apply: new Set(['bug']) };
  const COMMAND = { plan: 'propose', bug: 'bug', apply: 'apply', verify: 'verify', archive: 'archive' };
  const seen = earlierAgyPhases(transcript, sg.familyOf);
  const allowed = ALLOWED_BEFORE[incoming] || new Set();
  const other = seen.filter((s) => s.family !== incoming && !allowed.has(s.family));
  if (!other.length) return respond('allow');

  const ran = [...new Set(other.map((s) => COMMAND[s.family]))].join(', ');
  return respond(
    'deny',
    `PDLC session gate: ${COMMAND[incoming]} must start in a NEW conversation/session. This session already ran: ${ran}.\n` +
      'Each PDLC phase (propose, apply, verify, archive) runs in its own session to prevent context bloat and cross-phase drift.\n' +
      `Start a new agy session and invoke the ${m[1]} skill there. Do not work around this by doing the phase's steps by hand.\n` +
      '(Project-wide off switch: workflow.phase_requires_new_session: false in .pdlc/agent-policy.yaml.)'
  );
}

function main() {
  const mode = process.argv[2] || '';
  const payload = readInput();
  if (!payload || !payload.toolCall) return respond('allow');
  const startDir = payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || path.resolve(__dirname, '../..');
  const repo = findRepoRoot(startDir);

  if (mode === 'skills-gate') return handleSkillsGate(payload, repo);
  if (mode === 'session-gate') return handleSessionGate(payload, repo);
  return respond('allow');
}

try {
  main();
} catch {
  respond('allow');
}
