---
name: openspec-test-setup
description: Test Lanes Setup — stand up scenario-test + QA in any project (the orbit-setup analog).
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

# Test Lanes Setup — stand up scenario-test + QA in any project (the orbit-setup analog)

Configure BOTH PDLC test lanes for a project interactively, so a new repo goes from nothing to a working
`scenario-test` (developer gate) + QA lane (post-archive QA) with a few answers. Tech-agnostic: the lanes are
black-box against a running URL, so any stack works (React/Next/Blazor/PHP/Magento/.NET/Node/Python/Java…).

The user's whole job is to answer a few questions, capture one login, and run the smoke check.

## Precondition
`openspec/config.yaml` must exist (PDLC installed). If not, tell the user to install the PDLC first and STOP.

## Step 1 — Ask what to set up
Use **AskUserQuestion**: "Set up which test lanes?" → `Both (recommended)` / `scenario-test only` / `QA only`.
Then collect (accept together if given; else prompt). Do NOT proceed without at least `base_url`:
- **base_url** — the running app the tests point at (e.g. `http://localhost:3000`). Browser + HTTP both use this.
- **api_url** — optional separate API origin (multi-repo). Defaults to `base_url`.
- **start command(s)** — how to boot the app when it is down, per service (e.g. `npm run dev`, `dotnet run`,
  `php artisan serve`, `python manage.py runserver`). If the app is always run manually/by an IDE, choose ATTACH
  (no start command — the harness only waits for the URL to be up).
- **auth** — does the app need login? If yes, the mode is **interactive** (a browser opens, the user signs in once,
  the session is saved; the password is NEVER handled). Also ask for a **probe_path**: a PROTECTED page used to
  detect signed-in vs not (e.g. `/dashboard`, `/invoices`). If the app is fully public, auth can be omitted.
- **auth.ready_selector — ASK FOR THIS; it matters most for a SPA.** A CSS selector that exists ONLY when the user
  is signed in AND the app has rendered (e.g. `[data-testid=user-menu]`). Without it the harness must guess from
  the URL, and for Angular/React/Vue that guess runs BEFORE the framework boots, before the router runs and before
  the auth guard redirects — so it concludes "signed in" while nothing has rendered. Accept **auth.ready_url** (a
  substring of a signed-in URL) as the alternative. Write whichever you get into the `acceptance.auth` block.
- **auth.signed_out_contains** — only if the app does NOT use Microsoft SSO. Comma-separated markers meaning "not
  signed in" (e.g. `/login,/account/login`). The default covers Entra plus common self-hosted paths; never leave
  another product's login flow in place for a project that has its own.

## Step 2 — Install the generic lane files (COPY them; do not re-author them)

**The harness ships with PDLC.** Since v3.6.1 the installed payload contains the runners and their support
files under `acceptance-tests/` and `qa-tests/`, plus `regression.cjs`. **Copy them into the project.** Do not
write them from this list.

> This instruction used to read "create the runner + support scaffolding from the PDLC templates" and then
> list ~25 files. **No templates directory ever existed**, so in practice the agent wrote all of them from a
> bullet list — which meant the scripts whose entire purpose is that *the agent does not write the verdict*
> were themselves written by an agent, differently, in every project. Every harness fix stayed where it was
> made. Re-authoring them now re-creates that problem: a `--tags` quoting bug that let only the first bug of a
> batch run, an `auth:` block that parsed as inert, a capture script that hung forever unattended — all of
> them shipped fixes you would be throwing away.

If a file listed below is genuinely missing from the payload, say so plainly and stop — do not silently
substitute your own version of a gate.

Copy ONLY the generic, app-agnostic parts; never carry over another project's feature step-definitions,
selectors, Page Objects, or stack defaults. The payload is already filtered this way — it contains
`step_definitions/http.steps.js` and `common.steps.js` and nothing else from that directory.

**scenario-test (`acceptance-tests/`)** — if selected:
- `scenario-gate.cjs`, `extract.cjs`, `cucumber.cjs`, `package.json` (cucumber + Playwright + cheerio + glob).
- `support/hooks.js` (shared browser/context/page; Before runs for ALL scenarios so `@http`/`@logic` steps get
  `this.page.request`), `support/app-server.js` (start/attach/stop per `services`), `auth-setup.js` (interactive
  capture).
- `step_definitions/http.steps.js` (GENERIC HTTP steps). Do NOT create feature step files — the developer writes
  those for their own Gherkin as features are specced.

**QA lane (`qa-tests/`)** — if selected:
- `qa-gate.cjs`, `playwright.config.js`, `package.json` (@playwright/test), `.gitignore` (`node_modules/`, `.qa/`,
  `reports/`, `playwright-report/`, `test-results/`).
- `support/` : `qa-config.js`, `fixtures.js`, `global-setup.js`, `capture.js`, `browser.js`, `heal.js`,
  `design.js`, `visual.js`, `ui-change.js`. `capture-session.cjs`, `capture-roles.cjs`, `smoke/health.spec.js`.
- Docs: `README.md`, `PORTABILITY.md`, `ADR-qa-engine.md`, `VISUAL-AI.md`.
- Do NOT copy `support/identities.js` or any impersonation-hook code — that is app-specific (Step 5, optional).

## Step 3 — Write the config blocks (merge; never clobber other keys)
In `openspec/config.yaml`, add the blocks for the selected lanes, preserving every other key/comment.

**`acceptance:`** (scenario-test) — set `stack: javascript`, `base_url`, `runner_dir: acceptance-tests`,
`browser_tag: "@browser"`, `headed: false`, and `manage_app`/`services` from the start command(s) collected
(ATTACH → `manage_app: false`; a start command → a `services` entry with that command + a readiness URL). Omit the
.NET default — write the project's actual services.

**`qa:`** — set `base_url`, `api_url`, `auth.mode: interactive`, `auth.probe_path`, `auth.sessions`
(default + any named roles), `scope` (the per-change qa-gate runs ALL of a change's cases by default so its
result is archivable; `scope`/`QA_SCOPE=delta-smoke` is an opt-in `@p1` quick pass / regression-sweep knob),
`workers`, plus the standard `engine`/`ai`/`heal`/`visual`/`reuse` blocks (defaults). See an existing `qa:` block
for the exact shape.

## Step 4 — Install dependencies
Run `npm install` in each selected lane's dir (`acceptance-tests/` and/or `qa-tests/`). Report failures; do not
fake success.

## Step 5 — Auth capture + (optional) impersonation hook
- If auth is needed: guide the interactive capture — scenario-test: `node acceptance-tests/auth-setup.js`; QA:
  `node qa-tests/capture-session.cjs <role>` (repeat per role for multi-identity tests). The user signs in; the
  session saves; the password is never handled.
- **Optional impersonation hook** (QA multi-role from one login): only if the user controls the app code AND wants
  it. Explain it must be **Development-only** (return 404 elsewhere), and scaffold a stub appropriate to the stack
  (a dev-only route/controller that sets the acting user + clears role caches). Never enable it in production.

## Step 6 — Verify wiring (prove it, don't assume)

A lane counts as configured only when it has run something that would **fail if the setup were wrong**. All
three checks below are required; reporting 1 alone is how a lane gets declared ready and then falls over on
the first real change.

**1. Reachability**
`cd qa-tests && QA_AUTH_MODE=none npx playwright test smoke --reporter=line` — the smoke test must reach
`base_url`. scenario-test: extract a trivial spec and run `node acceptance-tests/scenario-gate.cjs <change>` on
a change that has a `#### Scenario:`, or confirm `extract.cjs` runs clean.

> On its own this proves the URL answers and **nothing else**. `QA_AUTH_MODE=none` explicitly switches auth
> off, so it passes cheerfully while the captured session is signed out or absent. Do not report "configured"
> on the strength of it.

**2. Authentication — the check that was missing**
Make ONE request to a protected path (`auth.probe_path`) **using the captured session**, and assert it comes
back signed in rather than redirected to the identity provider. If it redirects, the lane is NOT configured:
say so plainly and stop. A signed-out `state.json` is the single most common reason a "configured" lane fails
later, and it is invisible to check 1.

**3. Executability — can this project's scenarios actually run?**
The scaffold ships one generic HTTP step file and no database driver, so a typical back-end scenario cannot
execute at all. Setting `features.scenario_test: true` makes that gate **mandatory**, which means the first
change to use it is ambushed by a few hundred lines of unplanned infrastructure work. Either author the missing
pieces now, or state exactly which scenario shapes are not yet executable and leave the flag off until they
are. **Never hand over a mandatory gate that cannot run.**

- Report exactly what passed/failed, per check. Never merge them into one "smoke passed".

### One sign-in can serve both lanes (say which you chose)

The lanes each store a Playwright storage state, and they can be **the same file**: point `qa.auth.state_path`
at the scenario lane's session (`acceptance-tests/.auth/state.json`) and a single capture serves both. Nothing
in the config hints at this, and the blocks in Step 3 read as though two separate logins are required — which
is what a reader assumes, and what costs them a second sign-in. State in the summary which arrangement you
configured.

### Both capture scripts are non-interactive-safe — do not re-introduce a stdin wait

`acceptance-tests/auth-setup.js` and `qa-tests/capture-session.cjs` both detect a non-interactive run (no TTY,
`CI`, or `ACCEPTANCE_NON_INTERACTIVE`/`QA_NON_INTERACTIVE`) and exit immediately with the reason. They also
refuse to overwrite an existing session file unless a sign-in actually completed. Both behaviours are load
bearing: an earlier `auth-setup.js` blocked on `process.stdin.once('data')` with no TTY check — and this
command documented that exact invocation — so any CI, scheduled or agent-driven run followed the documented
path into an indefinite hang. The QA script then had the mirror-image bug: it saved storage state
unconditionally, overwriting a good session with a signed-out one whenever the wait timed out.

## Step 7 — Report
Confirm which lanes are configured, the config blocks written, deps installed, auth captured, smoke result. Then:
> Test lanes configured. Write your feature Gherkin in specs (`#### Scenario:`) and step-definitions for your app;
> the developer gate runs via `openspec-scenario-test`, and the QA lane via `openspec-qa-generate → openspec-qa-verify →
> openspec-qa-execute → openspec-qa-archive`. See qa-tests/PORTABILITY.md.

## Guardrails
- Tech-agnostic: never hardcode a stack, port, or another project's selectors/steps into the scaffold.
- Merge config — never overwrite existing `acceptance:`/`qa:` keys or other blocks.
- Interactive auth only — NEVER handle or store passwords; the harness saves a session, not credentials.
- The impersonation hook is optional and Development-only; never ship it enabled.
- Do not fabricate a passing smoke check — run it and report the real result.
