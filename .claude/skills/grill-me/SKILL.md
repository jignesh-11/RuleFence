---
name: grill-me
description: Interview the user relentlessly about a plan or design until reaching shared understanding, resolving each branch of the decision tree. Use when user wants to stress-test a plan, get grilled on their design, or mentions "grill me".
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

Interview me relentlessly about every aspect of this plan until we reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions in order. For each question, provide your recommended answer.

<!-- ROUNDS-3.10 -->
## Ask in rounds, not one by one (fewer waits, same depth)

Every wait for an answer costs the developer a context switch, and an interview run one question per message is
the slowest part of a proposal. So:

- **A round is up to 4 questions that do not depend on each other.** Ask them together, in one message or one
  question prompt. Each question is still one decision, with its own options and your recommended answer.
- **A question whose answer depends on an earlier answer goes in a LATER round**, after you have that answer.
  Follow the planner's rounds: the first round holds the questions that decide the most.
- **Never ask the whole interview up front.** Follow-ups depend on answers, and planning quality matters more than
  speed here.
- **Skip what is already answered**: by the story or request text, by an earlier answer, or by the code (list A).
- Stop when the proposal can be written without material assumptions. There is no fixed number of rounds.

If a question can be answered by exploring the codebase, explore the codebase instead.

## How to word the questions — plain English (required)

The people answering are engineers, BAs and product owners across many teams, and English is a second language
for most of them. A question that is hard to read gets a rushed or wrong answer, and a wrong answer becomes a
wrong spec. Clear wording is therefore part of the job, not a style preference.

**Rules**

1. **One question, one decision.** Never bundle two decisions into one sentence.
2. **Short sentences** — aim under 20 words each. Break a long sentence into two.
3. **Everyday words.** Use *use* not *utilise*, *start* not *initiate*, *change* not *modify*, *about* not
   *regarding*, *so* not *hence*, *need* not *necessitate*, *enough* not *sufficient*.
4. **No idioms, slang, or culture-specific references** — no *"bite the bullet"*, *"ballpark figure"*,
   *"low-hanging fruit"*, *"circle back"*, sports or festival metaphors. They do not translate.
5. **Explain any technical term** you must use, in brackets, the first time:
   *"optimistic locking (the app checks nobody else saved first)"*.
6. **Active voice, direct address.** *"Do you want X?"* — not *"Would it be desirable for X to be considered?"*
7. **No double negatives and no stacked conditionals.** *"Should guests see prices?"* — not *"Is it not the case
   that unauthenticated users should not be prevented from viewing prices?"*
8. **Give the choices as a short (a)/(b)/(c) list** when there are options.
9. **Add a concrete example** whenever the question is abstract.
10. **Always give your recommended answer in plain words, with a one-line reason.**
11. Keep the whole question **under about 40 words** where you can.

**Example — rewrite anything that reads like the first version**

> ❌ *"Should we implement optimistic concurrency control to mitigate the risk of lost updates in the event of
> concurrent mutations to the same aggregate?"*

> ✅ *"Two users may edit the same record at the same time. What should happen?*
> *(a) The last save wins and overwrites the first.*
> *(b) The second user sees a warning and reloads before saving.*
> *My suggestion: (b) — with (a) the first user's work disappears with no message."*

Both versions ask the same thing. Only the second one reliably gets a correct answer.
