---
name: openspec-qa-verify
description: (BETA, QA lane) The human QA approval gate — review the generated test cases for a change, edit as needed, and approve them. qa-execute refuses to run until this stamps the test-cases.md as approved.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

# QA Verify — the human approval gate

Review and **approve** the generated test cases for a change before they execute. This is a human gate: a QA
person decides the cases are correct and complete. `openspec-qa-execute` (via `qa-gate.cjs`) hard-blocks until
`test-cases.md` says `status: approved`.

## Input
`openspec-qa-verify [change]`. Resolve the change (name → active change → ask). Read
`openspec/changes/<change>/test-cases.md` (and, for context, the change spec + source-of-truth spec).

## Step 1 — Present the cases for review
List every test case: ID · priority · type · traceability · a one-line summary of what it checks. Call out:
- coverage gaps (a requirement/scenario with no case; a missing negative/boundary/auth/regression case),
- any case whose Expected is vague / not objectively assertable,
- any precondition that needs test data or a specific identity, so the QA person knows what's required.

## Step 2 — Let the QA person review + edit
The QA person edits `test-cases.md` directly — check the `[ ]` box on each case they accept (`[x]`), tweak
steps/expected, add missing cases, remove irrelevant ones. Help apply edits they request. Do NOT invent
approval — the human decides.

## Step 3 — Approve (only on explicit confirmation, and only at 100%)
**HARD RULE — every test case must be tick-marked, none BLOCKED.** Approval means the QA person accepts the
WHOLE set. Before stamping approved, confirm EVERY case's checkbox is `[x]` and NO case is marked `BLOCKED`.
If any case is left `[ ]` or `BLOCKED`, the change is NOT ready — make it testable (provide the identities/data
and codegen so it can execute and pass) or drop it from scope; you may NOT approve a set with unchecked or
BLOCKED cases. (The executor and archive enforce this too: a PASS / archive is impossible while any case is
unchecked, BLOCKED, failed, or unexecuted.)

When the QA person confirms AND all cases are `[x]` with none BLOCKED, set the header `status: draft` →
`status: approved` and add `approved-by: <name>  approved-at: <date>` if provided. Never stamp `approved`
without explicit human confirmation, and never while any case is unchecked or BLOCKED.

If they do NOT approve, leave `status: draft` and summarize what they want changed (loop back to qa-generate
or edit here).

## Step 4 — Report
State whether the change is now approved for execution. If approved: "Run `openspec-qa-execute <change>`."
If not: list the outstanding changes.

## Guardrails
- This is a HUMAN gate — never auto-approve. `status: approved` means a person signed off.
- Do not run tests here (that is qa-execute). Do not touch the developer scenario-test lane.
