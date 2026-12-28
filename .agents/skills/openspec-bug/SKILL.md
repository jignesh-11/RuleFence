---
name: openspec-bug
description: '(BETA) Pick an Orbit story/task that has open bugs and fix ALL of its selected bugs in ONE PDLC change, with a per-bug red-to-green proof: every bug''s scenario must be observed FAILING before the fix and passing after. Batching is deliberate - bugs under one story share code paths.'
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- RUN-LOG-DEFECT -->
**Run log — only when `features.run_logger: true` in `openspec/config.yaml`.** For each bug this run fixes,
record it once, after you have read it and before you fix it, so the run log can show which phase should have
caught it:

```bash
node .pdlc/pdlc-log.cjs <change> defect.reported source=<orbit-bug|user|test-regression|post-archive-fix|production> severity=<critical|high|medium|low> should_have_been_caught_in=<propose|design|tasks|apply|code-review|verify|scenario-test|qa-execute|other> linked_change=<the change that introduced it, if known> reason="<what went wrong, briefly - no code, no names>"
```

`<change>` is this bug-fix change. A run-log command that fails prints why and changes nothing; carry on.

<!-- CONFIG-SANITY-GATE -->
## Step 0 — Config sanity gate (run FIRST)
Parse `openspec/config.yaml` (`node .pdlc/config-check.cjs` does it in one step); STOP if it is not valid YAML or any `rules:`/`code-review:` item is a `key: value` map (unquoted colon). Only then continue.

---

<!-- SENSITIVE-INPUT-GATE -->
## Step 0a — Sensitive input gate (run before using ANY user-supplied text)

Before this command uses the user's text — the command argument, a pasted story or brief, an inline snippet or log,
or an answer to a clarifying question — scan it with the **sensitive-input-guard** skill.

- **BLOCK** (password, API key / token, private key, credential-bearing connection string, `.env` contents, card or
  bank details, government ID) → **STOP**. Create nothing, write nothing, sync nothing to a task backend, and never
  repeat the value back — report only the category and where it appeared, then ask for a clean re-run. No override.
- **CONFIRM** (personal data of a real person, bulk customer/employee records, production data pasted as samples) →
  ask the user before continuing, and keep the raw value out of every artifact (use a placeholder).
- **CLEAN** → continue silently; do not announce that the scan passed.

Judge the **value**, not the topic: *"add password reset"* is clean; a real password is not. Full rules and the
BLOCK/CONFIRM/NOT-sensitive tables are in the `sensitive-input-guard` skill. Skip only if
`.pdlc/agent-policy.yaml` sets `security.sensitive_input_scan: false`.

**This gate matters more here than anywhere else in the PDLC.** Bug reports are the highest-risk input the pipeline
takes: pasted stack traces with tokens in URLs, real customer records used as reproduction data, and production
connection strings all arrive through this command.

---

<!-- NEW-SESSION-GATE -->
## Pre-flight — new-session gate (run before Step 1)

This command **starts a new task**, so it must be the **first PDLC action of a fresh session**. Before running
Step 1, examine THIS conversation and **STOP** if any of the following has already happened in it:

- another task was started here — an earlier `propose`, `new`, `ff` or `bug` run
- `apply`, `continue`, `verify`, `archive`, `sync`, or any QA / scenario-test command was run
- a change directory was created, an artifact was written, or application code was edited
- a work item was already picked from a task backend (Orbit / Google Sheet)

**Why:** a session carries its whole history. Starting a second task in it plans the new work on top of the
previous task's code, decisions, and clarifying answers — the model cannot cleanly separate them, so scope bleeds
between tasks.

**On STOP**, print the shape used by the other task-starting commands, create nothing, and point the user at
`continue` for the in-flight change. **There is no per-run override** — a user cannot wave this gate away mid-conversation.
Skip this gate entirely if `.pdlc/agent-policy.yaml` sets `workflow.new_task_requires_new_session: false`.

---

# Bug — fix ALL of one story's bugs in a single change

Pick a story/task that has open bugs in Orbit, choose which of its bugs to fix, and drive them through ONE PDLC
change with a **per-bug red→green proof**. Batching is the point: bugs under one story usually share code paths, so
fixing them together — and re-running every bug's scenario after each fix — is safer than fixing them one by one.

<!-- RESOURCES-3.10 -->
## Resource hygiene — leave nothing running

Builds, test hosts, dev servers and app boots that a phase leaves behind pile up across stories and fill the
machine's memory (developers reported machines freezing). Any stack.

1. **As soon as the change folder exists (Step 2)**, run `node .pdlc/resource-guard.cjs mark <change> --phase bug`. It records the time; it stops nothing.
2. **As the last action of this phase** (before the status table), run `node .pdlc/resource-guard.cjs sweep <change> --phase bug`.
   It stops only processes that started after the mark AND belong to this repository (their program, command line
   or folder is inside it), with their child processes. Anything that was already running, anything outside this
   repository (IDE, browsers, other projects) and this session are never touched. Show its one-line result.
3. **Run every build and test command as `node .pdlc/resource-guard.cjs run -- <command>`**, e.g.
   `node .pdlc/resource-guard.cjs run -- dotnet build`. It runs the command, its children and the build servers it
   talks to at lower CPU priority, so the developer's own work stays responsive while it builds, and uses fewer
   workers only when memory is actually tight at that moment. Never run two heavy steps (build, test suite, app
   boot, browser run) at the same time.

## Input
`openspec-bug [parent-or-bug-filter]`. With no argument, the picker lists every parent that has open bugs.

## Step 1 — BUG_PICK (via the `orbit-pdlc-sync` skill)

Run the skill's **BUG_PICK** operation. It resolves `link_type` → parent field (`task_id` for milestone,
`backlog_id` for sprint), lists parents that have open bugs, lets the user pick ONE, then lets them select which of
that parent's bugs to include, moves each selected bug to `bugs.in_progress_status`, and writes the one-to-many
`orbit-link.yaml`.

**Blocking — check the configured task backend FIRST.** Read `openspec/config.yaml`:

- **`task_source: none`** → STOP before touching Orbit, even when `openspec/orbit.yaml` still exists. The project
  has explicitly declared it has no task backend, and the bug lane has no other source of bugs. Report:
  `⛔ The bug lane needs a task backend, but openspec/config.yaml sets task_source: none. Set task_source: orbit (with an orbit.yaml bugs: block) to use /opsx:bug.`
  This mirrors what propose/apply/verify/archive already do — `task_source: none` wins over a leftover `orbit.yaml`,
  so one command must never quietly reach a backend the rest of the pipeline has been told to ignore.
- **`task_source: gsheet`** (or any backend that is not Orbit) → STOP the same way and say the bug lane is
  Orbit-only.
- Otherwise (Orbit active): if Orbit is unreachable, or `orbit.yaml` has no `bugs:` block, STOP. Never ask the user
  to type a bug by hand — bugs live in Orbit.

Announce: `Using parent: <name> — fixing N bug(s): BUG-a, BUG-b, …`

## Step 2 — Create the change

```bash
openspec new change "<bugfix-parent-slug>" --schema bug-fix
```
If the `bug-fix` schema is not available in this project, fall back to the active schema and still produce the
artifacts in Step 3 — the artifacts matter, the schema name does not.

## Step 3 — Author per-bug artifacts (this is the work)

For **each** bug in the batch, in `<changeRoot>`:

1. **`reproduction.md`** — one section per bug, keyed by bug number. Environment, exact steps, actual vs expected.
   Derive the first draft from the Orbit bug's `name`/`description`, then confirm against the running app.
   **A bug you cannot reproduce cannot be fixed — de-scope it (see the skill) rather than guessing.**
2. **`diagnosis.md`** — one section per bug: root cause, and the **blast radius** (what else touches this code
   path). Where two bugs share a cause, say so explicitly — that changes the fix order.
3. **A delta scenario per bug** in `specs/**/spec.md`, tagged `@bug-<number>` (e.g. `@bug-BUG-11532`), plus
   `@browser` when the behaviour is UI. This scenario is the permanent regression proof, so write it as the
   behaviour that SHOULD have held — not as a description of the defect.
4. **`tasks.md`** — implementation only. **Every task line must name the bug it serves** (`[BUG-11532] …`) so
   completion can be attributed per bug at archive.

## Step 4 — RED phase (enforced, before any fix)

```bash
node acceptance-tests/bug-gate.cjs <change> --phase red
```
Every `@bug-*` scenario must be **observed FAILING** against current code. The runner writes
`<changeRoot>/.bug-gate-result` itself — never hand-write it.

A scenario that passes in the red phase means one of: the bug is already fixed, the scenario does not actually
capture it, or it was mis-reported. **Resolve that before writing any code** — a green red-phase is the single
most common way a "fixed" bug turns out never to have been broken.

## Step 5 — Fix, one bug at a time

Implement the tasks for one bug, then re-run the gate in green phase. Repeat per bug. The gate re-runs **all**
`@bug-*` scenarios every time, so a fix that breaks a sibling bug is caught immediately.

## Step 6 — GREEN phase (the archive gate)

```bash
node acceptance-tests/bug-gate.cjs <change> --phase green
```
PASS only when **every** bug shows `RED→GREEN` — a bug with no observed red phase cannot pass, which is what stops
a fix being claimed without evidence. De-scoped bugs must be recorded in `orbit-link.yaml` `descoped:`.

## Step 7 — Promote the scenarios into the source of truth

For every green bug, add its scenario to `openspec/specs/<capability>/spec.md`. This is **mandatory** — it is what
makes the fix permanent and grows the regression net exactly where bugs actually occur. `sync`/`archive` handles
the mechanics; the requirement is that no bug is archived without leaving a scenario behind.

## Step 7b — Plan coverage (before you end the session)

Write `<changeRoot>/coverage.md` exactly as apply does, starting with the line `Readiness check: bug lane - <N> bug(s), each reproduced red before its fix`: one row per task in `tasks.md` and per scenario in the
change's specs, `done` with `path:line` evidence inside the code this change modified, `n/a` (a task with no
source line, with the reason) or `open`. Then run `node .pdlc/coverage-check.cjs <change>` until it passes; it writes
`.coverage-result` itself. Verify re-runs it and cannot pass without it.

## Step 8 — Verify and archive

End this session here and tell the user: run `verify` **in a new session** as usual (code review, blast-radius scan,
scenario-test), then `archive` in another new session - each PDLC phase starts in its own session
(`workflow.phase_requires_new_session`). Archive routes to the
skill's **BUG_COMPLETE** because `orbit-link.yaml` has `orbit_item_kind: bug`: each bug gets
`status: <bugs.done_status>`, and the parent gets the spec + tasks plus a per-bug summary line.

## Guardrails

- **Never** fix a bug that has no reproduction and no red-phase failure.
- **Never** weaken or delete a scenario to reach green — that is the fake-green this lane exists to prevent.
- If a fix requires a product decision, do not guess and do not silently drop the bug: after the red phase, collect every decision ALL the selected bugs need and ask them in **one round** before fixing. A decision that only appears mid-fix is collected and asked together with any others at the end of Step 5, not one bug at a time.
- Keep the batch honest: if the selection exceeds `bugs.max_batch`, confirm explicitly before proceeding.
