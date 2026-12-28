---
name: openspec-archive-change
description: Archive a completed change in the experimental workflow. Use when the user wants to finalize and archive a change after implementation is complete.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- PHASE-SESSION-GATE -->
## Pre-flight — phase-session gate (run before anything else)

**Archive starts in a new session.** Before any other step, check this conversation: if it has
already run a different PDLC phase - planning (propose / new / ff / continue), the bug lane, apply or verify - stop and tell the user:

> ⛔ **archive must start in a new session.** This session already ran <the earlier phase>. Each PDLC phase runs
> in its own session: a session re-sends its whole history on every step, so one long session multiplies token
> use (a pilot cycle run in one session used about 8x the tokens).
> **Open a new session and run `/opsx:archive <change>` there.**

Then end your turn. Do not carry out archive's steps by hand in this session instead.

- Repeating the same phase is fine (archive again after a pause).
- Off only if `.pdlc/agent-policy.yaml` sets `workflow.phase_requires_new_session: false` - a project-wide, committed
  decision. There is no per-run override.
- On Claude Code a hook (`.pdlc/session-gate.cjs`) refuses the phase in a used session; in other tools this
  section is the rule.

<!-- RESOURCES-3.10 -->
## Resource hygiene — leave nothing running

Builds, test hosts, dev servers and app boots that a phase leaves behind pile up across stories and fill the
machine's memory (developers reported machines freezing). Any stack.

1. **Right after the pre-flight**, run `node .pdlc/resource-guard.cjs mark <change> --phase archive`. It records the time; it stops nothing.
2. **As the last action of this phase** (before the status table), run `node .pdlc/resource-guard.cjs sweep <change> --phase archive --archive`.
   It stops only processes that started after the mark AND belong to this repository (their program, command line
   or folder is inside it), with their child processes. Anything that was already running, anything outside this
   repository (IDE, browsers, other projects) and this session are never touched. With `--archive` it also stops what earlier phases of this change left running, and
   releases the stack's resident build servers (for .NET, `dotnet build-server shutdown`). Show its result.
3. **Run every build and test command as `node .pdlc/resource-guard.cjs run -- <command>`**, e.g.
   `node .pdlc/resource-guard.cjs run -- dotnet build`. It runs the command, its children and the build servers it
   talks to at lower CPU priority, so the developer's own work stays responsive while it builds, and uses fewer
   workers only when memory is actually tight at that moment. Never run two heavy steps (build, test suite, app
   boot, browser run) at the same time.

<!-- PDLC-STATUS -->
## Last step — refresh the status table

As the very last action of archive, run `node .pdlc/pdlc-status.cjs <change> --stage archive` and show its output.
It rewrites `<changeRoot>/.pdlc-status.md` from the result files as they are now, so the table never says a check
is NOT RUN after it ran. Run it after the change has moved into the archive folder; the script finds it there.

<!-- RUN-LOG -->
## Run log — only when `features.run_logger: true` in `openspec/config.yaml`

If that flag is absent or `false`, skip this whole section silently. The run log records how this cycle
actually ran, so problems with the PDLC surface without anyone having to report them. Write to it **only**
through `node .pdlc/pdlc-log.cjs <change> <event> key=value ...` — never edit `run-log.jsonl` by hand — and put no prompt text,
code, command lines, file contents, names or email addresses in any value: the script rejects them.

- **At the start:** `node .pdlc/pdlc-log.cjs <change> phase.enter --phase archive`.
- **If the user says something is broken, wrong, slow, confusing or missing:**
  `node .pdlc/pdlc-log.cjs <change> user.report kind=<not-working|broken|wrong-result|slow|confusing|missing> reason="<your short paraphrase>"`
- **If you depart from a documented PDLC rule:**
  `node .pdlc/pdlc-log.cjs <change> deviation rule="<the rule, briefly>" reason=<blocked|conflict|ambiguous|unsupported|other>`
- **Feedback - unless `features.run_logger_feedback: false`, and only when a person is present (never in an
  unattended run):** ask once, in one message, and accept "skip":
  *"How much friction did this change have - none, a little, or a lot? Which phase, if any? Anything to note (optional - no names)?"*
  If they answer: `node .pdlc/pdlc-log.cjs <change> feedback.submitted friction=<none|little|a-lot> phase=<phase> note="<their point, briefly>"`
- **Before moving the change folder** (after the sign-off step): `node .pdlc/pdlc-log.cjs <change> phase.exit --phase archive outcome=ok`, then
  `node .pdlc/run-log-rollup.cjs <change> --final`. It records the end of the run, checks the log is complete,
  and writes `run-summary.md`; both files then move into the archive with the change.

A run-log command that fails prints why and changes nothing; carry on with the workflow - the log is an
observer and must never block the PDLC.

<!-- MODEL-RECORD -->
<!-- SKILLS-GATE -->
## Record which models ran

Before moving the change folder, run:

```bash
node .pdlc/skills-gate.cjs <change> --phase archive
```

It writes `<changeRoot>/.models-used.md` from the client's own session record: every main session and
subagent that worked on this change, the model each one actually ran on, and the skills invoked. **Never
write or edit `.models-used.md`, `.skills-executed` or `.skills-gate-result` by hand.** They move into
the archive with the change and are the lasting answer to "which model did what".

- **FAIL** — stop. Verify should have caught this; run verify again rather than archiving.
- **NOT-OBSERVABLE**, or the script is absent, or the policy has no `skills_audit:` block — write
  `.models-used.md` yourself, with the first line `Self-reported - not observed.` For **every** escalated
  role in `.pdlc/agent-policy.yaml`, one line: the role, and whether it ran **pinned**, **unpinned** (the
  client has no per-subagent model mechanism) or **not run**, with the reason.

Report any escalation taken under `escalate_after_failures` in the archive summary, naming the gate that
failed twice and what changed on the retry. Record what happened, not what should have happened.

<!-- SIGN-OFF -->
## Named sign-off

Before moving the change folder, record who is accountable for shipping it. Ask the user for these in **one** question
round - together with the spec-sync question below when it applies - not as separate waits:

- **Signed off by** — the person accountable for this change going out. Offer the git identity
  (`git config user.name` and `git config user.email`) as the default; they may name someone else.
- **Reviewed by** — anyone who reviewed the plan or the code. Optional; may be several people, or none.

Then run:

```bash
node .pdlc/sign-off.cjs <change> --signed-off-by "Name <email>" [--reviewed-by "Name <email>" ...]
node .pdlc/sign-off.cjs <change> --check
```

The first writes `signed_off_by`, `signed_off_at` and `reviewed_by` into `<changeRoot>/.openspec.yaml`, which
moves into the archive with the change. **Never edit those keys by hand.** A sign-off names a person: never
enter yourself, the AI client or a guess — the script refuses those. In an unattended run with nobody to
ask, do not sign; run only `--check`.

`--check` exits non-zero when `sign_off.required` is `true` in `.pdlc/agent-policy.yaml` and nobody has
signed — **stop; do not archive.** When it is `false` (the default) an unsigned change archives, and the
archive summary says it is unsigned. If the script is absent, skip this and say so in one line.

<!-- SPEC-CODE-SYNC-GATE -->
## Spec-code sync precondition (hard block)

**Config-gated — DEFAULT ON.** Read `openspec/config.yaml` and branch on `features.spec_code_sync`. Like the
verify gate, this precondition is **ON by default**: an absent key, a commented-out key, or `true` all mean it
**runs**. Only an explicit **`features.spec_code_sync: false`** skips it — then record the skip
(`node .pdlc/pdlc-log.cjs <change> gate.skipped gate=spec-code-sync reason=flag-off`), state in the archive summary
that the spec-code sync precondition was skipped by project configuration, and continue. Otherwise (absent /
commented / `true`) the precondition is **mandatory**, as below.

External QA reads the archived spec and the code together, so they must still AGREE before this change is frozen.
Archive otherwise only compares the delta spec with the main spec and never checks code against spec, so a mid-flow
change that was never written back can sync its drift into the living spec. Before the delta → main spec sync and
before moving the change folder, run:

```bash
node .pdlc/spec-code-sync-check.cjs <change>
```

It writes `<changeRoot>/.spec-code-sync-result` itself. **Never write or edit that file.**

- **PASS / NOT-APPLICABLE** — spec and code agree (NOT-APPLICABLE when the change has no scenario and changes no
  app-behaviour code). Continue.
- **FAIL** — a **hard block**: the spec and the code have drifted (the spec describes behaviour the code does not,
  the code changed behaviour no scenario describes, or an app file the plan never cites). Do **not** sync the delta
  spec and do **not** move the change folder. Reconcile spec and code in the apply phase (a new session), verify
  again, then archive — or, for a deliberately spec-less file, record it in `<changeRoot>/spec-sync-allow.txt`.

If the script is absent, skip this precondition and say so in one line.

<!-- ALL-GATES-GATE -->
## All-gates precondition (hard block)

Archive hard-blocks on `.verify-result`, but that one file is written by the verify agent. If verify recorded PASS
while a sub-gate's own result file is FAIL - a slip, or a gate that failed on a re-run after verify had already
computed its verdict - the change would otherwise archive with a red gate, silently. Before the delta -> main spec
sync and before moving the change folder, re-assert every gate mechanically:

```bash
node .pdlc/archive-gate-check.cjs <change>
```

It re-reads every `<changeRoot>/.<gate>-result` file (coverage, scenario-test, review-coverage, test-sql,
code-review, adversarial-review, secrets, skills, spec-code-sync, rollback, verify) and writes
`<changeRoot>/.archive-gate-result` itself. **Never write or edit that file.** It RE-RUNS NOTHING - it only enforces
what the gates already recorded, so a red gate can no longer be waved through by a green `.verify-result`.

- **PASS** - every gate result on disk is PASS / NOT-APPLICABLE / SKIPPED. Continue.
- **FAIL** - a **hard block**: at least one gate's result file is FAIL, empty, or missing its verdict. Do **not** sync
  the delta spec and do **not** move the change folder. Resolve the named gate(s) - re-run the failing gate in a fresh
  verify session until its result file is green - then archive again. A red gate is never waved through by a green
  `.verify-result`.

If the script is absent, skip this precondition and say so in one line.


Archive a completed change in the experimental workflow.

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name after `/opsx:archive` (e.g., `/opsx:archive add-auth`). If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **If no change name provided, prompt for selection**

   Run `openspec list --json` to get available changes. Use the **AskUserQuestion tool** to let the user select.

   Show only active changes (not already archived).
   Include the schema used for each change if available.

   **IMPORTANT**: Do NOT guess or auto-select a change. Always let the user choose.

2. **Verify gate check (HARD BLOCK)**

   Read the verify result file for this change:

   Path: `<changeRoot>/.verify-result`

   Get `changeRoot` from `openspec status --change "<name>" --json`.

   - **File does not exist** → **STOP immediately**:
     ```
     ## Archive Blocked — Verify Not Run
     Change '<name>' has not been verified.
     Run `/opsx:verify <name>` first. It must pass before archiving.
     ```

   - **File contains `FAIL:`** → **STOP immediately**:
     ```
     ## Archive Blocked — Verify Failed
     <paste full FAIL content from the file>
     Fix all critical issues and re-run `/opsx:verify <name>`.
     ```

   - **File contains `PASS`** → continue to step 3.

3. **Check artifact completion status**

   Run `openspec status --change "<name>" --json` to check artifact completion.

   Parse the JSON to understand:
   - `schemaName`: The workflow being used
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context
   - `artifacts`: List of artifacts with their status (`done` or other)

   **If any artifacts are not `done`:**
   - Display warning listing incomplete artifacts
   - Prompt user for confirmation to continue
   - Proceed if user confirms

4. **Check task completion status**

   Read the tasks file (typically `tasks.md`) to check for incomplete tasks.

   Count tasks marked with `- [ ]` (incomplete) vs `- [x]` (complete).

   **If incomplete tasks found:**
   - Display warning showing count of incomplete tasks
   - Prompt user for confirmation to continue
   - Proceed if user confirms

   **If no tasks file exists:** Proceed without task-related warning.

5. **Assess delta spec sync state**

   Use `artifactPaths.specs.existingOutputPaths` from status JSON to check for delta specs. If none exist, proceed without sync prompt.

   **If delta specs exist:**
   - Compare each delta spec with its corresponding main spec at `openspec/specs/<capability>/spec.md`
   - Determine what changes would be applied (adds, modifications, removals, renames)
   - Show a combined summary before prompting

   **Prompt options:**
   - If changes needed: "Sync now (recommended)", "Archive without syncing"
   - If already synced: "Archive now", "Sync anyway", "Cancel"

   If user chooses sync, use Task tool (subagent_type: "general-purpose", prompt: "Use Skill tool to invoke openspec-sync-specs for change '<name>'. Delta spec analysis: <include the analyzed delta spec summary>"). Proceed to archive regardless of choice.

6. **Orbit sync — change complete (BEFORE the directory move)**

   If Orbit is the active task backend (config `task_source: orbit`, or `task_source` absent with `openspec/orbit.yaml` present — skip entirely when `task_source: none`), use the **orbit-pdlc-sync** skill to run **ARCHIVE_COMPLETE** before moving `changeRoot`. It reads `<changeRoot>/orbit-link.yaml` (skips silently if absent), appends the archive summary to the linked story, and moves ONLY that story's stage → `Testing`. Do this while the change directory is still in place so the orbit-link and artifacts are readable.

   **Branch on the work-item kind FIRST — read `<changeRoot>/orbit-link.yaml` before choosing the operation:**

   - **`orbit_item_kind: bug`** → run **BUG_COMPLETE**, *not* `ARCHIVE_COMPLETE`. It writes
     `bugs.done_status` onto each bug individually, puts the spec + tasks and a per-bug summary line
     (`BUG-nnnnn — fixed, regression scenario added (RED→GREEN)`) on the PARENT, and leaves the parent's stage
     untouched. It also refuses to proceed unless every bug row in `.bug-gate-result` is `RED→GREEN`.
   - **anything else** (a normal story/task change) → run `ARCHIVE_COMPLETE`, as described above.

   **First, resync any artifact changed at archive (3.12).** If the delta → main spec sync above changed the spec,
   or any planning artifact was edited during this archive, run **ARTIFACT_RESYNC** through **orbit-pdlc-sync**
   BEFORE `ARCHIVE_COMPLETE` / `BUG_COMPLETE`, so Orbit's spec + tasks match the archived artifacts external QA
   will read. It re-writes the current spec + tasks and moves no stage. Skip it when no artifact changed at archive
   or Orbit is off — resync is on-change only.

   Getting this wrong is a real defect, not a near-miss: `ARCHIVE_COMPLETE` on a bug change advances the parent
   story to `Testing` on the strength of a bug fix *and* leaves every bug sitting in
   `bugs.in_progress_status` — so the board reports the story ready to re-test while its bugs are still open.

7. **Perform the archive**

   Create an `archive` directory under `planningHome.changesDir` if it doesn't exist:
   ```bash
   mkdir -p "<planningHome.changesDir>/archive"
   ```

   Generate target name using current date: `YYYY-MM-DD-<change-name>`

   **Check if target already exists:**
   - If yes: Fail with error, suggest renaming existing archive or using different date
   - If no: Move `changeRoot` to the archive directory

   ```bash
   mv "<changeRoot>" "<planningHome.changesDir>/archive/YYYY-MM-DD-<name>"
   ```

8. **Display summary**

   Show archive completion summary including:
   - Change name
   - Schema that was used
   - Archive location
   - Spec sync status (synced / sync skipped / no delta specs)
   - Note about any warnings (incomplete artifacts/tasks)

**Output On Success**

```
## Archive Complete

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/
**Specs:** ✓ Synced to main specs

All artifacts complete. All tasks complete.
```

**Output On Success (No Delta Specs)**

```
## Archive Complete

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/
**Specs:** No delta specs

All artifacts complete. All tasks complete.
```

**Output On Success With Warnings**

```
## Archive Complete (with warnings)

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/
**Specs:** Sync skipped (user chose to skip)

**Warnings:**
- Archived with 2 incomplete artifacts
- Archived with 3 incomplete tasks
- Delta spec sync was skipped (user chose to skip)

Review the archive if this was not intentional.
```

**Output On Error (Archive Exists)**

```
## Archive Failed

**Change:** <change-name>
**Target:** the archive path derived from `planningHome.changesDir`/YYYY-MM-DD-<name>/

Target archive directory already exists.

**Options:**
1. Rename the existing archive
2. Delete the existing archive if it's a duplicate
3. Wait until a different date to archive
```

**Guardrails**
- Always prompt for change selection if not provided
- Use artifact graph (openspec status --json) for completion checking
- Always check .verify-result in step 2 — missing or FAIL is a hard block, not a warning
- Warnings about incomplete artifacts/tasks (steps 3-4) are secondary checks; the verify gate is the primary blocker
- Preserve .openspec.yaml when moving to archive (it moves with the directory)
- Show clear summary of what happened
- If sync is requested, use the Skill tool to invoke `openspec-sync-specs` (agent-driven)
- If delta specs exist, always run the sync assessment and show the combined summary before prompting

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
