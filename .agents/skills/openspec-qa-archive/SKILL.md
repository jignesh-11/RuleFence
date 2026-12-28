---
name: openspec-qa-archive
description: (BETA, QA lane) Finalize a change's QA run once its test cases have executed green — stamp test-cases.md archived and promote the codegen into the persistent qa-tests regression suite. Requires a real PASS from qa-execute.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

# QA Archive — finalize + promote to the regression suite

Finalize the QA run for a change and fold its cases into the standing regression suite.

## Input
`openspec-qa-archive [change]`. Resolve the change (name → active change → ask).

## Step 1 — Hard gate: 100% tick-marked AND passed
Archive is possible ONLY when EVERY test case is tick-marked and passed. Verify all of:
1. Read `<changeRoot>/.qa-result` — it must be **exactly `PASS`**. Missing / `FAIL:` → STOP:
   "QA is not green — run `openspec-qa-execute <change>` (full scope) until `.qa-result` is PASS." Never hand-edit it.
2. `test-cases.md` header is `status: approved`.
3. **Every** test case checkbox is `[x]` (none `[ ]`), and **no** case is marked `BLOCKED`.
4. **Every** declared TC-ID has an execution line `Status: PASS` (none `FAIL`/`-`).
If ANY of these fails, STOP and list what's outstanding — do NOT archive. (The executor writes `.qa-result = PASS`
only when all four hold, so a genuine PASS already implies 100% tick-marked + executed + passed.)

## Step 2 — Promote to the persistent regression suite
The codegen already lives under `qa-tests/<capability>/`, which **is** the persistent suite — it stays and is
re-run by future `full`/`all-p1` regressions. Ensure each promoted test carries an `@regression` tag (add it to
the test title if missing) so scope filters can select the standing regression set. Keep the `@change-<name>`
tags as provenance.

## Step 3 — Stamp archived
Set `test-cases.md` header `status: approved` → `status: archived` and add `archived-at: <date>` (if provided).
Leave `.qa-result` = PASS as the record.

## Step 4 — Report
Confirm: change QA archived; N test cases now in the `qa-tests/<capability>/` regression suite; how to re-run
the full regression (`cd qa-tests && npx playwright test <capability> --grep @regression`).

## Guardrails
- Never archive while `.qa-result` is missing/FAIL. Never fabricate a PASS.
- Do not touch the developer scenario-test lane.
