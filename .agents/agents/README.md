# PDLC Subagent Roles for Antigravity (`agy`) CLI

These five role definitions mirror `.claude/agents/*.md` for Antigravity (`agy`). Antigravity creates custom subagents dynamically per conversation via `define_subagent` and runs them with `invoke_subagent` (passing `Model: "pro"` for escalated roles, advisory under `model_policy.enforcement.agy`).

| Role (`TypeName`) | File | `EnableWriteTools` | Recommended `Model` | Used By |
|---|---|---|---|---|
| `adversarial-code-review` | `adversarial-code-review.md` | `true` (runs git/diff/test commands, records findings in `review-coverage.md`) | `pro` | `adversarial-code-review` skill (`/verify`) |
| `adversarial-reviewer` | `adversarial-reviewer.md` | `false` (read-only draft review) | `pro` | `adversarial-authoring` skill |
| `interrogation-planner` | `interrogation-planner.md` | `false` (read-only question planning) | `pro` | `grill-me` skill |
| `loop-fixer` | `loop-fixer.md` | `true` (applies targeted fixes) | `pro` | `openspec-verify-change` loop rounds |
| `security-analyst` | `security-analyst.md` | `false` (read-only threat modelling) | `pro` | `security-review` skill |

## How to Invoke in `agy`

1. Read the matching `.agents/agents/<role>.md` file.
2. Call `define_subagent` using its `name`, `description`, `enableWriteTools`, and body as `SystemPrompt` (with `EnableSubagentTools: false`, `EnableMCPTools: false`).
3. Call `invoke_subagent` with `TypeName: "<role>"`, `Model: "pro"`, and a clear task `Prompt`.

> Note: `.pdlc/skills-gate.cjs` recognizes `invoke_subagent` calls recorded in Antigravity's `transcript.jsonl` by matching `TypeName` (or kebab-cased `Role`).
