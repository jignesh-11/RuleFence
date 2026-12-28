---
name: adversarial-authoring
description: Run configured OpenCode author and reviewer roles for a PDLC artifact.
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

# OpenCode Adversarial Authoring Adapter

Follow the tool-neutral `.agents/skills/adversarial-authoring/SKILL.md` workflow. Use `adversarial-author` followed by `adversarial-reviewer`. The primary agent owns final synthesis and writes the artifact plus council notes.

The agent frontmatter, rather than this workflow, selects providers. Do not change artifact requirements when changing models.
