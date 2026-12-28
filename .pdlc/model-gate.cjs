#!/usr/bin/env node
/**
 * model-gate.cjs - enforce the model policy in .pdlc/agent-policy.yaml.
 *
 * WHAT THIS CAN AND CANNOT PROVE
 * The running model is not visible to a script. Nothing in the environment carries it,
 * so this gate cannot observe what the assistant is actually running on - unlike
 * scenario-gate / qa-gate / bug-gate, which watch a real run and write their own verdict.
 *
 * What it CAN prove, and does:
 *   1. the policy block is self-consistent (default and every pinned role are allowed)
 *   2. the committed client config pins an allowed model, so a fresh session starts right
 *   3. every escalated role has an agent definition in each `pinned` client, and that
 *      definition's `model:` matches the policy
 *   4. no agent definition pins a model the policy does not allow
 *
 * (3) and (4) are the point. Drift between the policy and the agent files on disk is the
 * real failure mode: someone edits one and not the other, and the pin silently stops
 * matching what the policy claims. A script catches that every time; a human does not.
 *
 * Usage:  node .pdlc/model-gate.cjs [change-name]
 * With a change name it writes <changeRoot>/.model-gate-result (PASS / FAIL: reasons),
 * the same convention as the other gates. The assistant must never write that file itself.
 * Exit 0 = PASS, 1 = FAIL, 2 = could not run (missing policy, unreadable repo).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO = process.cwd();
const POLICY = path.join(REPO, '.pdlc', 'agent-policy.yaml');

/* ---------------------------------------------------------------------------
 * Minimal reader for the model_policy block.
 * js-yaml is not installed in a stock project and a shipped gate must not need
 * one. The policy file documents that this block stays two levels deep with one
 * inline list; this parser assumes exactly that and says so when it cannot cope.
 * ------------------------------------------------------------------------- */
function readModelPolicy(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^model_policy:\s*(#.*)?$/.test(l));
  if (start === -1) return null;

  const out = { escalated: {}, enforcement: {}, _malformed: [] };
  let section = null;

  for (let i = start + 1; i < lines.length; i++) {
    const raw = lines[i];
    const bare = raw.trim();
    if (!bare) continue;
    // A comment at column 0 is ordinary, legal YAML and must NOT be mistaken for the next
    // top-level key. Treating it as one used to end the scan early, leaving `escalated` and
    // `enforcement` empty - so every role- and client-check iterated over nothing and the
    // gate printed PASS having verified exactly zero of them.
    if (bare.startsWith('#')) continue;
    if (/^\S/.test(raw)) break;                             // genuine next top-level key

    const line = raw.replace(/\s+#.*$/, '').trimEnd();      // strip trailing comment
    if (!line.trim()) continue;

    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    // Keys may be quoted or contain hyphens and dots. Anything this still cannot read is
    // RECORDED, never skipped silently: a dropped line means a role vanishes from the policy
    // while the gate reports PASS, which is worse than refusing to run.
    const m = body.match(/^["']?([A-Za-z0-9_.\-]+)["']?:\s*(.*)$/);
    if (!m) {
      out._malformed.push(`line ${i + 1}: ${body.slice(0, 60)}`);
      continue;
    }
    if (indent !== 2 && indent !== 4) {
      out._malformed.push(`line ${i + 1}: indent ${indent} (this reader handles 2 and 4 only): ${body.slice(0, 40)}`);
      continue;
    }
    const [, key, valRaw] = m;
    const val = valRaw.trim();

    if (indent === 2) {
      if (val === '') { section = key; continue; }
      // A flow mapping (`escalated: {a: opus}`) is legal YAML this reader cannot take.
      // Left unguarded it stored the literal string and Object.entries() then iterated its
      // CHARACTERS, producing dozens of nonsense failures instead of one clear one.
      if ((key === 'escalated' || key === 'enforcement') && val.startsWith('{')) {
        out._malformed.push(`line ${i + 1}: '${key}' must be a nested block, not an inline {...} mapping`);
        continue;
      }
      section = null;
      if (key === 'allowed') {
        if (!/^\[.*\]$/.test(val)) {
          out._malformed.push(`line ${i + 1}: 'allowed' must be an inline list like [sonnet, opus]`);
          continue;
        }
        out.allowed = val.replace(/^\[|\]$/g, '').split(',')
          .map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      } else if (key === 'escalate_after_failures') {
        out.escalateAfterFailures = Number(val);
      } else {
        out[key] = val.replace(/^['"]|['"]$/g, '');
      }
    } else if (indent === 4 && section) {
      out[section][key] = val.replace(/^['"]|['"]$/g, '');
    }
  }
  return out;
}

/**
 * Reduce any model string to its FAMILY, which is the vocabulary the policy speaks.
 * Clients name models differently - Claude Code takes a bare alias ("opus"), OpenCode
 * takes a provider-qualified id ("anthropic/claude-opus-4-1"). The policy should not
 * have to track every client's id format or pin a specific build; it says "opus-tier"
 * and the gate checks the family matches. A project may write whatever full id its
 * install needs.
 */
function familyOf(s) {
  const m = String(s).toLowerCase().match(/\b(sonnet|opus|haiku|fable)\b/);
  return m ? m[1] : null;
}

/** Pull `model:` out of an agent definition's YAML frontmatter. */
function agentModel(file) {
  const t = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const fm = t.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return { error: 'no frontmatter' };
  const line = fm[1].split(/\r?\n/).find((l) => /^model:\s*\S/.test(l));
  if (!line) return { error: 'no model: key' };
  const raw = line.replace(/^model:\s*/, '').trim().replace(/^['"]|['"]$/g, '');
  const family = familyOf(raw);
  if (!family) return { raw, error: `model "${raw}" names no known family (sonnet/opus/haiku/fable)` };
  return { raw, model: family };
}

/** Where each pinned client keeps its agent definitions, and how it names the file. */
const CLIENT_AGENT_DIR = {
  claude: '.claude/agents',
  opencode: '.opencode/agent',
};

/** A role's agent filename is the role in kebab-case. */
const fileFor = (role) => `${role.replace(/_/g, '-')}.md`;

/**
 * A surface's effective text. A command that is a pointer (`<!-- PDLC-POINTER: <skill path> -->`) carries
 * none of the steps itself - the client follows it to the skill - so the skill's text is what counts.
 * A pointer whose target is missing resolves to the pointer alone, which then fails every wiring check
 * below as well as check 14.
 */
function surfaceText(rel) {
  const f = path.join(REPO, rel);
  if (!fs.existsSync(f)) return '';
  const own = fs.readFileSync(f, 'utf8');
  const m = own.match(/<!-- PDLC-POINTER: (\S+) -->/);
  if (!m) return own;
  const target = path.join(REPO, m[1]);
  return fs.existsSync(target) ? `${own}
${fs.readFileSync(target, 'utf8')}` : own;
}

function main() {
  const failures = [];
  const notes = [];

  if (!fs.existsSync(POLICY)) {
    console.error('could not run: .pdlc/agent-policy.yaml not found - run from the repository root');
    process.exit(2);
  }

  const policy = readModelPolicy(fs.readFileSync(POLICY, 'utf8'));
  if (!policy || !policy.default) {
    console.error('could not run: no parseable model_policy block in .pdlc/agent-policy.yaml');
    process.exit(2);
  }

  const allowed = policy.allowed || [];
  const escalated = policy.escalated || {};
  const enforcement = policy.enforcement || {};

  // 0 - anything the reader could not read is a HARD failure, never a silent skip.
  for (const bad of policy._malformed || []) {
    failures.push(`unreadable line in model_policy - ${bad}`);
  }

  // 1 - policy is self-consistent
  if (!allowed.includes(policy.default)) {
    failures.push(`policy default "${policy.default}" is not in allowed [${allowed.join(', ')}]`);
  }
  for (const [role, model] of Object.entries(escalated)) {
    if (!allowed.includes(model)) {
      failures.push(`escalated role ${role} pins "${model}", which is not in allowed [${allowed.join(', ')}]`);
    }
  }

  // 1a - the policy must still BE the policy. Every check below iterates over `escalated` and
  // `enforcement`, so emptying either one silently disables most of this script while it still
  // prints PASS. Refuse that. Likewise the default: the whole point is that routine work runs on
  // the cheap model, so a policy whose default is an escalated-tier model has inverted itself.
  if (Object.keys(escalated).length === 0) {
    failures.push('model_policy.escalated is empty - no role is pinned, so this policy enforces nothing');
  }
  if (Object.keys(enforcement).length === 0) {
    failures.push('model_policy.enforcement is empty or missing - no client is checked, so this policy enforces nothing');
  }
  const DEFAULT_TIER = 'sonnet';
  if (familyOf(policy.default) !== DEFAULT_TIER) {
    failures.push(`model_policy.default is "${policy.default}" - routine work must default to ${DEFAULT_TIER}; escalation is the exception, not the baseline`);
  }
  // Clients this gate KNOWS can pin must be set to `pinned`. Without this, a one-character
  // casing typo ("Pinned") or a deleted line turns real enforcement into a note.
  for (const client of Object.keys(CLIENT_AGENT_DIR)) {
    const mode = enforcement[client];
    if (mode === undefined) {
      failures.push(`enforcement.${client} is missing - ${client} can pin a model, so it must be declared "pinned"`);
    } else if (mode !== 'pinned') {
      failures.push(`enforcement.${client} is "${mode}" but ${client} supports per-subagent model pinning - it must be "pinned" (values are case-sensitive)`);
    }
  }

  // 2 - committed client config pins an allowed model
  const settingsPath = path.join(REPO, '.claude', 'settings.json');
  if (fs.existsSync(settingsPath)) {
    let settings = null;
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch {
      failures.push('.claude/settings.json is not valid JSON, so its model pin cannot be read');
    }
    if (settings) {
      if (!settings.model) {
        failures.push(`.claude/settings.json does not pin "model" - add "model": "${policy.default}" so a fresh session starts on the default (or run \`node .pdlc/ensure-claude-settings.cjs\`)`);
      } else if (!allowed.includes(settings.model)) {
        failures.push(`.claude/settings.json pins model "${settings.model}", which is not in allowed [${allowed.join(', ')}]`);
      } else if (settings.model !== policy.default) {
        notes.push(`.claude/settings.json pins "${settings.model}" rather than the policy default "${policy.default}" - allowed, but deliberate?`);
      }
    }
  } else {
    notes.push('.claude/settings.json not present - no committed pin to check for Claude Code');
  }

  // 2a - the LOCAL settings file overrides the committed one and is git-ignored, so checking
  // only the committed file proves nothing about what a developer's session actually starts on.
  // This is the per-person default the policy exists to address, so it is a failure, not a note.
  const localPath = path.join(REPO, '.claude', 'settings.local.json');
  if (fs.existsSync(localPath)) {
    let local = null;
    try {
      local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    } catch {
      notes.push('.claude/settings.local.json is not valid JSON - cannot check whether it overrides the model');
    }
    if (local && local.model) {
      if (familyOf(local.model) !== familyOf(policy.default)) {
        failures.push(`.claude/settings.local.json overrides the model to "${local.model}" - it is git-ignored and takes precedence over settings.json, so this session does not start on the policy default "${policy.default}"`);
      } else {
        notes.push(`.claude/settings.local.json also pins "${local.model}" - consistent with the default`);
      }
    }
  }
  notes.push('a user-level settings file or an in-session /model still override everything above; only enterprise-managed settings prevent that');

  // 3 + 4 - agent definitions match the policy, in every client marked `pinned`
  for (const [client, mode] of Object.entries(enforcement)) {
    if (mode !== 'pinned') {
      notes.push(`${client}: advisory - no per-subagent model mechanism, policy stated in prose only`);
      continue;
    }
    const dir = CLIENT_AGENT_DIR[client];
    if (!dir) {
      failures.push(`enforcement.${client} is "pinned" but this gate knows no agent directory for it`);
      continue;
    }
    const abs = path.join(REPO, dir);
    if (!fs.existsSync(abs)) {
      failures.push(`enforcement.${client} is "pinned" but ${dir}/ does not exist`);
      continue;
    }

    // 3 - every escalated role is present and correct
    for (const [role, want] of Object.entries(escalated)) {
      const f = path.join(abs, fileFor(role));
      if (!fs.existsSync(f)) {
        failures.push(`${dir}/${fileFor(role)} is missing - role ${role} is unpinned for ${client}`);
        continue;
      }
      const got = agentModel(f);
      if (got.error) {
        failures.push(`${dir}/${fileFor(role)} has ${got.error} - role ${role} is unpinned for ${client}`);
      } else if (got.model !== want) {
        failures.push(`${dir}/${fileFor(role)} pins "${got.raw}" (${got.model}) but policy says ${role} is "${want}"`);
      }
    }

    // 4 - nothing on disk pins a model it has no business pinning.
    //
    // `allowed` is the set of models that may appear ANYWHERE, so checking against it alone
    // cannot see escalation creep: an unlimited number of extra agents pinned to opus would
    // pass, which is precisely the behaviour this policy exists to stop. An agent that is not
    // a named escalated role has no licence to pin above the default.
    const escalatedFiles = new Set(Object.keys(escalated).map((r) => fileFor(r)));
    for (const entry of fs.readdirSync(abs).filter((f) => f.endsWith('.md'))) {
      const got = agentModel(path.join(abs, entry));
      if (!got.model) continue;
      if (!allowed.includes(got.model)) {
        failures.push(`${dir}/${entry} pins "${got.raw}", which is not in allowed [${allowed.join(', ')}]`);
      } else if (!escalatedFiles.has(entry) && got.model !== policy.default) {
        // E13 (3.11): a custom pinned agent is legitimate - it just has to be REGISTERED, so the gate (and anyone
        // reading the policy) knows it is a deliberate escalation. Say how, rather than only that it is not allowed.
        const roleKey = entry.replace(/\.md$/, '').replace(/-/g, '_');
        failures.push(`${dir}/${entry} pins "${got.raw}" but is not a named escalated role - only an escalated role `
          + `may pin above the default "${policy.default}". To register it: add "${roleKey}: ${got.model}" under `
          + 'model_policy.escalated in .pdlc/agent-policy.yaml, and wire it into a skill under a `<!-- MODEL-POLICY -->` '
          + `marker with \`subagent_type: ${entry.replace(/\.md$/, '')}\` (as the existing escalated roles are). To `
          + `drop the pin instead, set its model to the default "${policy.default}".`);
      }
    }
  }

  // 5/6/7 - the WIRING, not just the definitions.
  //
  // A policy nothing references is decoration, and an agent name nothing resolves to is the
  // exact failure that shipped in 3.8: a rule pointing at something that does not exist, in a
  // file nobody re-read. These three checks run on every invocation so that can't recur.
  const TREES = ['.claude', '.cursor', '.opencode', '.codex', '.agents'];
  const SKILL_MARK = '<!-- MODEL-POLICY -->';
  const VERIFY_MARK = '<!-- MODEL-POLICY-GATE -->';
  const VERIFY_SURFACES = [
    '.claude/commands/opsx/verify.md',
    '.claude/skills/openspec-verify-change/SKILL.md',
    '.cursor/commands/opsx-verify.md',
    '.cursor/skills/openspec-verify-change/SKILL.md',
    '.opencode/commands/opsx-verify.md',
    '.opencode/skills/openspec-verify-change/SKILL.md',
    '.codex/skills/openspec-verify-change/SKILL.md',
    '.agents/skills/openspec-verify-change/SKILL.md',
  ];

  // Walk every tree's skills once, collecting which roles are wired where and which
  // agent names the prose points at.
  const roleCoverage = {};            // role -> Set(tree)
  const agentRefs = new Set();        // every `subagent \`name\`` mentioned anywhere
  for (const tree of TREES) {
    const skillsDir = path.join(REPO, tree, 'skills');
    if (!fs.existsSync(skillsDir)) continue;
    for (const skill of fs.readdirSync(skillsDir)) {
      const f = path.join(skillsDir, skill, 'SKILL.md');
      if (!fs.existsSync(f)) continue;
      const t = fs.readFileSync(f, 'utf8');
      if (!t.includes(SKILL_MARK)) continue;
      for (const role of Object.keys(escalated)) {
        if (t.includes(`\`${role}\``)) {
          (roleCoverage[role] ||= new Set()).add(tree);
          // 9 - the skill must state the LITERAL invocation, not merely describe the policy.
          //
          // This is the failure that made the first version of this policy decoration: the
          // header said "delegate to the pinned subagent X" while the numbered step the model
          // actually executes said "invoke a fresh subagent with this persona" and named no
          // agent. The concrete step wins, a generic agent spawns on the session's own model,
          // the pinned definition is never loaded - and every file-level check still passes,
          // because nothing here can observe an invocation. Requiring the literal
          // `subagent_type: <agent>` in the prose is the closest a static check can get.
          // Skipped for .codex AND .agents: both are Codex's skill trees (Codex reads .agents/skills), and Codex
          // has no per-subagent model mechanism, so the policy there is advisory prose with no subagent_type. The
          // build canonically fills .agents's openspec-* skills FROM .codex, so the shipped .agents skill never
          // carries subagent_type - enforcing it there fails every built package.
          const agent = fileFor(role).replace(/\.md$/, '');
          if (tree !== '.codex' && tree !== '.agents' && !t.includes(`subagent_type: ${agent}`)) {
            failures.push(`${tree}/skills/${skill}/SKILL.md names role ${role} but never states \`subagent_type: ${agent}\` - without the literal invocation the step runs unpinned on the session model`);
          }
        }
      }
      // Collect referenced agent names. Matching only the phrase "subagent `x`" missed
      // `adversarial-reviewer`, which every block phrases as "the pinned `adversarial-reviewer`" -
      // so a quarter of the roles went unchecked by a check whose whole purpose is catching a
      // name that resolves to nothing. Accept either phrasing.
      for (const m of t.matchAll(/(?:subagent|pinned)\s+`([a-z0-9-]+)`/g)) agentRefs.add(m[1]);
    }
  }

  // 5 - every escalated role is wired into a skill in ALL FIVE trees.
  for (const role of Object.keys(escalated)) {
    const seen = roleCoverage[role] || new Set();
    const gaps = TREES.filter((t) => !seen.has(t));
    if (seen.size === 0) {
      failures.push(`role ${role} is in the policy but no skill in any tree references it - the policy is decoration`);
    } else if (gaps.length) {
      failures.push(`role ${role} is wired in ${seen.size}/5 trees - missing from ${gaps.join(', ')}`);
    }
  }

  // 6 - every agent name the prose points at actually exists, in every pinned client.
  for (const [client, mode] of Object.entries(enforcement)) {
    if (mode !== 'pinned') continue;
    const dir = CLIENT_AGENT_DIR[client];
    if (!dir || !fs.existsSync(path.join(REPO, dir))) continue;   // already reported above
    for (const name of agentRefs) {
      const f = path.join(REPO, dir, `${name}.md`);
      if (!fs.existsSync(f)) {
        failures.push(`a skill points at subagent \`${name}\` but ${dir}/${name}.md does not exist`);
        continue;
      }
      // A client resolves a subagent by the `name:` in its frontmatter, not by filename.
      // Checking only that the file exists would pass while the agent answers to a different
      // name and the reference silently resolves to nothing.
      if (client === 'claude') {
        const fm = fs.readFileSync(f, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
        const declared = fm && (fm[1].match(/^name:\s*(\S+)/m) || [])[1];
        if (!declared) {
          failures.push(`${dir}/${name}.md has no name: in its frontmatter, so \`${name}\` cannot resolve`);
        } else if (declared !== name) {
          failures.push(`a skill points at subagent \`${name}\` but ${dir}/${name}.md declares name: ${declared} - the reference will not resolve`);
        }
      }
    }
  }

  // 7 - verify actually runs this gate, on every surface.
  const unwired = VERIFY_SURFACES.filter((rel) => {
    const f = path.join(REPO, rel);
    return fs.existsSync(f) && !surfaceText(rel).includes(VERIFY_MARK);
  });
  const absent = VERIFY_SURFACES.filter((rel) => !fs.existsSync(path.join(REPO, rel)));
  if (unwired.length) {
    failures.push(`verify does not run the model gate on ${unwired.length} surface(s): ${unwired.join(', ')}`);
  }
  for (const a of absent) notes.push(`verify surface not present in this repo: ${a}`);

  // 8 - archive records which roles ran. Without this there is no evidence of whether
  // escalation is used or whether it changes anything, and escalate_after_failures has
  // nothing to learn from.
  const ARCHIVE_MARK = '<!-- MODEL-RECORD -->';
  const ARCHIVE_SURFACES = [
    '.claude/commands/opsx/archive.md',
    '.claude/skills/openspec-archive-change/SKILL.md',
    '.cursor/commands/opsx-archive.md',
    '.cursor/skills/openspec-archive-change/SKILL.md',
    '.opencode/commands/opsx-archive.md',
    '.opencode/skills/openspec-archive-change/SKILL.md',
    '.codex/skills/openspec-archive-change/SKILL.md',
    '.agents/skills/openspec-archive-change/SKILL.md',
  ];
  const noRecord = ARCHIVE_SURFACES.filter((rel) => {
    const f = path.join(REPO, rel);
    return fs.existsSync(f) && !surfaceText(rel).includes(ARCHIVE_MARK);
  });
  if (noRecord.length) {
    failures.push(`archive does not record which models ran on ${noRecord.length} surface(s): ${noRecord.join(', ')}`);
  }

  // 10 - the skills audit is wired everywhere it must run. It is what makes the escalated roles above
  // more than a hope: a pinned agent nobody invokes runs on no model at all. Same drift class as 7 and 8 -
  // a surface that lost its block, or a settings file that lost its hook, goes quiet without this.
  const policyText = fs.readFileSync(POLICY, 'utf8');
  const auditMode = (policyText.match(/^skills_audit:[\s\S]*?^ {2}mode:\s*(\w+)/m) || [])[1] || null;
  if (/^skills_audit:/m.test(policyText) && auditMode !== 'off') {
    const AUDIT_MARK = '<!-- SKILLS-GATE -->';
    if (!fs.existsSync(path.join(REPO, '.pdlc', 'skills-gate.cjs'))) {
      failures.push('skills_audit is on but .pdlc/skills-gate.cjs is missing - nothing can check that mandated skills ran');
    }
    const auditSurfaces = [];
    for (const tree of TREES) {
      for (const [cmd, skill] of [['propose', 'propose'], ['ff', 'ff-change'], ['continue', 'continue-change'],
        ['verify', 'verify-change'], ['archive', 'archive-change']]) {
        for (const rel of [`${tree}/commands/opsx/${cmd}.md`, `${tree}/commands/opsx-${cmd}.md`, `${tree}/skills/openspec-${skill}/SKILL.md`]) {
          if (fs.existsSync(path.join(REPO, rel))) auditSurfaces.push(rel);
        }
      }
    }
    const unaudited = auditSurfaces.filter((rel) => !surfaceText(rel).includes(AUDIT_MARK));
    if (unaudited.length) {
      failures.push(`the skills gate is not wired into ${unaudited.length} surface(s): ${unaudited.join(', ')}`);
    }
    if (fs.existsSync(settingsPath)) {
      let s = null;
      try { s = JSON.parse(fs.readFileSync(settingsPath, 'utf8').replace(/^﻿/, '')); } catch { /* reported in 2 */ }
      if (s && !JSON.stringify(s.hooks || {}).includes('skills-gate.cjs')) {
        failures.push('.claude/settings.json has no skills-gate hook - Claude Code will not refuse tasks.md when a mandated skill was skipped; run `node .pdlc/ensure-claude-settings.cjs`');
      }
    }
  }

  // 11 - archive asks for a named sign-off on every surface (when the policy has a sign_off block).
  if (/^sign_off:/m.test(policyText)) {
    const unsigned = ARCHIVE_SURFACES.filter((rel) => {
      const f = path.join(REPO, rel);
      return fs.existsSync(f) && !surfaceText(rel).includes('<!-- SIGN-OFF -->');
    });
    if (unsigned.length) failures.push(`archive does not ask for a named sign-off on ${unsigned.length} surface(s): ${unsigned.join(', ')}`);
    if (!fs.existsSync(path.join(REPO, '.pdlc', 'sign-off.cjs'))) failures.push('sign_off is configured but .pdlc/sign-off.cjs is missing');
  }

  // 12 - verify checks the rollback plan on every surface (when the policy has a rollback block).
  if (/^rollback:/m.test(policyText)) {
    const noRollback = VERIFY_SURFACES.filter((rel) => {
      const f = path.join(REPO, rel);
      return fs.existsSync(f) && !surfaceText(rel).includes('<!-- ROLLBACK-GATE -->');
    });
    if (noRollback.length) failures.push(`verify does not run the rollback gate on ${noRollback.length} surface(s): ${noRollback.join(', ')}`);
    if (!fs.existsSync(path.join(REPO, '.pdlc', 'rollback-gate.cjs'))) failures.push('rollback is configured but .pdlc/rollback-gate.cjs is missing');
  }

  // 13 - verify scans the change for secrets on every surface (when the policy has a secrets block).
  if (/^secrets:/m.test(policyText)) {
    const noScan = VERIFY_SURFACES.filter((rel) => {
      const f = path.join(REPO, rel);
      return fs.existsSync(f) && !surfaceText(rel).includes('<!-- SECRETS-GATE -->');
    });
    if (noScan.length) failures.push(`verify does not run the secrets gate on ${noScan.length} surface(s): ${noScan.join(', ')}`);
    if (!fs.existsSync(path.join(REPO, '.pdlc', 'secrets-gate.cjs'))) failures.push('secrets is configured but .pdlc/secrets-gate.cjs is missing');
  }

  // 15 - the run logger, when installed, is complete and wired into every workflow skill. Missing pieces
  // would not break a run (the logger is an observer), but they would silently leave holes in the log.
  if (fs.existsSync(path.join(REPO, '.pdlc', 'pdlc-log.cjs'))) {
    for (const part of ['run-log.schema.json', 'run-log-rollup.cjs', 'run-log-collect.cjs']) {
      if (!fs.existsSync(path.join(REPO, '.pdlc', part))) failures.push(`run logger is installed but .pdlc/${part} is missing`);
    }
    const RUNLOG_SKILLS = ['openspec-propose', 'openspec-ff-change', 'openspec-new-change', 'openspec-continue-change',
      'openspec-apply-change', 'openspec-verify-change', 'openspec-archive-change'];
    const noLog = [];
    for (const tree of TREES) {
      for (const s of RUNLOG_SKILLS) {
        const rel = `${tree}/skills/${s}/SKILL.md`;
        if (fs.existsSync(path.join(REPO, rel)) && !surfaceText(rel).includes('<!-- RUN-LOG -->')) noLog.push(rel);
      }
    }
    if (noLog.length) failures.push(`the run log is not wired into ${noLog.length} workflow skill(s): ${noLog.join(', ')}`);
  }

  // 14 - every pointer command resolves to a skill that exists, in its own tree. A command whose target
  // was renamed or deleted would load nothing and the workflow would run on the assistant's guesswork.
  for (const dir of ['.claude/commands/opsx', '.cursor/commands', '.opencode/commands']) {
    const abs = path.join(REPO, dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs.readdirSync(abs).filter((n) => n.endsWith('.md'))) {
      const rel = `${dir}/${name}`;
      const m = fs.readFileSync(path.join(abs, name), 'utf8').match(/<!-- PDLC-POINTER: (\S+) -->/);
      if (!m) continue;
      const tree = dir.split('/')[0];
      if (!fs.existsSync(path.join(REPO, m[1]))) failures.push(`${rel} points at ${m[1]}, which does not exist`);
      else if (!m[1].startsWith(`${tree}/skills/`)) failures.push(`${rel} points outside its own tree (${m[1]}) - each client must resolve its own skill`);
    }
  }

  // ---- report -------------------------------------------------------------
  const pass = failures.length === 0;
  console.log(`Model gate - default ${policy.default}, allowed [${allowed.join(', ')}], ${Object.keys(escalated).length} escalated role(s)`);
  for (const n of notes) console.log(`  note: ${n}`);
  for (const f of failures) console.log(`  FAIL: ${f}`);
  console.log(pass ? 'PASS' : `FAIL - ${failures.length} problem(s)`);

  // Same convention as the other gates: the SCRIPT writes the result file, never the assistant.
  const change = process.argv[2];
  if (change && /^[a-z0-9][a-z0-9._-]*$/i.test(change)) {
    try { require('./pdlc-log.cjs').logGateOnExit(REPO, change, 'model-policy', '.model-gate-result'); } catch { /* run logger absent */ }
  }
  if (change) {
    const changeRoot = path.join(REPO, 'openspec', 'changes', change);
    if (fs.existsSync(changeRoot)) {
      fs.writeFileSync(
        path.join(changeRoot, '.model-gate-result'),
        pass ? 'PASS\n' : `FAIL: ${failures.join('; ')}\n`,
        'utf8'
      );
      console.log(`wrote ${path.relative(REPO, path.join(changeRoot, '.model-gate-result'))}`);
    } else {
      console.log(`note: change "${change}" not found at openspec/changes/ - no result file written`);
    }
  }

  process.exit(pass ? 0 : 1);
}

module.exports = {};
if (require.main === module) main();
