#!/usr/bin/env node
/**
 * skills-gate.cjs - prove the mandated skills, and the pinned roles inside them, actually ran.
 *
 * WHY THIS EXISTS
 * Schema rules say "Must use <skill> skill". Two independent validation runs invoked 0 of 6 such
 * skills and hand-wrote output in the right shape; a third (2026-10-05) loaded grill-me and then
 * skipped its Opus planner because the change "looked small". A rule the assistant judges is a
 * suggestion. This script does not ask the assistant what it did - it reads what the client
 * recorded, the same way scenario-gate / qa-gate / bug-gate observe a run instead of trusting it.
 *
 * WHAT IT OBSERVES (Claude Code only - the one client that writes a local transcript)
 *   ~/.claude/projects/<repo path with every non-alphanumeric char as '-'>/<session>.jsonl
 *   ...and <session>/subagents/agent-<id>.jsonl + .meta.json for each subagent.
 * A session counts for a change when it WROTE into openspec/changes/<change>/ (Write/Edit/
 * MultiEdit/NotebookEdit) or ran `openspec new change` / `openspec archive` naming it.
 * Merely reading the folder does not count, so a review session cannot lend its tool calls to a
 * change it did not work on.
 *
 * WHAT IT REQUIRES
 *   - every skill named by a "Must use <skill> skill" rule of an artifact that EXISTS in the change
 *     (rules come from `openspec instructions <artifact> --json`, i.e. the project's own config);
 *   - at verify, adversarial-code-review too when features.adversarial_review is true;
 *   - for each required skill mapped in skills_audit.skill_roles, the pinned subagent for that role,
 *     invoked AFTER the skill was loaded in the same session, running on the policy's model.
 * Waivers exist only as skills_audit.waive in .pdlc/agent-policy.yaml - committed and reviewed,
 * never decided in a chat.
 *
 * OUTPUTS (script-written; the assistant must never write them)
 *   <changeRoot>/.skills-executed     JSON ledger, merged across runs so evidence survives transcript cleanup
 *   <changeRoot>/.skills-gate-result  PASS | FAIL: <reasons> | NOT-OBSERVABLE: <reason>
 *   <changeRoot>/.models-used.md      which model ran each process, from the ledger (archive phase)
 *
 * Usage:  node .pdlc/skills-gate.cjs <change> [--phase propose|verify|archive]
 *         node .pdlc/skills-gate.cjs --hook        (Claude Code PreToolUse hook; reads stdin)
 * Exit 0 = PASS or NOT-OBSERVABLE, 1 = FAIL, 2 = could not run. In --hook mode, exit 2 BLOCKS the
 * tool call (that is the hook protocol) and the reason goes to stderr for the assistant to act on.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execSync, execFileSync } = require('child_process');

const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);
// Only commands that CREATE or ARCHIVE the change. `status` / `instructions` / `validate` are reads, and a
// review session that only ran them must not lend its tool calls to a change it did not work on.
const OPENSPEC_CMD_RE = /\bopenspec\s+(?:new\s+change|archive)\b/;

/* --------------------------------------------------------------------------
 * Policy. Same constraint as model-gate.cjs: no YAML library in a stock project,
 * so these blocks stay two levels deep with inline lists.
 * ------------------------------------------------------------------------ */
function readBlock(text, name) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^${name}:\\s*(#.*)?$`).test(l));
  if (start === -1) return null;
  const out = {};
  let section = null;
  for (let i = start + 1; i < lines.length; i++) {
    const raw = lines[i];
    const bare = raw.trim();
    if (!bare || bare.startsWith('#')) continue;
    if (/^\S/.test(raw)) break;
    const line = raw.replace(/\s+#.*$/, '').trimEnd();
    const indent = line.length - line.trimStart().length;
    const m = line.trim().match(/^["']?([A-Za-z0-9_.\-]+)["']?:\s*(.*)$/);
    if (!m) continue;
    const [, key, valRaw] = m;
    const val = valRaw.trim().replace(/^['"]|['"]$/g, '');
    if (indent === 2) {
      if (val === '') { section = key; out[key] = {}; continue; }
      section = null;
      out[key] = /^\[.*\]$/.test(val)
        ? val.slice(1, -1).split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
        : val;
    } else if (indent === 4 && section) {
      out[section][key] = val;
    }
  }
  return out;
}

const familyOf = (s) => ((String(s).toLowerCase().match(/\b(sonnet|opus|haiku|fable)\b/) || [])[1] || null);
const agentFor = (role) => role.replace(/_/g, '-');
const norm = (p) => String(p || '').replace(/\\/g, '/');
// The client records a placeholder such as "<synthetic>" for a turn that never reached a model.
const realModel = (m) => Boolean(m) && !/^</.test(String(m));

function loadPolicy(repo) {
  const file = path.join(repo, '.pdlc', 'agent-policy.yaml');
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const audit = readBlock(text, 'skills_audit');
  const model = readBlock(text, 'model_policy') || {};
  if (!audit) return null;
  return {
    mode: audit.mode || 'enforce',
    waive: Array.isArray(audit.waive) ? audit.waive : [],
    skillRoles: audit.skill_roles || {},
    escalated: model.escalated || {},
    defaultModel: model.default || null,
  };
}

/* --------------------------------------------------------------------------
 * What the change requires, from the openspec CLI (the project's own rules).
 * ------------------------------------------------------------------------ */
function openspecJson(repo, args) {
  const out = execSync(`openspec ${args} --json`, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out.slice(out.indexOf('{')));
}

// Several `openspec instructions` calls IN PARALLEL, in one helper process. They used to run one after another, about
// 1 s each, so the gate spent ~7 s per run on them - and it also runs from the hook on every write of a plan file
// (3.10: a tasks.md write took 21 s in a live run). Each entry is the parsed JSON, or null when that call failed.
function openspecJsonMany(repo, argsList) {
  if (!argsList.length) return [];
  const helper = "const {exec}=require('child_process');const a=JSON.parse(process.argv[1]);" +
    "Promise.all(a.map((x)=>new Promise((r)=>exec('openspec '+x+' --json',{cwd:process.cwd(),maxBuffer:1<<26},(e,o)=>{" +
    "if(e)return r(null);try{r(JSON.parse(o.slice(o.indexOf('{'))))}catch{r(null)}})))).then((r)=>process.stdout.write(JSON.stringify(r)));";
  try {
    const out = execFileSync(process.execPath, ['-e', helper, JSON.stringify(argsList)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
    return JSON.parse(out);
  } catch { return argsList.map(() => null); }
}

// The rules for an artifact come from the project's config.yaml and the schema. Cache them in the change folder,
// keyed by both, so repeat runs (the hook fires on every plan write) skip the CLI entirely until either changes.
function rulesCacheKey(repo, schemaName, artifacts) {
  const h = crypto.createHash('sha1');
  for (const f of [path.join(repo, 'openspec', 'config.yaml'), path.join(repo, 'openspec', 'schemas', String(schemaName || ''), 'schema.yaml')]) {
    try { h.update(fs.readFileSync(f)); } catch { h.update('-'); }
  }
  h.update(`${schemaName}|${artifacts.join(',')}`);
  return h.digest('hex');
}

function requiredSkills(repo, change, phase) {
  const status = openspecJson(repo, `status --change "${change}"`);
  const req = new Map();   // skill -> [artifacts]
  const present = Object.entries(status.artifactPaths || {}).filter(([, info]) => info && (info.existingOutputPaths || []).length).map(([a]) => a);
  const cacheFile = path.join(repo, 'openspec', 'changes', change, '.skills-rules-cache.json');
  const key = rulesCacheKey(repo, status.schemaName, present);
  let rulesBy = null;
  try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (c.key === key) rulesBy = c.rules; } catch { /* no cache */ }
  if (!rulesBy) {
    const got = openspecJsonMany(repo, present.map((a) => `instructions ${a} --change "${change}"`));
    rulesBy = {};
    present.forEach((a, i) => { if (got[i]) rulesBy[a] = got[i].rules || []; });
    // Cache only a complete answer: a failed call must be retried next time, not remembered as "no rules".
    if (Object.keys(rulesBy).length === present.length) { try { fs.writeFileSync(cacheFile, JSON.stringify({ key, rules: rulesBy }) + '\n'); } catch { /* read-only: fine */ } }
  }
  for (const artifact of present) {
    if (!rulesBy[artifact]) continue;
    const rules = rulesBy[artifact];
    for (const rule of rules) {
      for (const m of String(rule).matchAll(/must\s+use\s+`?([a-z0-9][a-z0-9:-]*)`?\s+skill/gi)) {
        const s = m[1].toLowerCase();
        if (!req.has(s)) req.set(s, []);
        req.get(s).push(artifact);
      }
    }
  }
  if (phase === 'verify' || phase === 'archive') {
    const cfg = path.join(repo, 'openspec', 'config.yaml');
    const on = fs.existsSync(cfg) && /^\s+adversarial_review:\s*true\b/m.test(fs.readFileSync(cfg, 'utf8'));
    if (on && !req.has('adversarial-code-review')) req.set('adversarial-code-review', ['verify']);
  }
  return { schema: status.schemaName, req };
}

/* --------------------------------------------------------------------------
 * What actually ran, from Claude Code (and Antigravity CLI) transcripts.
 * ------------------------------------------------------------------------ */
function isAgyTranscript(events) {
  return events.some((e) => e && (e.type === 'PLANNER_RESPONSE' || e.type === 'USER_INPUT'));
}

function unquoteAgyArg(v) {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  return v;
}

function normalizeAgyToolUse(tc, at, model, idx, sessTag) {
  const name = tc && tc.name;
  const args = (tc && tc.args) || {};
  const id = `agy:${sessTag}:${idx}:${name || 'tool'}`;
  if (name === 'read_file' || name === 'view_file') {
    const p = norm(unquoteAgyArg(args.Path || args.AbsolutePath || args.file_path));
    const sm = p.match(/\/skills\/([^/]+)\/SKILL\.md$/i);
    if (sm) return { id, name: 'Read', input: { file_path: p }, at, model, where: 'main', agy: true };
  }
  if (name === 'write_file' || name === 'edit_file' || name === 'write_to_file' || name === 'replace_file_content') {
    return { id, name: 'Write', input: { file_path: unquoteAgyArg(args.Path || args.TargetFile || args.file_path) }, at, model, where: 'main', agy: true };
  }
  if (name === 'run_command') {
    return { id, name: 'Bash', input: { command: String(unquoteAgyArg(args.CommandLine || args.command || '')) }, at, model, where: 'main', agy: true };
  }
  if (name === 'invoke_subagent') {
    const rawType = unquoteAgyArg(args.TypeName || args.Role || 'general-purpose');
    const roleRaw = String(rawType).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    const subModel = unquoteAgyArg(args.Model || null);
    return { id, name: 'Agent', input: { subagent_type: roleRaw, model: subModel }, at, model, where: 'main', agy: true, agySubModel: subModel };
  }
  return null;
}

function agyTranscriptSession(file, change, isHookSession) {
  const events = readJsonl(file);
  if (!events.length || !isAgyTranscript(events)) return null;
  // Derive session ID from .../brain/<conversationId>/.system_generated/logs/transcript(?:_full)?.jsonl
  const m = norm(file).match(/\/brain\/([^/]+)\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl$/i);
  const sessTag = m ? m[1] : path.basename(file, '.jsonl');
  const id = `agy-${sessTag}`;
  const uses = [];
  const mainModels = new Set();
  let first = null;
  let seq = 0;
  for (const e of events) {
    if (!first && e.created_at) first = e.created_at;
    if (e.type !== 'PLANNER_RESPONSE') continue;
    if (realModel(e.model)) mainModels.add(e.model);
    if (Array.isArray(e.tool_calls)) {
      for (const tc of e.tool_calls) {
        const u = normalizeAgyToolUse(tc, e.created_at, e.model, ++seq, sessTag);
        if (u) uses.push(u);
      }
    }
  }
  if (!isHookSession && !uses.some((u) => touchesChange(u, change))) return null;
  if (!mainModels.size && !uses.length) return null;
  const wf = uses.find((u) => u.name === 'Read' && /\/skills\/(openspec-[^/]+)\/SKILL\.md$/i.test(norm(u.input && u.input.file_path)));
  const label = wf ? norm(wf.input.file_path).match(/\/skills\/(openspec-[^/]+)\/SKILL\.md$/i)[1].replace(/^openspec-/, '').replace(/-change$|-specs$/, '') : 'other';
  return { id, mainModels: [...mainModels], uses, subagents: {}, label, first, mainEvents: [], agy: true };
}

function agyTranscriptFiles(repo, hookTranscript) {
  const files = new Set();
  if (hookTranscript && fs.existsSync(hookTranscript)) files.add(path.resolve(hookTranscript));
  if (process.env.PDLC_AGY_TRANSCRIPT && fs.existsSync(process.env.PDLC_AGY_TRANSCRIPT)) files.add(path.resolve(process.env.PDLC_AGY_TRANSCRIPT));
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
  if (fs.existsSync(brainDir)) {
    try {
      for (const entry of fs.readdirSync(brainDir)) {
        const logDir = path.join(brainDir, entry, '.system_generated', 'logs');
        const fullTf = path.join(logDir, 'transcript_full.jsonl');
        const compactTf = path.join(logDir, 'transcript.jsonl');
        if (fs.existsSync(fullTf)) files.add(fullTf);
        else if (fs.existsSync(compactTf)) files.add(compactTf);
      }
    } catch { /* ignore unreadable dirs */ }
  }
  return [...files];
}

function projectDirs(repo, hookTranscript) {
  const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const dirs = new Set();
  const enc = path.join(base, path.resolve(repo).replace(/[^a-zA-Z0-9]/g, '-'));
  if (fs.existsSync(enc)) dirs.add(enc);
  if (hookTranscript && fs.existsSync(hookTranscript)) dirs.add(path.dirname(hookTranscript));
  return [...dirs];
}

function readJsonl(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

function toolUses(events) {
  const out = [];
  for (const e of events) {
    if (e.type !== 'assistant' || !e.message || !Array.isArray(e.message.content)) continue;
    for (const c of e.message.content) if (c.type === 'tool_use') out.push({ ...c, at: e.timestamp, model: e.message.model });
  }
  return out;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The change name as a whole token: `edit-own-note` must not match inside `edit-own-note-v2`.
const nameToken = (change) => new RegExp(`(^|[\\s"'/\\\\])${esc(change)}($|[\\s"'/\\\\.,;:])`);

function touchesChange(use, change) {
  // The change folder, with or without a trailing slash ("cd openspec/changes/x" counts too).
  const folder = new RegExp(`openspec/changes/${esc(change)}($|[/\\s"'])`);
  if (WRITE_TOOLS.has(use.name)) {
    const p = norm(use.input && (use.input.file_path || use.input.notebook_path));
    return folder.test(p);
  }
  if (use.name === 'Skill') {
    // Running a PDLC workflow skill ON this change is working on it, whatever the session then writes.
    // Found by the 3.9 end-to-end run: verify's session ran openspec-verify-change and the adversarial
    // review for this change, wrote its result with `cd <folder>; printf > file`, and was not counted -
    // so the gate reported the review it had just watched run as "never ran".
    const skill = String((use.input && use.input.skill) || '');
    return /^(openspec-|opsx:)/.test(skill) && nameToken(change).test(String((use.input && use.input.args) || ''));
  }
  if (use.name === 'Bash' || use.name === 'PowerShell') {
    const cmd = String((use.input && use.input.command) || '');
    if (OPENSPEC_CMD_RE.test(cmd) && nameToken(change).test(cmd)) return true;
    // Writing an artifact with the shell instead of the Write tool is still writing it. Without this, a
    // session that hand-wrote the plan via `echo >` would not count, report NOT-OBSERVABLE and slip through.
    return folder.test(norm(cmd)) && /(>|\btee\b|\bcp\b|\bmv\b|Set-Content|Out-File|Add-Content|Copy-Item|Move-Item)/.test(cmd);
  }
  return false;
}

// A slash command typed by the user arrives as a user message, not a tool call:
// <command-name>/opsx:verify</command-name> ... <command-args>edit-own-note</command-args>
function commandOnChange(events, change) {
  return events.some((e) => {
    if (e.type !== 'user' || !e.message) return false;
    const c = typeof e.message.content === 'string' ? e.message.content
      : (Array.isArray(e.message.content) ? e.message.content.map((x) => x.text || '').join('\n') : '');
    const m = c.match(/<command-name>\/?(?:opsx[:-]|openspec-)[^<]*<\/command-name>[\s\S]*?<command-args>([\s\S]*?)<\/command-args>/);
    return Boolean(m && nameToken(change).test(m[1]));
  });
}

function observe(repo, change, sinceMs, hookTranscript) {
  const sessions = [];
  const live = new Set();   // every session whose transcript exists, qualifying or not
  for (const dir of projectDirs(repo, hookTranscript)) {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const main = path.join(dir, name);
      const id = name.replace(/\.jsonl$/, '');
      live.add(id);
      const subDir = path.join(dir, id, 'subagents');
      const subs = fs.existsSync(subDir) ? fs.readdirSync(subDir).filter((f) => f.endsWith('.jsonl')) : [];
      const fresh = [main, ...subs.map((s) => path.join(subDir, s))]
        .some((f) => { try { return fs.statSync(f).mtimeMs >= sinceMs; } catch { return false; } });
      if (!fresh) continue;
      // Cheap prefilter before parsing megabytes of JSON (the hook's own session always passes it).
      const mentions = (hookTranscript && path.resolve(main) === path.resolve(hookTranscript)) ||
        [main, ...subs.map((s) => path.join(subDir, s))]
          .some((f) => { try { return fs.readFileSync(f, 'utf8').includes(change); } catch { return false; } });
      if (!mentions) continue;

      const mainEvents = readJsonl(main);
      const mainUses = toolUses(mainEvents).map((u) => ({ ...u, where: 'main' }));
      const subagents = {};   // toolUseId -> { type, models:Set, uses }
      for (const s of subs) {
        const metaFile = path.join(subDir, s.replace(/\.jsonl$/, '.meta.json'));
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { /* no meta */ }
        const events = readJsonl(path.join(subDir, s));
        const models = new Set(events.filter((e) => e.type === 'assistant' && e.message && realModel(e.message.model))
          .map((e) => e.message.model));
        subagents[meta.toolUseId || s] = { type: meta.agentType, models, events, uses: toolUses(events).map((u) => ({ ...u, where: meta.agentType || 'subagent' })) };
      }
      const allUses = [...mainUses, ...Object.values(subagents).flatMap((a) => a.uses)];
      // In hook mode the session about to write tasks.md IS working on the change, whatever it did before.
      const isHookSession = hookTranscript && path.resolve(main) === path.resolve(hookTranscript);
      if (!isHookSession && !commandOnChange(mainEvents, change) && !allUses.some((u) => touchesChange(u, change))) continue;

      const mainModels = new Set();
      mainEvents.forEach((e) => { if (e.type === 'assistant' && e.message && realModel(e.message.model)) mainModels.add(e.message.model); });
      // A run that never reached a model (network failure, auth error) did no work - leave it out of the record.
      if (!mainModels.size && !allUses.length) continue;
      // Label the session by the PDLC workflow it ran, so the record reads "verify session", not "main session".
      const wf = mainUses.find((u) => u.name === 'Skill' && /^(openspec-|opsx:)/.test(String((u.input && u.input.skill) || '')));
      const label = wf ? String(wf.input.skill).replace(/^openspec-|^opsx:/, '').replace(/-change$|-specs$/, '') : 'other';
      const first = (mainEvents.find((e) => e.timestamp) || {}).timestamp || null;
      sessions.push({ id, mainModels: [...mainModels], uses: allUses, subagents, label, first, mainEvents });
    }
  }
  const seenAgyIds = new Set();
  for (const tf of agyTranscriptFiles(repo, hookTranscript)) {
    try {
      if (fs.statSync(tf).mtimeMs < sinceMs) continue;
    } catch { continue; }
    const isHook = Boolean(hookTranscript && path.resolve(tf) === path.resolve(hookTranscript));
    if (!isHook) {
      try { if (!fs.readFileSync(tf, 'utf8').includes(change)) continue; } catch { continue; }
    }
    const agySess = agyTranscriptSession(tf, change, isHook);
    if (agySess && !seenAgyIds.has(agySess.id)) {
      seenAgyIds.add(agySess.id);
      live.add(agySess.id);
      sessions.push(agySess);
    }
  }
  return { sessions, live };
}

/**
 * The sessions that belong to this change's RUN, for the reports (run summary, .models-used.md) - not for the
 * audit verdict. observe() admits any recent session that mentions and touches the change, which also catches a
 * session working on a different change that read this one's files: the 3.9.1 pilot's report listed an Opus
 * session from the day before and an "other" session of 39M tokens. The run log knows better: every PDLC step
 * writes events stamped with the session that ran it. Returns null (no filter) when the log holds no such
 * stamp - another client, logger off, or an older Claude Code without CLAUDE_CODE_SESSION_ID.
 * A session that ran a PDLC command on the change (`openspec new change` / `archive`) is kept even if it
 * logged nothing, so a step that skipped its logging cannot drop a real session from the record.
 */
function runSessionIds(repo, change, sessions) {
  let lines;
  try { lines = fs.readFileSync(path.join(repo, 'openspec', 'changes', change, 'run-log.jsonl'), 'utf8').split(/\r?\n/); } catch { return null; }
  const ids = new Set();
  for (const l of lines) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e && e.src !== 'transcript' && e.session_id && e.session_id !== 'unknown') ids.add(e.session_id);
  }
  if (!ids.size) return null;
  for (const s of sessions || []) if (s.mainEvents && commandOnChange(s.mainEvents, change)) ids.add(s.id);
  return ids;
}

/* --------------------------------------------------------------------------
 * Ledger: union of everything ever observed for this change, keyed by tool-use id.
 * ------------------------------------------------------------------------ */
function buildEntries(sessions) {
  const entries = [];
  for (const s of sessions) {
    for (const u of s.uses) {
      if (u.name === 'Skill' && u.input && u.input.skill) {
        entries.push({ id: u.id, kind: 'skill', name: String(u.input.skill).toLowerCase(), via: 'Skill', session: s.id, at: u.at, in: u.where });
      } else if (u.name === 'Read' && u.input && /\/skills\/([^/]+)\/SKILL\.md$/i.test(norm(u.input.file_path))) {
        entries.push({ id: u.id, kind: 'skill', name: norm(u.input.file_path).match(/\/skills\/([^/]+)\/SKILL\.md$/i)[1].toLowerCase(), via: 'Read SKILL.md', session: s.id, at: u.at, in: u.where });
      } else if (AGENT_TOOLS.has(u.name) && u.input) {
        const sub = s.subagents[u.id];
        entries.push({
          id: u.id, kind: 'agent', name: String(u.input.subagent_type || 'general-purpose'), session: s.id, at: u.at,
          requested_model: u.input.model || null,
          models: sub ? [...sub.models] : (u.agy && u.agySubModel ? [u.agySubModel] : []),
          via: u.agy ? 'agy' : undefined,
        });
      }
    }
    entries.push({ id: `main:${s.id}`, kind: 'session', name: `${s.label} session`, session: s.id, at: s.first, models: s.mainModels });
  }
  return entries;
}

function mergeLedger(file, fresh, liveSessions) {
  let prior = [];
  try { prior = JSON.parse(fs.readFileSync(file, 'utf8')).entries || []; } catch { /* first run */ }
  // A session whose transcript is still on disk was just re-judged from source, so its fresh entries are the
  // truth and any older ones (including from a session that no longer qualifies) are dropped. Prior entries
  // survive only for sessions whose transcript has since been cleaned up - that is what the ledger is for.
  prior = prior.filter((e) => !liveSessions.has(e.session));
  const byId = new Map(prior.map((e) => [e.id, e]));
  for (const e of fresh) {
    const old = byId.get(e.id);
    // A subagent transcript is only complete once the agent finishes; keep the richer record.
    if (!old || (e.models && e.models.length >= (old.models || []).length)) byId.set(e.id, e);
  }
  return [...byId.values()].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
}

/* --------------------------------------------------------------------------
 * Judge.
 * ------------------------------------------------------------------------ */
function judge(policy, req, entries) {
  const failures = [];
  const notes = [];
  for (const [skill, artifacts] of req) {
    if (policy.waive.includes(skill)) { notes.push(`${skill}: waived by skills_audit.waive in .pdlc/agent-policy.yaml`); continue; }
    const loads = entries.filter((e) => e.kind === 'skill' && (e.name === skill || e.name.endsWith(`:${skill}`)));
    if (!loads.length) {
      failures.push(`${skill} never ran (required by the ${[...new Set(artifacts)].join(', ')} rules) - invoke the skill; do not write its output by hand`);
      continue;
    }
    const role = policy.skillRoles[skill];
    if (!role) continue;
    const agent = agentFor(role);
    const want = policy.escalated[role] ? familyOf(policy.escalated[role]) : null;
    const runs = entries.filter((e) => e.kind === 'agent' && e.name === agent &&
      loads.some((l) => l.session === e.session && String(e.at) >= String(l.at)));
    if (!runs.length) {
      failures.push(`${skill} ran but its pinned role ${role} (subagent_type: ${agent}) never did - the skill's own steps require it`);
      continue;
    }
    if (want) {
      // Antigravity (agy) uses advisory model enforcement (Gemini/other model families, not sonnet/opus aliases).
      const hasAgyRun = runs.some((r) => r.via === 'agy');
      const ok = runs.some((r) => r.models.some((m) => familyOf(m) === want));
      const seen = [...new Set(runs.flatMap((r) => r.models))];
      if (!ok) {
        if (hasAgyRun) {
          notes.push(`${agent} ran under Antigravity (agy) with advisory model enforcement${seen.length ? ` (requested: ${seen.join(', ')})` : ''}`);
        } else {
          failures.push(seen.length
            ? `${agent} ran on ${seen.join(', ')} but the policy pins ${role} to ${want}`
            : `${agent} ran but its transcript records no model yet - re-run this gate once the subagent has finished`);
        }
      }
    }
  }
  return { failures, notes };
}

function modelsUsed(change, schema, entries, policy) {
  const lines = [
    `# Models used - ${change}`,
    '',
    `Generated by \`.pdlc/skills-gate.cjs\` from the client's own transcripts. Do not edit by hand.`,
    `Schema: ${schema || 'unknown'} · policy default: ${policy.defaultModel || 'unset'}`,
    '',
    '| Process | Kind | Model(s) recorded | When |',
    '|---|---|---|---|',
  ];
  for (const e of entries) {
    if (e.kind === 'skill') continue;
    lines.push(`| ${e.name} | ${e.kind === 'session' ? 'main session' : 'subagent'} | ${(e.models || []).join(', ') || 'not recorded'} | ${e.at || ''} |`);
  }
  lines.push('', '**Skills invoked:** ' + ([...new Set(entries.filter((e) => e.kind === 'skill').map((e) => e.name))].join(', ') || 'none observed'));
  return lines.join('\n') + '\n';
}

/* --------------------------------------------------------------------------
 * Main.
 * ------------------------------------------------------------------------ */
function run({ repo, change, phase, hookTranscript, write }) {
  const policy = loadPolicy(repo);
  if (!policy) return { code: 0, verdict: 'SKIPPED', text: 'skills gate: no skills_audit block in .pdlc/agent-policy.yaml - not enforced' };
  if (policy.mode === 'off') return { code: 0, verdict: 'SKIPPED', text: 'skills gate: skills_audit.mode is off' };

  const changeRoot = path.join(repo, 'openspec', 'changes', change);
  if (!fs.existsSync(changeRoot)) return { code: 2, verdict: 'ERROR', text: `skills gate: change not found at openspec/changes/${change}` };

  let schema; let req;
  try { ({ schema, req } = requiredSkills(repo, change, phase)); } catch (e) {
    return { code: 2, verdict: 'ERROR', text: `skills gate could not run: \`openspec status/instructions\` failed (${String(e.message).split('\n')[0]}). Is the openspec CLI installed?` };
  }

  // Only sessions active since the change was created can have worked on it.
  let sinceMs = 0;
  try {
    const created = (fs.readFileSync(path.join(changeRoot, '.openspec.yaml'), 'utf8').match(/created:\s*(\S+)/) || [])[1];
    if (created) sinceMs = Date.parse(created) - 36 * 3600 * 1000;
  } catch { /* no metadata: scan everything */ }

  const ledgerFile = path.join(changeRoot, '.skills-executed');
  const { sessions, live } = observe(repo, change, sinceMs, hookTranscript);
  const entries = mergeLedger(ledgerFile, buildEntries(sessions), live);
  const observed = entries.some((e) => e.kind === 'session');

  let verdict; let failures = []; let notes = [];
  if (!observed) {
    verdict = 'NOT-OBSERVABLE';
    notes.push('no Claude Code or Antigravity (agy) transcript worked on this change - the client keeps none (Cursor, Codex, OpenCode) or it was cleaned up; skill use cannot be proven either way');
  } else {
    ({ failures, notes } = judge(policy, req, entries));
    verdict = failures.length ? (policy.mode === 'report' ? 'FAIL (report-only)' : 'FAIL') : 'PASS';
  }

  if (write) {
    fs.writeFileSync(ledgerFile, JSON.stringify({
      change, schema, phase, generated_at: new Date().toISOString(),
      required: Object.fromEntries(req), verdict, failures, entries,
    }, null, 2) + '\n', 'utf8');
    const result = verdict === 'PASS' ? 'PASS' : verdict === 'NOT-OBSERVABLE' ? `NOT-OBSERVABLE: ${notes[0]}` : `${verdict}: ${failures.join('; ')}`;
    fs.writeFileSync(path.join(changeRoot, '.skills-gate-result'), result + '\n', 'utf8');
    if (phase === 'archive') {
      // The report lists this run's sessions only; the verdict above still judged every observed session.
      const ids = runSessionIds(repo, change, sessions);
      fs.writeFileSync(path.join(changeRoot, '.models-used.md'), modelsUsed(change, schema, ids ? entries.filter((e) => ids.has(e.session)) : entries, policy), 'utf8');
    }
  }

  // E14 (3.11): say what the gate SAW, so a FAIL ("X never ran") is debuggable - the reader can see what DID run
  // (a near-miss name, a skill that ran in a session the run-log filter dropped, or genuinely nothing).
  const sawSkills = [...new Set(entries.filter((e) => e.kind === 'skill').map((e) => e.name))];
  const sawAgents = [...new Set(entries.filter((e) => e.kind === 'agent').map((e) => e.name))];
  const sawSessions = entries.filter((e) => e.kind === 'session').map((e) => e.name);
  const text = [
    `Skills gate - ${change} (${schema || '?'}, phase ${phase}): required ${[...req.keys()].join(', ') || 'none'}`,
    ...notes.map((n) => `  note: ${n}`),
    ...failures.map((f) => `  FAIL: ${f}`),
    `  saw: skills [${sawSkills.join(', ') || 'none'}]; subagents [${sawAgents.join(', ') || 'none'}]; sessions [${sawSessions.join(', ') || 'none'}]`,
    verdict,
  ].join('\n');
  const code = verdict === 'FAIL' ? 1 : 0;
  return { code, verdict, text };
}

function hookMain() {
  let input = '';
  try { input = fs.readFileSync(0, 'utf8'); } catch { process.exit(0); }
  let h;
  try { h = JSON.parse(input); } catch { process.exit(0); }
  const tool = h.tool_name;
  const file = norm(h.tool_input && (h.tool_input.file_path || h.tool_input.notebook_path));
  if (!WRITE_TOOLS.has(tool)) process.exit(0);
  // Planning artifacts only; every other write passes untouched, so the hook costs nothing on ordinary edits.
  const a = file.match(/\/openspec\/changes\/([^/]+)\/(proposal\.md|design\.md|adr\.md|tasks\.md|specs\/.+\.md)$/);
  if (!a || a[1] === 'archive' || !CHANGE_RE.test(a[1])) process.exit(0);
  const repo = process.env.CLAUDE_PROJECT_DIR || h.cwd || process.cwd();
  // A plan written into a change the PDLC never created. Found by the 3.9.1 end-to-end run: a session wrote
  // openspec/changes/zz-guard/tasks.md into a folder that did not exist. The CLI said "change not found", the
  // gate returned an error rather than a FAIL, the write went through, and a stray change appeared with no
  // proposal, no skills and no record. Creating the change is a PDLC step; it does not happen by writing a file.
  if (!fs.existsSync(path.join(repo, 'openspec', 'changes', a[1]))) {
    process.stderr.write(`PDLC skills gate blocked ${a[2]}: change "${a[1]}" was never created. Create it through the ` +
      'PDLC first (the new or propose command, which runs `openspec new change`), then write its artifacts.\n');
    process.exit(2);
  }
  // Below: only the moment the plan is completed - the FIRST write of tasks.md.
  const m = a[2] === 'tasks.md' ? a : null;
  if (!m) process.exit(0);
  if (fs.existsSync(path.join(repo, 'openspec', 'changes', m[1], 'tasks.md'))) process.exit(0);
  // tasks.md before its prerequisites would skip this check entirely: with no proposal yet, nothing is
  // "required", so the plan's skills could be skipped by simply writing the plan in the wrong order. Use the
  // schema's own dependency graph (the CLI's `blocked` status) rather than a list of our own.
  try {
    const st = openspecJson(repo, `status --change "${m[1]}"`);
    const t = (st.artifacts || []).find((a) => a.id === 'tasks' || a.outputPath === 'tasks.md');
    if (t && t.status === 'blocked') {
      process.stderr.write(`PDLC skills gate blocked tasks.md: the schema (${st.schemaName}) says tasks comes after ` +
        `${(t.missingDeps || t.requires || []).join(', ')}, which do not exist yet. Create those artifacts first - ` +
        'through their skills - then write tasks.md.\n');
      process.exit(2);
    }
  } catch { /* CLI unavailable: fall through to the skills check below */ }
  let res;
  const started = Date.now();
  try { res = run({ repo, change: m[1], phase: 'propose', hookTranscript: h.transcript_path, write: true }); } catch { process.exit(0); }
  if (res.verdict === 'FAIL') {
    // Only a BLOCK is worth a run-log line. A pass here is followed seconds later by the planning step's own
    // skills-gate run, and logging both counted the one audit twice (3.9.1 pilot: "skills-audit 4 runs").
    try { require('./pdlc-log.cjs').gateResult(repo, m[1], 'skills-audit', 'fail', { duration_s: Math.round((Date.now() - started) / 1000) }); } catch { /* run logger absent */ }
    process.stderr.write(`PDLC skills gate blocked tasks.md: the plan is not complete until its mandated skills have run.\n${res.text}\n` +
      'Run each missing skill (and its pinned subagent) now, then write tasks.md again. Do not hand-write a skill\'s output.\n');
    process.exit(2);
  }
  process.exit(0);
}

function main() {
  if (process.argv.includes('--hook')) return hookMain();
  const change = process.argv[2];
  const pi = process.argv.indexOf('--phase');
  const phase = pi > -1 ? process.argv[pi + 1] : 'verify';
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) {
    console.error('usage: node .pdlc/skills-gate.cjs <change> [--phase propose|verify|archive]');
    process.exit(2);
  }
  if (!['propose', 'verify', 'archive'].includes(phase)) {
    console.error(`unknown --phase "${phase}" (propose | verify | archive)`);
    process.exit(2);
  }
  try { require('./pdlc-log.cjs').logGateOnExit(process.cwd(), change, 'skills-audit', '.skills-gate-result'); } catch { /* run logger absent */ }
  const res = run({ repo: process.cwd(), change, phase, write: true });
  console.log(res.text);
  if (res.code !== 2) console.log(`wrote openspec/changes/${change}/.skills-gate-result and .skills-executed`);
  process.exit(res.code);
}

// The run-log rollup reuses this reader, so a session counts for a change by exactly the same rules here and there.
module.exports = { observe, requiredSkills, judge, loadPolicy, readJsonl, toolUses, realModel, runSessionIds, run, agyTranscriptSession };
if (require.main === module) main();
