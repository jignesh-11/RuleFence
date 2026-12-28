#!/usr/bin/env node
/**
 * PDLC phase loop (3.10). When verify sends work back, the developer used to switch sessions by hand: a new session
 * for apply, another for verify, again and again on a big story. This drives that loop itself, keeping the rule
 * that every phase runs in its OWN new session: each round is one fresh headless apply session, then one fresh
 * headless verify session, strictly one after the other, until verify passes.
 *
 *   node .pdlc/phase-loop.cjs <change> --client <claude|codex|opencode|cursor|agy> [--max-rounds N]
 *
 * It stops and hands back to the developer when:
 *   - a round needs a decision, a permission or anything it must not guess: the round writes the question to
 *     <changeRoot>/.loop-stop.md and ends (exit 3);
 *   - a round changed the plan (proposal, design, spec scenarios, ADR, task wording - not checkboxes): a plan change
 *     is the developer's approval (exit 3);
 *   - a round's session failed (exit 3), or verify still fails after max rounds (exit 1, default 3).
 * Exit 0 = verify PASS (archive next, in a new session). 4 = not available here (no headless CLI for this tool, or
 * switched off): the developer runs apply in a new session as before. 5 = another loop is running in this repository.
 * 6 = called from inside an automatic round: a round never starts a loop of its own. 2 = usage.
 *
 * Settings, in .pdlc/agent-policy.yaml:   phase_loop:  enabled: true   max_rounds: 3
 * The headless command per tool can be replaced with PDLC_LOOP_CMD_<CLIENT> = a JSON array, "{prompt}" marks the
 * prompt argument. Rounds run with the permissions that command gives; the defaults never skip permission checks.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const CHANGE_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const ROUND_TIMEOUT_MS = 60 * 60 * 1000;
// The tools a phase needs (read, edit, run builds and tests, the PDLC's skills and reviewer subagents). Never
// --dangerously-skip-permissions / bypass: what is not listed stays denied.
const DEFAULT_CMDS = {
  // --allowedTools takes several values: written as one --allowedTools=<list> argument, after the prompt, so the
  // prompt is never taken for a tool name.
  claude: ['claude', '-p', '{prompt}', '--model', 'sonnet', '--allowedTools=Read,Write,Edit,MultiEdit,Glob,Grep,Skill,Agent,TodoWrite,Bash'],
  codex: ['codex', 'exec', '{prompt}'],
  opencode: ['opencode', 'run', '{prompt}'],
  cursor: ['cursor-agent', '-p', '{prompt}'],
  agy: ['agy', '-p', '{prompt}', '--mode', 'accept-edits'],
};
const AGY_SKILL = {
  propose: 'openspec-propose',
  new: 'openspec-new-change',
  ff: 'openspec-ff-change',
  continue: 'openspec-continue-change',
  apply: 'openspec-apply-change',
  verify: 'openspec-verify-change',
  archive: 'openspec-archive-change',
  bug: 'openspec-bug',
  run: 'openspec-run',
};
const COMMAND_NAME = {
  claude: (p) => `/opsx:${p}`,
  cursor: (p) => `/opsx-${p}`,
  opencode: (p) => `/opsx-${p}`,
  codex: (p) => `/opsx:${p}`,
  agy: (p) => `Activate the ${AGY_SKILL[p] || `openspec-${p}`} skill for change`,
};

const repoRoot = () => { for (let d = process.cwd(); ; d = path.dirname(d)) { if (fs.existsSync(path.join(d, 'openspec'))) return d; if (path.dirname(d) === d) return process.cwd(); } };
const REPO = repoRoot();
const say = (s) => console.log(`[phase-loop] ${s}`);

function policy() {
  let text = ''; try { text = fs.readFileSync(path.join(REPO, '.pdlc', 'agent-policy.yaml'), 'utf8').replace(/\r\n/g, '\n'); } catch { /* defaults */ }
  const block = (text.match(/^phase_loop:[ \t]*\n((?:[ \t]+.*(?:\n|$)|[ \t]*(?:\n|$))*)/m) || [])[1] || '';
  const val = (k) => (block.match(new RegExp(`^[ \\t]+${k}:[ \\t]*([^#\\n]*)`, 'm')) || [])[1];
  const en = (val('enabled') || '').trim(); const mr = Number((val('max_rounds') || '').trim());
  const fc = (val('full_cycle') || '').trim(); const mcp = Number((val('max_cycle_phases') || '').trim());
  // grill_me is its own top-level block.
  const gmBlock = (text.match(/^grill_me:[ \t]*\n((?:[ \t]+.*(?:\n|$)|[ \t]*(?:\n|$))*)/m) || [])[1] || '';
  const gm = ((gmBlock.match(/^[ \t]+auto:[ \t]*([^#\n]*)/m) || [])[1] || '').trim();
  // COUPLING (3.16): full_cycle: true FORCES automated grill-me. A headless auto-advance has nobody to answer a
  // live interview, so grillAuto is true whenever fullCycle is true, whatever grill_me.auto says. When full_cycle
  // is false the grill_me.auto value stands on its own (interactive by default, automated if set).
  const full = fc === 'true';
  return {
    enabled: en !== 'false', maxRounds: Number.isInteger(mr) && mr > 0 ? mr : 3,
    fullCycle: full, maxCyclePhases: Number.isInteger(mcp) && mcp > 0 ? mcp : 8, grillAuto: gm === 'true' || full,
  };
}

/** A program on PATH (with the Windows extensions), or an absolute path that exists. */
function which(prog) {
  if (path.isAbsolute(prog)) return fs.existsSync(prog) ? prog : null;
  const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase())] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const f = path.join(dir, prog + ext);
      try { if (fs.statSync(f).isFile() && (process.platform === 'win32' ? ext !== '' || /\.(exe|cmd|bat|com)$/i.test(f) : true)) return f; } catch { /* next */ }
    }
  }
  return null;
}

function command(client) {
  const env = process.env[`PDLC_LOOP_CMD_${client.toUpperCase()}`];
  if (env) { try { const a = JSON.parse(env); if (Array.isArray(a) && a.length && a.every((x) => typeof x === 'string')) return a; } catch { /* fall back */ } }
  return DEFAULT_CMDS[client];
}

/** Run one headless phase session. A .cmd/.bat shim (npm on Windows) goes through cmd.exe; prompts hold no cmd metacharacters. */
function runSession(argv, prompt, env) {
  const args = argv.slice(1).map((a) => (a === '{prompt}' ? prompt : a));
  const exe = which(argv[0]);
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    const line = [exe, ...args].map((a) => `"${String(a).replace(/"/g, '')}"`).join(' ');
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { cwd: REPO, env, encoding: 'utf8', timeout: ROUND_TIMEOUT_MS, windowsVerbatimArguments: true, maxBuffer: 64 * 1024 * 1024 });
  }
  return spawnSync(exe, args, { cwd: REPO, env, encoding: 'utf8', timeout: ROUND_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Shared per-run context (logging, reports, plan snapshot, env). */
function setup(change, root, client, cmd, maxRounds, pol) {
  const logFile = path.join(root, '.phase-loop.log');
  const note = (s) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${s}\n`);
  const reports = path.join(root, '.phase-loop'); fs.mkdirSync(reports, { recursive: true });
  const stopFile = path.join(root, '.loop-stop.md');
  let guard = null; try { guard = require('./verify-guard.cjs'); } catch { /* plan check unavailable */ }
  const plan = () => (guard ? guard.planFiles(root) : {});
  const rel = (p) => path.relative(REPO, p).split(path.sep).join('/');
  const env = { ...process.env };
  delete env.CLAUDE_CODE_SESSION_ID; delete env.PDLC_SESSION_ID; delete env.ANTIGRAVITY_CONVERSATION_ID;   // each round/phase is its own session
  const verifyNow = () => { try { return fs.readFileSync(path.join(root, '.verify-result'), 'utf8').trim().split('\n')[0]; } catch { return ''; } };
  return { change, root, client, cmd, maxRounds, logFile, note, reports, stopFile, plan, rel, env, verifyNow,
    fullCycle: pol.fullCycle, maxCyclePhases: pol.maxCyclePhases, grillAuto: pol.grillAuto };
}

/** The apply<->verify loop (unchanged behaviour). 0 = verify PASS, 1 = still failing, 3 = hand back. */
function applyVerifyLoop(ctx) {
  const { change, root, client, cmd, maxRounds, note, reports, stopFile, plan, rel, env, verifyNow } = ctx;
  if (/^PASS/.test(verifyNow())) { say('verify already passed - nothing to loop.'); return 0; }
  note(`loop started: ${client}, up to ${maxRounds} round(s), after: ${verifyNow().slice(0, 160)}`);
  let lastReport = fs.existsSync(path.join(reports, 'round-0-verify.md')) ? rel(path.join(reports, 'round-0-verify.md')) : '';
  for (let round = 1; round <= maxRounds; round++) {
    for (const phase of ['apply', 'verify']) {
      const head = `${COMMAND_NAME[client](phase)} ${change}`;
      const common = `PDLC AUTOMATIC ROUND ${round} of ${maxRounds}. Nobody can answer questions in this session. Follow every step and gate of this phase exactly. If anything needs a decision, a plan change or a permission you do not have, do not guess: write the question or the blocker to ${rel(stopFile)} and end the session.`;
      // A first apply (no prior verify result) is a plain apply; a re-loop apply finishes "Back to apply".
      const hasVerifyResult = fs.existsSync(path.join(root, '.verify-result'));
      const prompt = phase === 'apply' && hasVerifyResult
        ? `${head} ${common} Verify sent work back: finish everything listed under Back to apply in ${rel(path.join(root, '.verify-result'))}${lastReport ? ` and in the verification report ${lastReport}` : ''}.`
        : `${head} ${common}`;
      try { fs.rmSync(stopFile, { force: true }); } catch { /* none */ }
      const before = plan();
      const resultAt = () => { try { return fs.statSync(path.join(root, '.verify-result')).mtimeMs; } catch { return 0; } };
      const resultBefore = resultAt();
      say(`round ${round} of ${maxRounds}: ${phase} in a new session...`);
      const t0 = Date.now();
      const r = runSession(cmd, prompt, { ...env, PDLC_LOOP_ROUND: String(round) });
      const mins = ((Date.now() - t0) / 60000).toFixed(1);
      const out = String(r.stdout || '') + (r.stderr ? `\n${r.stderr}` : '');
      const report = path.join(reports, `round-${round}-${phase}.md`);
      fs.writeFileSync(report, out.slice(-20000));
      if (phase === 'verify') lastReport = rel(report);
      note(`round ${round} ${phase}: ${phase === 'verify' ? verifyNow().slice(0, 160) : 'done'} (exit ${r.status === null ? (r.error ? r.error.code : 'killed') : r.status}, ${mins} min)`);
      if (fs.existsSync(stopFile)) {
        const q = fs.readFileSync(stopFile, 'utf8').trim();
        say(`round ${round} ${phase} stopped for you:\n${q}`);
        say(`answer it, then run the apply phase for ${change} in a new session (or verify, if nothing is left to do).`);
        note(`stopped for the developer: ${q.slice(0, 200)}`);
        return 3;
      }
      const after = plan();
      const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]).sort();
      if (changed.length) {
        say(`plan changed in round ${round} ${phase}: ${changed.join(', ')}. A plan change needs your approval - review it, then continue with apply in a new session.`);
        note(`stopped: plan changed (${changed.join(', ')})`);
        return 3;
      }
      if (r.status !== 0) {
        say(`round ${round}: the ${phase} session failed (exit ${r.status === null ? (r.error ? r.error.code : 'killed') : r.status}). Its output is in ${rel(report)}.`);
        note(`stopped: ${phase} session failed`);
        return 3;
      }
      // A verify round must leave a FRESH result. One that ended without it (a stalled review, a question it could
      // not ask) would otherwise be read as the stale FAIL from before, and the loop would run on blind.
      if (phase === 'verify' && !(resultAt() > resultBefore)) {
        const last = out.trim().split('\n').slice(-6).join('\n');
        say(`round ${round}: the verify session ended without writing a fresh verify result. Its last words:\n${last}\nThis needs you - see ${rel(report)}.`);
        note('stopped: verify ended without a fresh verify result');
        return 3;
      }
      if (phase === 'verify' && /^PASS/.test(verifyNow())) {
        say(`verify PASS after ${round} round(s). Round reports: ${rel(reports)}/`);
        note(`PASS after ${round} round(s)`);
        return 0;
      }
    }
  }
  say(`verify still fails after ${maxRounds} round(s): ${verifyNow().slice(0, 200)}. This needs you - read ${lastReport || rel(ctx.logFile)} and decide how to continue.`);
  note(`stopped: still failing after ${maxRounds} round(s)`);
  return 1;
}

/** Full-cycle driver (3.16, Path C): propose -> [PLAN APPROVAL stop] -> apply<->verify -> [SIGN-OFF stop] -> archive.
 * Reuses applyVerifyLoop for the middle. The two sign-off gates are governance-scoped (a grandfathered change
 * passes them), and EVERY red gate stops the driver (no-bypass). 0 = archived, 1 = cap/fail, 3 = hand back. */
function fullCycle(ctx) {
  const { change, root, rel, env, note } = ctx;
  const nodeOf = (script, ...a) => spawnSync('node', [path.join(REPO, '.pdlc', script), ...a], { cwd: REPO, encoding: 'utf8' });
  let phases = 0;
  const overCap = () => { say(`reached max_cycle_phases (${ctx.maxCyclePhases}) - stopping; continue manually.`); note(`stopped: max_cycle_phases ${ctx.maxCyclePhases}`); return 1; };
  const runPhase = (phase) => {
    const head = `${COMMAND_NAME[ctx.client](phase)} ${change}`;
    const common = `PDLC AUTO-ADVANCE (${phase}). Nobody can answer questions in this session. Follow every step and gate of this phase exactly. If anything needs a decision, a plan change or a permission you do not have, do not guess: write the question or the blocker to ${rel(ctx.stopFile)} and end the session.`;
    const extra = phase === 'propose' && ctx.grillAuto
      ? ' Run interrogation in AUTOMATED mode: auto-answer ONLY decisions a senior engineer can settle from the brief, spec and codebase (record each as an assumption); mark every genuine product / business / scope decision OPEN. Write the Q/A to .plan-qa.json for PLAN-APPROVAL.md.'
      : '';
    try { fs.rmSync(ctx.stopFile, { force: true }); } catch { /* none */ }
    say(`auto-advance: ${phase} in a new session...`);
    const r = runSession(ctx.cmd, `${head} ${common}${extra}`, { ...env, PDLC_LOOP_ROUND: `auto-${phase}` });
    fs.writeFileSync(path.join(ctx.reports, `auto-${phase}.md`), (String(r.stdout || '') + (r.stderr ? `\n${r.stderr}` : '')).slice(-20000));
    note(`auto ${phase}: exit ${r.status === null ? (r.error ? r.error.code : 'killed') : r.status}`);
    return r;
  };
  const afterPhase = (phase, r) => {
    if (fs.existsSync(ctx.stopFile)) { const q = fs.readFileSync(ctx.stopFile, 'utf8').trim(); say(`${phase} stopped for you:\n${q}`); note(`stopped at ${phase}: ${q.slice(0, 200)}`); return 3; }
    if (r.status !== 0) { say(`the ${phase} session failed (exit ${r.status === null ? (r.error ? r.error.code : 'killed') : r.status}).`); note(`stopped: ${phase} failed`); return 3; }
    return 0;
  };
  const hasPlan = fs.existsSync(path.join(root, 'tasks.md')) || fs.existsSync(path.join(root, 'proposal.md')) || fs.existsSync(path.join(root, 'specs'));
  // Surface the live cycle checklist so a headless auto-advance is not a black box.
  const showChecklist = () => { const t = String(nodeOf('pdlc-status.cjs', change, '--checklist').stdout || '').trim(); if (t) { say(`progress:\n${t}`); note(`checklist:\n${t}`); } };

  // 1. propose (only if the change has no plan yet)
  if (!hasPlan) { if (++phases > ctx.maxCyclePhases) return overCap(); const c = afterPhase('propose', runPhase('propose')); if (c) return c; }
  // regenerate the one-page plan from the artifacts (best-effort; never blocks)
  try { nodeOf('plan-approval.cjs', change); } catch { /* generator absent/old */ }
  showChecklist();

  // 2. PLAN-APPROVAL gate (human) - governance-scoped: a grandfathered change passes.
  if (nodeOf('plan-sign-off.cjs', change, '--check').status !== 0) {
    say(`PLAN APPROVAL NEEDED - review and approve ${rel(path.join(root, 'PLAN-APPROVAL.md'))} (resolve every OPEN decision), record the approver with .pdlc/plan-sign-off.cjs, then run /opsx:run ${change} again.`);
    note('stopped: plan approval needed'); return 3;
  }

  // 3. apply <-> verify until PASS (reuses the proven loop; every gate still runs, red -> stop)
  if (++phases > ctx.maxCyclePhases) return overCap();
  const code = applyVerifyLoop(ctx);
  if (code !== 0) return code;
  showChecklist();

  // 4. ARCHIVE SIGN-OFF gate (human) - governance-scoped.
  if (nodeOf('sign-off.cjs', change, '--check').status !== 0) {
    say(`ARCHIVE SIGN-OFF NEEDED - record the accountable signer with .pdlc/sign-off.cjs, then run /opsx:run ${change} again to archive.`);
    note('stopped: archive sign-off needed'); return 3;
  }

  // 5. archive (runs archive-gate-check itself)
  if (++phases > ctx.maxCyclePhases) return overCap();
  const c = afterPhase('archive', runPhase('archive')); if (c) return c;
  showChecklist();
  say(`auto-advance complete: ${change} proposed, built, verified and archived.`); note('auto-advance complete'); return 0;
}

function main() {
  const argv = process.argv.slice(2);
  const change = argv[0];
  const ci = argv.indexOf('--client'); const client = ci >= 0 ? argv[ci + 1] : '';
  const mi = argv.indexOf('--max-rounds');
  if (!change || !CHANGE_RE.test(change) || !DEFAULT_CMDS[client] || (mi >= 0 && !(Number(argv[mi + 1]) > 0))) {
    console.error('usage: node .pdlc/phase-loop.cjs <change> --client <claude|codex|opencode|cursor|agy> [--max-rounds N] [--full-cycle]');
    return 2;
  }
  const root = path.join(REPO, 'openspec', 'changes', change);
  if (!fs.existsSync(root)) { console.error(`could not run: openspec/changes/${change} not found`); return 2; }
  if (process.env.PDLC_LOOP_ROUND) { say(`inside automatic round ${process.env.PDLC_LOOP_ROUND}: a round never starts a loop of its own`); return 6; }

  const pol = policy();
  const fallback = (why) => { say(`${why} - run the phases for ${change} in NEW sessions yourself.`); return 4; };
  if (!pol.enabled) return fallback('the automatic loop is switched off (phase_loop.enabled: false in .pdlc/agent-policy.yaml)');
  const cmd = command(client);
  if (!which(cmd[0])) return fallback(`no headless ${client} CLI ("${cmd[0]}") on PATH`);
  const maxRounds = mi >= 0 ? Number(argv[mi + 1]) : pol.maxRounds;
  const wantFull = argv.includes('--full-cycle');
  if (wantFull && !pol.fullCycle) return fallback('auto-advance is disabled (phase_loop.full_cycle: false in .pdlc/agent-policy.yaml)');

  // one loop/driver at a time in this repository
  const lock = path.join(REPO, 'openspec', 'changes', '.phase-loop.lock');
  try {
    const held = JSON.parse(fs.readFileSync(lock, 'utf8'));
    if (held && held.pid && held.pid !== process.pid && alive(held.pid)) { say(`another loop is already running here (change ${held.change}, process ${held.pid}, since ${held.started}). Wait for it to finish.`); return 5; }
  } catch { /* no lock, or unreadable: take it */ }
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, change, started: new Date().toISOString() }));

  const ctx = setup(change, root, client, cmd, maxRounds, pol);
  try {
    if (wantFull) return fullCycle(ctx);
    const code = applyVerifyLoop(ctx);
    if (code === 0) say(`Archive next, in a new session. Round reports: ${ctx.rel(ctx.reports)}/`);
    return code;
  } finally {
    try { const held = JSON.parse(fs.readFileSync(lock, 'utf8')); if (held.pid === process.pid) fs.rmSync(lock, { force: true }); } catch { /* gone */ }
  }
}

if (require.main === module) process.exitCode = main();
module.exports = { policy, which, command, setup, applyVerifyLoop, fullCycle };
