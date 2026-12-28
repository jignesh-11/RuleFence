---
name: grill-me
description: Interrogate a proposed change before proposal authoring.
---

<!-- MODEL-POLICY -->
Model policy: **`interrogation_planner`** is an escalated role. Codex has no per-subagent model pin, so this step runs **unpinned** — state that in the output. This relaxes the MODEL only; every other rule in the skill, including any independence requirement, still applies in full.

# Codex Grill-Me Adapter

Follow `.agents/skills/grill-me/SKILL.md`. Ask focused questions in rounds: up to 4 independent questions per round, and a question that depends on an answer in a later round. Wait for each round's answers before continuing proposal authoring. Skip anything the story, an earlier answer or the code already answers. <!-- ROUNDS-3.10 -->

Word every question in **plain English**: one decision per question, short sentences, everyday words, no idioms or unexplained jargon, options as a short (a)/(b) list, and always your recommended answer with a one-line reason. English is a second language for most people answering, and an unclear question produces a wrong answer that becomes a wrong spec. Full wording rules and a worked before/after example are in `.agents/skills/grill-me/SKILL.md`.
