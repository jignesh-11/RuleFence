#!/usr/bin/env node
/**
 * pdlc-log.cjs - the ONLY writer of a change's run log (openspec/changes/<change>/run-log.jsonl).
 *
 * The run log records how a PDLC cycle actually ran - phases, gates and their attempts, which skills and
 * models ran, friction - so the problems people hit become visible without asking them to report anything.
 * It is OFF unless openspec/config.yaml sets `features.run_logger: true`; when off, every call is a silent
 * no-op, so instrumented commands cost nothing in projects that do not use it.
 *
 * WHAT IT GUARANTEES
 *   - The script, never the assistant, sets ts, seq, run_id, session_id and client.
 *   - Every event is validated against .pdlc/run-log.schema.json; an invalid event is REJECTED, not written.
 *     The schema lists every allowed field (additionalProperties: false) and caps every string, so a prompt,
 *     code, a command line or file contents cannot ride along in an unlisted field.
 *   - Free text that still looks like a credential, an email address or a long number is rejected.
 *   - No identity: no user name, email or git author is ever read or written. Reports aggregate by change,
 *     gate and phase - never by person.
 *   - Local only. No network call, ever.
 *
 * CLI (used by the PDLC skills):
 *   node .pdlc/pdlc-log.cjs <change> <event> [--phase P] [--src S] [--client C] key=value ...
 *   Auto-filled when omitted: run.start (change_id, schema, pdlc_version, task_backend, flags, git_branch),
 *   phase.exit duration_s (from its phase.enter), apply.iteration n, gate.result attempt.
 *   Exit 0 = written or logger off, 1 = event rejected (reason printed), 2 = usage error.
 * Library (used by the gate scripts and the rollup): enabled(), append(), gateResult(), relPath().
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const SCHEMA_FILE = path.join(__dirname, 'run-log.schema.json');
const MAX_LINE = 4000;

/* ---------- configuration ------------------------------------------------- */
function features(repo) {
  const out = {};
  try {
    const lines = fs.readFileSync(path.join(repo, 'openspec', 'config.yaml'), 'utf8').split(/\r?\n/);
    const start = lines.findIndex((l) => /^features:\s*(#.*)?$/.test(l));
    if (start === -1) return out;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^\S/.test(lines[i]) && !lines[i].startsWith('#')) break;
      const m = lines[i].match(/^\s+([a-z_]+):\s*(true|false)\b/);
      if (m) out[m[1]] = m[2] === 'true';
    }
  } catch { /* no config: everything off */ }
  return out;
}
const enabled = (repo) => features(repo).run_logger === true;
// The archive feedback question is ON by default once the logger is on; a project turns it off explicitly.
const feedbackEnabled = (repo) => enabled(repo) && features(repo).run_logger_feedback !== false;

/* ---------- schema validation (the subset the generator emits) ------------ */
let SCHEMA = null;
function schema() { if (!SCHEMA) SCHEMA = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8')); return SCHEMA; }

function checkValue(spec, v, where, errs) {
  if (spec.const !== undefined && v !== spec.const) errs.push(`${where} must be ${spec.const}`);
  if (spec.enum && !spec.enum.includes(v)) errs.push(`${where} "${String(v).slice(0, 40)}" is not one of ${spec.enum.slice(0, 8).join('|')}${spec.enum.length > 8 ? '|...' : ''}`);
  switch (spec.type) {
    case 'string':
      if (typeof v !== 'string') errs.push(`${where} must be a string`);
      else if (spec.maxLength && v.length > spec.maxLength) errs.push(`${where} is longer than ${spec.maxLength} characters`);
      else if (spec.pattern && !new RegExp(spec.pattern).test(v)) errs.push(`${where} "${v.slice(0, 40)}" must be a lowercase-hyphen name (${spec.pattern})`);
      break;
    case 'integer': if (!Number.isInteger(v) || (spec.minimum !== undefined && v < spec.minimum)) errs.push(`${where} must be a whole number >= ${spec.minimum || 0}`); break;
    case 'number': if (typeof v !== 'number' || !isFinite(v) || (spec.minimum !== undefined && v < spec.minimum)) errs.push(`${where} must be a number >= ${spec.minimum || 0}`); break;
    case 'boolean': if (typeof v !== 'boolean') errs.push(`${where} must be true or false`); break;
    case 'array':
      if (!Array.isArray(v)) { errs.push(`${where} must be a list`); break; }
      if (spec.maxItems && v.length > spec.maxItems) errs.push(`${where} has more than ${spec.maxItems} items`);
      v.forEach((x, i) => checkValue(spec.items || {}, x, `${where}[${i}]`, errs));
      break;
    case 'object': if (!v || typeof v !== 'object' || Array.isArray(v)) errs.push(`${where} must be an object`); break;
    default: break;
  }
}

function validate(ev) {
  const s = schema(); const errs = [];
  if (!ev || typeof ev !== 'object') return ['event is not an object'];
  for (const k of s.required) if (!(k in ev)) errs.push(`missing ${k}`);
  for (const k of Object.keys(ev)) if (!s.properties[k]) errs.push(`field "${k}" is not allowed in the envelope`);
  for (const [k, spec] of Object.entries(s.properties)) if (k in ev) checkValue(spec, ev[k], k, errs);
  const rule = s.allOf.find((r) => r.if.properties.event.const === ev.event);
  if (rule && ev.d && typeof ev.d === 'object') {
    const d = rule.then.properties.d;
    for (const k of d.required || []) if (!(k in ev.d)) errs.push(`d.${k} is required for ${ev.event}`);
    for (const k of Object.keys(ev.d)) {
      if (!d.properties[k]) errs.push(`d.${k} is not a field of ${ev.event}`);
      else checkValue(d.properties[k], ev.d[k], `d.${k}`, errs);
    }
  }
  return errs;
}

/* ---------- E15 (3.11): shorten an over-long field instead of rejecting the event ---------------------------
 * A long path, command line or counts string is better recorded TRUNCATED than dropped - rejecting the event over
 * one long field loses the whole record (and the time or outcome it carried). Length is no longer a rejection
 * reason; enum / pattern / type / required still are. */
const SHORT_MARK = '...';
function shortenValue(spec, v) {
  if (!spec) return v;
  if (spec.type === 'string' && typeof v === 'string' && spec.maxLength && v.length > spec.maxLength) {
    return spec.maxLength > SHORT_MARK.length ? v.slice(0, spec.maxLength - SHORT_MARK.length) + SHORT_MARK : v.slice(0, spec.maxLength);
  }
  if (spec.type === 'array' && Array.isArray(v)) {
    const a = spec.maxItems && v.length > spec.maxItems ? v.slice(0, spec.maxItems) : v;
    return spec.items ? a.map((x) => shortenValue(spec.items, x)) : a;
  }
  return v;
}
function shorten(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  const s = schema();
  for (const [k, spec] of Object.entries(s.properties)) if (k in ev) ev[k] = shortenValue(spec, ev[k]);
  const rule = s.allOf.find((r) => r.if.properties.event.const === ev.event);
  if (rule && ev.d && typeof ev.d === 'object') {
    const d = rule.then.properties.d;
    for (const k of Object.keys(ev.d)) if (d.properties[k]) ev.d[k] = shortenValue(d.properties[k], ev.d[k]);
  }
  return ev;
}

/* ---------- privacy filter on free text ----------------------------------- */
let SECRET_RULES = [];
try { SECRET_RULES = require('./secrets-gate.cjs').RULES || []; } catch { /* secrets gate absent: patterns below still apply */ }
const PERSONAL = [
  { id: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { id: 'long-number', re: /\b\d[\d -]{11,}\d\b/ },             // card, phone, account numbers
  { id: 'absolute-path', re: /(^|[\s"'(])([A-Za-z]:\\|\/(home|Users|root)\/)/ },
];
function privacyProblems(ev) {
  const errs = [];
  const walk = (v, where) => {
    if (typeof v === 'string') {
      for (const r of [...SECRET_RULES, ...PERSONAL]) {
        const m = v.match(r.re);
        if (m && !(r.value && /^(\*+|<[^>]*>|\{[^}]*\})$/.test(m[r.value] || ''))) errs.push(`${where} looks like ${r.id} - the run log never stores it`);
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
  };
  walk(ev.d, 'd');
  return errs;
}

/** A path as it may appear in the log: repository-relative, forward slashes; anything outside the repo is
 *  reduced to its file name so no user directory or machine layout is recorded. */
function relPath(repo, p) {
  const n = String(p || '').replace(/\\/g, '/');
  const r = path.relative(repo, path.resolve(repo, n)).replace(/\\/g, '/');
  return !r || r.startsWith('..') || path.isAbsolute(r) ? path.basename(n) : r;
}

/* ---------- writing -------------------------------------------------------- */
function clientName() {
  if (process.env.PDLC_CLIENT) return process.env.PDLC_CLIENT;
  if (process.env.CLAUDECODE) return 'claude';
  if (process.env.OPENCODE || process.env.OPENCODE_SESSION) return 'opencode';
  if (process.env.CURSOR_TRACE_ID || process.env.CURSOR_AGENT) return 'cursor';
  if (process.env.CODEX_SANDBOX || process.env.CODEX_HOME) return 'codex';
  if (process.env.ANTIGRAVITY_CLI || process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.AGY_SESSION_ID) return 'agy';
  return 'unknown';
}
const sessionId = () => String(process.env.CLAUDE_CODE_SESSION_ID || process.env.ANTIGRAVITY_CONVERSATION_ID || process.env.PDLC_SESSION_ID || 'unknown').slice(0, 64);

function readLog(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

function withLock(file, fn) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + 5000;
  for (;;) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.unlinkSync(lock); continue; } } catch { /* raced */ }
      if (Date.now() > deadline) throw new Error('run log is locked by another writer');
      const until = Date.now() + 25; while (Date.now() < until) { /* brief spin; no sleep in sync node */ }
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* gone */ } }
}

/**
 * Append events to a change's run log. Each item: { event, d, phase?, src?, client?, session_id?, ts? }.
 * Returns { written, rejected: [{event, errors}] }. Never writes a rejected event. Throws only on I/O failure.
 */
function append(repo, change, items) {
  const out = { written: 0, rejected: [] };
  if (!enabled(repo)) return out;
  if (!CHANGE_RE.test(change)) { out.rejected.push({ event: '*', errors: ['invalid change name'] }); return out; }
  const root = path.join(repo, 'openspec', 'changes', change);
  if (!fs.existsSync(root)) { out.rejected.push({ event: '*', errors: [`openspec/changes/${change} not found`] }); return out; }
  const file = path.join(root, 'run-log.jsonl');
  withLock(file, () => {
    const existing = readLog(file);
    const seqBy = {};
    for (const e of existing) seqBy[e.session_id] = Math.max(seqBy[e.session_id] || 0, e.seq || 0);
    const lines = [];
    for (const it of items) {
      const sid = String(it.session_id || sessionId()).slice(0, 64);
      seqBy[sid] = (seqBy[sid] || 0) + 1;
      const ev = {
        v: 1, ts: it.ts || new Date().toISOString(), run_id: change, session_id: sid, seq: seqBy[sid],
        event: it.event, ...(it.phase ? { phase: it.phase } : {}), src: it.src || 'command',
        client: it.client || clientName(), d: it.d || {},
      };
      shorten(ev);                                 // E15: clamp over-long fields rather than reject the event
      const errors = [...validate(ev), ...privacyProblems(ev)];
      const line = JSON.stringify(ev);
      if (line.length > MAX_LINE) errors.push(`event is ${line.length} bytes; the limit is ${MAX_LINE}`);
      if (errors.length) { seqBy[sid] -= 1; out.rejected.push({ event: it.event, errors }); continue; }
      lines.push(line);
    }
    if (lines.length) fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8');
    out.written = lines.length;
  });
  return out;
}

/** For gate scripts: record one gate result. Never throws - a logging problem must never break a gate. */
function gateResult(repo, change, gate, outcome, extra = {}) {
  try {
    if (!enabled(repo)) return;
    const file = path.join(repo, 'openspec', 'changes', change, 'run-log.jsonl');
    const attempt = readLog(file).filter((e) => e.event === 'gate.result' && e.d && e.d.gate === gate).length + 1;
    const d = { gate, attempt, outcome, ...extra };
    if (d.counts) d.counts = String(d.counts).slice(0, 80);
    const r = append(repo, change, [{ event: 'gate.result', src: 'command', d }]);
    if (r.rejected.length) process.stderr.write(`run log: gate.result not recorded (${r.rejected[0].errors.join('; ')})\n`);
  } catch (e) {
    process.stderr.write(`run log: gate.result not recorded (${e.message})\n`);
  }
}

/**
 * Latest disposition per review finding (3.15 finding-id foundation). review.finding is append-only, so a
 * finding logged `open` in one round and `fixed` in the next appears as two events that cannot be paired by
 * text (the `category` wording is reworded between rounds). When the reviewer emits a stable `finding_id`,
 * this collapses the history to the LAST event per (gate, finding_id) - the finding's END STATE - so a count
 * of "open HIGH at archive" is real, not a double-count. Events with no finding_id cannot be paired (pre-3.15
 * logs, or an un-updated emitter), so each is kept as its own entry, exactly as before.
 * Returns [{ finding_id, gate, severity, disposition, category, ts }], one per distinct finding.
 */
function findingsLatest(repo, change) {
  const file = path.join(repo, 'openspec', 'changes', change, 'run-log.jsonl');
  const byKey = new Map();
  let anon = 0;
  for (const e of readLog(file)) {
    if (e.event !== 'review.finding' || !e.d) continue;
    const d = e.d;
    const key = d.finding_id ? `${d.gate || ''}\u0000${d.finding_id}` : `\u0000anon${anon++}`;
    byKey.set(key, { finding_id: d.finding_id || null, gate: d.gate || '', severity: d.severity, disposition: d.disposition, category: d.category || '', ts: e.ts });
  }
  return [...byKey.values()];
}

/**
 * For gate scripts: register once, after the change name is known. When the script exits, the result file it
 * wrote in THIS run is turned into gate.result (PASS / FAIL) or gate.skipped (NOT-APPLICABLE / NOT-OBSERVABLE),
 * and a crash or usage error (exit 2) into gate.result outcome=error. Logging happens at the moment the gate
 * ran, so a fail-fix-rerun loop is recorded as attempts 1, 2, 3 - not collapsed into the final state.
 */
function logGateOnExit(repo, change, gate, resultFile) {
  const started = Date.now();
  process.on('exit', (code) => {
    try {
      if (!enabled(repo)) return;
      const f = path.join(repo, 'openspec', 'changes', change, resultFile);
      let text = '';
      try { if (fs.statSync(f).mtimeMs >= started - 1000) text = fs.readFileSync(f, 'utf8').trim(); } catch { /* not written this run */ }
      const d = { duration_s: Math.round((Date.now() - started) / 1000) };
      // 3.14: carry the failure reason from the result file into the event. A FAIL event was only {outcome,
      // duration_s} - the reason sat in the result file but never in the log, so a failure (e.g. model-policy) was
      // undiagnosable from run-log.jsonl. Capture a short reason for fail/error; a PASS needs none.
      const why = (t) => t.replace(/^(FAIL|ERROR):?\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (/^PASS/.test(text)) return gateResult(repo, change, gate, 'pass', d);
      if (/^FAIL/.test(text)) return gateResult(repo, change, gate, 'fail', why(text) ? { ...d, reason: why(text) } : d);
      if (/^NOT-APPLICABLE/.test(text) || /^NOT-OBSERVABLE/.test(text)) {
        append(repo, change, [{ event: 'gate.skipped', d: { gate, reason: /^NOT-APPLICABLE/.test(text) ? 'not-applicable' : 'tool-unsupported' } }]);
        return undefined;
      }
      if (code === 2) return gateResult(repo, change, gate, 'error', { ...d, reason: why(text) || 'gate script exited 2 (could not run)' });
      return undefined;   // mode off / nothing judged: no event
    } catch { return undefined; }
  });
}

/* ---------- CLI ------------------------------------------------------------ */
function coerce(event, key, raw) {
  const rule = schema().allOf.find((r) => r.if.properties.event.const === event);
  const spec = rule && rule.then.properties.d.properties[key];
  if (!spec) return raw;
  if (spec.type === 'integer') return /^\d+$/.test(raw) ? Number(raw) : raw;
  if (spec.type === 'number') return /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
  if (spec.type === 'boolean') return raw === 'true' ? true : raw === 'false' ? false : raw;
  if (spec.type === 'array') return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  return raw;
}

function autofill(repo, change, event, phase, d) {
  const file = path.join(repo, 'openspec', 'changes', change, 'run-log.jsonl');
  const log = readLog(file);
  if (event === 'run.start') {
    d.change_id = d.change_id || change;
    try { d.pdlc_version = d.pdlc_version || fs.readFileSync(path.join(repo, 'pdlc-version'), 'utf8').trim().slice(0, 16); } catch { d.pdlc_version = d.pdlc_version || 'unknown'; }
    try { const s = (fs.readFileSync(path.join(repo, 'openspec', 'changes', change, '.openspec.yaml'), 'utf8').match(/^schema:\s*(\S+)/m) || [])[1]; if (s && !d.schema) d.schema = s.slice(0, 40); } catch { /* none */ }
    try {
      const cfg = fs.readFileSync(path.join(repo, 'openspec', 'config.yaml'), 'utf8');
      const tb = (cfg.match(/^task_source:\s*(orbit|gsheet|none)\b/m) || [])[1];
      if (tb && !d.task_backend) d.task_backend = tb;
    } catch { /* none */ }
    if (!d.flags) d.flags = Object.entries(features(repo)).filter(([, v]) => v).map(([k]) => k.slice(0, 40)).slice(0, 20);
    if (!d.git_branch) { try { d.git_branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().slice(0, 120); } catch { /* not a repo */ } }
    // 3.15 governance marker: stamp pdlc_governance into the change's .openspec.yaml at CHANGE CREATION - the
    // first run.start of the change. A change already in flight has a prior run.start, so it is never stamped
    // and stays grandfathered; a brand-new change gets the current version and the 3.15 rules apply to it.
    // Best-effort and idempotent - never re-stamps, never breaks logging.
    if (!log.some((e) => e.event === 'run.start') && d.pdlc_version && d.pdlc_version !== 'unknown') {
      try {
        const meta = path.join(repo, 'openspec', 'changes', change, '.openspec.yaml');
        if (fs.existsSync(meta)) {
          const t = fs.readFileSync(meta, 'utf8');
          if (!/^pdlc_governance:\s*\S/m.test(t)) {
            const eol = t.includes('\r\n') ? '\r\n' : '\n';
            const kept = t.split(/\r?\n/); while (kept.length && kept[kept.length - 1] === '') kept.pop();
            kept.push(`pdlc_governance: "${String(d.pdlc_version).replace(/^v/i, '')}"`);
            fs.writeFileSync(meta, kept.join(eol) + eol, 'utf8');
          }
        }
      } catch { /* governance stamp is best-effort */ }
    }
  }
  if (event === 'phase.exit' && d.duration_s === undefined) {
    // Timed from THIS session's start of the phase, never another session's: when verify sends work back, the
    // second apply runs in a new session, and an earlier session's phase.enter would make a 3-minute apply look
    // like hours. Without a phase.enter here: the phase's resource-guard mark (each phase session marks at its
    // start), if it is newer than the last exit of this phase; else this session's first event.
    const sid = sessionId();
    const mine = log.filter((e) => e.session_id === sid);
    const enter = [...mine].reverse().find((e) => e.event === 'phase.enter' && (!phase || e.phase === phase));
    let start = enter ? Date.parse(enter.ts) : NaN;
    if (!enter && phase) {
      let mark = NaN;
      try { mark = Date.parse(JSON.parse(fs.readFileSync(path.join(repo, 'openspec', 'changes', change, '.pdlc-resource-marks.json'), 'utf8')).phases[phase].at); } catch { /* no mark */ }
      const lastExit = [...log].reverse().find((e) => e.event === 'phase.exit' && e.phase === phase);
      if (Number.isFinite(mark) && (!lastExit || mark > Date.parse(lastExit.ts))) start = mark;
    }
    if (!Number.isFinite(start) && mine.length) start = Date.parse(mine[0].ts);
    d.duration_s = Number.isFinite(start) ? Math.max(0, Math.round((Date.now() - start) / 1000)) : 0;
  }
  if (event === 'apply.iteration' && d.n === undefined) d.n = log.filter((e) => e.event === 'apply.iteration').length + 1;
  if (event === 'gate.result' && d.attempt === undefined) d.attempt = log.filter((e) => e.event === 'gate.result' && e.d && e.d.gate === d.gate).length + 1;
  return d;
}

/** The repository: the nearest folder upward that holds openspec/config.yaml. Called from inside a change folder, the
 *  current folder has no config, so the logger looked switched off and every event was silently dropped. */
function repoRoot(start) {
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'openspec', 'config.yaml'))) return d;
    if (path.dirname(d) === d) return path.resolve(start);
  }
}

function main() {
  const args = process.argv.slice(2);
  const [change, event] = args;
  if (!change || !event || change.startsWith('-') || !CHANGE_RE.test(change)) {
    console.error('usage: node .pdlc/pdlc-log.cjs <change> <event> [--phase P] [--src S] [--client C] key=value ...');
    process.exit(2);
  }
  const repo = repoRoot(process.cwd());
  if (!enabled(repo)) process.exit(0);           // logger off: silent no-op
  const opts = {}; const d = {};
  for (let i = 2; i < args.length; i++) {
    const a = args[i];
    if (a === '--phase' || a === '--src' || a === '--client') { opts[a.slice(2)] = args[++i]; continue; }
    const m = a.match(/^([a-z_]+)=(.*)$/s);
    if (!m) { console.error(`run log: cannot read "${a.slice(0, 40)}" - use key=value`); process.exit(2); }
    d[m[1]] = coerce(event, m[1], m[2]);
  }
  try {
    const r = append(repo, change, [{ event, d: autofill(repo, change, event, opts.phase, d), phase: opts.phase, src: opts.src, client: opts.client }]);
    if (r.rejected.length) { console.error(`run log: ${event} rejected - ${r.rejected[0].errors.join('; ')}`); process.exit(1); }
  } catch (e) {
    console.error(`run log: not written (${e.message})`);
    process.exit(1);
  }
}

module.exports = { enabled, feedbackEnabled, features, validate, shorten, privacyProblems, append, gateResult, logGateOnExit, relPath, readLog, findingsLatest };
if (require.main === module) main();
