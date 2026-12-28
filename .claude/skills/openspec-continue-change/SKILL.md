---
name: openspec-continue-change
description: Continue working on an OpenSpec change by creating the next artifact. Use when the user wants to progress their change, create the next artifact, or continue their workflow.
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

- **At the start:** `node .pdlc/pdlc-log.cjs <change> phase.enter --phase propose`.
- **If the user says something is broken, wrong, slow, confusing or missing:**
  `node .pdlc/pdlc-log.cjs <change> user.report kind=<not-working|broken|wrong-result|slow|confusing|missing> reason="<your short paraphrase>"`
- **If you depart from a documented PDLC rule:**
  `node .pdlc/pdlc-log.cjs <change> deviation rule="<the rule, briefly>" reason=<blocked|conflict|ambiguous|unsupported|other>`
- **Before you report this step done:** `node .pdlc/pdlc-log.cjs <change> phase.exit --phase propose outcome=<ok|failed|aborted>`, then
  run `node .pdlc/run-log-rollup.cjs <change>` — it turns this session's record into events (models, skills,
  subagents, tokens, errors) without copying any of its text.

A run-log command that fails prints why and changes nothing; carry on with the workflow - the log is an
observer and must never block the PDLC.

Continue working on a change by creating the next artifact.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name. If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **If no change name provided, prompt for selection**

   Run `openspec list --json` to get available changes sorted by most recently modified. Then use the **AskUserQuestion tool** to let the user select which change to work on.

   Present the top 3-4 most recently modified changes as options, showing:
   - Change name
   - Schema (from `schema` field if present, otherwise "spec-driven")
   - Status (e.g., "0/5 tasks", "complete", "no tasks")
   - How recently it was modified (from `lastModified` field)

   Mark the most recently modified change as "(Recommended)" since it's likely what the user wants to continue.

   **IMPORTANT**: Do NOT guess or auto-select a change. Always let the user choose.

2. **Check current status**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to understand current state. The response includes:
   - `schemaName`: The workflow schema being used (e.g., "spec-driven")
   - `artifacts`: Array of artifacts with their status ("done", "ready", "blocked")
   - `isComplete`: Boolean indicating if all artifacts are complete
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context. Use these instead of assuming repo-local paths.

3. **Act based on status**:

   ---

   **If all artifacts are complete (`isComplete: true`)**:
   - Congratulate the user
   - Show final status including the schema used
   - Suggest: "All artifacts created! You can now implement this change or archive it."
   - STOP

   ---

   **If artifacts are ready to create** (status shows artifacts with `status: "ready"`):
   - Pick the FIRST artifact with `status: "ready"` from the status output
   - Get its instructions:
     ```bash
     openspec instructions <artifact-id> --change "<name>" --json
     ```
   - Parse the JSON. The key fields are:
     - `context`: Project background (constraints for you - do NOT include in output)
     - `rules`: Artifact-specific rules (constraints for you - do NOT include in output)
     - `template`: The structure to use for your output file
     - `instruction`: Schema-specific guidance
     - `resolvedOutputPath`: Resolved path or pattern to write the artifact
     - `dependencies`: Completed artifacts to read for context
   - **Create the artifact file**:
     - Read any completed dependency files for context
     - Use `template` as the structure - fill in its sections
     - Apply `context` and `rules` as constraints when writing - but do NOT copy them into the file
     - **MANDATORY SKILLS — do not skip.** For EVERY rule of the form "Must use `<skill>` skill" in this artifact’s `rules`, you MUST invoke that skill while creating the artifact — the schema requires it, it is NOT optional (intent-driven: proposal needs BOTH `grill-me` AND `adversarial-authoring`; specs need `gherkin-authoring`; design needs `c4-diagrams` + `security-review`; adr needs `architectural-decision-records`). Do not write the artifact until each mandated skill has run.
     - **FEATURES GATING (tasks artifact).** When creating `tasks.md`, read `openspec/config.yaml` `features`. If `features.tests: false`, do NOT generate any test-writing or test-running tasks (unit/integration tests, `dotnet test`, SpecFlow/runner, mocks or fakes) — omit them entirely. If `features.browser: false`, do NOT generate browser UI-validation tasks. These flags OVERRIDE any rule or template that mentions tests/browser; boot + liveness tasks still apply.
     - Write to the `resolvedOutputPath` specified in instructions. If it is a glob pattern, choose the concrete file path using the schema instruction and the change's context
   - Show what was created and what's now unlocked
   - STOP after creating ONE artifact

   ---

   **If no artifacts are ready (all blocked)**:
   - This shouldn't happen with a valid schema
   - Show status and suggest checking for issues

4. **After creating an artifact, show progress**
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

After each invocation, show:
- Which artifact was created
- Schema workflow being used
- Current progress (N/M complete)
- What artifacts are now unlocked
- Prompt: "Want to continue? Just ask me to continue or tell me what to do next."

**Artifact Creation Guidelines**

The artifact types and their purpose depend on the schema. Use the `instruction` field from the instructions output to understand what to create.

Common artifact patterns:

**spec-driven schema** (proposal → specs → design → tasks):
- **proposal.md**: Ask user about the change if not clear. Fill in Why, What Changes, Capabilities, Impact.
  - The Capabilities section is critical - each capability listed will need a spec file.
- **specs/<capability>/spec.md**: Create one spec per capability listed in the proposal's Capabilities section (use the capability name, not the change name).
- **design.md**: Document technical decisions, architecture, and implementation approach.
- **tasks.md**: Break down implementation into checkboxed tasks. The final "Verification / Definition of Done" group MUST include a **Runtime Validation** task that is automated and non-deferrable — never a "manual run by a human before archive" checkbox. It must require: (a) booting every runnable surface the change touches (service / API / UI) as a developer would; (b) a liveness check on each (health route, GraphQL introspection, or homepage returns 2xx — a green build and passing unit tests do NOT prove the app boots); (c) one real round-trip for any file/asset URL the change introduces (create it via the app, then fetch the persisted URL → 2xx + correct content-type, which catches "not found" and static-path bugs); and (d) _(only if `features.browser` is not `false` in `openspec/config.yaml`)_ loading each changed UI route with zero uncaught console errors and no failed (4xx/5xx) requests. Do not mark this task complete without pasting the observed evidence.

For other schemas, follow the `instruction` field from the CLI output.

**Guardrails**
- Create ONE artifact per invocation
- Always read dependency artifacts before creating a new one
- Never skip artifacts or create out of order
- If context is unclear, ask the user before creating
- Verify the artifact file exists after writing before marking progress
- Use the schema's artifact sequence, don't assume specific artifact names
- **IMPORTANT**: `context` and `rules` are constraints for YOU, not content for the file
  - Do NOT copy `<context>`, `<rules>`, `<project_context>` blocks into the artifact
  - These guide what you write, but should never appear in the output
