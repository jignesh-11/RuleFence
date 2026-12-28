#!/usr/bin/env node
/**
 * run-log-rollup.cjs - turn the client's session transcripts into run-log events, after each phase.
 *
 * WHY A ROLLUP, NOT HOOKS. Claude Code's transcript already records, per session: every model turn with its
 * model id and token usage, every tool call and result, subagents with their own transcripts, compactions,
 * interrupts and the slash commands typed. Hooks would add a process spawn per event and still carry no
 * model or token data. So the rollup reads the transcript once per phase and emits DERIVED events only -
 * no prompt, code, command line or tool output is ever copied. Sessions are attributed to a change by the
 * same rules as the skills gate (it reuses that reader), so the two can never disagree.
 *
 * Idempotent: `.run-log-state.json` in the change folder remembers what was already turned into events, so
 * running it again adds only what is new. Other clients keep no transcript; for them only the events the
 * commands and gate scripts write themselves are recorded, and the summary says so.
 *
 * Usage:  node .pdlc/run-log-rollup.cjs <change>             after a phase
 *         node .pdlc/run-log-rollup.cjs <change> --final     at archive: integrity checks, run.end, summary
 *         node .pdlc/run-log-rollup.cjs <change> --summary   just (re)write run-summary.md
 * Silent no-op when features.run_logger is off. Exit 0 always unless the change does not exist (2):
 * the run log is an observer and must never block the PDLC.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./pdlc-log.cjs');

const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const PHASE_OF = {
  propose: 'propose', ff: 'propose', continue: 'propose', new: 'new', apply: 'apply', verify: 'verify',
  archive: 'archive', 'bulk-archive': 'archive', sync: 'sync', explore: 'explore', bug: 'bug',
  regression: 'regression', 'scenario-test': 'scenario-test', 'code-review': 'code-review',
};
// Result files written by the assistant (the script-run gates log themselves when they run).
const AGENT_RESULTS = {
  '.code-review-result': 'code-review', '.adversarial-review-result': 'adversarial-review', '.verify-result': 'verify',
  '.scenario-test-result': 'scenario-test', '.qa-result': 'qa', '.acceptance-result': 'acceptance',
};

let SG = null;
try { SG = require('./skills-gate.cjs'); } catch { /* skills gate absent: no transcript attribution */ }
const realModel = (m) => Boolean(m) && !/^</.test(String(m));
const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
const secs = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
// E22 (3.12): active time drops idle longer than this. A session LEFT OPEN across a long pause (one real story
// read 51h41m active vs 1h52m truly working because two sessions sat open ~24h and ~20h) must not count that idle
// as active. A long build or subagent run is NOT idle - its tool_use -> tool_result interval bridges the gap - so
// only genuinely empty stretches longer than the cap break a session's active span.
const IDLE_CAP_MS = 45 * 60 * 1000;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c.text || (typeof c.content === 'string' ? c.content : '') || '')).join('\n');
  return '';
}

// Error SIGNATURES, not keywords. A failed command's whole output is classified, and output is full of ordinary
// words: the 3.9.1 pilot logged "timeout" for a test run whose code merely contained `timeout` and
// `navigation_timeout_ms`. Each pattern below is a message a tool actually prints when that failure happens.
const SIG = {
  network: /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)\b|getaddrinfo|socket hang up|Could not resolve host|Network is unreachable|Can't reach the API/i,
  timeout: /Command timed out|timed out after \d|\bTimeout (?:of )?\d+ ?ms exceeded|\bTimeoutError\b|\boperation timed out\b|\bExceeded timeout\b/i,
  port: /\bEADDRINUSE\b|address already in use|port \d+ is (?:already )?in use/i,
  locked: /\bEBUSY\b|being used by another process|\bfile is locked\b|\bresource busy or locked\b/i,
  auth: /\b(?:HTTP|status|status code|code)[ :=]*40[13]\b|\b40[13] (?:Unauthori[sz]ed|Forbidden)\b|\bunauthori[sz]ed\b|authentication failed|token (?:has )?expired/i,
};
function errorCategory(text) {
  const t = String(text);
  if (/PDLC skills gate blocked/.test(t)) return 'hook';
  if (/requested permissions|permission (?:to use|denied)|haven't granted|not allowed|was denied/i.test(t)) return 'permission';
  if (SIG.network.test(t)) return 'network';
  if (SIG.timeout.test(t)) return 'timeout';
  if (SIG.port.test(t)) return 'port-in-use';
  if (SIG.locked.test(t)) return 'file-locked';
  if (/command not found|is not recognized|ENOENT|No such file|cannot find module|cannot access/i.test(t)) return 'missing-prereq';
  if (SIG.auth.test(t)) return 'auth';
  if (/\b(?:tests? failed|failing|AssertionError)\b|# fail [1-9]/i.test(t)) return 'test';
  if (/\b(?:error CS\d+|build failed|compilation failed|SyntaxError)/i.test(t)) return 'build';
  if (/\bgit\b/i.test(t) && /fatal:/i.test(t)) return 'git';
  return 'other';
}

/** The executable of a shell command - its first word, path stripped. Never the arguments. */
const SHELL_WORDS = new Set(['for', 'while', 'until', 'if', 'case', 'select', 'function', 'do', 'then', '{', '(', '!', '[[', '[']);
const PREFIX_WORDS = new Set(['time', 'sudo', 'env', 'nohup', 'exec', 'command', 'timeout']);
function exeOf(cmd) {
  // Tokenise respecting quotes, so "C:/Program Files/Git/bin/bash.exe" stays one word.
  const words = String(cmd || '').replace(/^\s*(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/, '').trim().match(/"[^"]*"|'[^']*'|\S+/g) || [];
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || PREFIX_WORDS.has(words[i]) || /^\d+$/.test(words[i]))) i++;
  const w = words[i] || '';
  if (!w) return undefined;
  if (SHELL_WORDS.has(w) || w.startsWith('(')) return 'shell';            // a loop or condition: no single program to name
  return path.basename(w.replace(/^["'(]+|["')]+$/g, '')).replace(/\.(exe|cmd|bat)$/i, '').slice(0, 30) || undefined;
}

function loadState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { seen: {}, sessions: {}, results: {} }; }
}

/* ---------- transcript -> events ------------------------------------------ */
// A session often runs more than one phase (propose, then apply, verify and archive without a new session).
// A phase starts where the user types a PDLC command or the session invokes a LIFECYCLE skill. Helper skills that
// lifecycle skills call themselves (openspec-code-review inside apply, openspec-sync-specs inside archive, ...) do
// not start a phase - otherwise apply would be split into a "code-review" phase.
const LIFECYCLE_SKILL_PHASES = new Set(['propose', 'new', 'apply', 'verify', 'archive', 'bug', 'explore']);
const labelOf = (name) => String(name).replace(/^openspec-|^opsx[:-]/, '').replace(/-change$|-specs$/, '');

function phaseMarks(main) {
  const marks = [];
  for (const e of main) {
    if (!e.timestamp || !e.message) continue;
    if (e.type === 'user' && typeof e.message.content === 'string') {
      const m = e.message.content.match(/<command-name>\/?((?:opsx[:-]|openspec-)[^<\s]+)<\/command-name>/);
      const ph = m && PHASE_OF[labelOf(m[1])];
      if (ph) marks.push([String(e.timestamp), ph]);
    }
    if (e.type === 'assistant' && Array.isArray(e.message.content)) {
      for (const c of e.message.content) {
        if (c.type !== 'tool_use' || c.name !== 'Skill' || !/^(openspec-|opsx:)/.test(String((c.input && c.input.skill) || ''))) continue;
        const ph = PHASE_OF[labelOf(c.input.skill)];
        if (ph && LIFECYCLE_SKILL_PHASES.has(ph)) marks.push([String(e.timestamp), ph]);
      }
    }
  }
  return marks.sort((a, b) => a[0].localeCompare(b[0]));
}

function sessionEvents(repo, change, s, st, required) {
  const out = [];
  const firstPhase = PHASE_OF[s.label] || 'other';
  const marks = phaseMarks(s.mainEvents || []);
  /** The phase that was running at `ts`: the last phase start at or before it. */
  const phaseAt = (ts) => { let p = firstPhase; for (const [t, ph] of marks) { if (t <= String(ts)) p = ph; else break; } return p; };
  // E20 (3.11): one session can work on more than one change in a single worktree. Attribute each moment to the
  // change whose PDLC command was last typed, so one session's events and time are not logged in two changes'
  // run logs. A session with NO change-named command (pure editing) is left whole, as before.
  const changeMarks = [];
  for (const e of (s.mainEvents || [])) {
    if (e.timestamp && e.type === 'user' && typeof (e.message && e.message.content) === 'string') {
      const m = e.message.content.match(/<command-name>\/?(?:opsx[:-]|openspec-)[^<]*<\/command-name>[\s\S]*?<command-args>([\s\S]*?)<\/command-args>/);
      if (m) changeMarks.push([String(e.timestamp), String(m[1] || '').trim().split(/\s+/)[0]]);
    }
  }
  changeMarks.sort((a, b) => a[0].localeCompare(b[0]));
  const changeAt = (ts) => { let c = null; for (const [t, cg] of changeMarks) { if (t <= String(ts)) c = cg; else break; } return c; };
  const ownsAt = (ts) => !changeMarks.length || changeAt(ts) === change;
  const ss = st.sessions[s.id] || (st.sessions[s.id] = { lastTs: '', lastModel: null, edits: {}, cmdErr: {}, retry: {} });
  const once = (key) => { if (st.seen[key]) return false; st.seen[key] = 1; return true; };
  const emit = (event, ts, d, extra = {}) => out.push({ event, ts, d, phase: phaseAt(ts), src: 'transcript', client: 'claude', session_id: s.id, ...extra });

  const main = s.mainEvents || [];
  const subEvents = Object.values(s.subagents || {}).flatMap((a) => a.events || []);
  const all = [...main, ...subEvents].filter((e) => e.timestamp).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  if (!all.length) return out;
  const first = all[0].timestamp;
  if (once(`session.start:${s.id}`)) emit('session.start', first, { source: 'startup' });

  const uses = {};      // tool_use id -> { name, input, ts }
  for (const e of all) {
    if (e.type === 'assistant' && Array.isArray(e.message && e.message.content)) {
      for (const c of e.message.content) if (c.type === 'tool_use') uses[c.id] = { name: c.name, input: c.input || {}, ts: e.timestamp };
    }
  }
  const resultTs = {};  // tool_use id -> { ts, error, text }
  for (const e of all) {
    if (e.type === 'user' && Array.isArray(e.message && e.message.content)) {
      for (const c of e.message.content) if (c.type === 'tool_result') resultTs[c.tool_use_id] = { ts: e.timestamp, error: Boolean(c.is_error), text: textOf(c.content) };
    }
  }

  // E22 (3.12): this session's ACTIVE spans, for run.end's active time. Each event is a point; each tool_use ->
  // tool_result is an interval (so a long build or subagent run stays ONE active block, never read as idle). Merge
  // intervals that overlap or sit within IDLE_CAP of each other; a gap longer than IDLE_CAP is idle and breaks the
  // span, so a session left open across it no longer inflates active time. (Concurrency is de-overlapped in run.end.)
  const intervals = [];
  for (const e of all) { const t = Date.parse(e.timestamp); if (t > 0) intervals.push([t, t]); }
  for (const id of Object.keys(uses)) { const r = resultTs[id]; const a = Date.parse(uses[id].ts); const b = r ? Date.parse(r.ts) : a; if (a > 0 && b >= a) intervals.push([a, b]); }
  intervals.sort((x, y) => x[0] - y[0]);
  const spans = [];
  for (const [a, b] of intervals) {
    const last = spans[spans.length - 1];
    if (last && a - last[1] <= IDLE_CAP_MS) last[1] = Math.max(last[1], b);
    else spans.push([a, b]);
  }
  ss.spans = spans;

  const fresh = all.filter((e) => String(e.timestamp) > String(ss.lastTs));
  // usage, the last context sample and the last timestamp are kept PER PHASE, so a session that ran several
  // phases reports each one's tokens and context under that phase
  const usageBy = {}; const lastCtxBy = {}; const lastTsBy = {};
  const usageOf = (ph) => usageBy[ph] || (usageBy[ph] = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, turns: 0, tool_calls: 0 });
  let lastTs = ss.lastTs;

  for (const e of fresh) {
    lastTs = e.timestamp;
    if (!ownsAt(e.timestamp)) continue;              // E20: this moment belongs to another change in this session
    const phase = phaseAt(e.timestamp);
    const usage = usageOf(phase);
    lastTsBy[phase] = e.timestamp;
    // slash commands typed by the user
    if (e.type === 'user' && typeof (e.message && e.message.content) === 'string') {
      const m = e.message.content.match(/<command-name>\/?([^<\s]+)<\/command-name>/);
      if (m && /^(opsx[:-]|openspec-)/.test(m[1]) && once(`cmd:${s.id}:${e.timestamp}`)) {
        const args = (e.message.content.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1] || '';
        emit('command.start', e.timestamp, { command: m[1].slice(0, 40), args_present: Boolean(args.trim()) });
      }
    }
    if (e.type === 'user' && /\[Request interrupted by user/.test(textOf(e.message && e.message.content)) && once(`int:${s.id}:${e.timestamp}`)) {
      emit('user.interrupt', e.timestamp, { phase });
    }
    if (e.type === 'system' && e.subtype === 'compact_boundary' && once(`compact:${s.id}:${e.timestamp}`)) {
      const m = e.compactMetadata || {};
      emit('compaction', e.timestamp, { trigger: m.trigger === 'manual' ? 'manual' : 'auto', pre_tokens: Math.max(0, m.preTokens | 0), ...(Number.isInteger(m.durationMs) ? { duration_ms: m.durationMs } : {}), in_phase: phase });
    }
    if (e.type === 'assistant' && e.message) {
      const isMain = main.includes(e);
      // recorded when the model changes, and again when a new phase starts in the same session (the summary
      // shows each phase's model)
      if (isMain && realModel(e.message.model) && (e.message.model !== ss.lastModel || phase !== ss.lastModelPhase)) {
        const changed = ss.lastModel && e.message.model !== ss.lastModel;
        emit('model.observed', e.timestamp, { model: e.message.model.slice(0, 60), ...(changed ? { changed_from: ss.lastModel.slice(0, 60) } : {}) });
        ss.lastModel = e.message.model; ss.lastModelPhase = phase;
      }
      const u = e.message.usage;
      if (u && realModel(e.message.model)) {
        usage.input_tokens += u.input_tokens | 0; usage.output_tokens += u.output_tokens | 0;
        usage.cache_read_tokens += u.cache_read_input_tokens | 0; usage.cache_creation_tokens += u.cache_creation_input_tokens | 0;
        if (isMain) { usage.turns += 1; lastCtxBy[phase] = { ts: e.timestamp, u }; }
      }
      for (const c of (Array.isArray(e.message.content) ? e.message.content : [])) {
        if (c.type !== 'tool_use') continue;
        usage.tool_calls += 1;
        if (c.name === 'Skill' && c.input && c.input.skill && once(`skill:${c.id}`)) {
          const sk = String(c.input.skill).toLowerCase();
          emit('skill.invoked', e.timestamp, { skill: sk.slice(0, 60), expected: required ? (required.has(sk) || required.has(sk.replace(/^.*:/, '')) ? 'yes' : 'no') : 'unknown' });
        }
        if ((c.name === 'Agent' || c.name === 'Task') && once(`sub.start:${c.id}`)) {
          const sub = (s.subagents || {})[c.id];
          const model = sub && [...(sub.models || [])].find(realModel);
          emit('subagent.start', e.timestamp, { agent_type: String(c.input.subagent_type || 'general-purpose').slice(0, 40), ...(model ? { model: model.slice(0, 60) } : {}) });
        }
        if (c.name === 'AskUserQuestion' && once(`q:${c.id}`)) {
          const qs = (c.input && c.input.questions) || [];
          for (const q of qs) emit('question.asked', e.timestamp, { kind: Array.isArray(q.options) && q.options.length ? 'choose' : 'clarify' });
        }
        if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(c.name) && isMain) {
          const p = L.relPath(repo, (c.input && (c.input.file_path || c.input.notebook_path)) || '');
          ss.edits[p] = (ss.edits[p] || 0) + 1;
          if (ss.edits[p] >= 3 && once(`rework:${s.id}:${p}:${ss.edits[p] >= 6 ? 6 : 3}`)) emit('rework.edit', e.timestamp, { path: p.slice(0, 200), edits: ss.edits[p], phase });
        }
        if (c.name === 'Bash' && isMain) {
          const key = hash(c.input && c.input.command);
          if (ss.cmdErr[key]) {
            ss.retry[key] = (ss.retry[key] || 1) + 1;
            if (once(`retry:${c.id}`)) emit('retry', e.timestamp, { what: 'tool', ref: (exeOf(c.input.command) || 'Bash').slice(0, 60), attempt: ss.retry[key] });
          }
        }
      }
    }
    // failed tool calls (results arrive as user events)
    if (e.type === 'user' && Array.isArray(e.message && e.message.content)) {
      for (const c of e.message.content) {
        if (c.type !== 'tool_result' || !c.is_error || !once(`err:${c.tool_use_id}`)) continue;
        const use = uses[c.tool_use_id] || { name: 'unknown', input: {} };
        const text = textOf(c.content);
        const cat = errorCategory(text);
        if (use.name === 'Bash') ss.cmdErr[hash(use.input.command)] = 1;
        if (cat === 'hook') {
          const step = (text.match(/PDLC skills gate blocked (\S+?):/) || [])[1] || 'tasks.md';
          const kind = /was never created/.test(text) ? 'step-skipped' : /comes after/.test(text) ? 'out-of-order' : 'required-skill-not-run';
          emit('lifecycle.violation', e.timestamp, { kind, step: step.slice(0, 60), command: phase, detected_by: 'rollup' });
        } else if (cat === 'permission') {
          emit('permission.denied', e.timestamp, { tool: String(use.name).slice(0, 40), by: 'policy' });
        } else {
          const code = (text.match(/Exit code (\d+)/) || [])[1];
          emit('tool.error', e.timestamp, { tool: String(use.name).slice(0, 40), category: cat, ...(use.name === 'Bash' && exeOf(use.input.command) ? { exe: exeOf(use.input.command) } : {}), ...(code ? { exit_code: Number(code) } : {}) });
        }
      }
    }
  }
  // planning artifacts written (who rewrote what, in which phase - e.g. a proposal changed during verify)
  const changeDir = `openspec/changes/${change}/`;
  st.art = st.art || {};
  const ARTIFACT = (p) => (/\/proposal\.md$/.test(p) ? 'proposal' : /\/design\.md$/.test(p) ? 'design' : /\/specs\/.+\.md$/.test(p) ? 'spec'
    : /\/tasks\.md$/.test(p) ? 'tasks' : /\/test-cases\.md$/.test(p) ? 'test-cases' : /\/adr\.md$/.test(p) ? 'other' : null);
  for (const [id, u] of Object.entries(uses)) {
    if (!['Write', 'Edit', 'MultiEdit'].includes(u.name)) continue;
    const p = L.relPath(repo, u.input.file_path || '');
    const kind = p.startsWith(changeDir) ? ARTIFACT(`/${p}`) : null;
    if (!kind || !resultTs[id] || resultTs[id].error || !once(`art:${id}`)) continue;
    st.art[p] = (st.art[p] || 0) + 1;
    // tasks.md is ticked off one box at a time during apply; record its first write per session only.
    if (kind === 'tasks' && !once(`art.tasks:${s.id}`)) continue;
    emit('artifact.written', u.ts, { artifact: kind, version: st.art[p] });
  }

  // backend calls: Orbit and other MCP servers, and the openspec CLI (name and result only)
  for (const [id, u] of Object.entries(uses)) {
    const r = resultTs[id];
    if (!r) continue;
    let target = null; let op = null;
    if (/^mcp__/.test(u.name)) { target = /orbit/i.test(u.name) ? 'orbit' : 'mcp'; op = u.name.split('__').pop(); }
    else if (u.name === 'Bash') {
      // `openspec <sub>` anywhere a command can start - sessions usually prefix it with `cd "<repo>" &&`.
      const m = String(u.input.command || '').match(/(?:^|&&|\|\||;|\n)\s*openspec\s+([a-z][a-z-]*)/);
      if (m) { target = 'openspec-cli'; op = m[1]; }
    }
    if (!target || !once(`be:${id}`)) continue;
    emit('backend.call', u.ts, { target, op: String(op).slice(0, 60), ok: !r.error, duration_ms: Math.max(0, Date.parse(r.ts) - Date.parse(u.ts)) });
  }

  // environment blockers: a tool failed for a reason outside the code (network, a busy port, a locked file,
  // a missing tool, expired auth) - and how long until the same program worked again, if it did
  const ENV = [[SIG.network, 'network'], [SIG.port, 'port-in-use'], [SIG.locked, 'file-locked'],
    [/command not found|is not recognized as an internal|cannot find module/i, 'missing-prereq'], [SIG.auth, 'auth'], [SIG.timeout, 'timeout']];
  const bash = Object.entries(uses).filter(([id, u]) => u.name === 'Bash' && resultTs[id]).map(([id, u]) => ({ id, ts: u.ts, exe: exeOf(u.input.command), ...resultTs[id] }))
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  for (const b of bash) {
    if (!b.error) continue;
    const env = ENV.find(([re]) => re.test(b.text));
    if (!env || !once(`env:${b.id}`)) continue;
    const ok = bash.find((x) => !x.error && x.exe === b.exe && String(x.ts) > String(b.ts));
    emit('env.blocker', b.ts, { category: env[1], ...(ok ? { wait_s: secs(b.ts, ok.ts), resolved: true } : { resolved: false }) });
  }

  // subagents that have finished since the last rollup
  for (const [id, u] of Object.entries(uses)) {
    if ((u.name !== 'Agent' && u.name !== 'Task') || !resultTs[id] || !once(`sub.end:${id}`)) continue;
    const sub = (s.subagents || {})[id];
    // A background subagent's Agent call returns at once ("launched"), so the call alone says ~0 s. Its own
    // transcript holds the real span; use the longer of the two (a foreground call already covers the run).
    const subTs = sub && Array.isArray(sub.events) ? sub.events.map((e) => e.timestamp).filter(Boolean).sort() : [];
    const duration = Math.max(secs(u.ts, resultTs[id].ts), subTs.length > 1 ? secs(subTs[0], subTs[subTs.length - 1]) : 0);
    emit('subagent.end', resultTs[id].ts, {
      agent_type: String(u.input.subagent_type || 'general-purpose').slice(0, 40), duration_s: duration,
      outcome: resultTs[id].error ? 'failed' : 'ok', ...(sub ? { tool_calls: (sub.uses || []).length } : {}),
    });
  }
  for (const [ph, usage] of Object.entries(usageBy)) {
    if (usage.turns || usage.tool_calls) emit('usage.rollup', lastTsBy[ph], usage);
    const lastCtx = lastCtxBy[ph];
    if (lastCtx) {
      const u = lastCtx.u;
      emit('context.sample', lastCtx.ts, { context_tokens: (u.input_tokens | 0) + (u.cache_read_input_tokens | 0) + (u.cache_creation_input_tokens | 0), cache_read_tokens: u.cache_read_input_tokens | 0 });
    }
  }
  // E19 (3.11): the duration of each finished subagent, by when it ended. A subagent hand-back gap is worth at most
  // this - the rest of the gap is idle time, not subagent work. A 2.7-day idle gap that ended with a background
  // task-notification once read as 66 h of subagent work, and the automatic loop's background completion (a
  // task-notification, not an Agent subagent) double-counted its rounds' time.
  const subEnds = [];
  for (const [id, u] of Object.entries(uses)) {
    if ((u.name !== 'Agent' && u.name !== 'Task') || !resultTs[id]) continue;
    const sub = (s.subagents || {})[id];
    const subTs = sub && Array.isArray(sub.events) ? sub.events.map((e) => e.timestamp).filter(Boolean).sort() : [];
    const dur = Math.max(secs(u.ts, resultTs[id].ts), subTs.length > 1 ? secs(subTs[0], subTs[subTs.length - 1]) : 0);
    const end = subTs.length ? Date.parse(subTs[subTs.length - 1]) : Date.parse(resultTs[id].ts);
    if (end) subEnds.push({ end, dur });
  }

  // where the time went: every gap between two messages of the MAIN session is charged to what ended it - the model
  // (its own turn), a build or test, a reviewer subagent (incl. a background one handing back), your answer or
  // message, or any other tool. A gap that starts after this session's phase.exit for the running phase is "after":
  // follow-up chat in a phase's session is not PDLC time (55 min of it on a real story looked like apply time).
  const sessLog = L.readLog(path.join(repo, 'openspec', 'changes', change, 'run-log.jsonl')).filter((x) => x.session_id === s.id);
  const exits = sessLog.filter((x) => x.event === 'phase.exit');
  const enters = sessLog.filter((x) => x.event === 'phase.enter');
  const conv = main.filter((e) => e.timestamp && !e.isSidechain && (e.type === 'user' || e.type === 'assistant')).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  const BUILD = /dotnet (build|test)|msbuild|npm (run )?(build|test)|\bnpm t\b|node --test|resource-guard\.cjs run|\bmvn\b|gradlew?\b|pytest|go (build|test)|cargo (build|test)|\bjest\b|vitest|playwright test|scenario-gate\.cjs|qa-gate\.cjs/;
  const kindOf = (e) => {
    if (e.type === 'assistant') return 'model_s';
    const c = e.message && e.message.content;
    const txt = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x.type === 'text').map((x) => x.text || '').join('') : '';
    if (/^\s*<task-notification|<agent-message|\[Subagent hand-back\]/.test(txt)) return 'subagent_s';
    const res = Array.isArray(c) && c.find((x) => x.type === 'tool_result');
    if (res) {
      const u = uses[res.tool_use_id] || {};
      if (u.name === 'AskUserQuestion') return 'user_s';
      if (u.name === 'Agent' || u.name === 'Task') return 'subagent_s';
      // waiting on the automatic apply/verify loop: its round sessions record their own time - counting the wait too
      // would count those minutes twice
      if ((u.name === 'Bash' || u.name === 'PowerShell') && /phase-loop\.cjs/.test(String((u.input || {}).command || ''))) return null;
      if ((u.name === 'Bash' || u.name === 'PowerShell') && BUILD.test(String((u.input || {}).command || ''))) return 'build_s';
      return 'tools_s';
    }
    if (e.isMeta || e.isCompactSummary || /^\s*<(system-reminder|local-command|command-)/.test(txt) || /^This session is being continued/.test(txt)) return 'tools_s';
    return 'user_s';
  };
  const splitBy = {};
  for (let i = 1; i < conv.length; i++) {
    const a = conv[i - 1]; const b = conv[i];
    if (String(b.timestamp) <= String(ss.lastTs)) continue;           // counted by an earlier rollup
    const gap = Date.parse(b.timestamp) - Date.parse(a.timestamp);
    if (!(gap > 0)) continue;
    if (!ownsAt(a.timestamp)) continue;              // E20: this gap belongs to another change in this session
    const ph = phaseAt(a.timestamp);
    const kind = kindOf(b);
    if (kind === null) continue;                                      // the loop's rounds count this time themselves
    const sp = splitBy[ph] || (splitBy[ph] = { ts: b.timestamp, ms: { model_s: 0, tools_s: 0, build_s: 0, subagent_s: 0, user_s: 0, after_s: 0 } });
    // the phase ended at this session's phase.exit: a gap that starts after it is "after"; one that spans it is split
    const ta = Date.parse(a.timestamp); const tb = Date.parse(b.timestamp);
    // E19: a subagent hand-back is worth at most the subagent's own run; the rest of the gap is idle/outside. A
    // hand-back with no matching subagent (the automatic loop's background completion, or a long idle gap that ends
    // in a task-notification) charges nothing to subagent work.
    if (kind === 'subagent_s') {
      const match = subEnds.filter((x) => x.end > ta && x.end <= tb + 2000).sort((p, q) => q.dur - p.dur)[0];
      const subMs = match ? Math.min(gap, match.dur * 1000) : 0;
      sp.ms.subagent_s += subMs; sp.ms.after_s += gap - subMs; sp.ts = b.timestamp;
      continue;
    }
    // E21 (3.11): charge "after" from the LATEST phase.exit before the gap, not the earliest - the earliest meant
    // that once a phase exited, every LATER run of it in the same session was charged to after_s (88 min on a real
    // story). And not at all if the phase was re-entered after that exit and before this gap: a rerun in one session
    // is real phase work, not time after the command.
    const exitAt = exits.filter((x) => x.phase === ph).map((x) => Date.parse(x.ts)).filter((t) => t < tb).sort((p, q) => q - p)[0];
    const reentered = exitAt !== undefined && enters.some((x) => x.phase === ph && Date.parse(x.ts) > exitAt && Date.parse(x.ts) <= ta);
    if (exitAt === undefined || reentered) sp.ms[kind] += gap;
    else if (exitAt <= ta) sp.ms.after_s += gap;
    else { sp.ms[kind] += exitAt - ta; sp.ms.after_s += tb - exitAt; }
    sp.ts = b.timestamp;
  }
  for (const [ph, sp] of Object.entries(splitBy)) {
    const d = Object.fromEntries(Object.entries(sp.ms).map(([k, v]) => [k, Math.round(v / 1000)]));
    if (Object.values(d).some((v) => v > 0)) out.push({ event: 'time.split', ts: sp.ts, d, phase: ph, src: 'transcript', client: 'claude', session_id: s.id });
  }
  ss.lastTs = lastTs;
  return out;
}

/* ---------- result files the assistant writes ----------------------------- */
function resultEvents(changeRoot, st, log) {
  const out = [];
  for (const [file, gate] of Object.entries(AGENT_RESULTS)) {
    let text;
    try { text = fs.readFileSync(path.join(changeRoot, file), 'utf8').trim(); } catch { continue; }
    const h = hash(text);
    if (st.results[file] === h) continue;
    st.results[file] = h;
    const outcome = /^PASS/.test(text) ? 'pass' : /^FAIL/.test(text) ? 'fail' : null;
    if (!outcome) continue;
    const attempt = log.concat(out).filter((e) => e.event === 'gate.result' && e.d && e.d.gate === gate).length + 1;
    out.push({ event: 'gate.result', src: 'command', d: { gate, attempt, outcome } });
  }
  return out;
}

/* ---------- plan drift after approval (from the files, not anyone's say-so) --------------------------- */
function planSnapshot(changeRoot) {
  const tasks = {}; let completed = 0;
  try {
    for (const line of fs.readFileSync(path.join(changeRoot, 'tasks.md'), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*-\s*\[( |x|X)\]\s*(.*)$/);
      if (!m) continue;
      const id = (m[2].match(/^(\d+(?:\.\d+)+)\s/) || [])[1] || hash(m[2].trim());
      tasks[id] = 1; if (m[1] !== ' ') completed += 1;
    }
  } catch { /* no tasks yet */ }
  const scenarios = {};
  const walk = (dir) => {
    let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) {
        const parts = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').split(/^#### Scenario:\s*/m).slice(1);
        for (const part of parts) {
          const [name, ...body] = part.split('\n');
          scenarios[`${path.relative(changeRoot, p)}#${name.trim()}`] = hash(body.join('\n').split(/^#{1,4}\s/m)[0].trim());
        }
      }
    }
  };
  walk(path.join(changeRoot, 'specs'));
  return { tasks, completed, scenarios };
}

function driftEvents(changeRoot, st, log, sessions) {
  const out = [];
  // "Approved" = planning is over: propose has exited, or apply / verify has started.
  const approved = log.some((e) => e.event === 'phase.exit' && e.phase === 'propose')
    || sessions.some((s) => ['apply', 'verify', 'archive'].includes(s.label));
  if (!approved || !fs.existsSync(path.join(changeRoot, 'tasks.md'))) return out;
  const now = planSnapshot(changeRoot);
  if (!st.plan) { st.plan = now; return out; }        // the approved plan is the baseline
  const before = st.plan;
  const tAdded = Object.keys(now.tasks).filter((k) => !before.tasks[k]).length;
  const tRemoved = Object.keys(before.tasks).filter((k) => !now.tasks[k]).length;
  if (tAdded || tRemoved) out.push({ event: 'tasks.changed', src: 'transcript', d: { added: tAdded, removed: tRemoved, total: Object.keys(now.tasks).length, completed: now.completed } });
  const sAdded = Object.keys(now.scenarios).filter((k) => !(k in before.scenarios)).length;
  const sRemoved = Object.keys(before.scenarios).filter((k) => !(k in now.scenarios)).length;
  const sRewritten = Object.keys(now.scenarios).filter((k) => k in before.scenarios && before.scenarios[k] !== now.scenarios[k]).length;
  if (sAdded || sRemoved || sRewritten) out.push({ event: 'spec.scenarios.changed', src: 'transcript', d: { added: sAdded, removed: sRemoved, rewritten: sRewritten } });
  st.plan = now;
  return out;
}

/* ---------- archive: integrity, run.end ----------------------------------- */
function finalEvents(repo, change, changeRoot, st, log) {
  const out = [];
  const once = (key) => { if (st.seen[key]) return false; st.seen[key] = 1; return true; };
  // Skills the gate found missing, from its ledger (the gate is the judge; the log records the verdict).
  try {
    const ledger = JSON.parse(fs.readFileSync(path.join(changeRoot, '.skills-executed'), 'utf8'));
    for (const f of ledger.failures || []) {
      const never = f.match(/^(\S+) never ran/);
      const role = f.match(/^(\S+) ran but its pinned role (\S+)/);
      if (never && once(`missing:${never[1]}`)) {
        out.push({ event: 'skill.missing', src: 'transcript', d: { skill: never[1].slice(0, 60), required_by: (f.match(/required by the (\S+)/) || [])[1] || 'schema' } });
        out.push({ event: 'lifecycle.violation', src: 'transcript', d: { kind: 'required-skill-not-run', step: never[1].slice(0, 60), command: 'archive', detected_by: 'rollup' } });
      } else if (role && once(`role:${role[2]}`)) {
        out.push({ event: 'lifecycle.violation', src: 'transcript', d: { kind: 'subagent-not-used', step: role[2].slice(0, 60), command: 'archive', detected_by: 'rollup' } });
      }
    }
  } catch { /* no ledger */ }

  // command.end for each workflow command the user started: its outcome and duration come from the
  // phase.exit the same session wrote (same session id). No phase.exit means the outcome is unknown - say nothing.
  for (const c of log.filter((e) => e.event === 'command.start')) {
    if (!once(`cmd.end:${c.session_id}:${c.ts}`)) continue;
    const exit = log.find((e) => e.event === 'phase.exit' && e.session_id === c.session_id && e.ts >= c.ts);
    if (!exit) continue;
    out.push({ event: 'command.end', src: 'transcript', session_id: c.session_id, ts: exit.ts, d: { command: c.d.command, outcome: exit.d.outcome === 'ok' ? 'ok' : exit.d.outcome === 'aborted' ? 'aborted' : 'failed', duration_s: secs(c.ts, exit.ts) } });
  }

  const all = log.concat(out);
  const has = (pred) => all.some(pred);
  const gap = (expected, kind) => { if (once(`gap:${expected}`)) out.push({ event: 'log.gap', src: 'transcript', d: { expected: expected.slice(0, 60), kind } }); };
  if (!has((e) => e.event === 'run.start')) {
    // #6 (3.13): the PDLC version is auto-filled only on run.start, but many runs never emit one (a cycle resumed in
    // a later session logs gate.result / phase.enter first), so the version was never recorded - 29% of archived
    // changes carried none, which breaks usage attribution. Back-fill a run.start at archive, read from pdlc-version,
    // so every finalized change is attributable. The gap is still recorded (below), so the summary still shows the
    // run itself did not emit one. Measurement-only - the run logger never affects a gate. Idempotent: once this
    // run.start is in the log, a later --final sees it and does not add another.
    let pv = 'unknown';
    try { pv = fs.readFileSync(path.join(repo, 'pdlc-version'), 'utf8').trim().slice(0, 16) || 'unknown'; } catch { /* no pdlc-version file */ }
    const earliest = all.map((e) => e.ts).filter(Boolean).sort()[0];
    // 3.14: fill schema + task_backend too, not only the version, so a back-filled run.start recovers the whole
    // attribution the real one would have carried (the summary showed "Schema/Backend: unknown" otherwise). Read
    // the same way pdlc-log autofills a real run.start: schema from the change's .openspec.yaml, backend from config.
    const rs = { change_id: change, pdlc_version: pv };
    try { const s = (fs.readFileSync(path.join(changeRoot, '.openspec.yaml'), 'utf8').match(/^schema:\s*(\S+)/m) || [])[1]; if (s) rs.schema = s.slice(0, 40); } catch { /* none */ }
    try { const b = (fs.readFileSync(path.join(repo, 'openspec', 'config.yaml'), 'utf8').match(/^task_source:\s*(\S+)/m) || [])[1]; if (b) rs.task_backend = b.slice(0, 16); } catch { /* none */ }
    out.push({ event: 'run.start', src: 'transcript', ...(earliest ? { ts: earliest } : {}), d: rs });
    gap('run.start', 'missing-event');
  }
  const feats = L.features(repo);
  const expectGates = ['verify', 'code-review', ...(feats.adversarial_review ? ['adversarial-review'] : [])];
  for (const g of expectGates) {
    if (!has((e) => (e.event === 'gate.result' || e.event === 'gate.skipped') && e.d && e.d.gate === g)) gap(`gate.result:${g}`, 'missing-event');
  }
  // seq must run 1..n per session; a hole means a line was lost or removed
  const bySession = {};
  for (const e of log) (bySession[e.session_id] = bySession[e.session_id] || []).push(e.seq);
  for (const [sid, seqs] of Object.entries(bySession)) {
    const sorted = [...seqs].sort((a, b) => a - b);
    if (sorted.some((v, i) => v !== i + 1)) gap(`seq:${sid.slice(0, 50)}`, 'seq-gap');
  }
  try {
    const raw = fs.readFileSync(path.join(changeRoot, 'run-log.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean);
    const bad = raw.filter((l) => { try { JSON.parse(l); return false; } catch { return true; } }).length;
    if (bad) gap(`unparseable:${bad}`, 'unparseable-line');
  } catch { /* empty log */ }

  if (once('run.end')) {
    const tss = all.map((e) => e.ts).filter(Boolean).sort();
    const sessions = Object.values(st.sessions || {});
    // The run began at its earliest recorded moment. run.start is written once the change folder exists,
    // a little after the session that created it began - measuring from it made active time exceed wall time.
    const startTs = tss[0];
    const firsts = {}; const lasts = {};
    for (const e of all) {
      if (!e.session_id || !e.ts) continue;
      if (!firsts[e.session_id] || e.ts < firsts[e.session_id]) firsts[e.session_id] = e.ts;
      if (!lasts[e.session_id] || e.ts > lasts[e.session_id]) lasts[e.session_id] = e.ts;
    }
    // Time in which at least one session was working: the UNION of session ACTIVE spans. Summing them counted
    // overlapping sessions twice - the 3.9.1 pilot reported 26 h 36 min active inside a 23 h 31 min run. E22 (3.12):
    // each session's span now drops idle longer than IDLE_CAP (computed in sessionEvents as st.sessions[id].spans),
    // so a session LEFT OPEN across a long pause no longer inflates active time; a session with no transcript span
    // (another client, or none observed) falls back to its whole first..last span, as before.
    const spans = [];
    for (const sid of Object.keys(firsts)) {
      const rec = (st.sessions[sid] || {}).spans;
      if (rec && rec.length) for (const [a, b] of rec) spans.push([a, b]);
      else spans.push([Date.parse(firsts[sid]), Date.parse(lasts[sid])]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    let active = 0; let cur = null;
    for (const [a, b] of spans) {
      if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
      else { if (cur) active += cur[1] - cur[0]; cur = [a, b]; }
    }
    if (cur) active += cur[1] - cur[0];
    active = Math.max(0, Math.round(active / 1000));
    const split = { model_s: 0, tools_s: 0, build_s: 0, subagent_s: 0, user_s: 0, after_s: 0 };
    for (const e of log) if (e.event === 'time.split') for (const k of Object.keys(split)) split[k] += e.d[k] || 0;
    const working = split.model_s + split.tools_s + split.build_s + split.subagent_s;
    out.push({ event: 'run.end', src: 'command', d: { outcome: 'archived', ...(startTs ? { wall_seconds: secs(startTs, new Date().toISOString()) } : {}), active_seconds: active, ...(working || split.user_s || split.after_s ? { working_seconds: working, waiting_seconds: split.user_s, outside_seconds: split.after_s } : {}) }, _sessions: sessions.length });
  }
  return out.map(({ _sessions, ...e }) => e);
}

/* ---------- run-summary.md ------------------------------------------------- */
// D12 (3.11): surface a session that KEPT WORKING AFTER ITS COMMAND ENDED, and context that ran OVER ~300k. Both
// are already measured per phase (context.sample peak; time.split after_s, made accurate by E19-E21); this turns
// them into explicit, report-only warnings so a long or run-on session is noticed instead of buried in a table.
const CTX_WARN = 300000;    // ~300k tokens peak context
const AFTER_WARN_S = 300;   // 5 min of work in a phase's session after its command had finished
function healthWarnings(phases, tsp, limits = { ctx: CTX_WARN, after_s: AFTER_WARN_S }) {
  const w = [];
  for (const [ph, p] of Object.entries(phases || {})) {
    if ((p.ctx || 0) > limits.ctx) {
      w.push(`context ran high: phase "${ph}" peaked at ${Number(p.ctx).toLocaleString('en')} tokens (over ~${Math.round(limits.ctx / 1000)}k) — a long session is slower and more error-prone; split the work or start the next part in a fresh session.`);
    }
  }
  for (const [ph, p] of Object.entries(tsp || {})) {
    if ((p.after_s || 0) > limits.after_s) {
      w.push(`session kept working after its command ended: phase "${ph}" spent ${(p.after_s / 60).toFixed(1)} min in its session after the command finished — that follow-up work runs under no PDLC gate; start the next step as its own command.`);
    }
  }
  return w;
}
function summary(change, log) {
  const by = (ev) => log.filter((e) => e.event === ev);
  const fmtS = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
  const lines = [`# Run summary - ${change}`, '', 'Generated by `.pdlc/run-log-rollup.cjs` from `run-log.jsonl`. Do not edit by hand.', ''];
  const start = by('run.start')[0]; const end = by('run.end').slice(-1)[0];
  lines.push(`- **Schema:** ${(start && start.d.schema) || 'unknown'} · **PDLC:** ${(start && start.d.pdlc_version) || 'unknown'} · **Backend:** ${(start && start.d.task_backend) || 'unknown'}`);
  if (end) lines.push(`- **Outcome:** ${end.d.outcome} · wall ${fmtS(end.d.wall_seconds || 0)} · active ${fmtS(end.d.active_seconds || 0)} _(idle over 45 min dropped)_${end.d.working_seconds !== undefined ? ` · **PDLC working ${fmtS(end.d.working_seconds)}** · waiting for you ${fmtS(end.d.waiting_seconds || 0)} · outside the commands ${fmtS(end.d.outside_seconds || 0)}` : ''}`);
  const clients = [...new Set(log.map((e) => e.client))];
  lines.push(`- **Clients:** ${clients.join(', ')}${clients.some((c) => c !== 'claude') ? ' (no transcript outside Claude Code: model, context and friction data cover Claude sessions only)' : ''}`, '');

  // phases
  const phases = {};
  for (const e of log) {
    if (!e.phase) continue;
    const p = phases[e.phase] || (phases[e.phase] = { sessions: new Set(), models: new Set(), tokens: 0, ctx: 0, compactions: 0 });
    p.sessions.add(e.session_id);
    if (e.event === 'model.observed') p.models.add(e.d.model);
    if (e.event === 'usage.rollup') p.tokens += (e.d.input_tokens || 0) + (e.d.output_tokens || 0) + (e.d.cache_read_tokens || 0) + (e.d.cache_creation_tokens || 0);
    if (e.event === 'context.sample') p.ctx = Math.max(p.ctx, e.d.context_tokens || 0);
    if (e.event === 'compaction') p.compactions += 1;
  }
  if (Object.keys(phases).length) {
    lines.push('## Phases', '', '| Phase | Sessions | Main model(s) | Tokens | Peak context | Compactions |', '|---|---|---|---|---|---|');
    for (const [ph, p] of Object.entries(phases)) lines.push(`| ${ph} | ${p.sessions.size} | ${[...p.models].join(', ') || '-'} | ${p.tokens.toLocaleString('en')} | ${p.ctx.toLocaleString('en')} | ${p.compactions} |`);
    lines.push('');
  }
  // where the time went (from time.split)
  const tsp = {};
  for (const e of by('time.split')) { const p = tsp[e.phase || 'other'] || (tsp[e.phase || 'other'] = { model_s: 0, tools_s: 0, build_s: 0, subagent_s: 0, user_s: 0, after_s: 0 }); for (const k of Object.keys(p)) p[k] += e.d[k] || 0; }
  if (Object.keys(tsp).length) {
    const mn = (s) => (s / 60).toFixed(1);
    lines.push('## Where the time went', '', '_Minutes. The PDLC working = model + tools + build & test + subagents. "After the command" is time spent in a phase\'s session once its command had finished (follow-up chat), not PDLC time._', '',
      '| Phase | Model | Tools | Build & test | Subagents | Waiting for you | After the command |', '|---|---|---|---|---|---|---|');
    for (const [ph, p] of Object.entries(tsp)) lines.push(`| ${ph} | ${mn(p.model_s)} | ${mn(p.tools_s)} | ${mn(p.build_s)} | ${mn(p.subagent_s)} | ${mn(p.user_s)} | ${mn(p.after_s)} |`);
    lines.push('');
  }
  // D12 warnings: a session that kept working after its command ended, and context over ~300k.
  const warn = healthWarnings(phases, tsp);
  lines.push('## Warnings', '', warn.length ? warn.map((w) => `- ${w}`).join('\n') : '- None: context stayed under ~300k and no phase kept working after its command ended.', '');
  // gates
  const gates = {};
  for (const e of log) {
    if (e.event === 'gate.result') {
      const g = gates[e.d.gate] || (gates[e.d.gate] = { attempts: 0, fails: 0, unresolved: 0, last: '' });
      g.attempts += 1;
      // 3.14: separate in-progress churn from a real failure. The instant gates (coverage, review-coverage,
      // skills-audit, test-sql, ...) are re-run after every apply edit and necessarily fail until the work is
      // complete, so a raw "failed runs" count reads as a broken gate when it is just progress. A pass clears
      // every earlier in-progress fail of this gate; `unresolved` = fails since its last pass, i.e. the ones that
      // actually matter (a gate that ends pass has unresolved 0).
      if (e.d.outcome === 'pass') g.unresolved = 0; else { g.fails += 1; g.unresolved += 1; }
      g.last = e.d.outcome;
    }
    if (e.event === 'gate.skipped') { const g = gates[e.d.gate] || (gates[e.d.gate] = { attempts: 0, fails: 0, unresolved: 0, last: '' }); g.last = `skipped (${e.d.reason})`; }
  }
  if (Object.keys(gates).length) {
    lines.push('## Gates', '', '| Gate | Runs | Failed runs | Unresolved | Final |', '|---|---|---|---|---|');
    for (const [g, v] of Object.entries(gates)) lines.push(`| ${g} | ${v.attempts} | ${v.fails} | ${v.unresolved} | ${v.last} |`);
    lines.push('', '_"Failed runs" counts every in-progress re-check a gate logged; **"Unresolved"** is failures with no later pass of that gate - the ones that actually matter. Unresolved 0 means every fail was an in-progress check the gate later cleared (churn); Unresolved > 0 (or a non-pass Final) is a real failure. (3.14)_', '');
  }
  // Spec <-> code drift (3.12): the spec-code sync gate's verdict and every logged deviation, surfaced as their own
  // section so drift is VISIBLE, not just a number in Friction. The gate logs itself as gate 'spec-code-sync'; a
  // deviation is logged by a phase when it departs from a documented rule (and carries the rule, reason and note).
  const syncGate = by('gate.result').filter((e) => e.d && e.d.gate === 'spec-code-sync');
  const deviations = by('deviation');
  if (syncGate.length || deviations.length) {
    lines.push('## Spec ↔ code sync', '');
    if (syncGate.length) {
      const last = syncGate[syncGate.length - 1];
      const fails = syncGate.filter((e) => e.d.outcome !== 'pass').length;
      lines.push(`- **Spec-code sync gate:** ${last.d.outcome === 'pass' ? 'spec and code agree' : 'DRIFT caught'} (${syncGate.length} run(s), ${fails} failed) — it checks both directions, so code the spec no longer describes is caught here, not frozen into the living spec.`);
    }
    if (deviations.length) {
      lines.push(`- **Deviations from documented PDLC rules (${deviations.length}):**`);
      for (const d of deviations) lines.push(`  - ${(d.d && d.d.rule) || 'rule'} (${(d.d && d.d.reason) || 'other'})${d.d && d.d.note ? ` — "${d.d.note}"` : ''}`);
    }
    lines.push('');
  }
  // skills and subagents
  const skills = [...new Set(by('skill.invoked').map((e) => e.d.skill))];
  const missing = by('skill.missing').map((e) => e.d.skill);
  lines.push('## Skills and subagents', '', `- **Skills run:** ${skills.join(', ') || 'none observed'}`);
  if (missing.length) lines.push(`- **Required but never run:** ${missing.join(', ')}`);
  const subs = {};
  for (const e of by('subagent.start')) { const k = `${e.d.agent_type} | ${e.d.model || 'model not recorded'}`; subs[k] = (subs[k] || 0) + 1; }
  if (Object.keys(subs).length) {
    lines.push('', '| Subagent | Model | Runs |', '|---|---|---|');
    for (const [k, n] of Object.entries(subs)) lines.push(`| ${k.split(' | ')[0]} | ${k.split(' | ')[1]} | ${n} |`);
  }
  lines.push('');
  // friction
  const count = (ev) => by(ev).length;
  const errs = {};
  for (const e of by('tool.error')) errs[e.d.category] = (errs[e.d.category] || 0) + 1;
  lines.push('## Friction', '',
    `- **Tool errors:** ${count('tool.error')}${Object.keys(errs).length ? ` (${Object.entries(errs).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`,
    `- **Retries:** ${count('retry')} · **Files edited 3+ times:** ${count('rework.edit')} · **Permission denials:** ${count('permission.denied')}`,
    `- **Interrupts:** ${count('user.interrupt')} · **Questions asked:** ${count('question.asked')} · **User reports:** ${count('user.report')} · **Deviations:** ${count('deviation')}`,
    `- **Lifecycle violations:** ${count('lifecycle.violation')}${count('lifecycle.violation') ? ` (${by('lifecycle.violation').map((e) => `${e.d.kind}: ${e.d.step}`).join('; ')})` : ''}`,
    `- **Apply iterations:** ${count('apply.iteration')} · **Review findings:** ${count('review.finding')}`,
    `- **Plan changed after approval:** ${count('tasks.changed')} task change(s), ${count('spec.scenarios.changed')} scenario change(s) · **Artifacts written:** ${count('artifact.written')}`,
    `- **Environment blockers:** ${count('env.blocker')}${count('env.blocker') ? ` (${Math.round(by('env.blocker').reduce((n, e) => n + (e.d.wait_s || 0), 0) / 60)} min lost)` : ''} · **Backend calls:** ${count('backend.call')} (${by('backend.call').filter((e) => !e.d.ok).length} failed) · **Defects reported:** ${count('defect.reported')}`);
  const fb = by('feedback.submitted').slice(-1)[0];
  if (fb) lines.push(`- **Developer feedback:** friction ${fb.d.friction}${fb.d.phase ? ` (in ${fb.d.phase})` : ''}${fb.d.note ? ` - "${fb.d.note}"` : ''}`);
  const gaps = by('log.gap');
  lines.push('', `## Log integrity`, '', gaps.length ? gaps.map((e) => `- ${e.d.kind}: ${e.d.expected}`).join('\n') : '- No gaps: every required event is present.', '');
  return lines.join('\n');
}

/* ---------- main ----------------------------------------------------------- */
function main() {
  const [change, ...flags] = process.argv.slice(2);
  if (!change || !CHANGE_RE.test(change)) { console.error('usage: node .pdlc/run-log-rollup.cjs <change> [--final|--summary]'); process.exit(2); }
  const repo = process.cwd();
  if (!L.enabled(repo)) process.exit(0);
  const changeRoot = path.join(repo, 'openspec', 'changes', change);
  if (!fs.existsSync(changeRoot)) { console.error(`run log: openspec/changes/${change} not found`); process.exit(2); }
  const logFile = path.join(changeRoot, 'run-log.jsonl');
  const stateFile = path.join(changeRoot, '.run-log-state.json');
  const final = flags.includes('--final');

  if (!flags.includes('--summary')) {
    const st = loadState(stateFile);
    const events = [];
    let seenSessions = [];
    if (SG) {
      let sinceMs = 0;
      try {
        const created = (fs.readFileSync(path.join(changeRoot, '.openspec.yaml'), 'utf8').match(/created:\s*(\S+)/) || [])[1];
        if (created) sinceMs = Date.parse(created) - 36 * 3600 * 1000;
      } catch { /* scan all */ }
      let required = null;
      try { required = new Set(SG.requiredSkills(repo, change, final ? 'archive' : 'verify').req.keys()); } catch { /* CLI unavailable */ }
      try {
        let { sessions } = SG.observe(repo, change, sinceMs);
        // Only this run's sessions (stamped on the run log by its own steps); see runSessionIds in skills-gate.cjs.
        const ids = SG.runSessionIds ? SG.runSessionIds(repo, change, sessions) : null;
        if (ids) sessions = sessions.filter((s) => ids.has(s.id));
        sessions.sort((a, b) => String(a.first).localeCompare(String(b.first)));
        seenSessions = sessions;
        for (const s of sessions) events.push(...sessionEvents(repo, change, s, st, required));
      } catch (e) { process.stderr.write(`run log: transcript rollup skipped (${e.message})\n`); }
    }
    events.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
    const log = L.readLog(logFile);
    events.push(...resultEvents(changeRoot, st, log.concat(events)));
    events.push(...driftEvents(changeRoot, st, log.concat(events), seenSessions));
    let r = L.append(repo, change, events);
    if (final) r = L.append(repo, change, finalEvents(repo, change, changeRoot, st, L.readLog(logFile)));
    fs.writeFileSync(stateFile, JSON.stringify(st) + '\n', 'utf8');
    const rejected = r.rejected.length;
    console.log(`Run log - ${change}: ${events.length} event(s) from transcripts and result files${final ? ', archive checks done' : ''}${rejected ? `; ${rejected} rejected` : ''}`);
  }
  if (final || flags.includes('--summary')) {
    fs.writeFileSync(path.join(changeRoot, 'run-summary.md'), summary(change, L.readLog(logFile)) + '\n', 'utf8');
    console.log(`wrote openspec/changes/${change}/run-summary.md`);
  }
}

module.exports = { errorCategory, exeOf, summary, healthWarnings, CTX_WARN, AFTER_WARN_S };
if (require.main === module) main();
