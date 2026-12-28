#!/usr/bin/env node
/**
 * ensure-claude-settings.cjs - put the things the PDLC needs into .claude/settings.json.
 *
 *   1. "model": "<model_policy.default>"  so a fresh Claude Code session starts on the policy default.
 *      model-gate.cjs FAILS verify when settings.json exists without one, so an upgrade that shipped
 *      the gate without this would block every team that already has a settings file.
 *   2. a PreToolUse hook running `.pdlc/skills-gate.cjs --hook`  (only when skills_audit is not off),
 *      which refuses the first write of tasks.md until the plan's mandated skills and pinned roles have
 *      run. A hook is run by the client, not the assistant, so it cannot be skipped by judgement.
 *   3. a PreToolUse hook running `.pdlc/session-gate.cjs`  (unless workflow.phase_requires_new_session is
 *      false), which refuses to start apply, verify or archive in a session that already ran another phase.
 *
 * Called by both installers; safe to run by hand. Rules:
 *   - only ADDS what is missing; an existing "model" (any value) or an existing PDLC hook is left alone
 *   - no settings.json                        -> created
 *   - no "hooks" key                          -> the additions are inserted as text; formatting kept
 *   - "hooks" already present (other hooks)   -> the file must be re-serialised to merge into the array;
 *                                                the original is copied to .pdlc-backups/ first
 *   - not valid JSON / not an object          -> left unchanged, and it says so
 * Exit 0 always: this is setup, not a gate. model-gate.cjs is the check.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = process.cwd();
const POLICY = path.join(REPO, '.pdlc', 'agent-policy.yaml');
const SETTINGS = path.join(REPO, '.claude', 'settings.json');

function policyValue(block, key) {
  if (!fs.existsSync(POLICY)) return null;
  const lines = fs.readFileSync(POLICY, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^${block}:\\s*(#.*)?$`).test(l));
  if (start === -1) return null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\S/.test(l) && !l.trim().startsWith('#')) break;
    const m = l.match(new RegExp(`^ {2}${key}:\\s*["']?([A-Za-z0-9._/-]+)["']?`));
    if (m) return m[1];
  }
  return null;
}

const model = policyValue('model_policy', 'default');
const auditMode = policyValue('skills_audit', 'mode');            // null when the block is absent
const phaseSessions = policyValue('workflow', 'phase_requires_new_session');   // null = absent = on

// The PDLC's own hooks. Each is recognised by its script name, so a hook a team already has is never doubled.
const HOOKS = [
  {
    script: 'skills-gate.cjs', label: 'the skills-gate hook',
    entry: { matcher: 'Write|Edit|MultiEdit', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.pdlc/skills-gate.cjs" --hook' }] },
    want: auditMode !== null && auditMode !== 'off' && fs.existsSync(path.join(REPO, '.pdlc', 'skills-gate.cjs')),
  },
  {
    script: 'session-gate.cjs', label: 'the phase-session hook',
    entry: { matcher: 'Skill', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.pdlc/session-gate.cjs"' }] },
    want: phaseSessions !== 'false' && fs.existsSync(path.join(REPO, '.pdlc', 'session-gate.cjs')),
  },
];
const hasHook = (s, script) => JSON.stringify((s && s.hooks) || {}).includes(script);
const wanted = HOOKS.filter((h) => h.want);

if (!model && !wanted.length) {
  console.log('Claude settings: policy asks for neither a model pin nor a PDLC hook - nothing to do.');
  process.exit(0);
}

const report = [];
if (!fs.existsSync(SETTINGS)) {
  const fresh = {};
  if (model) { fresh.model = model; report.push(`"model": "${model}"`); }
  if (wanted.length) { fresh.hooks = { PreToolUse: wanted.map((h) => h.entry) }; report.push(...wanted.map((h) => h.label)); }
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(fresh, null, 2) + '\n', 'utf8');
  console.log(`Claude settings: created .claude/settings.json with ${report.join(' and ')}.`);
  process.exit(0);
}

const raw = fs.readFileSync(SETTINGS, 'utf8');
const bom = raw.startsWith('﻿') ? '﻿' : '';
let parsed;
try { parsed = JSON.parse(raw.slice(bom.length)); } catch {
  console.log('Claude settings: .claude/settings.json is not valid JSON - left unchanged. ' +
    `Add "model": "${model}"${wanted.length ? ` and ${wanted.map((h) => h.label).join(' and ')} (see .pdlc/README.md)` : ''} by hand.`);
  process.exit(0);
}
if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
  console.log('Claude settings: .claude/settings.json is not a JSON object - left unchanged.');
  process.exit(0);
}

const needModel = Boolean(model) && !Object.prototype.hasOwnProperty.call(parsed, 'model');
const needHooks = wanted.filter((h) => !hasHook(parsed, h.script));
if (!needModel && !needHooks.length) {
  console.log(`Claude settings: already has ${parsed.model ? `"model": "${parsed.model}"` : 'its model setting'}` +
    `${wanted.length ? ` and ${wanted.map((h) => h.label).join(' and ')}` : ''} - left unchanged (model-gate checks them).`);
  process.exit(0);
}

let updated;
if (!needHooks.length || !Object.prototype.hasOwnProperty.call(parsed, 'hooks')) {
  // Textual insert after the opening brace: the file keeps its own formatting and key order.
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const body = raw.slice(bom.length);
  const brace = body.indexOf('{');
  const empty = Object.keys(parsed).length === 0;
  const add = [];
  if (needModel) add.push(`  "model": "${model}"`);
  if (needHooks.length) add.push('  "hooks": ' + JSON.stringify({ PreToolUse: needHooks.map((h) => h.entry) }, null, 2).replace(/\n/g, `${eol}  `));
  updated = empty
    ? `${bom}{${eol}${add.join(`,${eol}`)}${eol}}${eol}`
    : bom + body.slice(0, brace + 1) + eol + add.join(`,${eol}`) + ',' + body.slice(brace + 1);
} else {
  // Other hooks already exist: merging into their array needs a real re-serialisation. Keep the original.
  const backupDir = path.join(REPO, '.pdlc-backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = path.join(backupDir, `settings.json.${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.copyFileSync(SETTINGS, backup);
  const merged = { ...parsed };
  if (needModel) merged.model = model;
  merged.hooks = { ...parsed.hooks, PreToolUse: [...(Array.isArray(parsed.hooks.PreToolUse) ? parsed.hooks.PreToolUse : []), ...needHooks.map((h) => h.entry)] };
  updated = bom + JSON.stringify(merged, null, 2) + '\n';
  report.push(`(file re-serialised to merge into your existing hooks; original kept at ${path.relative(REPO, backup)})`);
}

try {
  const check = JSON.parse(updated.slice(bom.length));
  if (needModel && check.model !== model) throw new Error('model not readable after insert');
  for (const h of needHooks) if (!hasHook(check, h.script)) throw new Error(`${h.label} not readable after insert`);
} catch (e) {
  console.log(`Claude settings: could not update safely (${e.message}) - left unchanged.`);
  process.exit(0);
}
fs.writeFileSync(SETTINGS, updated, 'utf8');
const what = [needModel && `"model": "${model}"`, ...needHooks.map((h) => h.label)].filter(Boolean).join(' and ');
console.log(`Claude settings: added ${what} to .claude/settings.json; everything else unchanged. ${report.join(' ')}`.trim());
