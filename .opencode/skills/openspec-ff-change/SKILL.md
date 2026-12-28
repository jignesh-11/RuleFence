---
name: openspec-ff-change
description: Fast-forward through OpenSpec artifact creation. Use when the user wants to quickly create all artifacts needed for implementation without stepping through each one individually.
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

Fast-forward through artifact creation - generate everything needed to start implementation in one go.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: The user's request should include a change name (kebab-case) OR a description of what they want to build.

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

1. **If no clear input provided, ask what they want to build**

   Use the **AskUserQuestion tool** (open-ended, no preset options) to ask:
   > "What change do you want to work on? Describe what you want to build or fix."

   From their description, derive a kebab-case name (e.g., "add user authentication" → `add-user-auth`).

   **IMPORTANT**: Do NOT proceed without understanding what the user wants to build.

2. **Create the change directory**
   ```bash
   openspec new change "<name>"
   ```
   This creates a scaffolded change in the planning home resolved by the CLI.

3. **Get the artifact build order**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to get:
   - `applyRequires`: array of artifact IDs needed before implementation (e.g., `["tasks"]`)
   - `artifacts`: list of all artifacts with their status and dependencies
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

4. **Create artifacts in sequence until apply-ready**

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
      - **MANDATORY SKILLS — do not skip.** For EVERY rule of the form "Must use `<skill>` skill" in this artifact’s `rules`, you MUST invoke that skill while creating the artifact — the schema requires it, it is NOT optional (intent-driven: proposal needs BOTH `grill-me` AND `adversarial-authoring`; specs need `gherkin-authoring`; design needs `c4-diagrams` + `security-review`; adr needs `architectural-decision-records`). Do not write the artifact until each mandated skill has run.
      - **FEATURES GATING (tasks artifact).** When creating `tasks.md`, read `openspec/config.yaml` `features`. If `features.tests: false`, do NOT generate any test-writing or test-running tasks (unit/integration tests, `dotnet test`, SpecFlow/runner, mocks or fakes) — omit them entirely. If `features.browser: false`, do NOT generate browser UI-validation tasks. **If `features.scenario_test: true`, do NOT generate ANY task that authors, writes, or runs acceptance/browser tests** (Gherkin scenarios, `.feature` files, step definitions, Page Objects, `npm test`/`npm test:browser`, "expected N/N PASS") — the scenario-test gate (the apply Scenario-test step + verify) OWNS acceptance authoring **and execution**; `tasks.md` is implementation only. These flags OVERRIDE any rule or template that mentions tests/browser; boot + liveness tasks still apply.
      - Show brief progress: "✓ Created <artifact-id>"

   b. **Continue until all `applyRequires` artifacts are complete**
      - After creating each artifact, re-run `openspec status --change "<name>" --json`
      - Check if every artifact ID in `applyRequires` has `status: "done"` in the artifacts array
      - Stop when all `applyRequires` artifacts are done

   c. **If an artifact requires user input** (unclear context):
      - Use **AskUserQuestion tool** to clarify
      - Then continue with creation

5. **Show final status**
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
- Prompt: "Open a **new session** and run `/opsx-apply <change>` to start working on the tasks - each PDLC phase runs in its own session."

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
- If a change with that name already exists, suggest continuing that change instead
- Verify each artifact file exists after writing before proceeding to next
