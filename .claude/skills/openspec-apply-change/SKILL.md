---
name: openspec-apply-change
description: Implement tasks from an OpenSpec change. Use when the user wants to start implementing, continue implementation, or work through tasks.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- MODEL-POLICY -->
**The loop's later-round fixes run on a pinned model (3.11).** `.pdlc/agent-policy.yaml` marks the `loop_fixer`
role escalated. In the automatic verify/apply loop's later rounds, verify makes the fixes in its OWN session by
delegating each round to a FRESH pinned subagent `loop-fixer` (`subagent_type: loop-fixer`) - its model pin lives
in that agent's own definition. The subagent edits the code directly and never runs a lifecycle phase, so the
one-session-per-phase gate is not triggered. On **Cursor** there is no per-subagent model pin, so the fixer runs on
the session model; state in the run that it ran **unpinned**. If the client has no subagent mechanism, the loop
falls back to `node .pdlc/phase-loop.cjs <change> --client <client>`, a new session per round as in 3.10.

<!-- PHASE-SESSION-GATE -->
## Pre-flight — phase-session gate (run before anything else)

**Apply starts in a new session.** Before any other step, check this conversation: if it has
already run a different PDLC phase - planning (propose / new / ff / continue), verify or archive - stop and tell the user:

> ⛔ **apply must start in a new session.** This session already ran <the earlier phase>. Each PDLC phase runs
> in its own session: a session re-sends its whole history on every step, so one long session multiplies token
> use (a pilot cycle run in one session used about 8x the tokens).
> **Open a new session and run `/opsx:apply <change>` there.**

Then end your turn. Do not carry out apply's steps by hand in this session instead.

- Repeating the same phase is fine (apply again after a pause). Apply may follow the bug lane in the same session.
- Off only if `.pdlc/agent-policy.yaml` sets `workflow.phase_requires_new_session: false` - a project-wide, committed
  decision. There is no per-run override.
- On Claude Code a hook (`.pdlc/session-gate.cjs`) refuses the phase in a used session; in other tools this
  section is the rule.

<!-- RESOURCES-3.10 -->
## Resource hygiene — leave nothing running

Builds, test hosts, dev servers and app boots that a phase leaves behind pile up across stories and fill the
machine's memory (developers reported machines freezing). Any stack.

1. **Right after the pre-flight**, run `node .pdlc/resource-guard.cjs mark <change> --phase apply`. It records the time; it stops nothing.
2. **As the last action of this phase** (before the status table), run `node .pdlc/resource-guard.cjs sweep <change> --phase apply`.
   It stops only processes that started after the mark AND belong to this repository (their program, command line
   or folder is inside it), with their child processes. Anything that was already running, anything outside this
   repository (IDE, browsers, other projects) and this session are never touched. Show its one-line result.
3. **Run every build and test command as `node .pdlc/resource-guard.cjs run -- <command>`**, e.g.
   `node .pdlc/resource-guard.cjs run -- dotnet build`. It runs the command, its children and the build servers it
   talks to at lower CPU priority, so the developer's own work stays responsive while it builds, and uses fewer
   workers only when memory is actually tight at that moment. Never run two heavy steps (build, test suite, app
   boot, browser run) at the same time.

<!-- RUN-LOG -->
## Run log — only when `features.run_logger: true` in `openspec/config.yaml`

If that flag is absent or `false`, skip this whole section silently. The run log records how this cycle
actually ran, so problems with the PDLC surface without anyone having to report them. Write to it **only**
through `node .pdlc/pdlc-log.cjs <change> <event> key=value ...` — never edit `run-log.jsonl` by hand — and put no prompt text,
code, command lines, file contents, names or email addresses in any value: the script rejects them.

- **At the start:** `node .pdlc/pdlc-log.cjs <change> phase.enter --phase apply`.
- **If the user says something is broken, wrong, slow, confusing or missing:**
  `node .pdlc/pdlc-log.cjs <change> user.report kind=<not-working|broken|wrong-result|slow|confusing|missing> reason="<your short paraphrase>"`
- **If you depart from a documented PDLC rule:**
  `node .pdlc/pdlc-log.cjs <change> deviation rule="<the rule, briefly>" reason=<blocked|conflict|ambiguous|unsupported|other>`
- **After each implement-then-check loop:** `node .pdlc/pdlc-log.cjs <change> apply.iteration trigger=<first-pass|build-error|test-fail|review-finding|runtime-error|user-request|new-requirement|spec-change|self-found> outcome=<fixed|reverted|open> tasks_touched=<n> files_touched=<n>`
- **Emit `apply.iteration` at least once per apply**, even when the round only changed the plan or specs and touched no code (`trigger=first-pass`, `tasks_touched=0 files_touched=0`): a scope-only change must never be invisible to the first-pass / rework counts (3.15 #6).
- **When the developer corrects course** — rejects the plan, redirects the approach, changes the scope, or asks you to redo something you did: `node .pdlc/pdlc-log.cjs <change> user.correction kind=<rejected-plan|wrong-approach|wrong-scope|style|other>` (3.15 B2 — the correction signal nothing emitted before).
- **When you commit work for this change,** add the trailer `Change: <change>` to the commit message, so
  later fixes to these files can be traced back to this change.
- **Before you report this step done:** `node .pdlc/pdlc-log.cjs <change> phase.exit --phase apply outcome=<ok|failed|aborted>`, then
  run `node .pdlc/run-log-rollup.cjs <change>` — it turns this session's record into events (models, skills,
  subagents, tokens, errors) without copying any of its text.

A run-log command that fails prints why and changes nothing; carry on with the workflow - the log is an
observer and must never block the PDLC.

<!-- LOAD-MAP -->
## Load map — read this before loading anything else

Step 0 below still runs first. This is about what you READ, not the order of the steps.

**Load now:** `openspec/config.yaml` (`features`, `task_source`) and the change's
`contextFiles` from the apply instructions. Nothing else by default.

**Do NOT load unless the condition holds:**

| Skill / lane | Load only when |
|---|---|
| `orbit-pdlc-sync` | `task_source: orbit` |
| scenario-test lane + `acceptance-test-authoring` | `features.scenario_test: true` |
| `openspec-code-review` | you have finished the tasks and are running the gate |
| the QA lane | never here — it is its own set of commands |
| `grill-me`, `c4-diagrams`, `adversarial-authoring`, ADR skills | never here — those are propose-time |

Re-reading the planning skills during apply is a common and expensive mistake: the plan is
already written, and its artifacts are in `contextFiles`.

---

<!-- LIGHTWEIGHT-STANDARDS-3.11 -->
## Standards while implementing — apply them LIGHT, do not re-read the heavy docs

Code to the project’s standards in their lightweight form, so apply stays fast:
- The project’s own rules are already in `openspec/config.yaml` — the active schema’s `rules:` and the
  `code-review:` block — which you have loaded. Follow those; they ARE the standard for this repo.
- Plus a short universal baseline every change meets: match the surrounding code’s style and patterns; no
  secrets, keys or tokens in source; parameterise every query; authorise and validate every state-changing
  endpoint; handle errors instead of swallowing them; leave no dead or commented-out code behind.

Do NOT load the full engineering- / coding-guidelines document (or any large standards doc) during apply. That
heavy read belongs to propose, where the rules were set, and re-reading it per task is the expensive mistake the
load map warns about. The complete standards are still ENFORCED after you finish — by the `openspec-code-review`
gate (step 9) and by verify — so applying them lightly here costs nothing in coverage, only in tokens.

---


<!-- CONFIG-SANITY-GATE -->
## Step 0 — Config sanity gate (run FIRST, before any other step)

Validate `openspec/config.yaml` before doing anything else. OpenSpec **silently ignores** a broken config — it prints one short warning, still exits 0, and `openspec doctor` still reports ok — so a single typo can make every command *look* successful while it runs with **no schema, no rules, and no code-review gate**. Fail loudly instead:

1. Run `node .pdlc/config-check.cjs`: one step that parses `openspec/config.yaml` and checks every rule and code-review item is a plain string (exit 0 = OK, 1 = it prints what is wrong, 2 = no YAML parser on this machine - then parse the file yourself, and never search the disk for a parser). If it does **not** parse → **STOP** and report: `⛔ config.yaml is not valid YAML — OpenSpec is silently ignoring it, so the pipeline is running with NO schema, rules, or code-review gate. Fix it and re-run. Most common cause: an unquoted ':' or '#' inside a rule — wrap that text in double quotes, e.g. - "controllers stay thin: no DbContext".`
2. Confirm every item in each active-schema `rules:` list AND in the `code-review:` block is a plain **string**. If any item parsed as a `key: value` mapping — an unquoted colon turned a rule into a map (drops that whole group), or two colons made the file unparseable (drops the schema and all rules) → **STOP**, name the offending rule, and tell the user to wrap it in double quotes. This is the "silently discarded rule" bug: OpenSpec drops the rules but still reports success, so it must be caught here.
3. Continue only when the config parses AND every rule/code-review item is a string. (If `openspec/config.yaml` does not exist, skip this gate — that is a valid uninstalled state, handled elsewhere.)

---


Implement tasks from an OpenSpec change.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name (e.g., `/opsx:apply add-auth`). If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **Orbit pick (link_type-dependent)**

    If Orbit is the active task backend (config `task_source: orbit`, or `task_source` absent with `openspec/orbit.yaml` present — skip entirely when `task_source: none`), use **orbit-pdlc-sync** to run **APPLY_PICK** before selecting a change:
    - **sprint** (`project.scrum.product.backlog`): it lists this repo's linked stories in `Business Go` (set manually in Orbit by the BA Manager) and any already `In Progress` from an earlier apply of this change (verify sent work back, or an apply was interrupted), requires the user to select one, and moves a `Business Go` story to `In Progress` (a continuing one is not written). Use that matched change; do not accept an unrelated change name.
    - a bug change (`orbit_item_kind: bug`) is never re-picked here: the bug lane already picked its bugs, which stay in progress until archive. Continue with that change.
    - **milestone** (`project.task`): no re-pick and no stage change — the task is already at `In Progress` from propose. It reads the linked `orbit-link.yaml` and continues with that change.

2. **Select the change**

   If a name is provided, use it. Otherwise:
   - Infer from conversation context if the user mentioned a change
   - Auto-select if only one active change exists
   - If ambiguous, run `openspec list --json` to get available changes and use the **AskUserQuestion tool** to let the user select

   Always announce: "Using change: <name>" and how to override (e.g., `/opsx:apply <other>`).

2.5. **Plan sign-off — the proposal's approver is recorded before implementation (3.15).**
   ```bash
   node .pdlc/plan-sign-off.cjs "<name>" --check
   ```
   - Exit 0 → the plan is approved, or approval is not required for this change (an in-flight change created before 3.15 is grandfathered). Continue.
   - Exit 1 → a named person must have approved the proposal before apply proceeds. Record the approver, then re-run `--check`:
     - **Orbit backend** (`task_source: orbit`): the approver is the person who moved the story to the approved stage (`Business Go` / `TL Approved`). Read that person from the stage-transition history via the Orbit MCP (the tracking/message log for the approval transition; fall back to the record's last writer), then `node .pdlc/plan-sign-off.cjs "<name>" --approved-by "Name <email>" --source orbit`.
     - **No Orbit**: ask the developer who approved the proposal, then `node .pdlc/plan-sign-off.cjs "<name>" --approved-by "Name" --source manual`. The script refuses the AI client, a bot or a placeholder.
     - **Inside an automatic round** (`PDLC AUTOMATIC ROUND`): nobody can answer — do not invent an approver. Write "plan not approved — needs a named proposal approver" to `<changeRoot>/.loop-stop.md` and end the session.
   - Continue only when `--check` exits 0. If the plan changes materially after approval (a scope change synced via ARTIFACT_RESYNC), re-record the approver.

3. **Check status to understand the schema**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to understand:
   - `schemaName`: The workflow being used (e.g., "spec-driven")
   - `planningHome`, `changeRoot`, and `actionContext`: planning scope and edit constraints
   - Which artifact contains the tasks (typically "tasks" for spec-driven, check status for others)

4. **Get apply instructions**

   ```bash
   openspec instructions apply --change "<name>" --json
   ```

   This returns:
   - `contextFiles`: artifact ID -> array of concrete file paths (varies by schema)
   - Progress (total, complete, remaining)
   - Task list with status
   - Dynamic instruction based on current state

   **Handle states:**
   - If `state: "blocked"` (missing artifacts): show message, suggest using `/opsx:continue`
   - If `state: "all_done"`: congratulate, suggest archive
   - Otherwise: proceed to implementation

5. **Read context files**

   Read every file path listed under `contextFiles` from the apply instructions output.
   The files depend on the schema being used:
   - **spec-driven**: proposal, specs, design, tasks
   - Other schemas: follow the contextFiles from CLI output

6. **Show current progress**

   Display:
   - Schema being used
   - Progress: "N/M tasks complete"
   - Remaining tasks overview
   - Dynamic instruction from CLI

6b. **Readiness check — find every gap before writing any code**

   Read the whole plan once (`tasks.md`, every scenario in `specs/**`, `design.md`, and `proposal.md` where it
   exists) and check it against the codebase before implementing anything:
   - every task is clear enough to implement without guessing;
   - every `#### Scenario:` has at least one task that implements it;
   - what the tasks name exists (files, classes, routes, tables and columns, config keys, packages), or a task creates it;
   - no task contradicts the spec or the design;
   - what the tasks need is in place (a migration tool, the test runner, required environment, the app able to run).

   Print one line per finding, or `Readiness check: ready - <N> tasks, <M> scenarios, no gaps`, and write the same `Readiness check: ...` line (naming the gaps you resolved, if any) as the first line of `<changeRoot>/coverage.md` now; the rows follow at the end of apply, and the coverage check fails without that line. If there are gaps,
   ask about ALL of them in **one round**: the questions the developer must answer, plus the plan corrections you
   propose (a missing task, a corrected wording). In an unattended run take the recommended answer for each and say
   which. Update `tasks.md` to match the answers, then implement every task straight through. Never implement around
   an open question, and never ask these one at a time.

<!-- DECISION-ROUND-3.11 -->
   **Fixes and decisions are kept apart (3.11).** When verify sent work back, each finding in
   `<changeRoot>/review-coverage.md` is marked `fix` (you can do it without asking) or `decision` (needs the
   developer). Verify asks every decision in ONE round and records the answer as `decision -> fix: <answer>` before
   apply starts, so the items under `## Back to apply` should all be fixes - carry them out. If you still meet a
   finding marked `decision` with no recorded answer, or a fix turns out to need a decision, do NOT guess and do NOT
   apply around it: ask the developer (with any others, in one round), record the answer in `review-coverage.md` as
   `decision -> fix: <answer>`, then make the fix. Inside an automatic round, write every such open decision to
   `<changeRoot>/.loop-stop.md` and end the session (see below).

<!-- SECURITY-FIX-RULES-3.11 -->
   **Security fix rules (3.11).** When a finding is a security one, the fix follows these rules - in this session and
   in the loop's later rounds (the `loop-fixer` carries the same list):
   - **allow-lists, not block-lists** - enumerate what is permitted, not what is forbidden;
   - **deny by default** - the default branch refuses, it does not allow;
   - **check BOTH permission and ownership** - that the caller may do this action AND owns this record;
   - **no personal data under `wwwroot`** or any other publicly served folder;
   - **fix EVERY caller of a shared helper** you change, and list those callers in the round report - a second code
     path left unfixed is what turned one finding into another round on the contractor change.

   **Inside an automatic round** (the prompt says `PDLC AUTOMATIC ROUND` - verify started this session to finish what it sent back): nobody can answer, so do not ask. Do the readiness check and the work as usual; where you would ask the developer (a gap that needs a decision, a plan change, an out-of-scope item, a permission you do not have), write every such question to `<changeRoot>/.loop-stop.md` and end the session without implementing around them. Never change the plan in a round: a missing task or a changed scenario is a question for the developer, written to that file.

<!-- SMALL-FIX-FAST-PATH-3.11 -->
## Small-fix fast path (audited override) — ONLY for a strictly trivial change

A genuinely tiny fix does not need the full implement / scenario / review ceremony — but the shortcut is an
OVERRIDE, so it is allowed ONLY when it is AUDITED, and the enforced safety gates still run.

Take it ONLY when ALL of these hold:
- the change touches ONE file (or a handful of lines) and adds NO new behaviour, endpoint, screen, or scenario;
- it is a typo, comment, log message, constant, copy tweak, or equivalent — NEVER new logic, auth / permission /
  security-relevant code, a data migration, or anything a spec scenario covers;
- the change’s tasks and specs already account for it (or it has none to account for).

On the fast path you MAY shorten the authoring ceremony (a single implement pass instead of iterative rounds; no
new scenarios for behaviour that did not change). You may NOT skip the enforced safety gates: the build and the
tests still run, and the secrets, coverage and code-review gates still run and must pass. The fast path shortens
ceremony, never safety.

AUDIT IT — the override is never silent:
- record it in the run log (when `features.run_logger: true`):
  `node .pdlc/pdlc-log.cjs <change> deviation rule="small-fix fast path" reason=other note="<what ceremony was shortened and why it is safe>"`
- and add ONE line to coverage.md / the status note saying the fast path was taken and what was shortened.

If ANY criterion is in doubt, it is NOT a small fix — run the normal flow.


7. **Implement tasks (loop until done or blocked)**

   **FEATURES GATING — honor `openspec/config.yaml` `features` before executing.** If `features.tests: false`, do NOT write test files or run tests (skip every test task even if one appears in `tasks.md`); if `features.browser: false`, skip the legacy browser acceptance validation. The flags OVERRIDE any task text or rule that mentions tests/browser. Boot + liveness still run. **Note:** `features.scenario_test: true` is handled separately in Step 8 (it runs the scenario-test suite and brings its own browser — it is NOT skipped by `features.browser: false`).

   **BUILD POLICY — build once, never stay blocked.** Implement ALL task groups first, then build **once** (do NOT build after every group). Prefer letting the scenario-test gate (Step 8, `manage_app`) do the build+run — it STOPS any process holding the app port / build output first, so nothing stays blocked. If you must build directly and the output DLL/port is locked by a running app (IDE / IIS Express / a leftover `dotnet run`), **stop that process to free the lock, then build** — never leave the pipeline stuck on an MSB3027-style lock waiting for a human.

   **Never run two builds of the same project at once.** The lock hazard runs in both directions, and the second one is easier to cause: starting the app (or a preview server) while a test run is still building the SAME project makes the two builds fight, and the loser exits non-zero — sometimes *after* its launcher has already reported "started successfully". Observed live: a preview server reported success for a process that exited with code 1 and never bound its port, and it was only caught an hour later by probing the port directly. **Serialise them**: let the test run finish, then start the app. And after starting anything, confirm it is actually serving — probe the URL — rather than trusting a launcher's success message.

   **BUILD AND TEST POLICY — once per pass.** This supersedes any wording that says to build or run tests after each task group (in `tasks.md`, in a `rules` entry of `openspec/config.yaml`, or out of habit). Implement ALL task groups first, then run the build **ONCE** and the project's full test suite **ONCE**. Do not build or test between task groups, and do not re-run either when no source has changed since the last run. Skip the tests only when `features.tests: false`. If the build or a test fails: fix it, rebuild once (batch every fix from one failing run into a single rebuild), re-run **only the failing tests**, then run the full suite **once** more. Never replace the full suite with a guessed "affected tests only" subset. The build must be clean and every test green before this step is complete and before code review or verify.

   For each pending task:
   - Show which task is being worked on
   - Make the code changes required
   - Keep changes minimal and focused
   - Mark task complete in the tasks file: `- [ ]` → `- [x]`
   - Continue to next task

   **Pause only for what the readiness check could not see** (unclear tasks were settled in step 6b):
   - A runtime surprise (a build error caused outside this change, a service that is down) → note it, carry on with the
     tasks that do not depend on it, and report every such blocker together at the end of this step - one round, not one per blocker
   - Implementation reveals a design issue → collect it with the others and propose the artifact updates together
   - User interrupts

7a. **Capture out-of-scope work you noticed (ask first — never create silently)**

   Implementing will have surfaced work that is real but does not belong to this change: a defect in
   code you touched, a refactor the change makes obvious, a follow-up the spec does not cover. Doing
   it here is scope creep; forgetting it loses it. Do neither.

   - List what you noticed, one line each: what it is, where (`file:line`, capability or endpoint),
     and why it is out of scope for THIS change. Noticed nothing? Say that in one line and carry on
     — do not manufacture items to fill the step.
   - Ask about all of them in **one** question round with the **AskUserQuestion tool** - one question listing every item, the developer picks the ones to capture - never one question per item. An item
     is created only on an explicit yes. Never create one because it looks useful.
   - For each confirmed item, read `task_source` in `openspec/config.yaml`:
     - `orbit` → use **orbit-pdlc-sync** to run **SUGGEST_CREATE**. It raises a backlog story
       (`link_type: sprint`) or a task (`link_type: milestone`) in this change's own project and
       sprint/milestone, leaves it un-triaged for a human to prioritise, and reads it back.
     - any other value, or no backend configured → create nothing remotely.
   - Record every confirmed item in `<changeRoot>/suggested-tasks.md`: one line each with the title,
     the reason, and either the id the backend returned or `not created (task_source: <value>)`.
     Write that file whether or not a backend exists — it is the local audit trail, and it is the
     only record when there is no backend.

   Then report two lines: what was created (with ids), and what was skipped.

8. **Scenario-test — author, run, fix (when `features.scenario_test: true`)**

   Skip this step entirely if `features.scenario_test` is not `true`. Otherwise, once the code changes are in place:
   - **Author the glue** for every scenario in the change's `specs/**/spec.md` — Page Objects + step definitions under `acceptance.runner_dir` (default `acceptance-tests/`), grounded in the REAL selectors/endpoints/functions (verify the symbol/selector exists before using it). Scenarios in spec.md MUST use the `#### Scenario:` heading with `@`-tags on the line immediately before and steps in a ```gherkin fence — otherwise the extractor sees nothing and the gate FAILS.
   - **Run the ENFORCED gate — it writes the result, you do not:**
     ```bash
     node acceptance-tests/scenario-gate.cjs <change>
     ```
     (pass `ACCEPTANCE_BASE_URL` / `ACCEPTANCE_MANAGE_APP` / `ACCEPTANCE_HEADED` per config). The script extracts, runs cucumber against ONLY this change's scenarios, and **writes `<changeRoot>/.scenario-test-result` + `.scenario-test-report.md` from the real run**. You MUST NOT create or edit those files yourself — hand-writing them is the "fake green" this gate exists to stop.
   - **The step is complete ONLY when the gate exits 0.** Exit 0 means every declared scenario executed and passed (0 failed / 0 undefined / 0 pending / 0 ambiguous) AND every `@browser` scenario ran in a real browser and passed. Exit 1 = NOT done: read the script's `FAIL:` reasons and fix the ROOT cause, then re-run the script. "authored", "validated", "expected N/N" are NOT completion — only the script's exit 0 is.
   - **Fix failures at the root — never fake green.** A failure is either a real code bug (fix the implementation to match the spec) or a test defect (fix the wait/selector/assertion, or author the missing glue). Do NOT weaken assertions, delete scenarios, or retry-until-green. If a failure reveals the **spec** is wrong/ambiguous, or needs a **destructive/CRUD** action or a genuine **product decision**, PAUSE and surface it — do not silently "fix" it.
   - **Fix loop: re-run only what failed, then ONE full run.** After a failing run, fix the cause, then re-run with `node acceptance-tests/scenario-gate.cjs <change> --only failed`. It runs only the scenarios that did not pass, keeps the running app attached, and rebuilds the app only when its source changed since the harness booted it, so a stale binary is never tested. A partial run never records PASS: it exits 3 when every re-run scenario passed and 1 when some still fail. Once the partial run is green, run the gate ONCE more without `--only`. Only that full run's exit 0 completes this step, and it catches a fix that broke another scenario.
   - **Do NOT author tests as ordinary task-list groups, and do NOT use the legacy `npm test:browser` / acceptance-test-authoring flow here.** The scenario-test gate OWNS acceptance authoring + execution. When `scenario_test` is on, `tasks.md` is implementation only.
   - **Ensure acceptance data + environment, and ground authorization in the app's REAL mechanism:**
     - *Seed the data a scenario needs.* If a data-dependent scenario has no data for the test session, seed it deterministically and clean it up — prefer a **Development-only test-support endpoint** (gated so it 404s outside Development) that seeds/clears state the public API can't (e.g. inactive rows), evaluates pure rules for `@logic`, and issues antiforgery tokens. Run the app in the environment where that endpoint is available.
     - *Do not assume authorization.* Before gating a write endpoint, inspect how existing controllers authorize elevated actions in THIS app (roles/claims/access-levels/DB role tables) and match it — never assume a role name exists. If the intended authorization is a genuine product/security choice, PAUSE and ask.
     - *A bug a scenario reveals is fixed in the app*, never worked around (wrong serialization casing, wrong storage API, dead authorization, etc.).

9. **Run code review (mandatory gate before verify)**

   **PLAN COVERAGE — prove every task and every scenario is implemented, BEFORE code review.** Write `<changeRoot>/coverage.md` with one table row per task in `tasks.md` and one per `#### Scenario:` in the change's specs: `| Item | Status | Evidence |`, items written `Task 1.1` (or `Task <exact text>` for an unnumbered task) and `Scenario: <exact name>`. Status `done` cites where it is implemented as `` `path:line` `` or `` `path:from-to` ``, inside code THIS change modified (citations into `openspec/` do not count); `n/a` is for a task with no source line, such as running the build, and gives the reason (never for a scenario); `live-proof` (tasks only, 3.13) is for a task only a live run or deployment can prove, not code (e.g. a step run on a TEST environment after deploy): give the reason, no `path:line` needed; `carried` (scenarios only, 3.13) is a scenario copied UNCHANGED into a MODIFIED or RENAMED requirement - its text is byte-for-byte the living spec's, so this change implements nothing for it, and the gate accepts it only when the text matches the living spec at HEAD exactly (reword it and you must cite code or mark it open); `open` means not done. Then run `node .pdlc/coverage-check.cjs <change>`: it checks every citation against the change's diff and writes `.coverage-result` (never hand-write it). A FAIL lists work that is not done or not shown: implement the open items, fix the citations, re-run. Do NOT report apply complete, and do NOT start code review, while it fails or while any item is open. Untick a task you cannot cite.

   When ALL tasks are complete, invoke the **openspec-code-review** skill for this change. It reviews the changed code (universal + stack-inferred + project `code-review:` rules from `openspec/config.yaml`) and writes `<changeRoot>/.code-review-result` — `PASS`, or `FAIL: <issues>`.
   - If `FAIL`: surface the CRITICAL issues, fix them, then re-run **openspec-code-review** until it writes `PASS`.
   - Do NOT direct the user to `/opsx:verify` until `.code-review-result` is `PASS` — `/opsx:verify` hard-blocks on this file.

10. **On completion or pause, WRITE the status before you show it**

   Run `node .pdlc/pdlc-status.cjs <change> --stage apply --state <in-progress | paused | tasks-complete> --why "<the
   paragraph described below>"` — always, on completion AND on every pause — then show the same information in the
   reply. The script writes `<changeRoot>/.pdlc-status.md` from the result files as they are now (verify and archive
   refresh it too), so it describes the change now, not a history. If the script is missing, write the file by hand
   in this format:

   ```markdown
   # PDLC status — <change> — <YYYY-MM-DD HH:MM>
   Stage: apply · <in-progress | paused | tasks-complete>
   Tasks: N/M complete

   ## Gate ledger
   | Gate | File | State |
   |---|---|---|
   | scenario-test | .scenario-test-result | PASS / FAIL / NOT RUN |
   | coverage | .coverage-result | PASS / FAIL / NOT RUN |
   | code review | .code-review-result | PASS / FAIL / NOT RUN |
   | adversarial review | .adversarial-review-result | PASS / FAIL / NOT RUN / SKIPPED (config) |
   | verify | .verify-result | PASS / FAIL / NOT RUN |
   | QA lane | .qa-result | PASS / FAIL / NOT RUN |

   ## Why it stopped
   <one paragraph: the blocker, the last thing attempted, and what the next session should do first.
    On clean completion write "not stopped — all tasks complete".>
   ```

   Derive every ledger row by **checking whether the file exists and reading it** — never from memory of
   what you did this session.

   **Why this is mandatory.** Two failures, both observed in real runs:

   - *A stalled apply left no trace.* A session stopped at 40/44 tasks. The next one could establish THAT it
     stopped (missing gate file) but not WHY — not even from the transcripts. An error, a context exhaustion
     and a user interrupt are indistinguishable afterwards, and the resumed run has to guess.
   - *A change looked finished while no review gate had run.* 40/44 tasks, tests green, SQL applied, an
     adversarial-authoring council note on disk — and `.code-review-result` absent, which `/opsx:verify` would
     have hard-blocked on. The gating was correct; the **visibility** was not. Nothing short of opening the
     directory and listing dotfiles would have told anyone that zero review gates had run.

   Then display:
   - Tasks completed this session
   - Overall progress: "N/M tasks complete"
   - **The gate ledger** — say "NOT RUN" out loud rather than omitting the row
   - If all done and every required gate passed: suggest archive
   - If paused: explain why, point at `.pdlc-status.md`, and wait for guidance

**Output During Implementation**

```
## Implementing: <change-name> (schema: <schema-name>)

Working on task 3/7: <task description>
[...implementation happening...]
✓ Task complete

Working on task 4/7: <task description>
[...implementation happening...]
✓ Task complete
```

**Output On Completion**

```
## Implementation Complete

**Change:** <change-name>
**Schema:** <schema-name>
**Progress:** 7/7 tasks complete ✓

### Completed This Session
- [x] Task 1
- [x] Task 2
...

All tasks complete! Next: open a new session and run `/opsx:verify <change>` (each PDLC phase runs in its own session).
```

**Output On Pause (Issue Encountered)**

```
## Implementation Paused

**Change:** <change-name>
**Schema:** <schema-name>
**Progress:** 4/7 tasks complete

### Issue Encountered
<description of the issue>

**Options:**
1. <option 1>
2. <option 2>
3. Other approach

What would you like to do?
```

**Guardrails**
- Keep going through tasks until done or blocked
- Always read context files before starting (from the apply instructions output)
- If task is ambiguous, pause and ask before implementing
- If implementation reveals issues, pause and suggest artifact updates
- Keep code changes minimal and scoped to each task
- Update task checkbox immediately after completing each task
- Pause on errors, blockers, or unclear requirements - don't guess
- Use contextFiles from CLI output, don't assume specific file names

**Fluid Workflow Integration**

This skill supports the "actions on a change" model:

- **Can be invoked anytime**: Before all artifacts are done (if tasks exist), after partial implementation, interleaved with other actions
- **Allows artifact updates**: If implementation reveals design issues, suggest updating artifacts - not phase-locked, work fluidly


**Spec access (scale):** when you need an existing spec, locate it via `openspec list --specs` or `grep -ril "<keyword>" openspec/specs/` and read ONLY that capability (`openspec spec show <id>`) — never read the whole `openspec/specs/` tree.

---

**Orbit — re-sync updated artifacts.** If Orbit is the active task backend (config `task_source: orbit`, or `task_source` absent with `openspec/orbit.yaml` present — skip entirely when `task_source: none`) AND the change was already approved (its spec + tasks were written to Orbit at `PROPOSAL_APPROVED`) AND you edited any planning artifact this session (`proposal.md` / `specs/**/spec.md` / `design.md` / `tasks.md` — e.g. a developer-requested condition or scope change, or a fix that revised the plan), then after saving the artifact(s) use **orbit-pdlc-sync** to run **ARTIFACT_RESYNC** so the updated spec + tasks are written back to Orbit. Do nothing if no artifact changed.

---

## Live progress checklist (3.16)

Make the cycle visible as it runs. Where the client has a task list (for example Claude Code's), lay out this
phase's steps/gates there at the START and tick each as it passes — that ticking list is the progress the
developer watches. At any point, render the whole-cycle checklist (all four phases + every gate, each with a
state glyph) with:

```
node .pdlc/pdlc-status.cjs <change> --checklist
```

Surface it when the phase starts, after each gate completes, and when the phase ends or stops, so the developer
can always see where the run is. It is read-only — it renders from the result files and changes no gate.
