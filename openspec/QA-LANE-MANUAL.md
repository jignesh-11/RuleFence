# QA Lane — User Manual

**The on-demand, post-archive QA gate of the PDLC.** It generates a human-reviewable test plan for a
change, a QA person approves it, and it executes as black-box Playwright against the running site. It is
**additive to** — never a replacement for — the developer scenario-test lane.

> One-line mental model: **scenario-test proves the spec before archive; the QA lane is the QA sign-off you
> run on demand, adding negatives, boundaries, authorization, regression, and design checks on top.**

---

## 1. What it is (and how it relates to scenario-test)

- **On-demand:** you run the QA commands when you want a QA pass — it is **not** wired into `apply`/`verify`.
  It is designed for the **post-archive** QA sign-off and for re-verifying a change after later development.
- **Black-box + tech-agnostic:** it only drives the running site's UI and hits its API over the wire, so
  the same lane works for any technology, single- or multi-repo. It **never** builds app code or adds
  app-side test hooks.
- **Superset by reuse, not duplication:** the QA plan lists **every** case — including the spec's functional
  scenarios — so QA reviews complete coverage. But scenarios the scenario-test lane already runs are tagged
  `@covered-by-scenario-test`: their result is **reused** (credited from the change's `.scenario-test-result`),
  not re-coded. The QA lane then **authors and executes only the incremental cases**: negatives, boundaries,
  cross-role/ownership, regression of the surrounding feature, and design conformance.

## 2. The four commands (the on-demand flow)

Run them in order for a change:

| # | Command (Claude) | What it does |
|---|---|---|
| 1 | `/opsx:qa-generate <change>` | Reads the change spec **and** the source-of-truth spec, derives real QA cases (positive/negative/boundary/auth/regression/design), writes a human-verifiable **`test-cases.md`** + codegen Playwright `.spec.js` files + a manifest. Generation only — nothing runs yet. |
| 2 | `/opsx:qa-verify <change>` | The **human approval gate**. A QA person reviews `test-cases.md`, ticks every case, and the header flips `draft → approved`. Nothing is approved automatically. |
| 3 | `/opsx:qa-execute <change>` | Runs the approved cases against the live site via the enforced runner, which **writes** `.qa-result` and fills each case's execution line. It re-verifies the reused scenarios (re-runs scenario-test fresh) and executes the QA-own specs. |
| 4 | `/opsx:qa-archive <change>` | Finalizes: requires 100% ticked + passed, promotes the specs into the standing **`@regression`** suite, stamps `archived`. |

## 3. One-time setup (any technology)

```
/opsx:test-setup          # choose "Both" or "QA only"
```

Interactive + stack-agnostic: it asks for your **base URL** / optional separate **API URL**, and your
**login** details (a browser opens once so you sign in per role; the password is never handled — a session
is saved and reused). It scaffolds `qa-tests/`, writes the `qa:` config block, installs dependencies, and
runs a smoke check. Capture each named role once with `node qa-tests/capture-session.cjs <role>`.

## 4. The gate (the source of truth)

```
node qa-tests/qa-gate.cjs <change>
```

- It checks the approval gate + manifest, runs the change's codegen specs against `qa.base_url`, and
  **writes** `<change>/.qa-result` (`PASS`/`FAIL:`) plus fills `test-cases.md`. **Never hand-write `.qa-result`.**
- **PASS only when** every declared case is ticked **and** accounted for: QA-own cases executed + passed,
  and reused cases credited by a scenario-test PASS. Any unticked / BLOCKED / failed / unexecuted case ⇒ FAIL.
- **Scope:** the per-change gate runs **all** of a change's cases by default (so the result is archivable —
  archive requires every case executed). `QA_SCOPE=delta-smoke` is an opt-in `@p1`-only quick pass; the broad
  `@p1`/regression scoping is for the standing regression sweep, not the per-change gate.

## 5. What the QA lane adds on top of scenario-test

For each requirement, `qa-generate` enumerates the cases a QA engineer would write and classifies each by the
**fastest black-box mechanism**:

- **API** — a direct HTTP request + assertion (status/body). Best for server behavior, **negatives**,
  **boundaries**, and **authorization** (authenticated vs anonymous / roles). For a truly *anonymous* API
  check, use the shared `anonApiGet('<path>')` helper (a guaranteed-anonymous request) — a browser/request
  context can silently auto-authenticate on some hosts and false-pass.
- **UI** — Playwright drives the real screen. Only for genuine UI behavior.
- **DB-effect** — write via the public API/UI, then read back via the API to assert persistence (black-box;
  never touch the database directly). Data is created and cleaned via the app's own endpoints (own-data pattern).

**Design conformance (UI changes):** when a change touches UI files, `qa-generate` always emits a
`@visual @design` case. It is **depth-layered** by config — the case always runs; `qa.visual.enabled` adds a
deep computed-style + geometry check against tokens, and `qa.visual.ai_diff` adds an advisory AI-vision
semantic diff. Config sets *depth*, never *presence*.

## 6. Re-verification (why the QA lane re-runs scenario-test)

Developers keep changing code after a story is archived. When the QA lane credits a `@covered-by-scenario-test`
case, it **re-runs scenario-test fresh** for that change (config `qa.reuse.scenario_test: rerun`, the default)
rather than trusting a stored file — so a QA PASS always reflects the current code, not a stale verdict. Set
`result` to trust the stored result for speed.

## 7. Config reference (`qa:` block)

```yaml
qa:
  base_url: http://localhost:5001
  api_url:  http://localhost:5001     # optional separate API origin (multi-repo)
  auth:
    mode: interactive                 # sign in once; session saved + reused; password never handled
    probe_path: /Invoices             # a PROTECTED page used to detect signed-in vs not
    sessions: { superadmin: .qa/superadmin.json, nonadmin: .qa/nonadmin.json, norole: .qa/norole.json }
  scope: delta-smoke                  # per-change gate runs ALL cases by default; QA_SCOPE=delta-smoke = opt-in @p1
  workers: 6
  engine: playwright                  # playwright = implemented (assisted|both are spec'd, not built)
  heal:   { locator_fallback: true, mode: source, review: required }   # rule-based self-heal PROPOSALs only
  visual: { enabled: true, ai_diff: false }                            # design-conformance DEPTH
  reuse:  { scenario_test: rerun }                                     # re-run scenario-test for a fresh verdict
```

## 8. Self-healing locators (Zero Silent Commits)

Generated specs prefer `smartLocator` with a ranked candidate list. On selector drift it logs a **source-heal
PROPOSAL** for human review — it re-finds a **moved** element but **never turns a failing assertion green**.
Heals are proposals until a human approves them.

## 9. Per-tool invocation

The **runner + gate are shared** across all AI tools (they live in `qa-tests/`). Only the command *name*
differs by tool:

| Tool | Commands |
|---|---|
| Claude Code | `/opsx:qa-generate` · `/opsx:qa-verify` · `/opsx:qa-execute` · `/opsx:qa-archive` |
| Cursor | `/opsx-qa-generate` · `/opsx-qa-verify` · `/opsx-qa-execute` · `/opsx-qa-archive` |
| OpenCode | `/opsx-qa-generate` · `/opsx-qa-verify` · `/opsx-qa-execute` · `/opsx-qa-archive` |
| Codex | `openspec-qa-generate` · `openspec-qa-verify` · `openspec-qa-execute` · `openspec-qa-archive` skills |

## 10. Troubleshooting

- **`qa-generate` STOPs "no qa: block"** → run `/opsx:test-setup` (QA) to add the `qa:` config block.
- **`qa-execute` FAILs "N cases not executed"** → you ran a smoke scope; the per-change gate needs all cases.
  Run it without `QA_SCOPE` (default is full), or set `QA_SCOPE=full`.
- **An "anonymous" case false-passes** → assert with `anonApiGet('<path>')`, not a Playwright request context
  (which can inherit a session / seamless SSO).
- **A reused case can't be credited** → scenario-test is not PASS for that change; get the scenario-test gate
  green first.
- **Archive blocked** → every case must be ticked, executed, and passed; no BLOCKED cases.

---

**See also:** `SCENARIO-TEST-MANUAL.md` (the pre-archive developer gate), `qa-tests/README.md`,
`qa-tests/PORTABILITY.md`, `qa-tests/ADR-qa-engine.md` (engine + self-heal design), `qa-tests/VISUAL-AI.md`.
