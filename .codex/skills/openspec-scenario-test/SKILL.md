---
name: openspec-scenario-test
description: '(BETA) Execute EVERY Gherkin scenario in a spec by the fastest fitting mechanism — real browser for UI behavior, direct function/endpoint calls with dummy data for logic — and report per-scenario what was tried and the outcome. Coverage is mandatory: a scenario that cannot be executed is a FAIL, never "documented".'
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- CONFIG-SANITY-GATE -->
## Step 0 — Config sanity gate (run FIRST)
Parse `openspec/config.yaml` (`node .pdlc/config-check.cjs` does it in one step); STOP if it is not valid YAML or any `rules:`/`code-review:` item is a `key: value` map (unquoted colon). Only then continue.

---

# Scenario Test — execute every scenario, fastest mechanism, full coverage

Turn a spec's Gherkin scenarios from *documentation* into *executed tests*. For each scenario, pick the
**fastest mechanism that actually proves it**, run it against the real system, and record the result.
**Every scenario gets a verdict — never "skipped/documented".**

## Hard rule — gated on `features.scenario_test`
This command only runs when `openspec/config.yaml` has **`features.scenario_test: true`** (or, for backward
compatibility, `features.browser: true`). If neither is set → STOP:
`⛔ scenario-test requires features.scenario_test: true. Enable it and re-run.`
It does **not** require `features.browser` — it brings its own browser runner (Playwright) for `@browser`
scenarios. `features.browser` governs only the legacy acceptance gate.

## Run configuration (from `openspec/config.yaml` `acceptance:`)
Read these before running and pass them to the runner:
- **`base_url`** → the app to test (e.g. `http://localhost:5001`). ATTACH to it; never rebuild.
- **`headed`** → `true`: set **`ACCEPTANCE_HEADED=1`** to open a **visible** browser so the user can watch;
  `false`/absent: headless (fast, default). (`ACCEPTANCE_HEADED` avoids the `--world-parameters` quoting mess.)
- **`slowmo_ms`** → for a headed run, set `ACCEPTANCE_SLOWMO=<ms>` so each action is easy to follow.
- **`runner_dir`** → where the suite runs (default `acceptance-tests/`).
- **`manage_app`** → if `true`, set `ACCEPTANCE_MANAGE_APP=1`: the harness STARTS + RUNS the app itself
  (and rebuilds + restarts it when up), so no manual IDE rebuild is needed in the fix loop. Requires the app
  is NOT run by an IDE that locks the build output (the harness owns the service ports). If `false`, the
  harness attaches to a running app and never builds. Fast-loop values: `attach` (reuse the running app, no
  rebuild) and `watch` (start with the service's `watch`/HMR command for hot reload).
- **`services`** (TECH-AGNOSTIC, MULTI-SERVICE) → if present, JSON-encode the list and pass it as env
  `ACCEPTANCE_SERVICES` so the harness starts/waits/stops EACH service by its own command (works for any
  stack — Node/Python/Java/.NET, separate API + frontend). Each item: `{name, cwd, run, watch?, build?, health_url}`.
  `base_url` is the browser target (usually the frontend service).
- **`app_csproj`** (single .NET app only, used when `services` is ABSENT) → pass it as env
  **`ACCEPTANCE_APP_CSPROJ`**. There is no default project path — a hardcoded one would boot the wrong thing
  on every other project. If NEITHER `services` NOR `app_csproj` is set, STOP and tell the user to run
  `/opsx:test-setup`; the harness fails with the same message rather than guessing.

## Input
`openspec-scenario-test [change-or-spec]`. Resolve the target spec file(s):
- a change name → its `specs/**/spec.md`;
- a capability name → `openspec/specs/<name>/spec.md`;
- none → infer the active change, else ask which spec.

## Step 1 — Read every scenario
Parse the target `spec.md`. Build the complete list of `#### Scenario:`/`Scenario Outline:` (expand Outlines
by their `Examples` rows). **This list is the coverage contract** — the run must produce a verdict for each.

## Step 2 — Classify each scenario (the differentiation)
Read each scenario's Given/When/Then and the surrounding requirement, and pick ONE mechanism:

| Signal in the scenario | Mechanism | How it runs |
|---|---|---|
| Renders / visible / hidden / clicks / grid / filter-in-UI / navigation / a screen | **BROWSER** (`@browser`) | Playwright against the running app (or `file://` page), reusing the auth session |
| Pure computation / business rule / transform / validation / grouping / date math / "returns/sends/computes" — no screen | **FUNCTION** (`@logic`) | Call the real function/method (or its HTTP endpoint) with **dummy/synthetic data** matching Given/When; assert Then. Prefer the running app's endpoint (no build) or the project's test runner for a pure function |
| Request/response/status/redirect/API on the server | **HTTP** | Fetch the route with dummy data; assert status/body |
| Persist add/edit/delete | **FUNCTION + DB** | Do the action (HTTP/UI), then assert DB state; roll back (transaction) or clean up |

Record the chosen mechanism + a one-line reason for each scenario. If a scenario is genuinely un-automatable
(pure human judgement / external side-effect with no capture), mark it `BLOCKED: <reason>` — that is a coverage
gap to surface, **not** a silent pass.

## Step 3 — Execute, fastest-first, in parallel (SPEED IS MANDATORY)
Speed rules — a slow suite is a failed suite:
- **Function/HTTP before browser.** Function calls and HTTP are milliseconds; a browser step is seconds. Only
  use the browser for genuinely client-rendered behavior.
- **One browser, reused** for the whole run (launch once) + **reuse the auth session** — never a browser per scenario.
- **Run in parallel** (`--parallel` for the browser suite; run the function/HTTP tests concurrently).
- **Attach to the already-running app** (never rebuild).
- **No fixed sleeps** — explicit waits only.
- **Ground every selector in the REAL running app FIRST.** Open the target page (one batched probe) and read the ACTUAL ids/classes/endpoint before authoring — never guess or hedge with `#a, [data-testid=b]`. A wrong/absent selector makes Playwright wait its FULL timeout on every step, turning a 1-min suite into a 10-min crawl.
- **Ensure test DATA for data-dependent scenarios.** A grid/list scenario needs rows. If the target is EMPTY for the test session's user (e.g. a "My X" grid filtered to the signed-in user who has no records), that is a **setup gap to fix, not a wait to endure**: seed deterministic rows for that exact user, or steer the scenario to a populated state (e.g. clear the owner/"Me" filter) BEFORE asserting. Never let an empty result sit through timeouts.
- **Fail fast.** Cap waits low (a few seconds, not 30–45s; set a low default action timeout) so a missing selector or empty data surfaces in seconds. The suite must be minutes, never tens of minutes.

For each scenario, author the minimal test for its mechanism and run it:
- FUNCTION/@logic → a focused test that imports/calls the real function with dummy inputs derived from Given/When and asserts Then (project's fast test runner, or a direct call).
- BROWSER/@browser → a cucumber step + Page Object driving the running app.
- HTTP → a request + assertion.

## Step 4 — Run the ENFORCED gate (the machine writes the result, not you)
**You do NOT write `.scenario-test-result` or `.scenario-test-report.md` by hand.** Those files are produced by the
gate script, from a real cucumber run. Hand-authoring them is the "fake green" this command exists to stop.

Run the gate for the change:
```bash
node acceptance-tests/scenario-gate.cjs <change>
```
(Pass `ACCEPTANCE_BASE_URL` / `ACCEPTANCE_MANAGE_APP` / `ACCEPTANCE_HEADED` env as configured — see Run configuration.)

The script does the real work and is the single source of truth:
- runs `extract.cjs`, confirms this change produced a `.feature`, then **executes cucumber against only this
  change's scenarios**, capturing the actual JSON;
- **writes** `<changeRoot>/.scenario-test-result` (exactly `PASS` or `FAIL: <reasons>`) and
  `<changeRoot>/.scenario-test-report.md` (per-scenario table) from that run;
- **exits 0 only when** every declared `#### Scenario:` executed and passed — 0 failed, 0 undefined (missing glue),
  0 pending (hollow/TODO glue), 0 ambiguous — **and every `@browser` scenario actually ran in the browser and
  passed**. Anything else exits 1.

**The command's outcome is the script's exit code.** Report PASS only when the script exits 0. Never override,
edit, or re-write the files it produced. If the script exits 1, read its `FAIL:` reasons and fix the ROOT cause
(missing glue → author it; undefined/pending steps → implement real asserts; failing scenario → fix the code or the
selector/wait), then re-run the script. Never weaken an assertion or retry-until-green.

**Fix loop (faster re-runs).** After a FAIL, fix the cause, then re-run only what failed: `node acceptance-tests/scenario-gate.cjs <change> --only failed` (or `--only "<scenario name>"`). It keeps a running app attached and rebuilds it only when the app source changed since the harness booted it. A partial run never writes PASS: exit 3 means every re-run scenario passed, 1 means some still fail, 2 means there is no earlier full run to compare with. Finish with ONE full run without `--only`; only its exit 0 is the outcome of this command.

**Common `FAIL:` reasons and what they mean:**
- *"spec declares 0 scenarios in the required `#### Scenario:` format"* → the spec's scenarios use the wrong heading;
  reformat them to `#### Scenario:` with `@`-tags on the line immediately before and steps in a ```gherkin fence.
- *"only N of M declared scenarios executed"* → glue is missing for some scenarios; author it.
- *"undefined step(s) — glue not written"* / *"pending step(s) — hollow/TODO glue"* → implement the step with a real
  `assert`/`expect`.
- *"browser testing incomplete: X of Y @browser scenarios passed"* → the change is NOT deliverable until every
  `@browser` scenario runs in a real browser and passes.

## Step 5 — Report to the user
Print the per-scenario table, the totals (`X/X passed`), and the wall-clock time. If anything is FAIL/BLOCKED,
name it and how to fix. Keep `.scenario-test-report.md` as durable evidence.

## Generic + all tools
- No project logic here: mechanisms use standard tools (the acceptance runner for browser/HTTP; the project's
  test runner or an endpoint for functions). Behaviour is driven by `openspec/config.yaml` `acceptance:` + `features.browser`.
- This file is prose every AI tool reads; the runner is a CLI. Ships identically across adapters.
