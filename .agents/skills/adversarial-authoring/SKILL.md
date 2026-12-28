---
name: adversarial-authoring
description: Author and independently review a PDLC artifact, then record concise council notes.
---

<!-- MODEL-POLICY -->
## The reviewer leg runs on a pinned model

`.pdlc/agent-policy.yaml` marks **`adversarial_reviewer`** escalated. The REVIEW subagent must be the
pinned `adversarial-reviewer` (`subagent_type: adversarial-reviewer`) (Claude Code, OpenCode); the author leg stays on the default model. On
**Cursor / Codex** there is no per-subagent *model* pin — run the review pass by whatever means that
client offers and record in the council notes that it ran **unpinned**.

<!-- FOREGROUND-SUBAGENTS-3.10 -->
**Wait for a subagent's answer directly - never with a fixed sleep.** Its answer is the next step's input, so run it in the foreground (in Claude Code, the Agent tool with `run_in_background: false`) and carry on the moment it returns. If a tool starts it in the background anyway, wait for its completion notice; do not `sleep` for a guessed time. Measured in a live run: fixed sleeps waited 332 s for subagents that finished in 147 s.

This relaxes the MODEL, never the INDEPENDENCE: the reviewer must still be a different pass from the
author. If no independent pass can run at all, the rule further down still stands — say so and ask
before falling back to primary-agent authoring. Never assert a model name yourself;
`.pdlc/model-gate.cjs` owns that check.

# Adversarial Authoring

Use this skill when the OpenSpec artifact rules require adversarial authoring.

1. Read the user request, OpenSpec instruction JSON, template, completed dependency artifacts, and `.pdlc/agent-policy.yaml`.
2. Create an author draft using the configured primary model role.
3. Have an independent reviewer challenge missing requirements, ambiguity, scope creep, security, edge cases, and template violations.
4. The primary agent reconciles valid changes and writes the canonical artifact.
5. Write sibling council notes: `<artifact>.council.md`.

Use an independent same-client reviewer by default. Cross-model review is optional and must never be required for the PDLC to run. State `Review mode: same-client` or `Review mode: cross-model` in Remaining Risks. Never claim a cross-model review that was not performed.

Council notes must contain Author Summary, Reviewer Challenges, Resolutions, and Remaining Risks. Do not include raw prompts, transcripts, or hidden reasoning.
