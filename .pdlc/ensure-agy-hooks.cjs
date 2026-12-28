#!/usr/bin/env node
/**
 * ensure-agy-hooks.cjs - install or merge PDLC PreToolUse hooks into .agents/hooks.json for Antigravity (agy) CLI.
 *
 * Rules (mirrors ensure-claude-settings.cjs):
 *   - only ADDS missing PDLC hook groups (pdlc-skills-gate, pdlc-session-gate)
 *   - preserves every other hook group a project already defines in .agents/hooks.json
 *   - backs up an existing .agents/hooks.json to .pdlc-backups/ before rewriting
 *   - skips a hook group when its policy switch is explicitly off (skills_audit.mode: off or
 *     workflow.phase_requires_new_session: false)
 *   - invalid JSON / non-object -> left untouched with a warning
 * Exit 0 always: this is setup, not a gate.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = process.cwd();
const POLICY = path.join(REPO, '.pdlc', 'agent-policy.yaml');
const TEMPLATE = path.join(REPO, '.pdlc', 'agy-hooks.template.json');
const HOOKS_FILE = path.join(REPO, '.agents', 'hooks.json');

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

if (!fs.existsSync(TEMPLATE)) {
  console.log('Antigravity hooks: template .pdlc/agy-hooks.template.json not found - nothing to do.');
  process.exit(0);
}

let template;
try { template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8')); } catch (e) {
  console.log(`Antigravity hooks: could not parse template (${e.message}) - nothing to do.`);
  process.exit(0);
}

const auditMode = policyValue('skills_audit', 'mode');
const phaseSessions = policyValue('workflow', 'phase_requires_new_session');
const wanted = {};
if (auditMode !== 'off' && template['pdlc-skills-gate'] && fs.existsSync(path.join(REPO, '.pdlc', 'skills-gate.cjs'))) {
  wanted['pdlc-skills-gate'] = template['pdlc-skills-gate'];
}
if (phaseSessions !== 'false' && template['pdlc-session-gate'] && fs.existsSync(path.join(REPO, '.pdlc', 'session-gate.cjs'))) {
  wanted['pdlc-session-gate'] = template['pdlc-session-gate'];
}

if (!Object.keys(wanted).length) {
  console.log('Antigravity hooks: policy disables both skills-gate and session-gate - nothing to do.');
  process.exit(0);
}

fs.mkdirSync(path.dirname(HOOKS_FILE), { recursive: true });
if (!fs.existsSync(HOOKS_FILE)) {
  fs.writeFileSync(HOOKS_FILE, JSON.stringify(wanted, null, 2) + '\n', 'utf8');
  console.log(`Antigravity hooks: created .agents/hooks.json with ${Object.keys(wanted).join(' and ')}.`);
  process.exit(0);
}

const raw = fs.readFileSync(HOOKS_FILE, 'utf8');
const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
let existing;
try { existing = JSON.parse(raw.slice(bom.length)); } catch {
  console.log('Antigravity hooks: .agents/hooks.json is not valid JSON - left unchanged. Merge entries from .pdlc/agy-hooks.template.json by hand.');
  process.exit(0);
}
if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
  console.log('Antigravity hooks: .agents/hooks.json is not a JSON object - left unchanged.');
  process.exit(0);
}

const added = [];
const merged = { ...existing };
for (const [k, v] of Object.entries(wanted)) {
  if (!Object.prototype.hasOwnProperty.call(merged, k)) {
    merged[k] = v;
    added.push(k);
  }
}

if (!added.length) {
  console.log(`Antigravity hooks: .agents/hooks.json already has ${Object.keys(wanted).join(' and ')} - left unchanged.`);
  process.exit(0);
}

const backupDir = path.join(REPO, '.pdlc-backups');
fs.mkdirSync(backupDir, { recursive: true });
const backup = path.join(backupDir, `hooks.json.${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.copyFileSync(HOOKS_FILE, backup);
fs.writeFileSync(HOOKS_FILE, bom + JSON.stringify(merged, null, 2) + '\n', 'utf8');
console.log(`Antigravity hooks: added ${added.join(' and ')} to .agents/hooks.json (backup at ${path.relative(REPO, backup)}).`);
