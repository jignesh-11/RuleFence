---
name: openspec-qa-execute
description: (BETA, QA lane) Execute the approved QA test cases for a change against the running test site via the enforced qa-gate runner. The runner writes the verdict (.qa-result) and fills results back into test-cases.md — never hand-write them. Black-box, tech-agnostic.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- CONFIG-SANITY-GATE -->
## Step 0 — Config sanity gate (run FIRST)
Parse `openspec/config.yaml` (`node .pdlc/config-check.cjs` does it in one step); STOP if it is not valid YAML. Read the `qa:` block (`base_url`, `api_url`, `scope`).

---

# QA Execute — run the approved cases, enforced

Execute the change's **approved** QA test cases against the **running** test site. The result is produced by the
runner, not by you.

## Preconditions
- The test site is running and reachable at `qa.base_url` (the QA person keeps the app up). If it is not
  reachable, STOP and ask them to start it — do NOT build it (QA is black-box; it never builds app code).
- `test-cases.md` is `status: approved` (from `openspec-qa-verify`) — the runner enforces this and will FAIL otherwise.
- `qa-tests/` deps are installed (`cd qa-tests && npm install`, one-time).

## Step 1 — Run the enforced gate (it writes the result, you do not)
```bash
node qa-tests/qa-gate.cjs <change>
```
The runner: checks the approval gate + manifest, runs **ALL of this change's** codegen Playwright tests by
default (so the result is archivable — archive requires every case executed); a quick `@p1`-only pass is opt-in
via `QA_SCOPE=delta-smoke`/`all-p1`. It runs against `qa.base_url`, and **writes**
`<changeRoot>/.qa-result` (`PASS`/`FAIL:`) plus fills each test case's execution line in `test-cases.md`.
- Auth — two modes:
  - **Stored sessions (default):** capture each role once (`node qa-tests/capture-session.cjs <role>`), reused
    across runs; re-capture when a session expires. Fast + repeatable.
  - **Interactive (fresh login each run, nothing stored):** set `QA_INTERACTIVE_ROLES=superadmin,nonadmin,norole`
    (or `default`). The runner opens a browser and asks the QA person to sign in as each role at run start, runs,
    then DISCARDS the sessions (set `QA_KEEP_SESSIONS=1` to keep). No stored-session expiry to manage, but each
    run needs a person to sign in, so it can't run unattended/CI. Multi-role features still need the distinct
    accounts to exist — the login mode does not change which accounts are required.
  - The tool never sees or types a password in either mode.
- You MUST NOT create or edit `.qa-result` yourself — hand-writing it is the fake-green this gate prevents.

## Step 2 — The outcome is the runner's exit code
- Exit 0 → PASS: every executed case passed. Report the totals + wall-clock; point to `playwright-report/` and
  the filled `test-cases.md`.
- Exit 1 → FAIL: read the `FAIL:` reasons. A failure is either:
  - a **real product defect** → report it (it is a genuine QA finding; do not weaken the test to hide it), or
  - a **test-case/selector/data issue** → fix the codegen `.spec.js` (real locator/endpoint/data), or fix the
    `test-cases.md` if the case itself was wrong, then re-run. Never retry-until-green or fake a pass.

## Step 3 — Report
Print the per-case pass/fail table (from the filled `test-cases.md`), totals, wall-clock, and evidence paths.
If PASS and the QA person wants to finalize: "Run `openspec-qa-archive <change>`."

## Guardrails
- Black-box + tech-agnostic: only talk to the configured URLs; never build or modify app code; never add
  app-side test hooks.
- Do not touch the developer scenario-test lane.
