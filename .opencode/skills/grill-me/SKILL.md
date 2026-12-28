---
name: grill-me
description: Interrogate a proposed change before proposal authoring.
---

<!-- MODEL-POLICY -->
## The question plan runs on a pinned model

`.pdlc/agent-policy.yaml` marks **`interrogation_planner`** escalated. Before asking anything, delegate
the PLAN to the pinned subagent `interrogation-planner` (`subagent_type: interrogation-planner`) (Claude Code, OpenCode). It returns (A) what it
already answered from the code, with `file:line`, and (B) the questions in dependency order, each with a
recommendation. **Ask nothing from list A.** Then run the interview yourself, in this session, in
rounds (see below) — a subagent cannot hold a conversation with the developer, which is why only the
planning is delegated. On **Cursor / Codex** there is no per-subagent model pin — build the plan
yourself and say it was built **unpinned**.

<!-- FOREGROUND-SUBAGENTS-3.10 -->
**Wait for a subagent's answer directly - never with a fixed sleep.** Its answer is the next step's input, so run it in the foreground (in Claude Code, the Agent tool with `run_in_background: false`) and carry on the moment it returns. If a tool starts it in the background anyway, wait for its completion notice; do not `sleep` for a guessed time. Measured in a live run: fixed sleeps waited 332 s for subagents that finished in 147 s.

# OpenCode Grill-Me Adapter

Follow `.agents/skills/grill-me/SKILL.md`. Ask focused questions in rounds: up to 4 independent questions per round, and a question that depends on an answer in a later round. Wait for each round's answers before continuing proposal authoring. Skip anything the story, an earlier answer or the code already answers. <!-- ROUNDS-3.10 -->

Word every question in **plain English**: one decision per question, short sentences, everyday words, no idioms or unexplained jargon, options as a short (a)/(b) list, and always your recommended answer with a one-line reason. English is a second language for most people answering, and an unclear question produces a wrong answer that becomes a wrong spec. Full wording rules and a worked before/after example are in `.agents/skills/grill-me/SKILL.md`.
