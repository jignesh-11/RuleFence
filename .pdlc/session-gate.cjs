#!/usr/bin/env node
/**
 * session-gate.cjs - each PDLC phase starts in its own session (Claude Code PreToolUse hook on the Skill tool).
 *
 * Why: a session re-sends its whole history on every step. The 3.9.1 pilot ran propose, apply, verify and archive
 * in ONE session: its context peaked at 423,635 tokens and the cycle used 108 million tokens, against about 12.5
 * million for the same intent-driven cycle with one session per phase. A fresh session per phase is the single
 * biggest saving available, so it is a rule, enforced by the client rather than left to the assistant.
 *
 * What it does: when the session is about to run a LIFECYCLE skill, it reads this session's transcript and refuses
 * (exit 2) if the session already ran a lifecycle skill of a DIFFERENT phase. Phases:
 *   plan    - propose, new, ff, continue   (one planning phase; new -> continue -> ff in one session is fine)
 *   bug     - the bug lane (plans and implements in one go, so apply may follow it in the same session)
 *   apply   - apply
 *   verify  - verify       (verify -> fix -> verify again in the same session is fine: same phase)
 *   archive - archive, bulk-archive
 * Every other skill (code review, sync, QA, scenario-test, explore, ...) is ignored: they run inside a phase.
 *
 * Off switch (project-wide, committed, reviewable): `workflow.phase_requires_new_session: false` in
 * .pdlc/agent-policy.yaml. There is no per-run override. On any internal error the gate lets the call through:
 * a broken check must never block work.
 *
 * Cursor, OpenCode and Codex have no hooks; the same rule is stated in the apply, verify and archive skills.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const FAMILY = {
  propose: 'plan', new: 'plan', ff: 'plan', continue: 'plan', bug: 'bug',
  apply: 'apply', verify: 'verify', archive: 'archive', 'bulk-archive': 'archive',
};
// openspec-apply-change / opsx:apply / opsx-apply -> apply
const familyOf = (name) => FAMILY[String(name || '').toLowerCase().replace(/^\//, '').replace(/^openspec-|^opsx[:-]/, '').replace(/-change$/, '')] || null;
const ALLOWED_BEFORE = { apply: new Set(['bug']) };
const COMMAND = { plan: 'propose', bug: 'bug', apply: 'apply', verify: 'verify', archive: 'archive' };

function policyOff(repo) {
  try {
    const lines = fs.readFileSync(path.join(repo, '.pdlc', 'agent-policy.yaml'), 'utf8').split(/\r?\n/);
    const start = lines.findIndex((l) => /^workflow:\s*(#.*)?$/.test(l));
    if (start === -1) return false;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^\S/.test(lines[i]) && !lines[i].trim().startsWith('#')) break;
      const m = lines[i].match(/^ {2}phase_requires_new_session:\s*["']?(\w+)/);
      if (m) return m[1].toLowerCase() === 'false';
    }
  } catch { /* no policy: rule on */ }
  return false;
}

/** Lifecycle phases this session already ran, in order, with what started each (skill or typed command). */
function earlierPhases(transcript, currentToolUseId) {
  const seen = [];
  for (const line of fs.readFileSync(transcript, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (!e.message) continue;
    if (e.type === 'user' && typeof e.message.content === 'string') {
      const m = e.message.content.match(/<command-name>\/?((?:opsx[:-]|openspec-)[^<\s]+)<\/command-name>/);
      const f = m && familyOf(m[1]);
      if (f) seen.push({ family: f, how: `/${m[1]}` });
    }
    if (e.type === 'assistant' && Array.isArray(e.message.content)) {
      for (const c of e.message.content) {
        if (c.type !== 'tool_use' || c.name !== 'Skill' || c.id === currentToolUseId) continue;
        const f = familyOf(c.input && c.input.skill);
        if (f) seen.push({ family: f, how: String(c.input.skill) });
      }
    }
  }
  return seen;
}

function main() {
  let h;
  try { h = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  if (h.tool_name !== 'Skill') process.exit(0);
  const incoming = familyOf(h.tool_input && h.tool_input.skill);
  if (!incoming) process.exit(0);
  const repo = process.env.CLAUDE_PROJECT_DIR || h.cwd || process.cwd();
  if (policyOff(repo)) process.exit(0);
  if (!h.transcript_path || !fs.existsSync(h.transcript_path)) process.exit(0);

  let seen;
  try { seen = earlierPhases(h.transcript_path, h.tool_use_id); } catch { process.exit(0); }
  const allowed = ALLOWED_BEFORE[incoming] || new Set();
  const other = seen.filter((s) => s.family !== incoming && !allowed.has(s.family));
  if (!other.length) process.exit(0);

  const ran = [...new Set(other.map((s) => COMMAND[s.family]))].join(', ');
  const args = String((h.tool_input && h.tool_input.args) || '').trim();
  process.stderr.write(
    `PDLC session gate: ${COMMAND[incoming]} must start in a NEW session. This session already ran: ${ran}.\n` +
    'Each PDLC phase (propose, apply, verify, archive) runs in its own session: one session re-sends its whole history ' +
    'on every step, which multiplies token use (a pilot cycle in one session used about 8x the tokens).\n' +
    `Open a new session and run /opsx:${COMMAND[incoming]}${args ? ` ${args.split(/\s+/)[0]}` : ' <change>'} there. ` +
    'Do not work around this by doing the phase\'s steps by hand in this session.\n' +
    '(Project-wide off switch: workflow.phase_requires_new_session: false in .pdlc/agent-policy.yaml.)\n');
  process.exit(2);
}

if (require.main === module) main();
module.exports = { familyOf, earlierPhases, policyOff };
