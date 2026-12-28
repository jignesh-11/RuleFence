#!/usr/bin/env node
/**
 * plan-approval.cjs (3.16) - generate the ONE page a human approves for a change.
 *
 * Every propose generates openspec/changes/<change>/PLAN-APPROVAL.md: a plain-language rollup OF the artifacts
 * (proposal / design / adr / specs / tasks) plus the grill-me Q/A, so the human reads one clear page instead of
 * each artifact. It is a SUMMARY, never a replacement - the gates still read the real artifacts as the source of
 * truth, so this bypasses nothing. Approval of this page records `plan_approved_by` via plan-sign-off.cjs (A1).
 *
 * The grill-me Q/A comes from <change>/.plan-qa.json, written by the interrogation step:
 *   { "assumptions": [{ "q": "...", "a": "...", "basis": "codebase|spec|brief" }, ...],
 *     "open":        [{ "q": "...", "why": "product/scope decision", "recommendation": "the planner's suggested answer" }, ...] }
 * Interactive grill-me and automated interrogation both write it; absent = none recorded yet. An open item's
 * optional `recommendation` is rendered under it - the human accepts or overrides it; it is NOT a decision, the
 * item stays OPEN until the human resolves it.
 *
 * Usage: node .pdlc/plan-approval.cjs <change> [--out <path>]
 * Exit 0 = written, 2 = could not run.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = (() => { for (let d = process.cwd(); ; d = path.dirname(d)) { if (fs.existsSync(path.join(d, 'openspec'))) return d; if (path.dirname(d) === d) return process.cwd(); } })();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const fail = (c, m) => { console.error(m); process.exit(c); };

function read(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }
// First prose paragraph under a `## <name>` (or `# <name>`) heading, trimmed.
function section(md, name) {
  // Capture from the heading to the NEXT heading or the true end of the document. The end anchor is
  // `$(?![\s\S])` (absolute end), not `$`, because with the `m` flag `$` matches every line-end and would
  // stop the lazy capture at the first blank line.
  const re = new RegExp(`^#{1,3}\\s+${name}\\b[^\\n]*\\n([\\s\\S]*?)(?=\\n#{1,3}\\s|$(?![\\s\\S]))`, 'im');
  const m = md.match(re);
  return m ? m[1].trim() : '';
}
function headings(md, depth) {
  const re = new RegExp(`^#{${depth}}\\s+(.+)$`, 'gm');
  return [...md.matchAll(re)].map((m) => m[1].trim());
}

function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) fail(2, 'usage: node .pdlc/plan-approval.cjs <change> [--out <path>]');
  const dir = path.join(REPO, 'openspec', 'changes', change);
  if (!fs.existsSync(dir)) fail(2, `could not run: openspec/changes/${change} not found`);
  const oi = args.indexOf('--out');
  const out = oi >= 0 && args[oi + 1] ? path.resolve(args[oi + 1]) : path.join(dir, 'PLAN-APPROVAL.md');

  const proposal = read(path.join(dir, 'proposal.md'));
  const design = read(path.join(dir, 'design.md')) || read(path.join(dir, 'design.council.md'));
  const adr = read(path.join(dir, 'adr.md'));
  const tasks = read(path.join(dir, 'tasks.md'));

  // scope: scan every specs/**/spec.md for requirements + scenarios
  const specDir = path.join(dir, 'specs');
  let scenarios = [], requirements = 0, caps = [];
  (function walk(d) {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (d === specDir) caps.push(e.name); walk(p); }
      else if (e.name === 'spec.md') {
        const t = read(p);
        requirements += (t.match(/^###\s+Requirement:/gim) || []).length;
        scenarios.push(...[...t.matchAll(/^####\s+Scenario:\s*(.+)$/gim)].map((m) => m[1].trim()));
      }
    }
  })(specDir);

  const taskItems = (tasks.match(/^\s*[-*]\s*\[[ xX]\]/gm) || []).length;
  const taskGroups = headings(tasks, 2);

  // grill-me Q/A
  let qa = { assumptions: [], open: [] };
  try { const j = JSON.parse(read(path.join(dir, '.plan-qa.json')) || '{}'); qa = { assumptions: j.assumptions || [], open: j.open || [] }; } catch { /* none */ }

  const why = section(proposal, 'Why') || section(proposal, 'Problem') || '';
  const what = section(proposal, 'What Changes') || section(proposal, 'What') || '';
  const security = section(design, 'Security Considerations') || section(design, 'Security') || '';
  const designHeads = [...headings(design, 2), ...headings(design, 3)].filter((h) => !/^security/i.test(h)).slice(0, 10);
  const adrTitles = headings(adr, 2).concat(headings(adr, 1)).filter((h) => /ADR|decision/i.test(h)).slice(0, 10);

  const L = [];
  L.push(`# Plan approval — ${change}`, '');
  L.push('_One page to approve the whole change. Generated from the artifacts (proposal / design / adr / specs /',
    'tasks) — a summary, not a replacement: every gate still runs against the real artifacts. Approving this page',
    'records you as the plan approver (A1 plan sign-off); the plan gate does not pass until every OPEN decision below',
    'is resolved._', '');
  L.push('## What & why', '', (why || '_(no Why section in proposal.md)_'), '');
  if (what) L.push('### What changes', '', what, '');
  L.push('## Key decisions & trade-offs', '');
  if (designHeads.length) L.push(...designHeads.map((h) => `- ${h}`));
  if (adrTitles.length) L.push(...adrTitles.map((h) => `- ${h} _(ADR)_`));
  if (!designHeads.length && !adrTitles.length) L.push('_(no design.md / adr.md decisions recorded)_');
  L.push('');
  L.push('## Scope', '', `- Capabilities: ${caps.length ? caps.join(', ') : '—'}`,
    `- Requirements: **${requirements}**   Scenarios: **${scenarios.length}**`,
    `- Tasks: **${taskItems}**${taskGroups.length ? ` across ${taskGroups.length} group(s)` : ''}`, '');
  if (scenarios.length) { L.push('<details><summary>Scenario list</summary>', ''); L.push(...scenarios.map((s) => `- ${s}`)); L.push('', '</details>', ''); }
  if (security) L.push('## Risk & security', '', security, '');
  L.push('## Open decisions & assumptions _(the grill-me Q/A)_', '');
  if (qa.assumptions.length) {
    L.push('**Assumptions the agent made** — confirm or correct:', '');
    L.push(...qa.assumptions.map((a) => `- **${a.q}** → ${a.a}${a.basis ? ` _(from ${a.basis})_` : ''}`));
    L.push('');
  }
  if (qa.open.length) {
    L.push('**OPEN — you must answer before apply** (the plan gate blocks until each is resolved):', '');
    L.push(...qa.open.flatMap((o) => {
      const head = `- [ ] **${o.q}**${o.why ? ` _(${o.why})_` : ''}`;
      return o.recommendation ? [head, `  - _Recommended:_ ${o.recommendation}`] : [head];
    }));
    L.push('');
  }
  if (!qa.assumptions.length && !qa.open.length) L.push('_(no grill-me Q/A recorded — interactive interview, or none needed)_', '');
  L.push('## What you are approving', '',
    `Approving this plan authorises apply to build **${change}** as scoped above. It records you as the plan approver`,
    '(`plan_approved_by` in `.openspec.yaml`, via `.pdlc/plan-sign-off.cjs`). Resolve every OPEN item first.', '');

  fs.writeFileSync(out, L.join('\n') + '\n', 'utf8');
  console.log(`PLAN-APPROVAL written: ${path.relative(REPO, out).split(path.sep).join('/')} (${requirements} req, ${scenarios.length} scen, ${taskItems} tasks, ${qa.open.length} open)`);
}

module.exports = { section, headings };
if (require.main === module) main();
