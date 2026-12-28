---
name: openspec-new-change
description: Start a new OpenSpec change using the experimental artifact workflow. Use when the user wants to create a new feature, fix, or modification with a structured step-by-step approach.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- RUN-LOG -->
## Run log — only when `features.run_logger: true` in `openspec/config.yaml`

If that flag is absent or `false`, skip this whole section silently. The run log records how this cycle
actually ran, so problems with the PDLC surface without anyone having to report them. Write to it **only**
through `node .pdlc/pdlc-log.cjs <change> <event> key=value ...` — never edit `run-log.jsonl` by hand — and put no prompt text,
code, command lines, file contents, names or email addresses in any value: the script rejects them.

- **As soon as the change folder exists:** `node .pdlc/pdlc-log.cjs <change> run.start` (the script fills in the details), then
  `node .pdlc/pdlc-log.cjs <change> phase.enter --phase new`.
- **If the user says something is broken, wrong, slow, confusing or missing:**
  `node .pdlc/pdlc-log.cjs <change> user.report kind=<not-working|broken|wrong-result|slow|confusing|missing> reason="<your short paraphrase>"`
- **If you depart from a documented PDLC rule:**
  `node .pdlc/pdlc-log.cjs <change> deviation rule="<the rule, briefly>" reason=<blocked|conflict|ambiguous|unsupported|other>`
- **Before you report this step done:** `node .pdlc/pdlc-log.cjs <change> phase.exit --phase new outcome=<ok|failed|aborted>`, then
  run `node .pdlc/run-log-rollup.cjs <change>` — it turns this session's record into events (models, skills,
  subagents, tokens, errors) without copying any of its text.

A run-log command that fails prints why and changes nothing; carry on with the workflow - the log is an
observer and must never block the PDLC.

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

Start a new change using the experimental artifact-driven approach.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: The user's request should include a change name (kebab-case) OR a description of what they want to build. Optionally a schema, with `--schema <name>` (e.g. `add-export --schema minimalist`) or by naming one in the description. When a task backend is configured, the name comes from the picked item instead.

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

<!-- NEW-TASK-BACKEND -->
**Task backend picker — run FIRST, before the numbered steps below.**

**Orbit exception:** when `openspec/orbit.yaml` exists, this command does **not** select or update an Orbit
story. Skip the Orbit parts of the picker and the link phase, and treat Orbit as "no task backend" here. The
status-controlled Orbit flow starts in the **propose** command — use that for Orbit-linked changes.

**Resolve the active task backend** from `openspec/config.yaml` `task_source`:
- `orbit` → active skill = **orbit-pdlc-sync** (requires `openspec/orbit.yaml`) — but see the Orbit exception above.
- `gsheet` → active skill = **gsheet-pdlc-sync** (requires `openspec/gsheet.yaml`)
- `none` / key absent → no task backend. Backward-compat: if `task_source` is absent but `openspec/orbit.yaml`
  exists, treat it as `orbit`.

**If a non-Orbit backend is active** → use its skill to run the picker phase:
- **Google Sheet** (gsheet-pdlc-sync): read `gsheet.yaml` → read the backlog → list only rows whose Status is
  `To Do` → the user picks one → derive the change name from the Task text. Store `picked_row_number`,
  `picked_task_text`, `derived_change_name`.
- **Derive the change name** as kebab-case (e.g. "Add holiday export to Excel" → `add-holiday-export-excel`).
- Do NOT ask the user "what do you want to build?" — the picked item IS the change.
- Do NOT create the subtask or write any status yet — wait until after the change directory has been created
  (the link phase).

**If no backend is active** → continue to the numbered steps below, which will ask what to build.

---

**Steps**

1. **If no clear input provided, ask what they want to build**

   Use the **AskUserQuestion tool** (open-ended, no preset options) to ask:
   > "What change do you want to work on? Describe what you want to build or fix."

   From their description, derive a kebab-case name (e.g., "add user authentication" → `add-user-auth`).

   **IMPORTANT**: Do NOT proceed without understanding what the user wants to build.

2. **Determine the workflow schema**

   Use the default schema (omit `--schema`) unless the user explicitly requests a different workflow.

   **Use a different schema only if the user mentions:**
   - `--schema <name>` in their input → use that schema, and strip the flag from the change description
   - A specific schema name as a standalone word (e.g. `minimalist`, `spec-driven`, `behaviour-driven`) → use `--schema <name>`
   - "show workflows" or "what workflows" → run `openspec schemas --json` and let them choose

   **Recognised schema names:** `intent-driven`, `minimalist`, `spec-driven`, `spec-driven-with-adr`, `spec-driven-ui`, `behaviour-driven`, `bespoke-discovery`, `bespoke-proposal`, `event-driven`, `greenfield-bootstrap`

   **Otherwise**: Omit `--schema` to use the default.

3. **Create the change directory**
   ```bash
   openspec new change "<name>"
   ```
   Add `--schema <name>` only if the user requested a specific workflow.
   This creates a scaffolded change in the planning home resolved by the CLI.

3a. **Task backend — link phase (only if the picker above ran a non-Orbit backend)**

   Use the same active skill to complete its link phase. Get `changeRoot` from
   `openspec status --change "<name>" --json`.
   - **Google Sheet**: set the picked row's Status → `In Process`; append a dated note to Comments; write
     `gsheet-link.yaml` to `<changeRoot>`. Inform: "Linked to backlog row <row>: <task text> → In Process".

4. **Show the artifact status**
   ```bash
   openspec status --change "<name>" --json
   ```
   Use the returned `planningHome`, `changeRoot`, `artifactPaths`, and `nextSteps` instead of assuming repo-local paths.

5. **Get instructions for the first artifact**
   The first artifact depends on the schema (e.g., `proposal` for spec-driven).
   Check the status output to find the first artifact with status "ready".
   ```bash
   openspec instructions <first-artifact-id> --change "<name>"
   ```
   This outputs the template and context for creating the first artifact.

6. **STOP and wait for user direction**

**Output**

After completing the steps, summarize:
- Change name and location
- Schema/workflow being used and its artifact sequence
- Current status (0/N artifacts complete)
- The template for the first artifact
- Prompt: "Ready to create the first artifact? Just describe what this change is about and I'll draft it, or ask me to continue."

**Guardrails**
- Do NOT create any artifacts yet - just show the instructions
- Do NOT advance beyond showing the first artifact template
- If the name is invalid (not kebab-case), ask for a valid name
- If a change with that name already exists, suggest continuing that change instead
- Pass --schema if using a non-default workflow
