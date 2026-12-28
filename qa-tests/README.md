# QA lane (BETA)

Detailed **QA test cases** for the PDLC — generated from the spec, verified by a human, then executed as
**codegen Playwright** against a **running test site**. Black-box, so it works for **any stack** (single or
multi-repo). Separate from the developer `scenario-test` lane (which lives in `acceptance-tests/`).

## Lifecycle (mirrors the dev PDLC)
| Command | Does |
|---|---|
| `/opsx:qa-generate <change>` | reads the change's delta spec **+** the source-of-truth spec → writes `test-cases.md` + codegen `.spec.js` |
| `/opsx:qa-verify <change>` | QA reviews/edits/approves `test-cases.md` (checkboxes) — **execute is blocked until approved** |
| `/opsx:qa-execute <change>` | runs the approved suite against `qa.base_url`, records pass/fail + evidence, writes `.qa-result` |
| `/opsx:qa-archive <change>` | promotes the cases into the `qa/<capability>/` regression suite |

## One-time setup
```bash
cd qa-tests
npm install            # installs @playwright/test + chromium
```

## Config
All behavior comes from the `qa:` block in `openspec/config.yaml`:
- `base_url` / `api_url` — the running site to test (keep the app running on localhost).
- `auth.mode: interactive` — on the first run a browser opens; **you sign in**; the session is saved to
  `.qa/state.json` and reused. The tool never sees your password. (`ready_url_contains` / `ready_selector`
  optionally make the "signed-in" detection precise.)
- `scope` — `delta-smoke` (default) | `changed-only` | `all-p1` | `full`.
- `workers`, `headed`, `action_timeout_ms`, `evidence`.
- `test_timeout_ms` — whole-test budget, default `30000`. Distinct from `action_timeout_ms`, which bounds a
  single locator or assertion. Raise it when the app needs longer than 30s to reach a testable state
  (this was hardcoded before v3.7, so a slower app could not pass and no config key helped).
  `QA_TEST_TIMEOUT` overrides it for one run.

## Run directly (for debugging)
```bash
cd qa-tests
npx playwright test                 # everything
npx playwright test --grep @p1      # P1 smoke only (fast)
npx playwright test qa-tests/dashboard   # one capability
npm run report                      # open the last HTML report
```

## Why it's fast + accurate
- **No build** — points at an already-running site.
- **No LLM at run time** — Playwright executes deterministically; the LLM only *generates* the cases.
- **API-first** — non-UI cases run as direct HTTP (milliseconds); the browser is used only for real UI behavior.
- **Parallel workers**, one shared sign-in, web-first assertions (auto-retry), no fixed sleeps.
