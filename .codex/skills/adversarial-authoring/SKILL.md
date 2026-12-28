---
name: adversarial-authoring
description: Author and independently review a PDLC artifact, then record concise council notes.
---

<!-- MODEL-POLICY -->
Model policy: **`adversarial_reviewer`** is an escalated role. Codex has no per-subagent model pin, so this step runs **unpinned** — state that in the output. This relaxes the MODEL only; every other rule in the skill, including any independence requirement, still applies in full.

# Codex Adversarial Authoring Adapter

Follow `.agents/skills/adversarial-authoring/SKILL.md`. Use an independent review pass with the active Codex model; cross-model review is optional.
