#!/usr/bin/env node
/**
 * plan-sign-off.cjs - record WHO approved a change's PLAN before implementation begins (3.15, A1).
 *
 * The symmetric bookend to sign-off.cjs: sign-off records who is accountable for SHIPPING a change at
 * archive; this records who approved its PLAN (proposal/spec) before apply starts. Written into the change's
 * own .openspec.yaml:
 *
 *   plan_approved_by: "Name <email>"       the person who approved the proposal
 *   plan_approved_at: YYYY-MM-DD
 *   plan_approval_source: orbit | manual   orbit = read from the Orbit approval; manual = the user named it
 *
 * Enforcement is GOVERNANCE-SCOPED: --check blocks only when plan_sign_off.required is true in
 * .pdlc/agent-policy.yaml AND the change was created on >= 3.15 (governance.cjs). A change already in flight
 * (no 3.15 marker) is grandfathered - apply is never newly blocked on it (RELEASE-CONVENTION §20).
 *
 * The OpenSpec CLI tolerates these extra keys (same basis as sign-off.cjs).
 *
 * Usage:
 *   node .pdlc/plan-sign-off.cjs <change> --approved-by "Name <email>" [--source orbit|manual]
 *   node .pdlc/plan-sign-off.cjs <change> --check     exit 1 if required (and governed) and nobody approved the plan
 * Exit 0 = written / acceptable, 1 = check failed or input refused, 2 = could not run.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
// Words that never name a person, refused wherever they appear...
const NOT_A_PERSON = /\b(claude|anthropic|openai|chatgpt|gpt|copilot|assistant|bot|noreply|no-reply|automated)\b/i;
// ...and placeholders refused only as the WHOLE name, because "Ai", "Na" or "Auto" can be real names.
const PLACEHOLDER = /^(ai|a\.i\.|llm|model|agent|cursor|codex|opencode|system|auto|unknown|n\/?a|na|none|nobody|tbd|todo|test|user|me|-+)$/i;

let gov = null;
try { gov = require('./governance.cjs'); } catch { /* pre-3.15 repo: treat as governed so required behaves as before */ }
// Does the 3.15 rule apply to THIS change? No governance module (pre-3.15 repo) -> yes (old behaviour).
function governed(change) { return !gov || gov.governanceAtLeast(change, '3.15'); }

function fail(code, msg) { console.error(msg); process.exit(code); }

function required() {
  const p = path.join(REPO, '.pdlc', 'agent-policy.yaml');
  if (!fs.existsSync(p)) return false;
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => /^plan_sign_off:\s*(#.*)?$/.test(l));
  if (start === -1) return false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]) && !lines[i].startsWith('#')) break;   // next top-level key ends the block
    const m = lines[i].match(/^ {2}required:\s*(true|false)\b/);
    if (m) return m[1] === 'true';
  }
  return false;
}

function identity(raw, what) {
  const v = String(raw || '').trim();
  if (!v) fail(1, `${what} is empty`);
  if (/[\r\n\t]/.test(v)) fail(1, `${what} contains a line break or tab`);
  if (v.length > 200) fail(1, `${what} is longer than 200 characters`);
  const name = v.replace(/<[^>]*>/g, ' ').trim();
  const email = (v.match(/<([^>]+)>/) || [])[1] || '';
  if (!name) fail(1, `${what} "${v}" has no name - use "Name <email>" or "Name"`);
  if (email && !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(email)) fail(1, `${what} "${v}" has an invalid email`);
  if (NOT_A_PERSON.test(name) || NOT_A_PERSON.test(email.split('@')[0]) || PLACEHOLDER.test(name)) {
    fail(1, `${what} "${v}" does not name an accountable person. Plan approval is a human decision - name the person who approved the proposal (from Orbit, or ask the user); never the AI client, a bot or a placeholder.`);
  }
  return v;
}

const q = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) {
    fail(2, 'usage: node .pdlc/plan-sign-off.cjs <change> --approved-by "Name <email>" [--source orbit|manual] | --check');
  }
  const meta = path.join(REPO, 'openspec', 'changes', change, '.openspec.yaml');
  if (!fs.existsSync(meta)) fail(2, `could not run: ${path.relative(REPO, meta).replace(/\\/g, '/')} not found`);
  const text = fs.readFileSync(meta, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';

  if (args.includes('--check')) {
    const approved = /^plan_approved_by:\s*\S/m.test(text);
    const req = required() && governed(change);
    try { require('./pdlc-log.cjs').gateResult(REPO, change, 'plan-sign-off', approved || !req ? 'pass' : 'fail', { counts: approved ? 'approved' : 'unapproved' }); } catch { /* run logger absent */ }
    if (approved) {
      const who = text.match(/^plan_approved_by:\s*(.*)$/m)[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      console.log(`Plan sign-off: ${who}`);
      process.exit(0);
    }
    if (req) fail(1, 'Plan sign-off: REQUIRED by plan_sign_off.required for a change created on 3.15, and nobody has approved this plan - do not apply. Record the proposal approver with --approved-by first.');
    console.log(governed(change) ? 'Plan sign-off: none (not required by policy).' : 'Plan sign-off: not required (in-flight change created before 3.15 - grandfathered).');
    process.exit(0);
  }

  let approver = null; let source = 'manual';
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--approved-by') approver = identity(args[++i], 'approved-by');
    else if (args[i] === '--source') { source = String(args[++i] || '').toLowerCase(); if (source !== 'orbit' && source !== 'manual') fail(2, '--source must be orbit or manual'); }
    else fail(2, `unknown argument: ${args[i]}`);
  }
  if (!approver) fail(2, '--approved-by is required (use --check to only test)');

  // Drop any previous plan sign-off keys, keep everything else byte-for-byte.
  const kept = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^(plan_approved_by|plan_approved_at|plan_approval_source):/.test(line)) continue;
    kept.push(line);
  }
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  const today = new Date().toISOString().slice(0, 10);
  kept.push(`plan_approved_by: ${q(approver)}`, `plan_approved_at: ${today}`, `plan_approval_source: ${source}`);
  fs.writeFileSync(meta, kept.join(eol) + eol, 'utf8');
  console.log(`Plan sign-off recorded in ${path.relative(REPO, meta).replace(/\\/g, '/')}: ${approver} (source: ${source})`);
}

module.exports = { required, identity, governed };
if (require.main === module) main();
