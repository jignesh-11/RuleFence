#!/usr/bin/env node
/**
 * pdlc-status.cjs - write <changeRoot>/.pdlc-status.md from the result files as they are NOW.
 *
 * The status table is where a reader looks to see how far a change got. Until 3.9.2 only apply wrote it, so after
 * verify it still said "verify: NOT RUN" next to a .verify-result written minutes later (3.9 pilot finding #9).
 * Apply, verify and archive now all run this script as their last step; every row is read from its result file,
 * with that file's time, so a stale row is visible as stale. Nothing is taken from the assistant's memory.
 *
 * Usage: node .pdlc/pdlc-status.cjs <change> --stage <propose|apply|verify|archive> [--state <word>] [--why "<text>"]
 *   --state  e.g. in-progress | paused | tasks-complete (apply), passed | failed (verify), archived (archive);
 *            default: derived from the result files
 *   --why    one paragraph for "Why it stopped" (apply on a pause). Without it, the paragraph is kept from the
 *            previous table when the stage is unchanged, else derived.
 * Finds an archived change too (openspec/changes/archive/*-<change>). Prints the table. Exit 0, or 2 on bad usage.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const STAGES = ['propose', 'apply', 'verify', 'archive'];
// [label, result file] in the order a change meets them
// [label, result file, phase] in the order a change meets them. `phase` groups the gate under its lifecycle
// phase in the --checklist view (code review runs after apply; the rest are verify-phase gates).
const GATES = [
  ['skills audit', '.skills-gate-result', 'verify'], ['code review', '.code-review-result', 'apply'], ['scenario-test', '.scenario-test-result', 'verify'], ['coverage', '.coverage-result', 'verify'],
  ['adversarial review', '.adversarial-review-result', 'verify'], ['model policy', '.model-gate-result', 'verify'], ['rollback', '.rollback-gate-result', 'verify'],
  ['secrets', '.secrets-gate-result', 'verify'], ['verify', '.verify-result', 'verify'], ['QA lane', '.qa-result', 'verify'],
];

function arg(name) { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; }
const stamp = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

function changeDir(change) {
  const live = path.join(REPO, 'openspec', 'changes', change);
  if (fs.existsSync(live)) return live;
  const arch = path.join(REPO, 'openspec', 'changes', 'archive');
  const hit = fs.existsSync(arch) ? fs.readdirSync(arch).filter((d) => d.endsWith(`-${change}`)).sort().pop() : null;
  return hit ? path.join(arch, hit) : null;
}

function feature(name) {
  try {
    const cfg = fs.readFileSync(path.join(REPO, 'openspec', 'config.yaml'), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
    const m = cfg.match(new RegExp(`^\\s+${name}:\\s*(\\w+)`, 'm'));
    return m ? m[1].toLowerCase() === 'true' : false;
  } catch { return false; }
}

function row(dir, file) {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) return null;
  const first = (fs.readFileSync(p, 'utf8').split(/\r?\n/)[0] || '').trim();
  const state = first.replace(/:\s.*$/, '').slice(0, 40) || 'EMPTY';
  return { state, when: stamp(fs.statSync(p).mtimeMs) };
}

/* ---------- live checklist (3.16) ----------
 * A bulleted, at-a-glance view of the whole cycle (the 4 phases + every gate), each line with an ASCII state
 * glyph so it is safe in any console and readable like a task list. Read-only: it does NOT write .pdlc-status.md.
 * ASCII glyphs on purpose (no console-encoding surprises): */
const GLYPH = { pass: '[x]', fail: '[!]', run: '[~]', pend: '[ ]', na: '[-]' };
const OK_RESULT = /^(pass|not[-\s]?applicable|n\/a|skipped|waived)\b/i;

function gateGlyph(dir, file) {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) return null;   // caller decides pending vs n/a
  const first = (fs.readFileSync(p, 'utf8').split(/\r?\n/)[0] || '').trim();
  if (!first) return GLYPH.fail;        // empty result = failed, per the gate convention
  if (OK_RESULT.test(first)) return GLYPH.pass;
  if (/^(fail|error|red|blocked)/i.test(first)) return GLYPH.fail;
  return GLYPH.run;                     // exists but no clean verdict yet
}

function gateGlyphOrPend(dir, file) {
  let g = gateGlyph(dir, file);
  if (g === null) g = (file === '.adversarial-review-result' && !feature('adversarial_review')) ? GLYPH.na : GLYPH.pend;
  return g;
}

/* Detailed, grouped checklist: each lifecycle phase with its own sub-steps (propose is the long one — grill-me,
 * security review, adversarial authoring, design, spec, tasks, plan page/approval), each read from the artifacts
 * and result files that exist NOW. A phase's own glyph is a rollup of its sub-steps. Tool-neutral: the propose
 * sub-steps come from artifact files (+ .plan-qa.json / council files), enriched by .skills-executed when the
 * client kept a transcript. Read-only: never writes .pdlc-status.md. */
function renderChecklist(dir, change) {
  const archived = /(^|\/)archive\//.test(dir.split(path.sep).join('/'));
  const ex = (p) => fs.existsSync(path.join(dir, p));
  const read = (p) => { try { return fs.readFileSync(path.join(dir, p), 'utf8'); } catch { return ''; } };

  let done = 0, total = 0;
  for (const l of read('tasks.md').split(/\r?\n/)) { const m = l.match(/^\s*[-*]\s+\[([ xX])\]/); if (m) { total++; if (m[1] !== ' ') done++; } }

  let scen = 0, specExists = false;
  (function walk(d) { let e = []; try { e = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const x of e) { const p = path.join(d, x.name); if (x.isDirectory()) walk(p); else if (x.name === 'spec.md') { specExists = true; scen += (fs.readFileSync(p, 'utf8').match(/^####\s+Scenario:/gim) || []).length; } } })(path.join(dir, 'specs'));

  const ranSkills = new Set(), ranAgents = new Set();
  try { const j = JSON.parse(read('.skills-executed') || '{}'); for (const e of (j.entries || [])) { const n = String(e.name || '').toLowerCase(); if (e.kind === 'skill') ranSkills.add(n); if (e.kind === 'agent') ranAgents.add(n); } } catch { /* absent / non-Claude client */ }
  const ran = (...names) => names.some((n) => ranSkills.has(n) || ranAgents.has(n));

  const yaml = read('.openspec.yaml');
  const field = (k) => ((yaml.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')) || [])[1] || '').trim().replace(/^"(.*)"$/, '$1');
  const planBy = field('plan_approved_by'), signedBy = field('signed_off_by');

  const design = read('design.md') || read('design.council.md');
  const hasSecurity = /security considerations|^#{2,}\s+security/im.test(design) || ran('security-review', 'security-analyst');
  const hasCouncil = ex('design.council.md') || ex('proposal.council.md') || ran('adversarial-authoring', 'adversarial-reviewer');
  const qaJson = ex('.plan-qa.json');
  let openCount = 0; try { openCount = (JSON.parse(read('.plan-qa.json') || '{}').open || []).length; } catch { /* none */ }
  const grill = qaJson || ran('grill-me', 'interrogation-planner');

  const G = GLYPH;
  const yn = (cond) => (cond ? G.pass : G.pend);

  const propose = [
    [yn(grill), `interrogation (grill-me)${qaJson ? ` — ${openCount} open` : ''}`],
    [yn(hasSecurity), 'security review'],
    [yn(hasCouncil), 'adversarial authoring'],
    [yn(!!design), 'design'],
    [yn(specExists), `spec${specExists ? ` — ${scen} scenario(s)` : ''}`],
    [yn(total > 0), `tasks${total ? ` — ${total} authored` : ''}`],
    [yn(ex('PLAN-APPROVAL.md')), 'plan page'],
    [planBy ? G.pass : G.pend, `plan approval${planBy ? ` — ${planBy}` : ' — not approved'}`],
  ];
  const apply = [];
  for (const [label, file, phase] of GATES) if (phase === 'apply') apply.push([gateGlyphOrPend(dir, file), label]);
  apply.push([total && done === total ? G.pass : (done > 0 ? G.run : G.pend), `tasks ${done}/${total}`]);
  const verifyS = [];
  for (const [label, file, phase] of GATES) if (phase === 'verify') verifyS.push([gateGlyphOrPend(dir, file), label]);
  const archiveS = [[signedBy ? G.pass : G.pend, `sign-off${signedBy ? ` — ${signedBy}` : ' — not signed'}`]];
  if (archived) archiveS.push([G.pass, 'archived']);

  const rollup = (items) => {
    const gs = items.map((i) => i[0]);
    if (gs.includes(G.fail)) return G.fail;
    if (gs.length && gs.every((x) => x === G.pass || x === G.na)) return G.pass;
    if (gs.some((x) => x === G.pass || x === G.run)) return G.run;
    return G.pend;
  };

  const L = [`PDLC checklist — ${change}`, ''];
  const block = (name, items) => { L.push(`${rollup(items)} ${name}`); for (const [gl, txt] of items) L.push(`    ${gl} ${txt}`); };
  block('Propose', propose);
  block('Apply', apply);
  block('Verify', verifyS);
  block('Archive', archiveS);
  L.push('', `legend: ${G.pass} done  ${G.run} in progress  ${G.fail} blocked  ${G.pend} pending  ${G.na} n/a`);
  return L.join('\n');
}

/* --watch: a sticky, always-visible live view. In a TTY it takes the alternate screen and redraws in place
 * (run it in a second terminal / split pane beside the task); otherwise it reprints per tick. Refreshes every
 * `intervalMs`, auto-exits when the change archives. PDLC_WATCH_MAX_TICKS caps iterations (used by the test). */
function watchChecklist(change, intervalMs) {
  const first = changeDir(change);
  if (!first) { console.error(`pdlc-status: openspec/changes/${change} not found (live or archived)`); process.exit(2); }
  const isTTY = !!process.stdout.isTTY;
  const maxTicks = Number(process.env.PDLC_WATCH_MAX_TICKS || 0) || Infinity;
  let ticks = 0, timer = null;
  const cleanup = () => { if (isTTY) process.stdout.write('\x1b[?25h\x1b[?1049l'); };
  const stop = (code) => { if (timer) clearInterval(timer); cleanup(); process.exit(code); };
  if (isTTY) process.stdout.write('\x1b[?1049h\x1b[?25l');
  process.on('SIGINT', () => stop(0));
  const draw = () => {
    const d = changeDir(change) || first;
    const body = renderChecklist(d, change);
    const foot = `(updated ${stamp(Date.now())} — live; Ctrl-C to exit)`;
    if (isTTY) process.stdout.write(`\x1b[H\x1b[2J${body}\n\n${foot}\n`);
    else process.stdout.write(`${body}\n${foot}\n${'-'.repeat(48)}\n`);
    ticks++;
    const archivedNow = /(^|\/)archive\//.test((changeDir(change) || '').split(path.sep).join('/'));
    if (archivedNow || ticks >= maxTicks) stop(0);
  };
  draw();
  timer = setInterval(draw, intervalMs);
}

function main() {
  const change = process.argv[2];
  if (!change || !CHANGE_RE.test(change)) {
    console.error('usage: node .pdlc/pdlc-status.cjs <change> --stage <propose|apply|verify|archive> [--state <word>] [--why "<text>"] | <change> --checklist [--watch [--interval <sec>]]');
    process.exit(2);
  }
  // Read-only live checklist (no --stage needed). --watch keeps a sticky, auto-refreshing view.
  if (process.argv.includes('--watch')) {
    const iv = Number(arg('--interval'));
    watchChecklist(change, Number.isFinite(iv) && iv > 0 ? iv * 1000 : 2000);
    return;   // watchChecklist drives its own exit
  }
  if (process.argv.includes('--checklist')) {
    const d = changeDir(change);
    if (!d) { console.error(`pdlc-status: openspec/changes/${change} not found (live or archived)`); process.exit(2); }
    console.log(renderChecklist(d, change));
    process.exit(0);
  }
  const stage = arg('--stage');
  if (!STAGES.includes(stage)) {
    console.error('usage: node .pdlc/pdlc-status.cjs <change> --stage <propose|apply|verify|archive> [--state <word>] [--why "<text>"]');
    process.exit(2);
  }
  const dir = changeDir(change);
  if (!dir) { console.error(`pdlc-status: openspec/changes/${change} not found (live or archived)`); process.exit(2); }

  let done = 0; let total = 0;
  try { for (const l of fs.readFileSync(path.join(dir, 'tasks.md'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*[-*]\s+\[([ xX])\]/); if (m) { total++; if (m[1] !== ' ') done++; } } } catch { /* no tasks yet */ }

  const rows = GATES.map(([label, file]) => {
    const r = row(dir, file);
    if (r) return `| ${label} | ${file} | ${r.state} | ${r.when} |`;
    if (file === '.adversarial-review-result' && !feature('adversarial_review')) return `| ${label} | ${file} | SKIPPED (config) | - |`;
    return `| ${label} | ${file} | NOT RUN | - |`;
  });
  let signed = '';
  try { signed = (fs.readFileSync(path.join(dir, '.openspec.yaml'), 'utf8').match(/^signed_off_by:\s*(.+)$/m) || [])[1] || ''; } catch { /* none */ }
  rows.push(`| sign-off | .openspec.yaml | ${signed ? 'SIGNED' : 'NOT SIGNED'} | - |`);

  const verify = row(dir, '.verify-result');
  const state = arg('--state') || (stage === 'archive' ? 'archived'
    : stage === 'verify' ? (verify && /^PASS/.test(verify.state) ? 'passed' : 'failed')
      : stage === 'apply' ? (total && done === total ? 'tasks-complete' : 'in-progress') : 'planned');
  const statusFile = path.join(dir, '.pdlc-status.md');
  let why = arg('--why');
  if (!why) {
    try {
      const prev = fs.readFileSync(statusFile, 'utf8');
      // Only when nothing moved on: a paused apply that is now complete, or a failed verify that now passes,
      // must not keep the old explanation.
      if (prev.split(/\r?\n/).some((l) => l.trim() === `Stage: ${stage} · ${state}`)) why = (prev.split(/^## Why it stopped\s*$/m)[1] || '').trim() || undefined;
    } catch { /* first table */ }
  }
  if (!why) {
    why = stage === 'archive' ? 'not stopped - the change is archived.'
      : stage === 'verify' ? (state === 'passed' ? 'not stopped - verify passed; next: archive in a NEW session.' : 'verify failed - fix the gates marked FAIL above: a small defect is fixed in verify (same session is fine); missing work listed under "Back to apply" goes back to apply in a NEW session.')
        : stage === 'apply' ? (state === 'tasks-complete' ? 'not stopped - all tasks complete; next: verify in a NEW session.' : 'apply is not finished - continue with apply.')
          : 'planned - next: apply in a NEW session.';
  }
  const text = [
    `# PDLC status — ${change} — ${stamp(Date.now())}`,
    `Stage: ${stage} · ${state}`,
    `Tasks: ${done}/${total} complete`,
    '',
    '## Gate ledger',
    '_Every row is read from its result file; the time is when that file was written._',
    '',
    '| Gate | File | State | Written |',
    '|---|---|---|---|',
    ...rows,
    '',
    '## Why it stopped',
    why,
    '',
  ].join('\n');
  fs.writeFileSync(statusFile, text, 'utf8');
  console.log(text);
}

if (require.main === module) main();
module.exports = { GATES, renderChecklist, gateGlyph };
