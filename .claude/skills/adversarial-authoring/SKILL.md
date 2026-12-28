---
name: adversarial-authoring
description: Use when rules or instructions mention "adversarial-authoring", "adversarial authoring", "must use adversarial-authoring skill", "model council", "cross-model review", or "mixture of models"; coordinates adversarial authoring and review subagents and records council notes.
license: MIT
compatibility: Claude Code — uses Agent tool subagents instead of OpenCode subagents.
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

Use this skill when an artifact rule, user request, or instruction says to use adversarial authoring, a model council, cross-model review, or a mixture of models.

The goal is to reduce single-perspective bias by having one subagent author the work and another subagent challenge it before the primary agent writes the final artifact.

## Required Workflow

1. Identify the artifact or task being authored, including its target output path.
2. Gather the full task context before calling subagents:
   - User request
   - Relevant OpenSpec instruction JSON
   - Artifact template
   - Project context
   - Artifact-specific rules
   - Dependency artifacts already completed
3. Invoke the **author subagent** via the Agent tool with this persona in the prompt:
   > "You are the author. Your job is to produce the best possible draft of the requested artifact. Focus on completeness, correctness, and following the template exactly. Return only the artifact content."
   Pass the full task context (template, instructions, dependencies, project context) in the prompt.
4. Invoke the **pinned reviewer subagent** — `subagent_type: adversarial-reviewer` — whose persona and model pin live in its own definition. Only if this client has no such agent type, invoke whatever independent review pass it offers with the persona below and record that it ran **unpinned**:
   > "You are the adversarial reviewer. Your job is to find flaws in this draft — gaps, ambiguities, over-specification, missing edge cases, wrong assumptions, template violations. Be specific and critical. Return a numbered list of issues, each with a brief explanation of why it matters."
   Pass both the original task context AND the author's draft in the prompt.
5. Reconcile the review yourself as the primary agent:
   - Accept corrections that improve correctness, clarity, requirements coverage, or risk handling.
   - Reject suggestions that conflict with the user request, artifact template, OpenSpec instructions, or project rules.
   - Ask the user only if the disagreement changes product intent or cannot be resolved from available context.
6. Write the final artifact to the requested output path.
7. Write council notes beside the artifact using the naming convention below.

## Council Notes

For every artifact authored through this skill, create a sibling council-notes file.

Naming convention:

- `proposal.md` -> `proposal.council.md`
- `design.md` -> `design.council.md`
- `tasks.md` -> `tasks.council.md`
- `spec.md` -> `spec.council.md`

If the artifact path is nested, keep the council notes in the same directory as the artifact.

Use this structure:

```markdown
# Council Notes: <artifact-id-or-file-name>

## Author Summary
<Concise summary of the author draft. Do not include hidden reasoning or raw transcript.>

## Reviewer Challenges
- <Specific objection, gap, ambiguity, or risk raised by the reviewer>

## Resolutions
- Accepted: <Change incorporated into the final artifact and why>
- Rejected: <Suggestion not incorporated and why>
- Deferred: <Issue left unresolved or moved to later work>

## Remaining Risks
- <Risk or uncertainty that remains after reconciliation>
```

Council notes are an audit trail, not the canonical artifact. Keep them concise and useful.

## Guardrails

- Do not include raw model dialogue, hidden chain-of-thought, or full transcripts in the artifact or council notes.
- Keep the authored artifact clean and canonical; put process details in the `.council.md` file.
- Follow the original artifact template and OpenSpec instructions exactly.
- Do not copy project context or rules verbatim into the final artifact unless the template requires it.
- Prefer one author round and one review round. Add a second author revision round only when the reviewer identifies a concrete correctness issue.
- If the primary agent owns the final synthesis when subagent outputs conflict.
- If Agent tool execution is unavailable, state that adversarial authoring could not be completed and ask whether to proceed with primary-agent authoring only.
