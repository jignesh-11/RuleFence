# OpenSpec PDLC v3.16 — Antigravity (`agy`) CLI Guide

This package adds first-class **Antigravity (`agy`) CLI** support on top of OpenSpec PDLC v3.16 without changing behavior for Claude Code, Cursor, OpenCode, or Codex.

## What Was Added for `agy`

| Component | File(s) | Purpose |
|---|---|---|
| Headless auto-advance | `.pdlc/phase-loop.cjs` | Adds `--client agy` using `agy -p {prompt} --mode accept-edits` (override with `PDLC_LOOP_CMD_AGY` JSON array). Maps each phase to its `.agents/skills/openspec-*` skill name. |
| PreToolUse hooks | `.agents/hooks/pdlc-pretool-hook.cjs`, `.pdlc/agy-hooks.template.json`, `.pdlc/ensure-agy-hooks.cjs` | Installs/merges `pdlc-skills-gate` (`write_file\|edit_file`) and `pdlc-session-gate` (`read_file`) into `.agents/hooks.json` using Antigravity's strict camelCase protojson contract (`exit 0` + `{"decision":"deny","reason":"..."}`). |
| Transcript auditing | `.pdlc/skills-gate.cjs` | Parses Antigravity `transcript.jsonl` (`PLANNER_RESPONSE` / `tool_calls`) so mandated skill reads (`read_file`) and subagent runs (`invoke_subagent`) are verified. |
| Subagent roles | `.agents/agents/*.md`, `.agents/agents/README.md` | Mirrors all 5 PDLC roles (`adversarial-code-review`, `adversarial-reviewer`, `interrogation-planner`, `loop-fixer`, `security-analyst`) with `define_subagent` / `invoke_subagent` guidance and `Model: "pro"` recommendation. |
| Policy & run logging | `.pdlc/agent-policy.yaml`, `.pdlc/pdlc-log.cjs`, `.pdlc/run-log.schema.json` | Adds `agy` to `enabled_clients`, sets `model_policy.enforcement.agy: advisory`, detects `agy` env vars, and allows `"agy"` in run-log schema. |
| Installer integration | `install-pdlc.sh`, `Install-PDLC.ps1` | Automatically runs `node .pdlc/ensure-agy-hooks.cjs` to create or merge `.agents/hooks.json` while preserving any custom user hooks. |

## Installing Into a Repo

```bash
# macOS / Linux (or Git Bash on Windows)
bash install-pdlc.sh /path/to/your-repo
```

```powershell
# Windows PowerShell
powershell -ExecutionPolicy Bypass -File .\Install-PDLC.ps1 -TargetPath C:\path\to\your-repo
```

After installation:
1. Open the repo in `agy` (or restart your session so `.agents/hooks.json`, `AGENTS.md`, and `.agents/skills/` load).
2. Run `openspec doctor` to verify OpenSpec CLI (`>=1.5.0`, tested with `@fission-ai/openspec@1.13.2`).
3. Verify model policy consistency: `node .pdlc/model-gate.cjs`.

## Skill / Workflow Mapping (`agy` vs Claude Code)

Antigravity discovers skills directly from `.agents/skills/*/SKILL.md` (and rules from `AGENTS.md`). Ask `agy` to activate the skill by name:

| PDLC Phase / Action | Claude Code | Antigravity (`agy`) Skill Name |
|---|---|---|
| Propose a change | `/opsx:propose <change>` | `openspec-propose` |
| New change | `/opsx:new <change>` | `openspec-new-change` |
| Fast-forward plan | `/opsx:ff <change>` | `openspec-ff-change` |
| Continue planning | `/opsx:continue <change>` | `openspec-continue-change` |
| Apply change | `/opsx:apply <change>` | `openspec-apply-change` |
| Verify change | `/opsx:verify <change>` | `openspec-verify-change` |
| Archive change | `/opsx:archive <change>` | `openspec-archive-change` |
| Bug lane | `/opsx:bug <change>` | `openspec-bug` |
| Full-cycle auto-advance | `/opsx:run <change>` | `openspec-run` (or CLI below) |
| Explore | `/opsx:explore` | `openspec-explore` |
| Code review | `/opsx:code-review` | `openspec-code-review` |
| Orbit setup | `/opsx:orbit-setup` | `openspec-orbit-setup` |
| Test lane setup | `/opsx:test-setup` | `openspec-test-setup` |

## Running Headless Auto-Advance with `agy`

```bash
# Full cycle (propose -> PLAN APPROVAL -> apply <-> verify -> ARCHIVE SIGN-OFF -> archive)
node .pdlc/phase-loop.cjs <change> --client agy --full-cycle

# Apply <-> verify loop only
node .pdlc/phase-loop.cjs <change> --client agy --max-rounds 3
```

Customize the headless command via `PDLC_LOOP_CMD_AGY` (JSON array; `{prompt}` is substituted):

```bash
export PDLC_LOOP_CMD_AGY='["agy","-p","{prompt}","--mode","accept-edits","--sandbox"]'
```

To watch progress live in another terminal:

```bash
node .pdlc/pdlc-status.cjs <change> --checklist --watch
```

## Notes & Known Limitations

- **Model enforcement is advisory in `agy`:** `model-gate.cjs` requires Claude model families (`sonnet`/`opus`/`haiku`/`fable`) for `pinned` clients. Because `agy` uses Gemini/multi-provider model aliases, `model_policy.enforcement.agy` is set to `advisory`, and escalated roles recommend `Model: "pro"` in `invoke_subagent`.
- **Fresh session per phase:** `pdlc-session-gate` blocks loading a different lifecycle skill inside the same `agy` conversation. Start a new `agy` session for each phase (`propose`, `apply`, `verify`, `archive`), or set `workflow.phase_requires_new_session: false` in `.pdlc/agent-policy.yaml` to disable project-wide.
- **No `--dangerously-skip-permissions`:** `phase-loop.cjs` uses `--mode accept-edits` by default so permission policies stay enforced.
