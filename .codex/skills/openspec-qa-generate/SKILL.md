---
name: openspec-qa-generate
description: (BETA, QA lane) Generate detailed QA test cases for a change — a human-verifiable test-cases.md plus codegen Playwright specs that execute black-box against the running test site. Reads the change spec AND the source-of-truth spec so a story that touches an existing feature also gets regression cases. Separate from and additive to the developer scenario-test lane.
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
  generatedBy: "1.5.0"
---

<!-- CONFIG-SANITY-GATE -->
## Step 0 — Config sanity gate (run FIRST)
Parse `openspec/config.yaml` (`node .pdlc/config-check.cjs` does it in one step); STOP if it is not valid YAML. Read the `qa:` block (`base_url`, `api_url`, `auth`,
`scope`, `workers`, `evidence`). If there is no `qa:` block, STOP and tell the user to add one (see qa-tests/README.md).

---

# QA Generate — detailed test cases + codegen Playwright

Generate the QA test suite for a change: a **human-verifiable `test-cases.md`** and the **codegen Playwright
`.spec.js` files** that will execute it. This is the **QA lane** — separate from and additive to the developer
`scenario-test` gate. Do NOT modify, author, or run `scenario-test`/`acceptance-tests` here.

## Tech-agnostic + black-box (do not violate)
Execution is BLACK-BOX against the running site at `qa.base_url` / `qa.api_url` — the browser drives the UI and
HTTP hits the API, over the wire. **Never build or edit application code, and never add app-side test-support
endpoints** (that is the dev lane and is stack-specific). Because it only talks to URLs, the same suite works for
ANY technology, single or multi-repo. Data is created/cleaned via the app's OWN public UI/API (own-data pattern).

## Input
`openspec-qa-generate [change]`. Resolve the change like apply/verify do (name → active change → ask if ambiguous).
Announce "Using change: <name>".
**Resolve `<changeRoot>` in EITHER location.** The QA lane is the POST-ARCHIVE sign-off, so the change you are
generating for is normally already archived. Use `openspec/changes/<change>/` when it exists, otherwise
`openspec/changes/archive/<change>/`. Every path below is relative to that `<changeRoot>` - looking only in the
active folder makes an archived change appear to have no spec at all.


## Step 1 — Read the FULL behavior (delta + source of truth)
Test cases must cover the whole feature the story touches, not only the delta:
- Read the change's delta spec(s): `<changeRoot>/specs/**/spec.md`.
- For every capability the change touches, ALSO read the source-of-truth spec `openspec/specs/<cap>/spec.md`
  (locate via the change's specs paths or `openspec list --specs`). Pull **regression** cases from it so a change
  to an existing feature re-verifies the surrounding behavior.
- Record every Requirement + Scenario id — each test case traces back to one.
- **ALSO read what the change actually DID, not just what it specified.** Specs describe intent; these describe
  delivery, and QA cases derived from intent alone miss what shipped:
  - `tasks.md` — what was actually built, and anything explicitly de-scoped.
  - `proposal.md` / `design.md` when present — the decisions and trade-offs, so a case does not contradict one.
  - **the changed-file list** (`git diff --name-only <base>...HEAD`, or the change's diff): it tells you which
    screens, endpoints and modules genuinely moved. A file touched but unmentioned in the spec is exactly where
    an untested regression hides.
  Use these to ADD cases and to scope the regression set — never to weaken an expectation the spec states.

## Step 2 — Derive the test cases (real QA coverage, not just happy path)
For each requirement/scenario enumerate the cases a QA engineer would write:
- positive/functional, **negative**, **boundary/edge**, validation, authorization (authenticated vs anonymous /
  roles), data-isolation, and **regression** of the surrounding spec.
Classify each by the FASTEST black-box mechanism (this is the speed + accuracy lever):
- **API** — a direct HTTP request + assertion (status/body). Use for server behavior, negatives, boundaries.
- **UI** — Playwright drives the real screen. Use ONLY for genuine UI behavior.
- **DB-effect** — write via API/UI then read back via API to assert persistence (black-box; never touch the DB directly).
Assign a priority: **P1** (smoke / critical path), **P2** (important), **P3** (edge).

**COMPLETE INVENTORY + REUSE (do NOT duplicate scenario-test).** test-cases.md is the single place QA reviews
*every* case, so INCLUDE the spec's Gherkin scenarios too — nothing is missed. But the scenarios the developer
`scenario-test` lane already executes are tagged **`@covered-by-scenario-test`**: they stay in the inventory for
QA to review, their result is **REUSED** from `<change>/.scenario-test-result`, and the QA lane does **not** re-run
or re-code them (no `.spec.js`, not in the manifest). QA then *authors and executes only the INCREMENTAL cases* —
negatives, boundaries, cross-role/ownership, regression of the surrounding spec, and design — with advanced depth
added on top. Result: complete, reviewed coverage with zero duplicated effort. (Convergence note: once the QA lane
is proven, these reused scenarios can migrate to run under QA and scenario-test retires — see ADR-qa-engine.md.)

## Step 3 — Write `test-cases.md` (the human-verify artifact)
Write `<changeRoot>/test-cases.md` beginning with `status: draft`, then ONE block per case:
```
- [ ] TC-001 · P1 · UI/Functional · covers: <cap> Requirement "<name>" / Scenario "<name>"
  Preconditions: <state the app must be in and how to reach it via public UI/API>
  Test data: <exact inputs>
  Steps:
    1. <action>
    2. <action>
  Expected: <precise, assertable outcome — status / text / DOM state>
  -- execution --  Status: -  Actual: -  Evidence: -  Duration: -
```
The `[ ]` checkbox is the QA verify gate. Do NOT check them — the QA person approves in `openspec-qa-verify`.

## Step 4 — Codegen the Playwright specs (deterministic; no LLM at run time)
For every test case generate a `@playwright/test` test under `qa-tests/<capability>/<slug>.spec.js`, grounded in
the REAL running site (open the target first and read the actual selectors/endpoints — never guess):
- Write files as `qa-tests/<capability>/<change>__<slug>.spec.js` (the `<change>__` prefix keeps a change's
  cases identifiable within the capability's standing suite).
- Import the harness: `const { test, expect } = require('../support/fixtures');`
- One test per case; the **title MUST start with the TC-ID** so results map back to `test-cases.md`, e.g.
  `test('TC-001 user saves a note @p1 @ui @change-<change> @req-note-panel', async ({ page }) => { ... })`.
- REUSED cases get NO spec: a `@covered-by-scenario-test` case is credited from scenario-test's result — do NOT
  write a `.spec.js` for it or list it in the manifest. Only QA-own (incremental) cases become specs.
- Tags in the title drive scope filtering: priority `@p1|@p2|@p3`, mechanism `@ui|@api|@db`, `@change-<change>`
  (this change's cases), `@regression` for source-spec regression cases, and `@req-<slug>` for the requirement.
- Use ONLY the fixtures — never hard-code URLs: `page` (authenticated), `api` (authed APIRequestContext at
  `api_url`), `baseUrl`, `apiUrl`.
- SHARED HELPERS (do not re-implement): `const { authedPage, anonPage, anonApiGet } = require('../support/browser');`
  for per-role / anonymous contexts (`authedPage(browser, '<role>')`, roles from `qa.auth.sessions`). For an
  **authorization-boundary API case, assert with `anonApiGet('<path>')`** (guaranteed-anonymous Node fetch) — do
  NOT use a Playwright request context for "anonymous", as it can inherit config storageState or a host's seamless
  SSO and silently run authenticated (false-pass). App-specific integration (e.g. an impersonation hook) stays in
  `support/identities.js` and is imported only where needed.
- SELF-HEALING LOCATORS: prefer `const { smartLocator } = require('../support/heal');` with a ranked candidate
  list `[{how:'testid'...},{how:'role'...},{how:'css'...}]` (most-stable first). On selector drift it logs a
  source-heal PROPOSAL for human review — it never turns a failing assertion green (see ADR-qa-engine.md).
- DESIGN CONFORMANCE (UI changes): if the change touches UI files — auto-detect with `classifyPaths` from
  `../support/ui-change` on the change's diff (.cshtml/.razor/.jsx/.tsx/.vue/.css/…) — ALWAYS emit an `@visual @design`
  case. Make it LAYERED so config controls DEPTH, not presence (`const qa = require('../support/qa-config').loadQaConfig()`):
  * BASE (always): assert the component renders + shows its content.
  * DEEP (`if (qa.visual.enabled)`): `../support/design` `assertStyles` against tokens + geometry
    (`assertVerticallyCentered`/`assertGap`/`assertAlignedLeft`). Tokens in `<capability>/design/<component>.tokens.json`
    (seed from the live render; replace with Figma Dev Mode / variables when available).
  * AI-VISION (`if (qa.visual.ai_diff)`): `../support/visual` `captureComponent` for the advisory semantic diff.
  The case runs at every depth — never skipped — so coverage is constant and only rigor scales with config.
- ACCURACY: use role/text/test-id locators (`getByRole`/`getByText`/`getByTestId`) and web-first assertions
  (`await expect(locator).toHaveText(...)`) — never fixed sleeps, never brittle nth-child CSS.
- DATA is black-box + self-cleaning: create the state each case needs via the public API/UI and remove it after.
- **NEVER emit an assertion that can pass over ZERO elements.** Before any assertion derived from a collection
  (`evaluateAll`, `all()`, `allTextContents`, or a `toEqual([])` / `toHaveLength(0)` check), FIRST prove the
  collection is non-empty:
  ```js
  const { assertNonEmpty } = require('../support/heal');
  const rows = await assertNonEmpty(page.locator(ACTIONS), 'action strips');   // throws if 0, retries for the data
  const unlabelled = await page.locator(ACTIONS).evaluateAll(/* ... */);
  expect(unlabelled).toEqual([]);
  ```
  Without the guard, a page that never loaded yields 0 elements, `flatMap` over nothing returns `[]`, `[]` equals
  `[]`, and the case is recorded **PASS having inspected nothing** — checking an empty room for broken chairs and
  reporting none. The enforced gate REJECTS specs that do this; if an empty result is genuinely the expectation,
  say so with a `qa-allow-empty:<reason>` comment in the spec file.
- **Do NOT run the tests and do NOT write any result here — generation only.**

## Step 4b — Write the manifest (so the runner can scope to this change)
Write `<changeRoot>/.qa-manifest.json`:
```json
{ "change": "<change>", "capabilities": ["<cap>"],
  "specs": ["<capability>/<change>__<slug>.spec.js"],   // paths RELATIVE to qa-tests/
  "tests": [ { "tcid": "TC-001", "title": "...", "tags": ["@p1","@ui"], "file": "<capability>/<change>__<slug>.spec.js" } ] }
```
`qa-execute` reads this to run exactly this change's spec files.

## Step 5 — Report
List the cases by requirement × mechanism × priority, the files written, and tell the user:
"Review + approve with `openspec-qa-verify <change>`, then run `openspec-qa-execute <change>`."

## Generic + all tools
No project-specific logic. Execution is Playwright against the configured URLs, so it is tech-agnostic (single or
multi-repo). This file is prose every AI tool reads; the runner is the `qa-tests/` `@playwright/test` project.
