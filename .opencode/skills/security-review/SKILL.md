---
name: security-review
description: Review a PDLC design for authorization, injection, exposure, and integrity risks.
---

<!-- REVIEW-COVERAGE-3.11 -->
**Review the whole diff before reporting, and add to the one findings list (3.11).** Review every changed file,
and every existing endpoint, action or screen this change newly exposes, and report ALL findings together - never
stop at the first few. Append your findings to the single list in `<changeRoot>/review-coverage.md` (`## Findings`:
id, severity, `file:line`, fix-or-decision), the same file the code review started, so verify sees one complete
list rather than a trickle.


<!-- MODEL-POLICY -->
## Runs on a pinned model

`.pdlc/agent-policy.yaml` marks **`security_analyst`** escalated. Do the analysis by delegating to the
pinned subagent `security-analyst` (`subagent_type: security-analyst`) (Claude Code, OpenCode): give it the proposal, the design so far and
the scope of the change, and use what it returns as the `## Security Considerations` section. On
**Cursor / Codex** there is no per-subagent model pin — do the analysis in the main session and state in
design.md that the security review ran **unpinned**. The section's required shape is unchanged:
`/opsx:verify` still hard-blocks without it. Never assert a model name yourself.

<!-- FOREGROUND-SUBAGENTS-3.10 -->
**Wait for a subagent's answer directly - never with a fixed sleep.** Its answer is the next step's input, so run it in the foreground (in Claude Code, the Agent tool with `run_in_background: false`) and carry on the moment it returns. If a tool starts it in the background anyway, wait for its completion notice; do not `sleep` for a guessed time. Measured in a live run: fixed sleeps waited 332 s for subagents that finished in 147 s.

# OpenCode Security Review Adapter

Follow `.agents/skills/security-review/SKILL.md` before completing a design artifact that requires a security review.
