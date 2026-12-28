---
name: openspec-verify-change
description: Verify implementation matches change artifacts. Use when the user wants to validate that implementation is complete, correct, and coherent before archiving.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- PHASE-SESSION-GATE -->
## Pre-flight — phase-session gate (run before anything else)

**Verify starts in a new session.** Before any other step, check this conversation: if it has
already run a different PDLC phase - planning (propose / new / ff / continue), the bug lane, apply or archive - stop and tell the user:

> ⛔ **verify must start in a new session.** This session already ran <the earlier phase>. Each PDLC phase runs
> in its own session: a session re-sends its whole history on every step, so one long session multiplies token
> use (a pilot cycle run in one session used about 8x the tokens).
> **Open a new session and run `/opsx:verify <change>` there.**

Then end your turn. Do not carry out verify's steps by hand in this session instead.

- Repeating the same phase is fine (verify, fix, verify again).
- Off only if `.pdlc/agent-policy.yaml` sets `workflow.phase_requires_new_session: false` - a project-wide, committed
  decision. There is no per-run override.
- On Claude Code a hook (`.pdlc/session-gate.cjs`) refuses the phase in a used session; in other tools this
  section is the rule.

<!-- FOREGROUND-SUBAGENTS-3.10 -->
**Wait for a subagent's answer directly - never with a fixed sleep.** Its answer is the next step's input, so run it in the foreground (in Claude Code, the Agent tool with `run_in_background: false`) and carry on the moment it returns. If a tool starts it in the background anyway, wait for its completion notice; do not `sleep` for a guessed time. Measured in a live run: fixed sleeps waited 332 s for subagents that finished in 147 s.

<!-- RESOURCES-3.10 -->
## Resource hygiene — leave nothing running

Builds, test hosts, dev servers and app boots that a phase leaves behind pile up across stories and fill the
machine's memory (developers reported machines freezing). Any stack.

1. **Right after the pre-flight**, run `node .pdlc/resource-guard.cjs mark <change> --phase verify` and `node .pdlc/verify-guard.cjs mark <change>` (it fingerprints the approved plan and the files changed so far). It records the time; it stops nothing.
2. **As the last action of this phase** (before the status table), run `node .pdlc/resource-guard.cjs sweep <change> --phase verify`.
   It stops only processes that started after the mark AND belong to this repository (their program, command line
   or folder is inside it), with their child processes. Anything that was already running, anything outside this
   repository (IDE, browsers, other projects) and this session are never touched. Show its one-line result.
3. **Run every build and test command as `node .pdlc/resource-guard.cjs run -- <command>`**, e.g.
   `node .pdlc/resource-guard.cjs run -- dotnet build`. It runs the command, its children and the build servers it
   talks to at lower CPU priority, so the developer's own work stays responsive while it builds, and uses fewer
   workers only when memory is actually tight at that moment. Never run two heavy steps (build, test suite, app
   boot, browser run) at the same time.

<!-- PDLC-STATUS -->
## Last step — refresh the status table

As the very last action of verify, run `node .pdlc/pdlc-status.cjs <change> --stage verify` and show its output.
It rewrites `<changeRoot>/.pdlc-status.md` from the result files as they are now, so the table never says a check
is NOT RUN after it ran.

<!-- RUN-LOG -->
## Run log — only when `features.run_logger: true` in `openspec/config.yaml`

If that flag is absent or `false`, skip this whole section silently. The run log records how this cycle
actually ran, so problems with the PDLC surface without anyone having to report them. Write to it **only**
through `node .pdlc/pdlc-log.cjs <change> <event> key=value ...` — never edit `run-log.jsonl` by hand — and put no prompt text,
code, command lines, file contents, names or email addresses in any value: the script rejects them.

- **At the start:** `node .pdlc/pdlc-log.cjs <change> phase.enter --phase verify`.
- **If the user says something is broken, wrong, slow, confusing or missing:**
  `node .pdlc/pdlc-log.cjs <change> user.report kind=<not-working|broken|wrong-result|slow|confusing|missing> reason="<your short paraphrase>"`
- **If you depart from a documented PDLC rule:**
  `node .pdlc/pdlc-log.cjs <change> deviation rule="<the rule, briefly>" reason=<blocked|conflict|ambiguous|unsupported|other>`
- **For each finding of the adversarial review, code review or security review:**
  `node .pdlc/pdlc-log.cjs <change> review.finding gate=<adversarial-review|code-review|security-review> severity=<critical|high|medium|low> disposition=<fixed|rejected-false-positive|deferred|open> category="<a few words>"`
- **For each gate this verify skips by configuration:** `node .pdlc/pdlc-log.cjs <change> gate.skipped gate=<gate> reason=<flag-off|not-applicable|prereq-missing|tool-unsupported>`
  (the gate scripts record their own results; do not log those again).
- **Before you report this step done:** `node .pdlc/pdlc-log.cjs <change> phase.exit --phase verify outcome=<ok|failed|aborted>`, then
  run `node .pdlc/run-log-rollup.cjs <change>` — it turns this session's record into events (models, skills,
  subagents, tokens, errors) without copying any of its text.

A run-log command that fails prints why and changes nothing; carry on with the workflow - the log is an
observer and must never block the PDLC.

<!-- LOAD-MAP -->
## Load map — read this before loading anything else

Step 0 below still runs first. This is about what you READ, not the order of the steps.

**Load now:** `openspec/config.yaml` (`features`), the change's artifacts, and the gate
result files that already exist in the change folder.

**Do NOT load unless the condition holds:**

| Skill / lane | Load only when |
|---|---|
| `adversarial-code-review` | `features.adversarial_review: true` |
| scenario-test lane | `features.scenario_test: true` |
| `orbit-pdlc-sync` | `task_source: orbit` AND an artifact changed this session |
| the QA lane | never here — it is its own set of commands |
| planning skills (`grill-me`, `c4-diagrams`, `gherkin-authoring`, ADR) | never here |

A gate that is switched off costs nothing to skip and its skill must not be read. Say in
the report which gates were skipped and why, so a PASS is never mistaken for a full run.

---

<!-- CONFIG-SANITY-GATE -->
## Step 0 — Config sanity gate (run FIRST, before any other step)

Validate `openspec/config.yaml` before doing anything else. OpenSpec **silently ignores** a broken config — it prints one short warning, still exits 0, and `openspec doctor` still reports ok — so a single typo can make every command *look* successful while it runs with **no schema, no rules, and no code-review gate**. Fail loudly instead:

1. Run `node .pdlc/config-check.cjs`: one step that parses `openspec/config.yaml` and checks every rule and code-review item is a plain string (exit 0 = OK, 1 = it prints what is wrong, 2 = no YAML parser on this machine - then parse the file yourself, and never search the disk for a parser). If it does **not** parse → **STOP** and report: `⛔ config.yaml is not valid YAML — OpenSpec is silently ignoring it, so the pipeline is running with NO schema, rules, or code-review gate. Fix it and re-run. Most common cause: an unquoted ':' or '#' inside a rule — wrap that text in double quotes, e.g. - "controllers stay thin: no DbContext".`
2. Confirm every item in each active-schema `rules:` list AND in the `code-review:` block is a plain **string**. If any item parsed as a `key: value` mapping — an unquoted colon turned a rule into a map (drops that whole group), or two colons made the file unparseable (drops the schema and all rules) → **STOP**, name the offending rule, and tell the user to wrap it in double quotes. This is the "silently discarded rule" bug: OpenSpec drops the rules but still reports success, so it must be caught here.
3. Continue only when the config parses AND every rule/code-review item is a string. (If `openspec/config.yaml` does not exist, skip this gate — that is a valid uninstalled state, handled elsewhere.)

---


<!-- MODEL-POLICY-GATE -->
## Step 0b — Model policy check

If `.pdlc/agent-policy.yaml` contains a `model_policy:` block, run:

```bash
node .pdlc/model-gate.cjs <change>
```

The script writes `<changeRoot>/.model-gate-result` itself. **Never write or edit that file.**

**A FAIL here is a WARNING, not a block.** It reports repository configuration drift — an escalated
role whose agent definition no longer matches the policy — not a defect in this change. Blocking every
developer's verify because someone else edited an agent file is how a gate ends up switched off. Record
it in the verification report under WARNING, name the drift, and continue.

One case must be stated plainly rather than buried: if **`adversarial_code_review`** is among the roles
reported unpinned, then the adversarial review this verification depends on may not have run at the
depth the policy promises. Say that in the report — do not let a PASS imply a guarantee that did not apply.

If the script is absent, or the policy has no `model_policy:` block, skip this step and say so in one line.

---

Verify that an implementation matches the change artifacts (specs, tasks, design).

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`). Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Input**: Optionally specify a change name after `/opsx:verify` (e.g., `/opsx:verify add-auth`). If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**BUILD AND TEST POLICY — once per pass.** Verify checks; it is not a second build phase. Run the project's build **ONCE** and its full test suite **ONCE** (skip the tests only when `features.tests: false`), fresh: never trust a result recorded earlier. Do not re-run either when no source has changed since. If verify fixes a defect in the code it is checking, re-run only the failing tests, then the full suite **once** more. The build must be clean and every test green before a PASS result.

**PLAN COVERAGE — hard gate.** Run `node .pdlc/coverage-check.cjs <change>` yourself, fresh; never trust a `.coverage-result` already on disk. PASS or NOT-APPLICABLE continues. A FAIL (no `coverage.md`, an open item, a task or scenario without a row, a citation outside this change's diff) is a CRITICAL issue: verify cannot PASS, and the missing work goes back to apply. Do not implement missing functionality here.

**WHAT VERIFY MAY FIX, AND WHAT GOES BACK TO APPLY.** Verify checks; it is not a second implementation phase. It MAY fix a **small defect in the code it is checking**: local to files this change already touches, within what the spec and design already say, needing no product or design decision, and re-checked by the same gate that found it. When the run logger is on, log each such fix: `node .pdlc/pdlc-log.cjs <change> apply.iteration trigger=review-finding outcome=fixed`. Everything else goes back to apply, and verify **finishes every check first and collects all of it** before reporting: **missing or unimplemented functionality** (a task, requirement or scenario with no code behind it), a fix that needs new files or reaches beyond the touched files, a change to the spec or design, or anything that needs a decision. Then, once, the verify result is FAIL: list each gap under `## Back to apply` in the report (what is missing, which task or scenario, where it belongs) and tell the user to finish it with the apply phase **in a new session**, then verify again in another new session. **Never stop at the first gap**: list every gap in that one report, so one apply session can fix them all and the next verify finds nothing this one could have found. Do not implement it here, and do not loop: if the same gate still fails after two rounds of small fixes, stop and send it back. **The plan is never "corrected to match the code" here**: proposal, design, spec scenarios, ADR and task wording stay as approved, and a needed plan change goes under `## Back to apply` for the developer. **Before writing PASS, run `node .pdlc/verify-guard.cjs check <change>`**: exit 1 `PLAN CHANGED DURING VERIFY` means undo those edits and FAIL with them under `## Back to apply`; exit 1 `STALE CODE REVIEW` or `STALE ADVERSARIAL REVIEW` means verify changed code after that review ran, so re-run the named skill on the final code and run the check again. Never write PASS while it exits 1.

<!-- DECISION-ROUND-3.11 -->
   **Ask every decision in ONE round, before any fix (3.11).** Each finding in `<changeRoot>/review-coverage.md`
   is marked `fix` (apply can do it without asking) or `decision` (needs the developer). Before the apply phase or
   the automatic loop touches anything, gather EVERY finding still marked `decision` and put them ALL to the
   developer in one round - never one at a time across rounds. Record each answer in `review-coverage.md` by
   rewriting that finding's disposition from `decision: <question>` to `decision -> fix: <the answer, and the fix it
   becomes>`, and list the resulting fix under `## Back to apply` so apply carries it out. An answered decision is
   now a fix; after this round the loop runs only on fixes. A decision that first appears later (a fix that turns
   out to need one) stops the loop with the question in `.loop-stop.md`, as below - it is never guessed.
   `node .pdlc/review-coverage-check.cjs <change>` FAILS while any finding is still an open `decision`, so verify
   cannot PASS with one unanswered. **Inside an automatic round nobody can answer**: do not ask and do not guess -
   write every open decision to `<changeRoot>/.loop-stop.md` and end the session.

   **Automatic apply/verify loop (3.10) - the developer does not switch sessions for each round.** When the result is FAIL and every item under `## Back to apply` is work apply can do on its own (no question for the developer, no plan change, no permission it lacks), save this report to `<changeRoot>/.phase-loop/round-0-verify.md` and run `node .pdlc/phase-loop.cjs <change> --client claude`. It runs apply and then verify again, each in a NEW headless session (the one-phase-per-session rule still holds), strictly one after the other, up to 3 rounds, one loop per repository. It can take a long time: where your tool runs background commands (Claude Code: run it in the background and wait for it to finish), use that; otherwise run it in the foreground. Report what it printed: exit 0 - verify passed, archive next in a new session; exit 3 - it stopped for the developer (show the question, the plan change or the failed session it named); exit 1 - verify still fails after the rounds; exit 4 - not available here (no headless CLI, or `phase_loop.enabled: false`), so tell the developer to run apply in a new session as before; exit 5 - another loop is running in this repository; exit 6 - this session is itself an automatic round, so do not start a loop, just finish this verify. Never start it when the `## Back to apply` list holds a decision or a plan change: ask the developer first.

   **Inside an automatic round** (the prompt says `PDLC AUTOMATIC ROUND`): nobody can answer, so do not ask. Where you would ask the developer (a decision, a plan change, a permission), write the question to `<changeRoot>/.loop-stop.md` and end the session.

<!-- DELTA-ROUND-3.11 -->
   **Delta rounds - recheck only what changed (3.11).** After round 1, an automatic round does NOT re-run the whole
   change. It rechecks only the delta since the previous round:
   - **Review:** the fix diff since the previous round plus the still-open findings in `review-coverage.md` - not the
     whole diff again. Check the fix against the spec rules it touches and against every caller of a shared helper it
     changed (the security fix rules below).
   - **Unit tests:** only the tests that cover the files the fix touched - the test project for that namespace, or a
     `--filter` per changed class, whichever this stack maps. If no mapping can be found, run the full suite and say
     in the round report why.
   - **Scenarios:** `node acceptance-tests/scenario-gate.cjs <change> --only failed` (re-runs only what did not pass
     last time; exit 3 means that partial is green but a full run is still due), plus any scenario that touches a
     fixed file.
   - **Gates:** re-run only the gates whose inputs the fix changed - secrets for the changed files, rollback only
     when a migration or infra file changed, review coverage when an implementation file changed, and so on. Record a
     one-line skip reason in the round report for every gate not re-run, so the round is never mistaken for a full run.

<!-- FINAL-FULL-RUN-3.11 -->
   **One final full run is the only way to PASS (3.11).** A delta round NEVER records PASS. Once the delta is clean,
   run everything ONCE: the full unit suite, the full scenario gate `node acceptance-tests/scenario-gate.cjs <change>`
   with NO `--only` (its exit 0 is the only scenario PASS, and this full run catches a fix that broke another
   scenario an earlier delta round did not re-run), every gate (the spec-code sync gate among them, so spec↔code
   drift the coverage gate's one-directional check cannot see is caught here), and `node .pdlc/review-coverage-check.cjs <change>`.
   Only a clean final full run writes a PASS verify result - there is never an assumed or partial pass. If the final
   run fails, its failure becomes the next delta round, inside the round cap; when the cap is reached, hand back to
   the developer with the exact failure. `scenario-gate.cjs` exit 3 means a full run is still due, never a PASS.

<!-- LOOP-INSESSION-3.11 -->
   **3.11 - the later rounds run in THIS verify session.** Where the client can run a pinned subagent (see the loop
   fixer's model-policy note in the apply skill), verify does not open a new session per round: after the manual
   apply it runs the remaining rounds itself, each round delegating the fixes to a fresh `loop-fixer` subagent, then
   doing the delta recheck (above) in-session and the final full run before PASS - no session switching. The fixer
   edits directly and never runs a lifecycle phase, so the one-session-per-phase gate stays satisfied. Where the
   client has no subagent mechanism, or a headless CLI is preferred, this falls back to the `phase-loop.cjs` run
   below, a new session per round as in 3.10.

<!-- ROUND-CAP-3.11 -->
   **The cap, and what may block after round 1 (3.11).** The loop never runs unbounded: `phase_loop.max_rounds` in
   `.pdlc/agent-policy.yaml` is the cap (no new setting). When it is reached, hand back to the developer with the
   exact failure. After round 1, a finding may BLOCK a PASS only if it is one of these: it is in the fix diff since
   the previous round; it is one of the still-open findings; or it is CRITICAL. A new MINOR issue in code that an
   earlier round already checked does NOT block - record it in a `## Follow-ups` list in `review-coverage.md` and
   surface it in the run summary, so the change can ship and the note is not lost. This is what stops the loop
   spinning on the next small thing every round.

<!-- SECURITY-FIX-RULES-3.11 -->
   **Security fix rules the delta-round review checks (3.11).** When the fix is a security one, the review confirms
   it follows these - the same rules the `loop-fixer` applies:
   - allow-lists, not block-lists;
   - deny by default;
   - check BOTH permission and ownership;
   - no personal data under `wwwroot` or any other publicly served folder;
   - EVERY caller of a changed shared helper is fixed, and the callers are listed in the round report.

**Steps**

1. **If no change name provided, prompt for selection**

   Run `openspec list --json` to get available changes. Use the **AskUserQuestion tool** to let the user select.

   Show changes that have implementation tasks (tasks artifact exists).
   Include the schema used for each change if available.
   Mark changes with incomplete tasks as "(In Progress)".

   **IMPORTANT**: Do NOT guess or auto-select a change. Always let the user choose.

2. **Check status to understand the schema**
   ```bash
   openspec status --change "<name>" --json
   ```
   Parse the JSON to understand:
   - `schemaName`: The workflow being used (e.g., "spec-driven")
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context
   - Which artifacts exist for this change

**⛔ Code Review Gate (hard block)**

   Check whether the `openspec-code-review` skill has been run and passed for this change.
   Read the file `<changeRoot>/.code-review-result` (using `changeRoot` from the status JSON above).

   - **File does not exist:** run the **openspec-code-review** skill now - it is a check, and running it here saves a trip back to apply - then read the result again.
   - **File starts with `FAIL`** (or the review you just ran failed): do NOT stop. Carry on with every other check, then put the review's CRITICAL issues into the same `## Back to apply` list as every other gap. Verify cannot PASS while the code review fails; a small defect it is allowed to fix (see WHAT VERIFY MAY FIX) may be fixed here, then the review re-run.
   - **File contains exactly `PASS`:** Print "✅ Code review passed — continuing verification." and proceed to the next step.

3. **Get planning context and load artifacts**

   ```bash
   openspec instructions apply --change "<name>" --json
   ```

   This returns the change directory and `contextFiles` (artifact ID -> array of concrete file paths). Read all available artifacts from `contextFiles`.

4. **Initialize verification report structure**

   Create a report structure with six dimensions:
   - **Completeness**: Track tasks and spec coverage
   - **Correctness**: Track requirement implementation and scenario coverage
   - **Coherence**: Track design adherence and pattern consistency
   - **CI & Test**: Track unfinished-code markers and test file coverage
   - **Linkage**: Track artifact cross-reference resolution
   - **Security**: Track auth coverage, injection surfaces, IDOR risks, and data exposure

   Each dimension can have CRITICAL, WARNING, or SUGGESTION issues.

5. **Verify Completeness**

   **Task Completion**:
   - If `contextFiles.tasks` exists, read every file path in it
   - Parse checkboxes: `- [ ]` (incomplete) vs `- [x]` (complete)
   - Count complete vs total tasks
   - If incomplete tasks exist:
     - Add CRITICAL issue for each incomplete task
     - Recommendation: "Complete task: <description>" or "Mark as done if already implemented"

   **Spec Coverage**:
   - If delta specs exist in `contextFiles.specs`:
     - Extract all requirements (marked with "### Requirement:")
     - For each requirement:
       - Search codebase for keywords related to the requirement
       - Assess if implementation likely exists
     - If requirements appear unimplemented:
       - Add CRITICAL issue: "Requirement not found: <requirement name>"
       - Recommendation: "Implement requirement X: <description>"

6. **Verify Correctness**

   **Requirement Implementation Mapping**:
   - For each requirement from delta specs:
     - Search codebase for implementation evidence
     - If found, note file paths and line ranges
     - Assess if implementation matches requirement intent
     - If divergence detected:
       - Add WARNING: "Implementation may diverge from spec: <details>"
       - Recommendation: "Review <file>:<lines> against requirement X"

   **Scenario Coverage**:
   - For each scenario in delta specs (marked with "#### Scenario:"):
     - Check if conditions are handled in code
     - Check if tests exist covering the scenario
     - If scenario appears uncovered:
       - Add WARNING: "Scenario not covered: <scenario name>"
       - Recommendation: "Add test or implementation for scenario: <description>"

   **Blast-radius / regression scan (CRITICAL)** — an out-of-scope deletion is a silent regression:
   - Run `git diff --stat HEAD` (and `git status`) for files this change touched. For any EXISTING file that was
     **rewritten/overwritten** (large deletion count), diff it against HEAD and check whether the change **removed
     public members unrelated to this change** — e.g. controller actions/endpoints, public methods, routes, DI
     registrations, exported functions that were there before and are NOT part of this change's scope.
   - If an existing endpoint / public method / route present at HEAD is gone and the spec did not call for its
     removal → add **CRITICAL: "Regression: `<member>` in `<file>` was removed but is out of scope for this change —
     restore it (add the new feature additively, do not overwrite the file)."**
   - A new feature must be added **additively** (new file / new members). Replacing a whole existing file to add a
     feature is the pattern that deletes unrelated behaviour — treat it as CRITICAL unless the removal is explicitly
     in scope.

7. **Verify Coherence**

   **Design Adherence**:
   - If `contextFiles.design` exists:
     - Extract key decisions (look for sections like "Decision:", "Approach:", "Architecture:")
     - Verify implementation follows those decisions
     - If contradiction detected:
       - Add WARNING: "Design decision not followed: <decision>"
       - Recommendation: "Update implementation or revise design.md to match reality"
   - If no design.md: Skip design adherence check, note "No design.md to verify against"

   **Code Pattern Consistency**:
   - Review new code for consistency with project patterns
   - Check file naming, directory structure, coding style
   - If significant deviations found:
     - Add SUGGESTION: "Code pattern deviation: <details>"
     - Recommendation: "Consider following project pattern: <example>"

8. **CI & Test Gate**

   **Read test configuration:**
   Read `openspec/config.yaml` and check `features.tests` (default: `true` if the key is absent or the file does not exist). Store the resolved value as `TESTS_ENABLED`.

   Scan all production source files changed or created by this change for patterns that signal unfinished work.

   **Identify changed files** — use `git diff --name-only HEAD` or read the task list to determine which source files were added/modified. Exclude test files (files in `**/tests/`, `**/test/`, `**/spec/`, files ending in `.test.*`, `.spec.*`, `*Tests.cs`, `*Test.cs`, `*_test.*`).

   **Scan for forbidden patterns in production code:**
   Grep each changed production file for:
   - `TODO`, `FIXME`, `HACK`, `XXX` (in comments or inline)
   - `mock`, `placeholder`, `dummy`, `fake` (as standalone words in non-test code)
   - Language-specific stubs: `throw new NotImplementedException()`, `throw new Error("not implemented")`, `raise NotImplementedError`, `pass  # TODO`

   For each match:
   - Add CRITICAL: "Unfinished code in `<file>:<line>`: `<matched text>` — remove or implement before archiving"

   **Test coverage check** _(skip entirely if `TESTS_ENABLED: false`)_:
   For each changed production source file, check whether a corresponding test file exists:
   - C#: `<Name>.cs` → `<Name>Tests.cs` or `<Name>Test.cs` in the test project
   - TypeScript/JS: `<name>.ts` → `<name>.test.ts` or `<name>.spec.ts`
   - Python: `<name>.py` → `test_<name>.py` or `<name>_test.py`

   If no test file exists for a non-trivial changed file (skip config files, migrations, DTOs, ViewModels):
   - Add WARNING: "No test file found for `<file>` — add tests covering the changed behaviour"

   **CI confirmation:**
   Check the DoD task group in `tasks.md` for a task confirming CI/build is green.
   - If no such task exists or it is unchecked → add WARNING: "No CI-green confirmation task in the Definition of Done group"

   **Gherkin / SpecFlow check** _(skip entirely if `TESTS_ENABLED: false`)_:
   If any `.feature` files exist in the change folder or `openspec/specs/<change-name>/`:
   - Check test project `.csproj` file(s) for a `SpecFlow`, `Reqnroll`, or `Cucumber` package reference.
   - If `.feature` files exist but no such package reference found → add WARNING: "Gherkin scenarios exist but no SpecFlow/Reqnroll runner is configured in the test project — scenarios will not execute in CI"
   - If a runner is configured, check that step definition files exist in the test project (look for `[Binding]` attribute in C# or a `step_definitions/` folder for other stacks).
   - If no step definitions found → add WARNING: "No step definitions found for `.feature` files — Gherkin scenarios are documentation only until step definitions are implemented"

   **Do not skip this step.** A `TODO` or `mock` in production code is a CRITICAL gate failure regardless of all other checks passing.

9. **Security Review**

   This step applies whenever `design.md` or `proposal.md` exists for the change.

   **Security Considerations section check** — if `design.md` exists:
   - Check if it contains a `## Security Considerations` section.
   - If the section is missing → add CRITICAL: "Security Considerations section missing from design.md — complete it using the security-review skill before archiving"
   - If the section exists but every checklist item is unchecked → add WARNING: "Security checklist in design.md is all unchecked — confirm each item or use the security-review skill"
   - For each unchecked item in the checklist → add WARNING: "Security checklist item unchecked: `<item text>`"

   **Auth & authorization scan** — read proposal.md and/or design.md:
   - Identify every new or modified controller action, API endpoint, or function mentioned
   - Check whether `[Authorize]`, a role, or "public / anonymous" is explicitly stated for each
   - If any endpoint has no auth statement → add WARNING: "Authorization not confirmed for: `<endpoint/action>` — confirm in design.md Security Considerations"

   **Injection surface scan** — grep newly added or changed production code:
   - Look for raw SQL string concatenation in Dapper queries (pattern: `$"... {variable}"` or `string.Format("... {0}"`)
   - Look for file paths built from user input without sanitisation
   - If found → add CRITICAL: "Injection risk: user input concatenated into SQL or file path at `<file>:<line>`"

   **IDOR scan** — grep newly added or changed production code:
   - Look for patterns where a route parameter or query-string value flows directly into a database query without an ownership or role check
   - If found → add WARNING: "Potential IDOR: user-supplied ID in `<file>:<line>` — confirm ownership validation is present"

   If neither `design.md` nor `proposal.md` exists: add note "No design/proposal artifact — Security Review skipped" and continue.

10. **Verify Linkage**

   Check that every artifact cross-reference in the change folder resolves to an existing file.

   **ADR references** — scan all artifact files for patterns like `ADR-NNNN`, `adr/NNNN-*`, or `[ADR-` links.
   For each reference, check that a matching file exists under `adr/` (e.g., `adr/0001-*.md`).
   - If the referenced ADR file does not exist → add CRITICAL: "Broken ADR reference: <ref> not found in adr/"

   **Design references** — if any artifact links to `design.md` or a specific design section, confirm the file exists at `<changeRoot>/design.md`.
   - If missing → add CRITICAL: "Broken design reference: design.md not found in change folder"

   **Wireframe / asset references** — if any artifact links to an image or wireframe file (e.g., `wireframes/login.png`, `assets/flow.pdf`), check the file exists.
   - If missing → add CRITICAL: "Broken asset reference: <path> not found"

   **Impact Scope paths** — if a `proposal.md` exists, read the Impact Scope table and verify that every path listed in the Location column exists in the codebase (use Glob or file read to confirm).
   - If a path does not exist → add WARNING: "Impact Scope path not found: <path> — may be stale or mistyped"

   **Spec cross-references** — if any spec file references another spec or capability by path (e.g., `openspec/specs/<capability>/spec.md`), confirm the target exists.
   - If missing → add CRITICAL: "Broken spec reference: <path> not found"

11. **Generate Verification Report**

   **Summary Scorecard**:
   ```
   ## Verification Report: <change-name>

   ### Summary
   | Dimension    | Status                          |
   |--------------|---------------------------------|
   | Completeness | X/Y tasks, N reqs               |
   | Correctness  | M/N reqs covered                |
   | Coherence    | Followed/Issues                 |
   | CI & Test    | N files scanned, K stubs found  |
   | Linkage      | N refs checked, K broken        |
   | Security     | Section present/missing, K gaps |
   ```

   **Issues by Priority**:

   1. **CRITICAL** (Must fix before archive):
      - Incomplete tasks
      - Missing requirement implementations
      - Each with specific, actionable recommendation

   2. **WARNING** (Should fix):
      - Spec/design divergences
      - Missing scenario coverage
      - Each with specific recommendation

   3. **SUGGESTION** (Nice to fix):
      - Pattern inconsistencies
      - Minor improvements
      - Each with specific recommendation

   **Final Assessment**:
   - If CRITICAL issues: "X critical issue(s) found. Fix before archiving." → result is **FAIL**
   - If only warnings: "PASS — no critical issues. Y warning(s) noted (non-blocking)." → result is **PASS**
   - If all clear: "All checks passed." → result is **PASS**

12. **Write verify result file**

   Write the gate file to the change folder immediately after the report.

   Path: `<changeRoot>/.verify-result`

   - Zero CRITICAL issues → write exactly one line: `PASS`
   - Any CRITICAL issues → write: `FAIL: <semicolon-separated summaries of each critical issue>`

   Example FAIL content:
   ```
   FAIL: Incomplete task "Add unit tests for WhosOffExport"; Requirement "CSV header row" not found in codebase
   ```

   **Do not skip this step.** `/opsx:archive` reads this file and will hard-block if it is missing or contains FAIL.

**Verification Heuristics**

- **Completeness**: Focus on objective checklist items (checkboxes, requirements list)
- **Correctness**: Use keyword search, file path analysis, reasonable inference - don't require perfect certainty
- **Coherence**: Look for glaring inconsistencies, don't nitpick style
- **False Positives**: When uncertain, prefer SUGGESTION over WARNING, WARNING over CRITICAL
- **Actionability**: Every issue must have a specific recommendation with file/line references where applicable

**Graceful Degradation**

- If only tasks.md exists: verify task completion only, skip spec/design checks
- If tasks + specs exist: verify completeness and correctness, skip design
- If full artifacts: verify all three dimensions
- Always note which checks were skipped and why

**Output Format**

Use clear markdown with:
- Table for summary scorecard
- Grouped lists for issues (CRITICAL/WARNING/SUGGESTION)
- Code references in format: `file.ts:123`
- Specific, actionable recommendations
- No vague suggestions like "consider reviewing"

---

**Orbit — re-sync updated artifacts.** If Orbit is the active task backend (config `task_source: orbit`, or `task_source` absent with `openspec/orbit.yaml` present — skip entirely when `task_source: none`) AND the change was already approved (its spec + tasks were written to Orbit at `PROPOSAL_APPROVED`) AND you edited any planning artifact this session (`proposal.md` / `specs/**/spec.md` / `design.md` / `tasks.md` — e.g. a developer-requested condition or scope change, or a fix that revised the plan), then after saving the artifact(s) use **orbit-pdlc-sync** to run **ARTIFACT_RESYNC** so the updated spec + tasks are written back to Orbit. Do nothing if no artifact changed.

---

**Correctness gate — adversarial code review (config-gated).** Read `openspec/config.yaml` and branch on `features.adversarial_review`:

- **The key is absent, commented out, or `false`** → **SKIP this gate entirely.** Do not invoke the skill and do not look for a result file. State once in the verify report that the adversarial review was skipped by project configuration, so nobody mistakes this PASS for one that included it.
- **`features.adversarial_review: true`** → the gate is **mandatory**. Before writing a PASS verify result, confirm `<changeRoot>/.adversarial-review-result` exists and contains exactly `PASS`. If it is missing or `FAIL`, invoke the **adversarial-code-review** skill now (an independent agent that reads the change's actual diff and re-checks it for correctness and regressions), fix every CRITICAL finding, and re-run until it writes `PASS`. Do NOT write a PASS verify result while it is missing or FAIL. This gate is IN ADDITION to the `.code-review-result` PASS gate.

The reviewer is scoped to **this change's diff** — it does not audit the wider codebase or report pre-existing issues. If a review is taking as long as a full-codebase audit, that is a defect in how it was invoked, not the intended behaviour.

---

<!-- REVIEW-COVERAGE-GATE -->
**Review coverage gate (hard gate).** The first review must be COMPLETE, so a later round does not keep finding
the next few problems. Before writing a PASS verify result, run:

```bash
node .pdlc/review-coverage-check.cjs <change>
```

It reads `<changeRoot>/review-coverage.md` - the code review writes it and the adversarial and security reviews
append to its one findings list - and writes `<changeRoot>/.review-coverage-result` itself. **Never write or edit
that file.**

- **PASS / NOT-APPLICABLE** - every file this change touched is listed and ticked as reviewed and a findings list
  is present (NOT-APPLICABLE when the change touches only the plan). Continue.
- **FAIL** - a changed file was not reviewed, or there is no findings list: the review was partial. This is a
  CRITICAL issue and verify cannot PASS. Review the missing files, record each in `review-coverage.md` under the
  one findings list, and re-run.

If the script is absent, skip this gate and say so in one line.

---

<!-- SPEC-CODE-SYNC-GATE -->
**Spec-code sync gate (hard gate, config-gated — DEFAULT ON).** Read `openspec/config.yaml` and branch on
`features.spec_code_sync`. Unlike `adversarial_review`, this gate is **ON by default**: an **absent key, a
commented-out key, or `true`** all mean it **RUNS**. Only an explicit **`features.spec_code_sync: false`** switches
it off — the documented escape hatch for a team that ever hits a false-positive. (Absent → ON is deliberate: it
guarantees the gate runs even for a config an upgrade never touched.)

- **`features.spec_code_sync: false`** (explicit) → **SKIP this gate entirely.** Do not run the script and do not
  look for a result file. Record the skip in the run log (`node .pdlc/pdlc-log.cjs <change> gate.skipped
  gate=spec-code-sync reason=flag-off`) and state once in the verify report that the spec-code sync gate was skipped
  by project configuration, so nobody mistakes this PASS for one that included it.
- **absent, commented out, or `true`** → the gate is **mandatory**, as below.

**Spec-code sync gate (hard gate).** The coverage gate checks spec → code (every scenario cites where it is
implemented). This one checks the OTHER direction too, so spec and code still agree BOTH ways before a PASS: a
mid-flow change that was never written back must not ship with the spec and the code describing different
behaviour. Run this after every fix and loop round, before writing a PASS verify result:

```bash
node .pdlc/spec-code-sync-check.cjs <change>
```

It reads the change's delta scenarios and its code diff and writes `<changeRoot>/.spec-code-sync-result` itself.
**Never write or edit that file.**

- **PASS / NOT-APPLICABLE** — spec and code agree (NOT-APPLICABLE when the change has no scenario and changes no
  app-behaviour code). Continue.
- **FAIL** — spec and code have drifted: the spec describes behaviour no code implements, app code changed
  behaviour no scenario describes, or an app file the plan never cites. This is a CRITICAL issue and verify cannot
  PASS. The plan is not corrected here: list each drift under `## Back to apply` so apply reconciles the spec and
  the code, or record a deliberately spec-less file in `<changeRoot>/spec-sync-allow.txt`. Then verify again.

If the script is absent, skip this gate and say so in one line.

---

<!-- SKILLS-GATE -->
**Skills gate (hard gate).** If `.pdlc/agent-policy.yaml` has a `skills_audit:` block, run this AFTER the
adversarial code review above has had its chance to run, and before writing a PASS verify result:

```bash
node .pdlc/skills-gate.cjs <change> --phase verify
```

It writes `<changeRoot>/.skills-gate-result` and `.skills-executed` itself. **Never write or edit either file.**

**A FAIL here BLOCKS a PASS verify result.** Unlike the model-policy warning in Step 0b, this is about THIS
change: a skill a rule mandates, or the pinned role inside it (grill-me's planner, the adversarial reviewer,
the security analyst, the adversarial code reviewer), never ran — so this change has artifacts or code the
PDLC did not actually review. Name each missing item, run it, and re-run the gate. A missing skill is not
"not applicable" because the change is small; the only waiver is `skills_audit.waive` in the committed
policy. `NOT-OBSERVABLE` (a client with no session record) is reported as a WARNING, not a failure.

If the script is absent or the policy has no `skills_audit:` block, skip this gate and say so in one line.

---

<!-- ROLLBACK-GATE -->
**Rollback gate.** If `.pdlc/agent-policy.yaml` has a `rollback:` block, run this before writing a PASS
verify result:

```bash
node .pdlc/rollback-gate.cjs <change>
```

It writes `<changeRoot>/.rollback-gate-result` itself. **Never write or edit that file.**

- **NOT-APPLICABLE** — the change touches no migration, SQL, pipeline or infrastructure file. Nothing to do.
- **PASS** — a rollback plan is written down. Unless the result says `rehearsed`, state it in the verify
  report as **"Rollback: checked, not rehearsed"** — the plan exists; nobody has proven it works.
- **FAIL** — a CRITICAL issue: this change alters a database or a deployment and does not say how to undo it.
  Add a `## Rollback` section (or fill in `## Migration Plan`) in `design.md` — or `proposal.md` when the
  schema has no design — naming the undo steps (down migration, revert, restore, feature flag, previous
  build), then re-run. `N/A` is not a rollback plan for a change that ships a migration.

If the script is absent or the policy has no `rollback:` block, skip this gate and say so in one line.

---

<!-- TEST-SQL-GATE -->
**Test-data safety gate (hard gate).** A test that runs an `UPDATE`, `DELETE` or `TRUNCATE` with no `WHERE`
changes or wipes rows the test did not create - shared data other people depend on. Before writing a PASS verify
result, run:

```bash
node .pdlc/test-sql-check.cjs <change>
```

It scans the test files this change touched and writes `<changeRoot>/.test-sql-result` itself. **Never write or
edit that file.**

- **PASS / NOT-APPLICABLE** - no risky statement was added (NOT-APPLICABLE when the change touched no test files).
  Continue.
- **FAIL** - a test adds a destructive statement with no `WHERE`: scope it to the data the test created (a `WHERE`
  on a test-created id or marker), or, if it is genuinely safe, put `pdlc-test-sql-allow` on the line. This is a
  CRITICAL issue and verify cannot PASS.

If the script is absent, skip this gate and say so in one line.

---

<!-- SECRETS-GATE -->
**Secrets gate.** If `.pdlc/agent-policy.yaml` has a `secrets:` block, run this before writing a PASS
verify result:

```bash
node .pdlc/secrets-gate.cjs <change>
```

It scans the files this change touched, and its planning artifacts, with gitleaks when installed or the
built-in patterns otherwise, and writes `<changeRoot>/.secrets-gate-result` itself. **Never write or edit
that file, and never print, quote or copy a finding's value** — the script shows only file, line and rule.

- **PASS** — name the engine in the verify report (`gitleaks` or `built-in patterns`).
- **FAIL** — a CRITICAL issue. Remove each credential from the change, load it from configuration or a secret
  store instead, and tell the user to **rotate** it: anything written to disk may already be in a commit,
  a backup or the task backend. Re-run until PASS. A line that is genuinely not a secret (a documented
  example key in a test) may carry `pdlc-secrets-allow`; a real credential never may.

If the script is absent or the policy has no `secrets:` block, skip this gate and say so in one line.

---

**Mandatory acceptance gate (BETA).** Read `openspec/config.yaml` and choose the gate by feature flag:

**A. `features.scenario_test: true` → scenario-test gate (preferred).** The change's every `spec.md` scenario MUST be **executed and passed against the running app** before a PASS verify result. This gate is machine-enforced — you do not self-certify it.
1. **RE-RUN the gate script yourself — do NOT trust any `.scenario-test-result` that already exists on disk.** Execute: Verify always runs the FULL gate: never pass `--only` here, because a partial run cannot record PASS.
   ```bash
   node acceptance-tests/scenario-gate.cjs <change>
   ```
   (attach with `ACCEPTANCE_MANAGE_APP=attach` if the app is already up on `acceptance.base_url` running the current build; use `ACCEPTANCE_MANAGE_APP=1` to rebuild if app source changed after apply; `ACCEPTANCE_HEADED=1` if `acceptance.headed: true`). The script re-extracts, executes cucumber against ONLY this change's scenarios, and **overwrites** `<changeRoot>/.scenario-test-result` + `.scenario-test-report.md` from the real run. This re-execution is the independence that catches a result `apply` faked.
2. **The gate passes ONLY if the script exits 0.** Exit 0 ⇒ every declared `#### Scenario:` executed and passed (0 failed / 0 undefined / 0 pending / 0 ambiguous) AND every `@browser` scenario ran in a real browser and passed. Exit 1 ⇒ FAIL.
3. **Strict-format guard (narrative = FAIL).** After the run, confirm `<changeRoot>/.scenario-test-result` is a single line that is **exactly `PASS`** or **starts with `FAIL:`**. If it is a multi-line report, prose, or anything else, treat the gate as **FAIL** — a hand-authored narrative in this file is fabricated evidence, not a result.
4. **Hard-block:** do NOT write a PASS verify result while the gate script exits non-zero, `.scenario-test-result` is missing / not exactly `PASS`, or the change declares `@browser` scenarios that did not all pass. A scenario is proven only by the script's **executed, asserting green** — never "authored"/"validated"/"expected N/N". If a `@browser` scenario is flaky, fix the wait/selector/root cause (never retry-until-green). Keep `.scenario-test-report.md` (the script's output) as durable evidence.

**B. else if `features.browser: true` → legacy hybrid-BDD gate.** The change's `spec.md` Gherkin scenarios MUST be executed green against the running app (see the **acceptance-test-authoring** skill): ensure step definitions + Page Objects exist for every scenario, run the suite from `acceptance.runner_dir` (default `acceptance-tests/`), write `<changeRoot>/.acceptance-result` = `PASS` or `FAIL: <summaries>`, and hard-block a PASS verify result while it is missing or `FAIL`.

**C. else (both false/absent) → skip this gate** (app liveness is still enforced by the runtime gate). Note it was skipped.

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
