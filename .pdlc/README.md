# Portable PDLC

This directory contains tool-neutral PDLC policy. It is deliberately separate from `openspec/config.yaml`: OpenSpec owns workflow schemas and artifact generation, while this file defines how AI clients participate in that workflow.

## Client and Provider Are Different

| Term | Examples | Responsibility |
|---|---|---|
| Client | Claude Code, OpenCode, Cursor, Codex | Loads commands, skills, tools, and credentials |
| Provider | Claude, OpenAI | Supplies the model used by a client |
| PDLC core | OpenSpec, schemas, specs, ADRs | Defines the durable delivery workflow |

Do not replace the PDLC schema to select a provider. Select the client locally, then have it follow the repository policy.

## Single-License Operation

The PDLC works with one licensed client. Routine work runs on the client's default model, pinned to Sonnet by `model_policy.default` in `agent-policy.yaml`. Four adversarial or open-ended roles run instead as subagents pinned to a stronger model — see `model_policy.escalated` for the list and the reasoning. On a client with no per-subagent model mechanism those roles still run, on the active model, and must say in their output that they ran **unpinned**. Independence is never relaxed by this: an unpinned independent review is acceptable, a self-review is not.

## Skills Audit — proving the mandated skills ran

A schema rule such as "Must use grill-me skill" is only as strong as the assistant's judgement. Two validation
runs invoked none of six mandated skills and hand-wrote the output; a third skipped grill-me's Opus planner
because the change "looked small". `skills-gate.cjs` reads the client's own session record instead of asking.

| Where | What happens |
|---|---|
| Claude Code hook | The first write of `tasks.md` is **refused** until every mandated skill of the existing artifacts has run, with its pinned role after it on the policy model. Run by the client, so it cannot be skipped by judgement. |
| propose / ff / continue | Run the gate before reporting the plan complete. |
| verify | Hard gate: a FAIL blocks a PASS verify result. |
| archive | Writes `.models-used.md` — which model ran each session and subagent — from the record, not from memory. |

Configured by `skills_audit` in `agent-policy.yaml`. The only waiver is its `waive` list: committed and reviewed.
Evidence is kept in `<change>/.skills-executed`, so it survives the client cleaning up old transcripts.

**The hook** lives in `.claude/settings.json`; both installers add it with `ensure-claude-settings.cjs`, which only
adds what is missing. To add it by hand:

```json
"hooks": {
  "PreToolUse": [
    { "matcher": "Write|Edit|MultiEdit",
      "hooks": [ { "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/.pdlc/skills-gate.cjs\" --hook" } ] }
  ]
}
```

**Limits.** Claude Code only — Cursor, Codex and OpenCode keep no local transcript, so the gate reports
`NOT-OBSERVABLE` for them rather than pretending either way. It proves a skill and its role *ran*, not that
they did good work. A user can still remove the hook from their own settings; only enterprise-managed
settings prevent that.

## One Session per Phase (3.9.1)

Propose, apply, verify and archive each start in a **new session**. A session re-sends its whole history on every
step, so cost grows with everything that came before: the 3.9.1 pilot ran a whole cycle in one session, its context
peaked at 423k tokens and it used about 8x the tokens of the same cycle run one session per phase.

- **Allowed in one session:** the same phase again (verify, fix, verify again); the planning steps together (new,
  continue, ff, propose); apply straight after the bug lane.
- **Refused:** apply, verify or archive in a session that already ran a different phase. The message names the
  phase and tells the user to open a new session and run the command there.
- **Enforcement:** on Claude Code, `session-gate.cjs` — a `PreToolUse` hook on the `Skill` tool, added by both
  installers through `ensure-claude-settings.cjs`. In Cursor, Codex and OpenCode the rule is stated in the apply,
  verify and archive skills. If the hook cannot read the session record it lets the call through: a broken check
  never blocks work.
- **Off switch:** `workflow.phase_requires_new_session: false` in `agent-policy.yaml` — project-wide and committed.
  There is no per-run override. Re-run `node .pdlc/ensure-claude-settings.cjs` after switching it back on.

To add the hook by hand, put this entry next to the skills-gate one under `PreToolUse`:

```json
{ "matcher": "Skill",
  "hooks": [ { "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/.pdlc/session-gate.cjs\"" } ] }
```

## Named Sign-off

At archive the PDLC asks who is accountable for shipping the change, and optionally who reviewed it, and
`sign-off.cjs` writes `signed_off_by`, `signed_off_at` and `reviewed_by` into the change's `.openspec.yaml`. The
record moves into the archive with the change. The OpenSpec CLI keeps these keys through status, validate and
archive. `sign_off.required` in `agent-policy.yaml` decides whether an unsigned change may archive (default:
yes, and it says so). The script refuses the AI client, bots, no-reply addresses and placeholders — a sign-off
is a person's decision.

## Resources (3.10) — leave nothing running, go easy on small machines

Developers reported machines freezing. Measured on one: the app a phase booted was still running after the session
ended, `dotnet` processes from two days earlier were still resident, and commit memory sat at 87-97%. `resource-guard.cjs`
fixes the part the PDLC controls, for any stack:

- **mark / sweep.** Apply, verify, archive and the bug lane mark their start and sweep at their end. A sweep stops only
  processes that started after the mark AND belong to this repository (program, command line or folder inside it),
  with their children: an app built here, `dotnet run`, `next dev`, `vite`, `npm start`, a test host. It never touches
  what was already running, other folders (IDE, browsers, other projects) or the session itself, and prints names and
  ids only. At archive (`--archive`) leftovers of earlier phases go too, and resident build servers are released
  (`dotnet build-server shutdown`; Gradle `--stop`).
- **Builds and tests** run through `resource-guard.cjs run --`: lower CPU priority for the command, its children and
  the build servers it uses (measured on a .NET web application build: worst-case foreground delay 0.7-1.8 s -> 0.2-0.3 s, build
  about 12% longer on a busy machine), and fewer workers (dotnet `-m:2`, jest/vitest `--maxWorkers=2`, a Node heap cap)
  only when memory is tight at that moment. Nothing to configure.
- **QA lane browsers** default to 2 / 3 / 4 / 6 workers at 16 / 24 / 32 / more GB of RAM (2 when memory is tight);
  `qa.workers` still wins.

What it cannot fix: several AI sessions or browsers the developer keeps open. Close the ones you are not using.


## Automatic apply/verify loop (3.10) — no session switching per round

When verify fails with only work apply can do (nothing that needs a decision or a plan change), it runs
`node .pdlc/phase-loop.cjs <change> --client <tool>`: apply in a new headless session, then verify in another new
headless session, strictly one after the other, up to `phase_loop.max_rounds` (3) rounds, one loop per repository.
Each round's output is kept in `<change>/.phase-loop/` and its outcome in `<change>/.phase-loop.log`. A round never
guesses: where it would ask the developer, it writes `<change>/.loop-stop.md` and the loop stops; a plan change or a
failed session stops it too. Without a headless CLI for the tool (`claude -p`, `codex exec`, `opencode run`,
`cursor-agent -p`), or with `phase_loop.enabled: false`, the developer runs apply in a new session as before.

## Verify Guard (3.10) — verify keeps the plan, and the reviews cover what ships

`verify-guard.cjs mark <change>` at the start of verify fingerprints the approved plan (proposal, design, spec
scenarios, ADR, task wording - not task checkboxes) and the files changed so far. `verify-guard.cjs check <change>`
before verify writes PASS exits 1 when:

- **the plan changed during verify** - a plan change goes back to apply for the developer, it is never "corrected to
  match the code" inside verify;
- **a review is stale** - verify fixed code after the code review (or the adversarial review, when it is on) ran, so
  that review no longer covers what ships: re-run it.

## Plan Coverage (3.10) — no task ticked without code behind it

At the end of apply the assistant writes `<change>/coverage.md`: one row per task in `tasks.md` and per
scenario in the change's specs, each `done` (with `path:line` evidence), `n/a` (tasks with no source line, with a
reason) or `open`. `coverage-check.cjs` checks it mechanically and writes `.coverage-result`:

- every task and scenario has exactly one row, and nothing is `open`;
- every cited file exists, the line exists, and the line is part of this change's diff (within 5 lines of a
  changed line, or anywhere in a new file). The diff runs from the parent of the commit that first added the change
  folder to the working tree, plus untracked files and git submodules. A team that never commits
  `openspec/changes` (only its code) gets the last commit before the change folder was created instead, so the
  change's own commits count. `--base <ref>` overrides the start. Citations into `openspec/` do not count;
- a `done` task is ticked in `tasks.md`;
- the file carries the readiness check's line from the start of apply (`Readiness check: ready - 6 tasks,
  9 scenarios, no gaps`, or the gaps it resolved), so a skipped readiness check is visible.

Apply may not report complete or start code review while it fails; verify re-runs it and sends missing work back
to apply. Behaviour is still proven by the tests, the scenario gate and verify: this only removes "ticked but not
done".

```
node .pdlc/coverage-check.cjs <change> [--base <ref>]   # exit 0 PASS / NOT-APPLICABLE, 1 FAIL, 2 could not run
```

## Rollback — checked, not rehearsed (unless you ask for rehearsed)

Every schema prompts for a rollback strategy. `rollback-gate.cjs` checks the answer at verify, but only for
changes that need one: a change touching a migration, SQL, pipeline or infrastructure file (or whose artifacts
describe a schema or data migration) must carry a `Rollback` / `Migration Plan` section that is not a
placeholder and names an undo action. Everything else is `NOT-APPLICABLE`.

What counts as touching a migration: changed or new files under a migration / SQL / pipeline / infrastructure path —
**including inside git submodules** (their uncommitted files and commits not yet recorded in the parent repo) — a
changed file that is a migration class (EF `MigrationBuilder`, `ActiveRecord::Migration`, ...), or the change's own
`design.md`, `proposal.md`, `tasks.md` or specs saying so ("add the migration X", `ALTER TABLE`, `dotnet ef migrations`).
Negated wording ("no new migration is needed") does not count. The plan may live in any of those files; the
minimalist schema asks for it in `tasks.md`.

Be precise about what a PASS means. By default the plan is **checked, not rehearsed**: it exists and is
specific, but nobody has proven it works — verify reports exactly that. Set `rollback.rehearsal: required` to
also demand a `Rehearsed:` line recording when and how the rollback was exercised. Add project-specific
trigger paths with `rollback.paths`.

## Secrets — two scans, two jobs

| Scan | Where | Covers |
|---|---|---|
| `secrets-gate.cjs` | verify, every change | the files this change touched plus its planning artifacts |
| full repository + history | **the project's CI** | everything, including secrets committed long ago |

The verify gate is deterministic, not the AI's judgement: gitleaks when it is on PATH, otherwise a built-in
set of high-confidence patterns (cloud and VCS tokens, private keys, credential-bearing connection strings,
high-entropy credential assignments). The result names the engine. It never prints a secret's value. Set
`secrets.engine: gitleaks` to make gitleaks mandatory.

It deliberately does **not** fail a change for secrets that were already in the repository. In a file the
change modified, only the lines it added are judged (an edited, copied or moved line counts as added); new files
and the change's own planning documents are judged in full. Code names such as `AdminInvalidPassword` are not
treated as secrets. The PDLC's own skill, command and agent files are not scanned (they document secret formats
with examples); a tool's `settings.json` is.

Secrets that already exist are found two ways:

| Scan | When | Covers |
|---|---|---|
| `node .pdlc/secrets-gate.cjs --full` | **once**, at the end of install / upgrade (the prompt runs it); re-run by hand any time | every file in the working tree today. Report-only: file, line, rule - never a value; never fails anything |
| full repository + history | **the project's CI**, every push | everything, including secrets deleted long ago that are still in git history |

A false positive at verify: put `pdlc-secrets-allow` on that line (in Markdown as `<!-- pdlc-secrets-allow -->`,
inside the last cell of a table row so the table keeps its columns), or add the file to `secrets.allow`.

A minimal CI job, run on every push and pull request (gitleaks v8; on 8.19+ `detect` is also
available as `git`):

```yaml
# GitHub Actions
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- run: docker run --rm -v "${{ github.workspace }}:/repo" ghcr.io/gitleaks/gitleaks:latest detect --source /repo --redact -v
```

```yaml
# Azure Pipelines
- checkout: self
  fetchDepth: 0
- script: docker run --rm -v "$(Build.SourcesDirectory):/repo" ghcr.io/gitleaks/gitleaks:latest detect --source /repo --redact -v
  displayName: Secrets scan (gitleaks)
```

A finding in either scan means **rotate the credential** — removing it from the file does not un-publish it.

## Run Logger (3.9.1, off by default)

Records how each change's PDLC cycle actually ran — so friction surfaces without anyone filing a report. Turn it
on per project in `openspec/config.yaml`:

```yaml
features:
  run_logger: true            # off unless set
  run_logger_feedback: true   # the optional question at archive; on by default once the logger is on
```

| Piece | What it does |
|---|---|
| `pdlc-log.cjs` | The only writer of `openspec/changes/<change>/run-log.jsonl` (committed; moves into the archive). Sets time, order, session and client itself; validates every event against `run-log.schema.json` and **rejects** anything unlisted, oversized, or that looks like a credential, email address, long number or user path. |
| `run-log-rollup.cjs` | After each phase, turns the Claude Code session record into events — models, skills, subagents (with their models), tokens, context fill, compactions, tool failures (category and program name only), permission denials, retries, files edited 3+ times, questions, interrupts. Copies no text. At archive (`--final`) it records the end of the run, checks the log is complete, and writes `run-summary.md`. |
| gate scripts | Each 3.9 gate (skills audit, rollback, secrets, model policy, sign-off) records its own result the moment it runs, so retries are counted. |
| workflow skills | Record what only they know: run start, phase boundaries, apply loops, review findings, user-reported problems, departures from a rule, and the archive feedback answer. |
| `run-log-collect.cjs` | Run centrally over many repos: a ranked report of where the PDLC hurts — hardest gates, skipped gates, skills not run, phases that overflow context, tool failures, human interventions, scope drift, and **escapes** (a fix or revert after archive touching the change's files). |

**Privacy, by construction.** No prompt text, code, command lines, file contents or tool output is ever stored.
No identity is read or written: no user name, email or git author, so the report can only aggregate by change,
gate and phase. Everything stays local; nothing makes a network call.

**Which sessions count.** The summary and `.models-used.md` cover the sessions that belong to the run: those that
wrote run-log events through a PDLC step, plus any session that ran a PDLC command on the change. A session working
on a different change that only read or edited this one's files is left out of the reports (the skills audit
still sees it). Active time counts each moment once, however many sessions overlap.

**Coverage.** Model, token, context and friction data come from Claude Code's local transcript. Cursor, Codex and
OpenCode keep none, so for them only the events the skills and gate scripts write are recorded, and the summary
and report say so. Commits linked to a change by a `Change: <change-id>` trailer (apply asks for it) make escape
detection precise; without it the collector falls back to the files named in `tasks.md`.

## Orbit

Orbit is optional. It is active only when `openspec/orbit.yaml` exists. A portable installation must not create that file, an MCP server definition, or any access token.

## Commands Are Pointers

Each workflow's steps live in one place: its skill (`<tool>/skills/openspec-*/SKILL.md`). The matching slash
command (`/opsx:propose`, `/opsx-propose`, ...) is a short pointer, `<!-- PDLC-POINTER: <skill path> -->`, that tells
the client to load that skill and follow it. A fix is therefore made once per tree, not once per command and
again per skill — the duplication that let a rule exist in a skill but not its command (or the reverse) and
silently not apply. `model-gate.cjs` follows pointers when it checks wiring, and fails a pointer whose target is
missing or sits in another tool's tree. Commands with no skill counterpart (bug, qa-*, scenario-test, ...) keep
their full text.

## Adding a Client

1. Install or update OpenSpec.
2. Run OpenSpec setup for the client, preserving the repository's custom schemas and `.pdlc/` policy.
3. Install the matching adapter from this repository.
4. Run a small OpenSpec lifecycle to confirm artifact generation and validation work.

The command spelling is client-specific; artifacts and policy are not.
