---
name: openspec-propose
description: Propose a new change with all artifacts generated in one step. Use when the user wants to quickly describe what they want to build and get a complete proposal with design, specs, and tasks ready for implementation.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- FOREGROUND-SUBAGENTS-3.10 -->
**Wait for a subagent's answer directly - never with a fixed sleep.** Its answer is the next step's input, so run it in the foreground (in Claude Code, the Agent tool with `run_in_background: false`) and carry on the moment it returns. If a tool starts it in the background anyway, wait for its completion notice; do not `sleep` for a guessed time. Measured in a live run: fixed sleeps waited 332 s for subagents that finished in 147 s.

<!-- RUN-LOG -->
## Run log — only when `features.run_logger: true` in `openspec/config.yaml`

If that flag is absent or `false`, skip this whole section silently. The run log records how this cycle
actually ran, so problems with the PDLC surface without anyone having to report them. Write to it **only**
through `node .pdlc/pdlc-log.cjs <change> <event> key=value ...` — never edit `run-log.jsonl` by hand — and put no prompt text,
code, command lines, file contents, names or email addresses in any value: the script rejects them.

- **As soon as the change folder exists:** `node .pdlc/pdlc-log.cjs <change> run.start` (the script fills in the details), then
  `node .pdlc/pdlc-log.cjs <change> phase.enter --phase propose`.
- **If the user says something is broken, wrong, slow, confusing or missing:**
  `node .pdlc/pdlc-log.cjs <change> user.report kind=<not-working|broken|wrong-result|slow|confusing|missing> reason="<your short paraphrase>"`
- **If you depart from a documented PDLC rule:**
  `node .pdlc/pdlc-log.cjs <change> deviation rule="<the rule, briefly>" reason=<blocked|conflict|ambiguous|unsupported|other>`
- **Before you report this step done:** `node .pdlc/pdlc-log.cjs <change> phase.exit --phase propose outcome=<ok|failed|aborted>`, then
  run `node .pdlc/run-log-rollup.cjs <change>` — it turns this session's record into events (models, skills,
  subagents, tokens, errors) without copying any of its text.

A run-log command that fails prints why and changes nothing; carry on with the workflow - the log is an
observer and must never block the PDLC.

<!-- LOAD-MAP -->
## Load map — read this before loading anything else

Step 0 below still runs first. This is about what you READ, not the order of the steps.

**Load now:** `openspec/config.yaml` (active schema, its `rules`, `features`, `task_source`).
Then this change's own artifacts as you create them.

**Do NOT load unless the condition holds** — each of these is a whole skill file:

| Skill | Load only when |
|---|---|
| `orbit-pdlc-sync` | `task_source: orbit` |
| `gsheet-pdlc-sync` | `task_source: gsheet` |
| `grill-me`, `adversarial-authoring` | the active schema's `rules.proposal` names them |
| `gherkin-authoring` | the active schema's `rules.specs` names it |
| `c4-diagrams`, `security-review` | the active schema's `rules.design` names them |
| `architectural-decision-records` | the active schema has an `adr` artifact |
| anything in the QA or scenario-test lane | never here — those belong to apply and verify |

A schema without an artifact has no rules for it, so the skills for that artifact are not
yours to load. `minimalist` has no proposal, design or adr — do not read their skills.

---

<!-- CONFIG-SANITY-GATE -->
---

## These commands do not chain — read this before asking for an end-to-end run

Each `/opsx:*` command is a **separate invocation**. There is no orchestrator, and appending "…then run
apply → verify → archive, then the QA lane" to this command does not queue anything: the extra instruction is
read as context, the run stops when this command's own steps end, and **nothing reports that the rest never
happened**. That silence is the trap — an end-to-end request looks accepted.

To go end to end, invoke each stage yourself and check its gate file before moving on:

```
/opsx:propose  →  /opsx:apply  →  /opsx:verify  →  /opsx:archive
                                   ↳ QA lane: /opsx:qa-generate → qa-verify → qa-execute → qa-archive
```

Two constraints make a single unattended pass impossible by design, and both are deliberate:

- **A new task must start in a new session.** Editing application code in a session permanently disqualifies
  it from starting a task. This is in direct tension with "run this end-to-end without breaks", and the
  new-session rule wins.
- **Human approval gates.** The proposal approval and `/opsx:qa-verify` both wait for a person on purpose.

If you want to know where a change actually got to, read `<changeRoot>/.pdlc-status.md` — apply, verify and
archive rewrite it from the result files (`.pdlc/pdlc-status.cjs`), with a ledger of which gates have run and which have not.

## Step 0 — Config sanity gate (run FIRST, before any other step)

Validate `openspec/config.yaml` before doing anything else. OpenSpec **silently ignores** a broken config — it prints one short warning, still exits 0, and `openspec doctor` still reports ok — so a single typo can make every command *look* successful while it runs with **no schema, no rules, and no code-review gate**. Fail loudly instead:

1. Run `node .pdlc/config-check.cjs`: one step that parses `openspec/config.yaml` and checks every rule and code-review item is a plain string (exit 0 = OK, 1 = it prints what is wrong, 2 = no YAML parser on this machine - then parse the file yourself, and never search the disk for a parser). If it does **not** parse → **STOP** and report: `⛔ config.yaml is not valid YAML — OpenSpec is silently ignoring it, so the pipeline is running with NO schema, rules, or code-review gate. Fix it and re-run. Most common cause: an unquoted ':' or '#' inside a rule — wrap that text in double quotes, e.g. - "controllers stay thin: no DbContext".`
2. Confirm every item in each active-schema `rules:` list AND in the `code-review:` block is a plain **string**. If any item parsed as a `key: value` mapping — an unquoted colon turned a rule into a map (drops that whole group), or two colons made the file unparseable (drops the schema and all rules) → **STOP**, name the offending rule, and tell the user to wrap it in double quotes. This is the "silently discarded rule" bug: OpenSpec drops the rules but still reports success, so it must be caught here.
3. Continue only when the config parses AND every rule/code-review item is a string. (If `openspec/config.yaml` does not exist, skip this gate — that is a valid uninstalled state, handled elsewhere.)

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

---

Propose a new change - create the change and generate all artifacts in one step.

I'll create a change with artifacts:
- proposal.md (what & why)
- design.md (how)
- tasks.md (implementation steps)

When ready to implement, open a new session and run /opsx:apply <change>

---

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: The argument after `/opsx:propose` is the change name (kebab-case), OR a description of what the user wants to build. Optionally, specify a schema with `--schema <name>` (e.g. `/opsx:propose add-export --schema minimalist`) or by mentioning a schema name in the description. When a task backend is configured, the name is derived from the picked item instead.

<!-- NEW-SESSION-GATE -->
## Pre-flight — new-session gate (run before Step 1)

This command **starts a new task**, so it must be the **first PDLC action of a fresh session**. Before running
Step 1, examine THIS conversation and **STOP** if any of the following has already happened in it:

- another task was started here — an earlier `propose`, `new`, or `ff` run
- `apply`, `continue`, `verify`, `archive`, `sync`, or any QA / scenario-test command was run
- a change directory was created, an artifact was written, or application code was edited
- a work item was already picked from a task backend (Orbit / Google Sheet)

**Why:** a session carries its whole history. Starting a second task in it plans the new story on top of the
previous story's code, decisions, and clarifying answers — the model cannot cleanly separate them, so scope bleeds
between tasks and the new plan quietly inherits the old one's assumptions.

**Which commands this guards:** the three that START a task — `propose`, `new`, `ff`. It deliberately does NOT
guard `apply`, `continue`, `verify`, `archive`, `sync` or the QA / scenario-test commands, which continue the task
the session is already working on, nor `explore`, `onboard` and `capability-map`, which create no change.

**On STOP, print this shape and do nothing else** — create no change, pick no work item, write no file:

> ⛔ **This command starts a new task, so it must run in a new session.**
> This session already has PDLC work in it: `<what happened — e.g. "change add-export was proposed and applied">`.
> Starting a second task here would plan it on top of the previous task's context.
> **Open a new session and run the command there.**
> To keep working on the current change instead, use `continue` (or `apply` / `verify`).

**If the history is unclear** (for example the conversation was compacted and earlier work may have been
summarised away), do NOT guess — ask the user: *"Has this session already been used for another PDLC task?"* and
proceed only on a clear "no".

**There is no per-run override.** This gate is a mandate: a task starts in a fresh session, full stop. A user
cannot wave it away mid-conversation, and you must never grant an exception to yourself or infer one from
convenience or from a retry. The only way to disable it is `.pdlc/agent-policy.yaml`
`workflow.new_task_requires_new_session: false` — a deliberate, project-wide decision that is committed to the
repository and visible in review, not something decided in the moment.

**A clean session is the normal case** — when none of the above applies, continue silently to the next step
without announcing the check. Skip this gate entirely if `.pdlc/agent-policy.yaml` sets
`workflow.new_task_requires_new_session: false`.

---

**Steps**

1. **Task backend picker — run FIRST**

   **Resolve the active task backend** from `openspec/config.yaml` `task_source`:
   - `orbit` → active skill = **orbit-pdlc-sync** (requires `openspec/orbit.yaml`)
   - `gsheet` → active skill = **gsheet-pdlc-sync** (requires `openspec/gsheet.yaml`)
   - `none` / key absent → no task backend. Backward-compat: if `task_source` is absent but `openspec/orbit.yaml` exists, treat as `orbit`.

    **If a backend is active** → use its skill to run the picker operation:
    - **Orbit** (orbit-pdlc-sync): run **PROPOSE_PICK**. Resolve the configured container from `orbit.yaml` (`sprint_name`/`milestone_name`; **hard-block** if set but not found), then list ready items — sprint stories in `BA Approved` (model `project.scrum.product.backlog`) or milestone tasks in `To Do` (model `project.task`). Selecting an item moves it to `TL Review` (sprint) / `In Progress` (milestone); derive the change name from its title.
   - **Google Sheet** (gsheet-pdlc-sync): read gsheet.yaml → read the backlog → list only rows whose Status is `To Do` → user picks one → derive the change name from the Task text. Store `picked_row_number`, `picked_task_text`, `derived_change_name`.
   - **Derive the change name** as kebab-case (e.g. "Add holiday export to Excel" → `add-holiday-export-excel`).
   - Do NOT ask the user "what do you want to build?" — the picked item IS the change.
   - Do NOT create the subtask / write any status yet — wait until the change directory exists (step 4a).

   **If a backend is active but the picker cannot reach it** (MCP server
   disconnected, auth/API error, or the backend returns no data because the call
   itself failed) → **STOP immediately. Do NOT continue to step 2 and do NOT ask
   the user what to build.** The task backend is mandatory once configured —
   tasks come from the backend, never from manual entry. Print:
   > ⛔ **Task backend `<task_source>` is configured but could not be reached — no task was selected.**
   > For Orbit: confirm the `orbit-prelive` MCP server is connected (it must be
   > enabled via `.mcp.json` / `enabledMcpjsonServers`, and the CLI session
   > restarted after any MCP config change), then re-run `/opsx:propose`.

   **If a backend is active and reachable but returns no eligible items**
   (e.g. no `BA Approved` stories in the selected sprint/milestone) → STOP and
   report that there is nothing to pick. Do NOT ask the user to invent a task.

   **If no backend is active** (`task_source: none` explicitly — even when `orbit.yaml` exists — OR `task_source` absent AND no `orbit.yaml`) → proceed to step 2.

2. **If no task backend and no input provided, ask what they want to build**

   Only reaches this step when **no backend is active** AND no name/description was
   given as input. A configured-but-unreachable backend must have STOPPED at
   step 1 — it must never fall through to here.

   Output this question directly in your response text (do NOT use AskUserQuestion):
   > "What change do you want to work on? Describe what you want to build or fix."

   Wait for the user's reply. Derive a kebab-case name from their description (e.g., "add user authentication" → `add-user-auth`).

   **IMPORTANT**: Do NOT proceed without a name.

3. **Determine the workflow schema**

   Use the default schema (omit `--schema`) unless the user explicitly requested a different workflow.

   **Use a different schema only if the user mentions:**
   - `--schema <name>` flag in their input → extract the schema name, strip it from the change description
   - A specific schema name as a standalone word (e.g. `minimalist`, `spec-driven`, `behaviour-driven`) → use that schema
   - "show workflows" or "what workflows" → run `openspec schemas --json` and let them choose with AskUserQuestion

   **Recognised schema names:** `intent-driven`, `minimalist`, `spec-driven`, `spec-driven-with-adr`, `spec-driven-ui`, `behaviour-driven`, `bespoke-discovery`, `bespoke-proposal`, `event-driven`, `greenfield-bootstrap`

   **Task-backend priority → schema (auto-select).** When a task backend is active and its picker (step 1) derived a schema from the picked item's priority, use that. For **Orbit**, `PROPOSE_PICK` maps `priority_id`: **High → `intent-driven`, Med → `spec-driven`, Low → `minimalist`**; empty or field-absent (e.g. milestone before the field is added) → `intent-driven`. See orbit-pdlc-sync *Schema selection from priority*.

   **Precedence (highest wins):** explicit user `--schema` → priority-derived schema from the backend → active `schema:` in `openspec/config.yaml`.

   **Otherwise** (no user schema, no backend-derived schema): Omit `--schema` — the active schema from `openspec/config.yaml` is used.

4. **Create the change directory**
   ```bash
   openspec new change "<name>"
   ```
   Add `--schema <schema-name>` if a schema was identified in step 3.
   Use the name from step 1 (backend-derived) or step 2 (user-provided).
   This creates a scaffolded change in the planning home resolved by the CLI with `.openspec.yaml`.

4a. **Task backend — link phase (if the picker ran in step 1)**

   If step 1 ran a backend picker, use the same active skill to complete its link phase.
   Get `changeRoot` from `openspec status --change "<name>" --json`.
    - **Orbit**: complete the **PROPOSE_PICK** link phase: write `orbit-link.yaml` to `<changeRoot>` (no sub-record is created — the picked story/task IS the tracked item). The item is already at `TL Review` (sprint) / `In Progress` (milestone). Inform: "Linked to Orbit <story|task>: <name> → <stage>".
   - **Google Sheet**: set the picked row's Status → `In Process`; append a dated note to Comments; write `gsheet-link.yaml` to `<changeRoot>`. Inform: "Linked to backlog row <row>: <task text> → In Process".

5. **Get the artifact build order**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to get:
   - `applyRequires`: array of artifact IDs needed before implementation (e.g., `["tasks"]`)
   - `artifacts`: list of all artifacts with their status and dependencies
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

5a. **MANDATORY — check for cross-change dependencies before writing anything**

   Other changes may already be proposed and not yet archived. If this change builds on one of them
   and you have not read it, you will invent a second schema, a second contract or a second pattern
   for something already decided — and the conflict surfaces at merge, not here.

   **This step has a READ BUDGET. Do not exceed it.** Measured on a real repo with 11 active
   changes, the unbudgeted version of this step cost 10k-75k tokens on every propose. Reading more
   does not make the answer better; it makes every proposal in the company more expensive.

   1. List the active changes with `openspec list --json`. Exclude this one.
   2. **Skip a change only if its folder has NOTHING to read** — no `proposal.md`, no
      `specs/**/spec.md`, no `tasks.md`. That is an abandoned stub. **Do NOT skip on a missing
      `proposal.md` alone:** the `minimalist` schema has no proposal artifact at all, so that test
      would hide every minimalist change from this check — including, on the repo this was measured
      against, the one dependency that mattered.
   3. **If more than 10 changes remain, say so in one line before continuing** — for example
      `14 active changes; consider archiving completed ones, this check scales with the count`.
      Then carry on with all of them. This is a warning, not a stop.
   4. **To DECIDE whether this change depends on one, read the FIRST of these that exists** —
      and nothing more. Every branch is bounded; never read a whole folder to decide.

      | Order | Read | Typical |
      |---|---|---|
      | 1 | that change's `## Why` + `## What Changes` | ~150-550 tok |
      | 2 | first 40 lines of `proposal.md`, if it has neither heading | ~450 tok |
      | 3 | the `### Requirement:` headings from its `specs/**/spec.md` — **this is the minimalist path** | ~20-90 tok |
      | 4 | first 40 lines of `tasks.md` | ~150 tok |

      Then ask: do they share a table, an endpoint, a capability, a component, a config key, a
      migration, a shared partial? **Never treat "I could not find a description" as "no
      dependency"** — that is exactly how a real conflict gets missed. If none of the four exist,
      the folder is an empty stub and step 2 already skipped it.
   5. **For each dependency you actually found, read `proposal.md` and `tasks.md` in full** — and
      only those two. Take what the change already settled: schema and field names, API contracts,
      security patterns, naming, integration flow. Open `design.md`, `specs/**` or `adr/**` ONLY if
      those two leave a specific question unanswered, and say which question sent you there.
   6. Reuse those decisions. Do not redesign what an upstream change has designed. Where this
      change genuinely must diverge, say so explicitly and give the reason.
   7. Name the dependencies in the first artifact you write: which change, what you reused, and
      anything that has to land in order.

   **Report the outcome before writing any artifact** — a silent check is indistinguishable from
   one that never ran. Name the dependencies you found and what you are reading; summarise the
   rest as a count, do NOT justify each one individually:

   ```
   Cross-change dependency check - 11 active (2 skipped: no proposal.md)
     DEPENDS: add-audit-trail   shares AuditLog + the same migration chain
     DEPENDS: dashboard-tiles   same view; it moved the tiles into a collapsed panel
     7 others checked, no shared surface.
   Reading add-audit-trail and dashboard-tiles (proposal + tasks).
   ```

   Found none? One line: `Cross-change dependency check - N active, no dependencies.` This check is
   not optional — it is also a `rules.proposal` entry in `openspec/config.yaml`.

5b. **MANDATORY — read this project's engineering guidelines, and say what they constrain**

   A proposal must not promise something the project's own standards forbid. Find the guidelines
   document, read it, and check your approach against it BEFORE writing the proposal up.

   1. Locate it. Look, in order, at: `context:` in `openspec/config.yaml`; the repo's agent
      instructions file (`CLAUDE.md`, `AGENTS.md`, `.cursorrules` or the equivalent); then a
      root-level `ENGINEERING-GUIDELINES.md`, `CODING-STANDARDS.md` or `CONTRIBUTING.md`.
   2. Read it in full — not a grep. You are looking for the hard constraints: size and layering
      limits, DI rules, security requirements, naming conventions, and the anti-patterns it names.
   3. Check the approach you are about to propose against them, and carry the binding ones into
      the proposal as constraints on the design.

   **Print one line either way, so the reader can tell the check ran:**

   ```
   Engineering guidelines: work/context/engineering-guidelines.md read — binding here:
     controllers stay thin (max 200 LOC), no DbContext in a controller, Dapper @param only.
   ```

   ```
   Engineering guidelines: none found (looked in config context, CLAUDE.md, repo root) — no
     project constraints to apply.
   ```

   This check is not optional — it is also a `rules.proposal` entry in `openspec/config.yaml`.
   The rule is the backstop for a project whose config predates it; this step is what actually
   runs it.

6. **Create artifacts in sequence until apply-ready**

   Use the **TodoWrite tool** to track progress through the artifacts.

   Loop through artifacts in dependency order (artifacts with no pending dependencies first):

   a. **For each artifact that is `ready` (dependencies satisfied)**:
      - Get instructions:
        ```bash
        openspec instructions <artifact-id> --change "<name>" --json
        ```
      - The instructions JSON includes:
        - `context`: Project background (constraints for you - do NOT include in output)
        - `rules`: Artifact-specific rules (constraints for you - do NOT include in output)
        - `template`: The structure to use for your output file
        - `instruction`: Schema-specific guidance for this artifact type
        - `resolvedOutputPath`: Resolved path or pattern to write the artifact
        - `dependencies`: Completed artifacts to read for context
      - Read any completed dependency files for context
      - Create the artifact file using `template` as the structure and write it to `resolvedOutputPath`
      - Apply `context` and `rules` as constraints - but do NOT copy them into the file
      - **FILENAMES ARE NOT YOURS TO CHOOSE.** Write each artifact to the `resolvedOutputPath` the CLI
        gave you, exactly. Two of these are load-bearing and get invented wrongly:
        - **specs → `specs/<capability>/spec.md`.** The file MUST be named `spec.md`. The CLI's own glob
          is `specs/**/*.md`, so it will happily report `specs status=done` for `specs/my-feature.md` —
          but the scenario-test harness globs `openspec/changes/*/specs/**/spec.md`, finds nothing, and
          the acceptance gate silently covers zero scenarios. A confident green now, a hole later.
        - **adr → `adr.md`** at the change root. Not `adr/<something>.md`; a directory leaves the adr
          artifact `status: ready` (i.e. never created) while looking done on disk.
        After writing, re-run `openspec status --change "<name>" --json` and confirm the artifact's
        `existingOutputPaths` is non-empty. If it is empty you put the file somewhere the schema does
        not look — move it, do not carry on.
      - **MANDATORY SKILLS — do not skip.** For EVERY rule of the form "Must use `<skill>` skill" in this artifact’s `rules`, you MUST invoke that skill while creating the artifact — the schema requires it, it is NOT optional (intent-driven: proposal needs BOTH `grill-me` AND `adversarial-authoring`; specs need `gherkin-authoring`; design needs `c4-diagrams` + `security-review`; adr needs `architectural-decision-records`). Do not write the artifact until each mandated skill has run.
      - **FEATURES GATING (tasks artifact).** When creating `tasks.md`, read `openspec/config.yaml` `features`. If `features.tests: false`, do NOT generate any test-writing or test-running tasks (unit/integration tests, `dotnet test`, SpecFlow/runner, mocks or fakes) — omit them entirely. If `features.browser: false`, do NOT generate browser UI-validation tasks. **If `features.scenario_test: true`, do NOT generate ANY task that authors, writes, or runs acceptance/browser tests** (Gherkin scenarios, `.feature` files, step definitions, Page Objects, `npm test`/`npm test:browser`, "expected N/N PASS") — the scenario-test gate (apply Step 8 + verify) OWNS acceptance authoring **and execution**; `tasks.md` is implementation only. These flags OVERRIDE any rule or template that mentions tests/browser; boot + liveness tasks still apply.
      - Show brief progress: "Created <artifact-id>"

   b. **Continue until all `applyRequires` artifacts are complete**
      - After creating each artifact, re-run `openspec status --change "<name>" --json`
      - Check if every artifact ID in `applyRequires` has `status: "done"` in the artifacts array
      - Stop when all `applyRequires` artifacts are done

   c. **If an artifact requires user input** (unclear context):
      - Use **AskUserQuestion tool** to clarify
      - Then continue with creation

7. **Request proposal approval and update Orbit**

    a. **Review & Align — the feedback loop (before any code is written).** Present the completed plan (proposal/specs/design/tasks, per the schema) and ask the user to review it: ready to implement, or changes? If they want changes, iterate HERE and do NOT proceed to `/opsx:apply` — edit or regenerate the affected artifact(s), then reconcile downstream artifacts (specs → design → tasks) so nothing is left inconsistent, re-present the updated plan, and repeat until the user confirms it is ready. With Orbit, the story stays in `TL Review` for the whole loop.

    b. **On approval — write the plan to Orbit (REQUIRED — do not skip).** Once the plan is confirmed ready (in an autonomous/unattended run, treat a completed, self-consistent plan as approved), if `openspec/orbit.yaml` is active and the change is linked, use **orbit-pdlc-sync** to run **PROPOSAL_APPROVED**:
       - **sprint** story → writes the generated spec → `specs`, tasks → `todo_tasks`, and moves the story to `TL Approved`.
       - **milestone** task → appends the spec + tasks to the task `description` with no stage change.

       This is the ONLY step that gets the plan into Orbit. Skipping it strands the story in `TL Review` with empty `specs`/`todo_tasks`. Only leave the item untouched if the user explicitly declines the plan.

7a. **Capture out-of-scope work you noticed (ask first — never create silently)**

   Writing the artifacts will have surfaced work that is real but does not belong to this change: a
   defect in code you read, a refactor the design makes obvious, a gap the spec deliberately leaves
   out. Do not widen the change to absorb it, and do not let it vanish.

   - List what you noticed, one line each: what it is, where (`file:line`, capability or endpoint),
     and why it is out of scope for THIS change. Noticed nothing? Say that in one line and carry on
     — do not manufacture items to fill the step.
   - Ask the user about each one with the **AskUserQuestion tool** (capture it / skip it). An item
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

7b. **Exposure review — ONLY when this change grants a role access to EXISTING screens or endpoints**
   <!-- EXPOSURE-REVIEW-3.11 -->

   Skip this step entirely when the change adds NEW screens/endpoints only, or changes no one’s
   access. Run it when the change widens WHO can reach something that already exists — a role, group,
   or permission is given access to an existing page, report, grid, API endpoint, action, or record set.

   Granting access to existing functionality also grants access to whatever that functionality already
   exposes, which the change’s author may not have in view. Before the design artifact’s
   `security-review`, list it plainly so the review and the user can see it:
   - Each existing screen / endpoint / action the newly-granted role can now reach, by `file:line`,
     capability or route.
   - For each, what data and which actions it exposes — including anything beyond this change’s intent
     (other customers’ rows, admin-only columns, bulk export, state-changing POST/PUT/DELETE).
   - Any access that is wider than the user actually asked for.

   Confirm each item is intended with the **AskUserQuestion tool**; narrow the change (scope the role to
   the specific data/actions) rather than shipping access no one asked for. Carry the findings into the
   design artifact’s `security-review` so the mandated review covers them. If the change grants no
   access to existing functionality, say so in one line and carry on.


7c. **Size check — warn when the change is large enough to split**
   <!-- SIZE-WARNING-3.11 -->

   Once `tasks.md` is complete, run the size check:

   ```bash
   node .pdlc/size-check.cjs <change>
   ```

   It is report-only (exit 0, never blocks) and warns when the change exceeds ~20 tasks or ~40 scenarios.
   A change that large is slow to apply, verify and review in one pass; when it warns, tell the user and
   suggest splitting it into smaller changes that each verify on their own, before moving on to apply.


8. **Show final status**
   ```bash
   openspec status --change "<name>"
   ```

<!-- SKILLS-GATE -->
**Skills gate — before reporting the plan complete.** When this run has created `tasks.md` (the plan is
complete), run:

```bash
node .pdlc/skills-gate.cjs <change> --phase propose
```

The script reads the client's own session record and checks that every skill this schema's rules mandate
("Must use <skill> skill") actually ran, and that each pinned role inside those skills
(`skills_audit.skill_roles` in `.pdlc/agent-policy.yaml`) ran after its skill, on the model the policy
pins. It writes `.skills-executed` and `.skills-gate-result` itself — **never write or edit either file.**

- **FAIL** — the plan is not complete. Run each missing skill or role now, the way that skill's own steps
  say, then run the gate again. Do not hand-write what a skill would have produced, and do not decide a
  skill is unnecessary for this change: the only waiver is `skills_audit.waive` in the committed policy.
- **NOT-OBSERVABLE** — this client keeps no session record. Say so in one line and continue.
- In Claude Code a hook runs the same check when `tasks.md` is first written. If a write was blocked with
  "PDLC skills gate blocked tasks.md", this is why — fix what it names, then write `tasks.md` again.

If `.pdlc/skills-gate.cjs` is absent or the policy has no `skills_audit:` block, skip this and say so in one line.

**Output**

After completing all artifacts, summarize:
- Change name and location
- List of artifacts created with brief descriptions
- What's ready: "All artifacts created! Ready for implementation."
- Prompt: "Open a **new session** and run `/opsx:apply <change>` to start implementing - each PDLC phase runs in its own session."

**Artifact Creation Guidelines**

- Follow the `instruction` field from `openspec instructions` for each artifact type
- The schema defines what each artifact should contain - follow it
- Read dependency artifacts for context before creating new ones
- Use `template` as the structure for your output file - fill in its sections
- **IMPORTANT**: `context` and `rules` are constraints for YOU, not content for the file
  - Do NOT copy `<context>`, `<rules>`, `<project_context>` blocks into the artifact
  - These guide what you write, but should never appear in the output

**Guardrails**
- Create ALL artifacts needed for implementation (as defined by schema's `apply.requires`)
- Always read dependency artifacts before creating a new one
- If context is critically unclear, ask the user - but prefer making reasonable decisions to keep momentum
- If a change with that name already exists, ask if user wants to continue it or create a new one
- Verify each artifact file exists after writing before proceeding to next


---

## Spec discovery & naming at scale

The `openspec/specs/` library grows over time. Discovery and naming MUST stay O(matches), never O(all specs).

**Locating a capability a change may modify** — do NOT read the whole `openspec/specs/` tree:
- Run `openspec list --specs` (names only) and/or `grep -ril "<keyword>" openspec/specs/` to find the matching capability file(s).
- Read ONLY the matches with `openspec spec show <spec-id>` (or the file). Token cost scales with matches, not with the total number of specs.
- If nothing matches, the change ADDS a new capability.

**Naming a capability** — kebab-case, **module/domain first**: `<module>-<capability>`.
- Examples: `invoices-grid-sla-filter`, `quotes-mileage-from-division`, `company-car-booking-delete`.
- Keep the module token CONSISTENT (always `invoices`, never mix `invoice`/`invoices`) so specs group and grep cleanly by module.
- Cross-cutting/shared UI uses a `ui-` (or other shared) prefix, e.g. `ui-list-checkbox-filters` — never leave a capability with no module.
- The module vocabulary is the project's top-level domains (from `config.yaml` context); reuse existing module prefixes rather than inventing synonyms.

---

## Plan-approval page & interrogation (3.16)

**Every propose ends by generating the one-page plan.** After the artifacts are authored and validated, run:

```
node .pdlc/plan-approval.cjs <change>
```

This writes `openspec/changes/<change>/PLAN-APPROVAL.md` — a plain-language rollup of the artifacts (what & why,
key decisions, scope, the task plan, risk/security) plus the grill-me Q/A — the ONE page the human approves. It
is a summary, never a replacement: every gate still reads the real artifacts. Regenerate it whenever a planning
artifact changes.

**Record the grill-me Q/A to `openspec/changes/<change>/.plan-qa.json`** so the page can carry it:
`{ "assumptions": [{ "q": "...", "a": "...", "basis": "codebase|spec|brief" }], "open": [{ "q": "...", "why": "product/scope decision", "recommendation": "the planner's suggested answer + one-line reason" }] }`.

- **Interactive interrogation** (default; `grill_me.auto: false` in `.pdlc/agent-policy.yaml`): run the live
  grill-me interview as today; write the resolved answers as `assumptions`, and any decision the developer
  deferred as `open` (optionally with a `recommendation`).
- **Automated interrogation** (`grill_me.auto: true`, and forced when the auto-advance driver runs this change —
  no human is present mid-flow): the interrogation planner still runs; auto-answer **only** decisions a senior
  engineer can legitimately settle from the brief, spec and codebase (record each as an `assumption`); mark
  **every genuine product / business / scope decision `open`, each with a `recommendation`** — the planner's
  suggested answer and a one-line reason, which the human accepts or overrides at plan approval. A recommendation
  is NEVER a decision: the item stays `open` and the plan gate blocks until the human resolves it. Never guess a
  product decision — that is what keeps automated interrogation at parity with the live interview.

**Plan approval is a human act.** The developer approves `PLAN-APPROVAL.md` and records the approver with
`.pdlc/plan-sign-off.cjs`; the plan gate (A1) does not pass while any `open` decision is unresolved, and apply
does not start until the plan is approved. This gate is governance-scoped — enforced for a change created on
3.15+, grandfathered for one already in flight.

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
