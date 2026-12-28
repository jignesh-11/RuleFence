#!/usr/bin/env node
/**
 * sign-off.cjs - record WHO signed a change off, in the change's own .openspec.yaml.
 *
 * Until 3.9 `.openspec.yaml` held only `schema:` and `created:`, so an archived change could not say who
 * was accountable for shipping it. Archive now asks the user and runs this script, which writes:
 *
 *   signed_off_by: "Name <email>"     the person accountable for shipping the change
 *   signed_off_at: YYYY-MM-DD
 *   reviewed_by:                      optional - anyone who reviewed the plan or the code
 *     - "Name <email>"
 *
 * The OpenSpec CLI tolerates these keys (status, validate, list and archive keep them - tested on 1.12.0).
 * The script writes them so nobody hand-edits YAML, and it refuses identities that are obviously not a
 * person accountable for the work: the AI client, a bot, a no-reply address, or a placeholder.
 *
 * Usage:
 *   node .pdlc/sign-off.cjs <change> --signed-off-by "Name <email>" [--reviewed-by "Name <email>" ...]
 *   node .pdlc/sign-off.cjs <change> --check     exit 1 if sign_off.required is true and nobody signed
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

// 3.15: the compulsory flip (sign_off.required: true) is GOVERNANCE-SCOPED - it enforces only on a change
// created on >= 3.15, so an in-flight change (no 3.15 marker) still archives unsigned (grandfathered, §20).
// No governance module (a pre-3.15 repo) -> governed is true, so `required` behaves exactly as before.
let gov = null;
try { gov = require('./governance.cjs'); } catch { /* pre-3.15 repo */ }
function governed(change) { return !gov || gov.governanceAtLeast(change, '3.15'); }

function fail(code, msg) { console.error(msg); process.exit(code); }

function required() {
  const p = path.join(REPO, '.pdlc', 'agent-policy.yaml');
  if (!fs.existsSync(p)) return false;
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => /^sign_off:\s*(#.*)?$/.test(l));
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
    fail(1, `${what} "${v}" does not name an accountable person. A sign-off is a human decision - ask the user who signs it off; never enter the AI client, a bot or a placeholder.`);
  }
  return v;
}

const q = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function main() {
  const args = process.argv.slice(2);
  const change = args[0];
  if (!change || change.startsWith('-') || !CHANGE_RE.test(change)) {
    fail(2, 'usage: node .pdlc/sign-off.cjs <change> --signed-off-by "Name <email>" [--reviewed-by "Name <email>" ...] | --check');
  }
  const meta = path.join(REPO, 'openspec', 'changes', change, '.openspec.yaml');
  if (!fs.existsSync(meta)) fail(2, `could not run: ${path.relative(REPO, meta)} not found`);
  const text = fs.readFileSync(meta, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';

  if (args.includes('--check')) {
    const signed = /^signed_off_by:\s*\S/m.test(text);
    const req = required() && governed(change);
    try { require('./pdlc-log.cjs').gateResult(REPO, change, 'sign-off', signed || !req ? 'pass' : 'fail', { counts: signed ? 'signed' : 'unsigned' }); } catch { /* run logger absent */ }
    if (signed) {
      const who = text.match(/^signed_off_by:\s*(.*)$/m)[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      console.log(`Sign-off: ${who}`);
      process.exit(0);
    }
    if (req) fail(1, 'Sign-off: REQUIRED by sign_off.required for a change created on 3.15, and nobody has signed this change off - do not archive.');
    console.log(required() && !governed(change)
      ? 'Sign-off: not required (in-flight change created before 3.15 - grandfathered); this change archives unsigned.'
      : 'Sign-off: none (not required by policy) - this change archives unsigned.');
    process.exit(0);
  }

  let signer = null; const reviewers = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--signed-off-by') signer = identity(args[++i], 'signed-off-by');
    else if (args[i] === '--reviewed-by') reviewers.push(identity(args[++i], 'reviewed-by'));
    else fail(2, `unknown argument: ${args[i]}`);
  }
  if (!signer) fail(2, '--signed-off-by is required (use --check to only test)');

  // Drop any previous sign-off keys (including a reviewed_by list), keep everything else byte-for-byte.
  const kept = [];
  let inList = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^(signed_off_by|signed_off_at|reviewed_by):/.test(line)) { inList = /^reviewed_by:\s*$/.test(line); continue; }
    if (inList && /^\s+-\s/.test(line)) continue;
    inList = false;
    kept.push(line);
  }
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  const today = new Date().toISOString().slice(0, 10);
  kept.push(`signed_off_by: ${q(signer)}`, `signed_off_at: ${today}`);
  if (reviewers.length) kept.push('reviewed_by:', ...reviewers.map((r) => `  - ${q(r)}`));
  fs.writeFileSync(meta, kept.join(eol) + eol, 'utf8');
  console.log(`Sign-off recorded in ${path.relative(REPO, meta).replace(/\\/g, '/')}: ${signer}` +
    (reviewers.length ? `; reviewed by ${reviewers.join(', ')}` : ''));
}

module.exports = {};
if (require.main === module) main();
