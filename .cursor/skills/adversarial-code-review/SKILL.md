---
name: adversarial-code-review
description: Independent adversarial review of the ACTUAL code diff for a change against its spec/intent. Run as a correctness gate in /opsx:verify when features.adversarial_review is true — verify then invokes it and blocks PASS until it passes; when the flag is off, verify skips it and records the skip. Catches correctness/regression bugs a pattern-based review misses — one-value-applied-to-many, duplicate elements, broken bindings/events, blast-radius regressions, intent mismatches — then fixes CRITICALs and re-checks. Complements (does not replace) openspec-code-review.
---

<!-- REVIEW-COVERAGE-3.11 -->
**Review the whole diff before reporting, and add to the one findings list (3.11).** Review every changed file,
and every existing endpoint, action or screen this change newly exposes, and report ALL findings together - never
stop at the first few. Append your findings to the single list in `<changeRoot>/review-coverage.md` (`## Findings`:
id, severity, `file:line`, fix-or-decision), the same file the code review started, so verify sees one complete
list rather than a trickle.

**HIGH findings — disposition + id (3.15).** For a change created on 3.15, a HIGH or critical finding must be either FIXED or deferred naming an accountable **person or an Orbit ticket id** (e.g. `deferred, ORBIT-123` or `deferred by Jane`) — a bare `decision`/`defer`, or "no fix applied", is not enough and `review-coverage-check.cjs` blocks it (an in-flight change created before 3.15 is grandfathered). Also emit each finding to the run log with a stable `finding_id` so its end-state disposition is counted once, not double-counted across rounds: `node .pdlc/pdlc-log.cjs <change> review.finding gate=<gate> severity=<sev> disposition=<fixed|deferred|open|rejected-false-positive> finding_id=<id>`.


<!-- MODEL-POLICY -->
## Runs on a pinned model

`.pdlc/agent-policy.yaml` marks **`adversarial_code_review`** escalated: delegate it to the pinned
subagent `adversarial-code-review` (Claude Code, OpenCode). On **Cursor / Codex** there is no
per-subagent *model* mechanism — run the independent reviewer by whatever means that client offers
and state in the report that it ran **unpinned**, so a reader knows the depth guarantee did not apply.

This relaxes the MODEL, never the INDEPENDENCE. If no independent reviewer can be run at all, the
rule further down still stands and the result is `FAIL` — an unpinned independent review is
acceptable, a self-review is not. Never assert a model name yourself; `.pdlc/model-gate.cjs` owns
that check.

# Adversarial Code Review

A **separate, independent** reviewer that assumes the change is subtly **wrong** and tries to prove it — by reading the **actual code diff** for this change against its intent and the code around it. This is a *correctness & regression* pass; `openspec-code-review` covers security/patterns. Run BOTH.

The goal: catch the "silly but breaking" defects that pass a pattern review and only show at runtime — e.g. a header value written onto a row template so it renders on every row (breaking per-row click-to-edit), or two labels added for one title.

## When
- **Run in `/opsx:verify` as a correctness gate, when the project has it on.** The gate is config-gated on `features.adversarial_review` in `openspec/config.yaml`: when it is `true`, `/opsx:verify` invokes this skill before it can PASS and hard-blocks unless `<changeRoot>/.adversarial-review-result` contains `PASS`; when the key is absent, commented out, or `false`, verify skips this gate entirely and records that it was skipped. (It may also be run at the end of `/opsx:apply` for an earlier catch, but `/opsx:verify` is the enforced gate.)

## Scope — this change's diff, not the codebase

This is a **diff review**, not an audit. It reads the change and the few places that change can break; it does
not sweep the repository. Keeping it bounded is what makes it fast enough to run on every change:

- **In scope:** every hunk in the change's diff, the full files those hunks touch, and the specific callers,
  siblings and shared partials needed to judge blast radius.
- **Out of scope:** files the change did not touch, pre-existing defects it did not introduce, general
  code-quality or refactor suggestions, and anything that would be the same verdict with or without this change.

A pre-existing problem the change makes materially worse IS in scope — say so explicitly and explain what the
change did to worsen it. A pre-existing problem the change merely sits next to is not.

**If a review is taking as long as a full-codebase audit, it was invoked wrongly.** Give the reviewer the diff
and the intent, not the repository.


## Required workflow

1. **Load intent.** Read the change's `proposal.md` (why/what), every `specs/**/spec.md` (the acceptance scenarios = the definition of correct), and `tasks.md`.

2. **Get the actual diff — the code written for THIS change.** Run `git diff` (staged + unstaged) and include new/untracked files created by the change; list every changed file and hunk. Then **read the full files the diff touches, plus their callers/siblings/shared partials** — a diff hunk is not enough to judge blast radius.

3. **Invoke the PINNED reviewer subagent** — `subagent_type: adversarial-code-review` — a *different agent* from whoever wrote the code. Its persona and failure-class checklist live in that agent's own definition, which also carries the model pin.
   **Do NOT paste a persona into a generic agent instead.** Doing so spawns an unpinned agent on the session's own model, so the depth this gate promises silently does not apply and no file-level check can see it. Only if this client has no such agent type, invoke whatever independent reviewer it does offer, give it the persona below, and record in the report that the review ran **unpinned**:
   > "You are an adversarial code reviewer. Assume this diff is subtly WRONG and prove it. For every changed hunk, check it against the stated intent and the surrounding code. Return a numbered list of concrete defects: `file:line — what's wrong — how it breaks at runtime`. Rank most severe first and mark each CRITICAL / MAJOR / MINOR. Be specific and skeptical; do NOT rubber-stamp. If you find nothing, justify why each risky hunk is actually correct.
   >
   > SCOPE — review ONLY this change. Do not audit the wider codebase. Do not review files this change did not touch, except the specific callers and siblings you need in order to judge blast radius. Do not report pre-existing issues the change did not introduce, and do not suggest unrelated refactors or general code-quality improvements. Read the minimum needed to reach a verdict on these hunks."
   Pass it: the diff, the spec scenarios, the intent, and the surrounding code you read.

<!-- FOREGROUND-SUBAGENTS-3.10 -->
**Wait for a subagent's answer directly - never with a fixed sleep.** Its answer is the next step's input, so run it in the foreground (in Claude Code, the Agent tool with `run_in_background: false`) and carry on the moment it returns. If a tool starts it in the background anyway, wait for its completion notice; do not `sleep` for a guessed time. Measured in a live run: fixed sleeps waited 332 s for subagents that finished in 147 s.

4. **The reviewer MUST specifically hunt these failure classes** (what pattern reviews miss):
   - **One-vs-all / scope error** — a value/attribute/class/binding meant for ONE element applied to MANY (e.g. set on a repeated row/list/item template so it renders on every row); a change to a shared partial/component/template that unintentionally affects siblings.
   - **Duplication** — the same label/element/handler/binding added twice, or duplicating one that already exists.
   - **Broken bindings/events** — a markup, `id`, selector, name, or route change that breaks an existing event handler, data/model binding, click target, or reference (e.g. click-to-edit stops firing).
   - **Blast radius / regression** — what ELSE uses the touched code? Does the change break existing behavior for other callers, rows, or screens?
   - **Intent mismatch** — the code does more, less, or other than the scenario asks; hardcoded where dynamic was required (or vice-versa); inverted condition; off-by-one; wrong element targeted.
   - **Dead / contradictory / placeholder code** — leftover, half-applied, or conflicting logic.

5. **Reconcile as the primary agent.** For each finding decide real vs false-positive; a false positive must be justified against the intent/code, not dismissed.

6. **Fix every CRITICAL finding in the code**, then **re-run steps 2–5 on the updated diff** until no CRITICAL remains (prefer one round + fixes; add a round only when a concrete CRITICAL was found).

7. **Write results:**
   - `<changeRoot>/.adversarial-review-result` — exactly `PASS` (no CRITICAL after fixes) or `FAIL: <semicolon-separated summaries>`.
   - `<changeRoot>/.adversarial-review-report.md` — findings, verdicts (real/false-positive + why), and fixes applied. Durable audit trail.

## Guardrails
- The reviewer subagent must be **independent** — give it the diff + intent and let it be skeptical; do not feed it the implementer's justifications up front.
- **Static-only limit:** reading code cannot see every runtime effect. For any UI/behavioral acceptance scenario whose correctness is inherently runtime (rendering/interaction), do NOT declare it correct on reading alone — mark it **"needs runtime/manual check"** in the report so verify's runtime step (or a human smoke-test) covers it.
- This does not replace `openspec-code-review`; run both and require both to PASS.
- If the Agent tool is unavailable, state that independent adversarial review could not be run and treat the result as `FAIL` (do not silently pass).
