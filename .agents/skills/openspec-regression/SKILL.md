---
name: openspec-regression
description: Regression — re-run BOTH test lanes across every archived story, app booted once.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

# Regression — re-run BOTH test lanes across every archived story, app booted once

Run the standing regression so a developer's later change can't silently break an earlier story. This is the
CUMULATIVE gate: after sprint 2 it re-runs sprint 1 + sprint 2 (all archived stories), because the risk is new
code breaking old features. It boots the app once, runs the scenario-test acceptance suite AND the QA
`@regression` suite against the same app, and writes ONE aggregated verdict.

<!-- REGRESSION-CONFIG-STEP -->
## Step 0 — Read the app lifecycle from config (run FIRST)

`regression.cjs` is tech-agnostic and holds **no** stack assumptions — it takes the whole app lifecycle from
`openspec/config.yaml`. Read the `acceptance:` block and export these before invoking it:

- **`base_url`** → `ACCEPTANCE_BASE_URL` — where both lanes point.
- **`services`** (any stack, multi-service) → JSON-encode the list and export as **`ACCEPTANCE_SERVICES`**.
  Each item is `{name, cwd, run, watch?, build?, health_url}`; the runner starts, health-waits and stops each one
  in declaration order, so Node / Python / Java / .NET / separate API + frontend all work.
- **`app_csproj`** (single .NET app only, used when `services` is absent) → **`ACCEPTANCE_APP_CSPROJ`**.

If **neither** `services` **nor** `app_csproj` is set → **STOP** and tell the user to run `/opsx:test-setup`.
The runner cannot guess how to build or start the app; there is deliberately no default project path, because a
hardcoded one would boot the wrong thing on every other project. The runner fails with the same message.

The runner OWNS the app for the whole run — it builds fresh, boots once, shares that instance across both lanes,
and tears it down at the end. The IDE must therefore not be holding the build output.

---

## Command
```bash
node regression.cjs [--scope full|smoke] [--change <name>]
```
- `--scope full` (default): every scenario-test scenario across every archived story + every QA `@regression`
  case. Use post-sprint / nightly / pre-release.
- `--scope smoke`: `@p1` only in both lanes. Use as the fast PR / merge gate. (Tag P1 scenarios/cases `@p1`.)
- `--change <name>`: scope to ONE story's synced spec + its `@change-<name>` QA cases — a targeted re-verify.

## What it does
1. **Boots the app once** — the acceptance suite runs with `ACCEPTANCE_MANAGE_APP=1` (fresh build, then leaves the
   app running). This tests the LATEST code (the point of regression) and fixes the old lane-coordination bug
   where a scenario re-run tore the app down before the QA part.
2. **scenario-test** — extracts every synced spec (`openspec/specs/**`) to features and runs cucumber. Archived
   stories' scenarios live in `openspec/specs/`, so they re-run here forever — nothing is re-coded.
3. **QA** — runs `qa-tests` filtered by `@regression` (all stories' QA-incremental cases) against the same app.
4. **Aggregates** — PASS only when BOTH lanes pass. Writes `<repo>/.regression-result` = `PASS` | `FAIL: <lanes>`
   and exits non-zero on FAIL (so CI blocks the merge / release).

## When to run what (the tiers)
| When | Command | Covers |
|---|---|---|
| Per story (in-sprint) | `openspec-scenario-test <change>` + `openspec-qa-execute <change>` | just that story (dev + QA gates) |
| Every PR / merge | `node regression.cjs --scope smoke` | `@p1` across ALL stories (fast) |
| After a sprint / nightly / pre-release | `node regression.cjs --scope full` | EVERY archived story, both lanes |

## Preconditions
- The IDE must NOT be holding the build output (close Visual Studio, or run in CI) — the runner builds the app.
- A valid captured auth session for each lane: `acceptance-tests/.auth/state.json` and a `qa-tests/.qa/*.json`
  role session (both git-ignored; re-capture if the SSO session has expired).
- The app's database is reachable.

## Notes
- Growth is automatic: each `openspec-archive-change` syncs the story's spec into `openspec/specs/` and its QA specs stay in
  `qa-tests/@regression`, so the standing suites accumulate — "run all N stories" is just running this command.
- Convergence (see qa-tests/ADR-qa-engine.md): once the QA lane is proven as the automated dev gate, the scenario
  scenarios can migrate under it and this runner collapses to a single engine; today it orchestrates both.
