---
name: openspec-run
description: Auto-advance a change through the whole PDLC lifecycle (propose then apply then verify then archive) in fresh sessions, stopping only at the two human gates (plan approval, archive sign-off). On by default in 3.16 (phase_loop.full_cycle, default true); falls back to the manual per-phase cycle when switched off or where a headless CLI is unavailable. Every gate still runs - this automates who presses start, never what runs.
license: MIT
compatibility: Requires openspec CLI and a headless CLI for this tool on PATH.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "3.16"
---

# Run — auto-advance the lifecycle

This drives one change through **propose → apply → verify → archive** itself, each phase in its own fresh
session, so the developer starts it once instead of launching every phase by hand (the 3.16 "Path C" mode). It
changes **who presses start**, never **what runs**: every gate, review and check runs exactly as in the manual
cycle, and **any red gate stops the run**. It pauses for a human at **exactly two** points — the **plan approval**
gate (after propose, before apply) and the **archive sign-off** gate (before archive).

## The one action

Run the full-cycle driver, with the client for the tool you are in (`claude`, `cursor`, `opencode`, `codex` or `agy`):

```
node .pdlc/phase-loop.cjs <change> --client <client> --full-cycle
```

It reuses the proven apply↔verify loop for the middle and adds the propose and archive ends plus the two
human-gate checks. It is **on by default in 3.16** (`phase_loop.full_cycle: true` in
`.pdlc/agent-policy.yaml`); set `full_cycle: false`, or when no headless CLI is on PATH, and it exits 4 so you run
each phase in a new session by hand (the manual cycle, unchanged).

## Automated interrogation (grill-me)

Because no human is present mid-flow, `grill_me.auto` is forced on for this run: the interrogation planner still
runs, the agent auto-answers **only** decisions a senior engineer can settle from the brief, spec and codebase
(recording each as an assumption), and marks **every genuine product / business / scope decision OPEN**. Both land
in `PLAN-APPROVAL.md`. The run **stops at plan approval until the human resolves every OPEN decision** —
automation never guesses a product decision.

## Watching progress live

The driver prints the whole-cycle checklist at each phase boundary. For a sticky, always-visible view that updates
on its own, open a second terminal (or split pane) beside the run:

```
node .pdlc/pdlc-status.cjs <change> --checklist --watch
```

It redraws in place every couple of seconds — each phase with its sub-steps (propose shows grill-me, security
review, adversarial authoring, design, spec, tasks, plan approval; verify shows every gate), auto-exiting when the
change archives. Drop `--watch` for a one-shot snapshot.

## What each exit means, and what to tell the developer

- **0** — complete: the change was proposed, built, verified and archived. Report it.
- **3** — stopped at a human gate or a question: relay the driver's message exactly.
  - *Plan approval:* the developer reviews and approves `PLAN-APPROVAL.md` (resolving every OPEN decision), records
    the approver with `.pdlc/plan-sign-off.cjs`, then runs this command again to continue.
  - *Archive sign-off:* the developer records the accountable signer with `.pdlc/sign-off.cjs`, then runs this
    command again to archive.
  - It can also stop on a `.loop-stop.md` question, a plan change (needs re-approval), or a failed phase — relay it.
- **4** — not available (auto-advance off, or no headless CLI): run the phases manually in new sessions.
- **5** — another loop/driver is already running in this repository; wait for it to finish.
- **1** — a cap (`max_cycle_phases`) or a persistent failure: read `.phase-loop.log` and continue by hand.

## Non-negotiable

Nothing here bypasses a gate. The two human gates are **governance-scoped**: a change created on 3.15+ is
enforced; a change already in flight (no `pdlc_governance` marker) is grandfathered and passes those two gates
exactly as it did before, so an upgrade alone never blocks in-flight work. Never pass
`--dangerously-skip-permissions`; each phase runs with the same bounded tools as the manual cycle.
