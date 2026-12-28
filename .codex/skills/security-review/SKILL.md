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
Model policy: **`security_analyst`** is an escalated role. Codex has no per-subagent model pin, so this step runs **unpinned** — state that in the output. This relaxes the MODEL only; every other rule in the skill, including any independence requirement, still applies in full.

# Codex Security Review Adapter

Follow `.agents/skills/security-review/SKILL.md` before completing a design artifact that requires a security review.
