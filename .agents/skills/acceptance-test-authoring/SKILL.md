---
name: acceptance-test-authoring
description: (BETA) Author and run the hybrid BDD acceptance suite that executes a change's spec.md Gherkin scenarios against the RUNNING app, any stack — HTTP+cheerio by default (server-rendered, deterministic) and real-browser Playwright for @browser-tagged scenarios (DevExtreme grids, clicks, AJAX). Use when writing/adjusting scenarios, step definitions, or Page Objects under acceptance-tests/, or when openspec-verify-change runs the acceptance gate. The green suite is the definition of done.
---

# Acceptance Test Authoring (hybrid BDD — beta)

The acceptance suite in `acceptance-tests/` executes the Gherkin scenarios that live in `spec.md`
files against the **running** app. It is a black-box Node project (cucumber-js), so the app being
C# is irrelevant. Two execution paths, chosen per scenario:

- **default → HTTP + cheerio.** Fast, deterministic: fetch the URL, parse the returned HTML. Use for
  server-rendered assertions (titles, routing, form posts, links, server-produced content).
- **`@browser` tag → Playwright (real Chromium).** Runs client-side JavaScript. Use for anything the
  server does NOT render: UI-framework grids (render/filter/page) such as DevExtreme / Kendo / AG Grid, JS interactions, AJAX-loaded
  content, clicks. `@browser` is deliberately opt-in because a real browser trades some determinism
  for coverage — so tag only what needs it, and always wait for an explicit readiness signal.

## How a spec becomes runnable tests

1. **Author scenarios in the change's `spec.md`** (the `gherkin-authoring` skill produces these):
   structure in Markdown headings, steps inside ` ```gherkin ` fences. Tag a browser scenario by
   putting a line `@browser` immediately above its `#### Scenario:` heading.
2. **Extraction** (`node acceptance-tests/extract.cjs`) turns every `openspec/specs/**/spec.md` and
   every active change delta into `.extracted/**/spec.feature` (archived changes are never extracted).
3. **Step definitions** (`acceptance-tests/step_definitions/`) map each Gherkin line to a function.
   Reuse existing steps; add new ones only for genuinely new phrasing. Keep app interaction inside
   **Page Objects** (`acceptance-tests/support/pages/`), one per screen — HTTP methods and/or browser
   methods. Never regex raw HTML; parse with cheerio (HTTP) or Playwright locators (browser).
4. **Run:** `cd acceptance-tests && npm test` — the hooks **auto-boot** the app (or attach if it is
   already live), run the suite, write `reports/acceptance.html`, and stop only what they started.

## Spec accuracy — coverage + mechanism (enforced, any tech)
`scenario-gate.cjs` runs `check-scenario-mechanism.cjs <change>` and FAILS on either:
- **Coverage** — a `### Requirement` with **no** `#### Scenario` (an untested behavior). Every requirement needs at
  least a happy-path scenario; the QA lane adds negative/boundary/auth depth (complete inventory).
- **Mechanism** — a UI scenario not `@browser` (below). Together these mean: nothing declared ships untested, and
  UI behavior is browser-verified, not shallow HTTP. Black-box, so this holds for any stack (React/Blazor/PHP/…).

## Mechanism accuracy — UI behavior MUST be `@browser` (enforced)
A backend can be correct while the UI widget is broken (data loaded on the wrong event, grid not
reloaded, dialog missing) — an HTTP test would false-green. So **any scenario describing client-side / widget
behavior** (click, double-click, toggle, drag, resize, paste, checkbox, dropdown, dialog/confirm, grid
reload/render, column chooser, pager, "is visible", scheduler) MUST be `@browser`. This is enforced:
`scenario-gate.cjs` runs `check-scenario-mechanism.cjs <change>` and FAILS if a UI scenario is not `@browser`
(escape hatch: tag it `@server-only` for a genuine back-end check). For `@browser` widget scenarios, assert on
the **widget instance state** via your framework's own API (DevExtreme: `dxDataGrid('instance').getVisibleRows()` / `isLoading()`) after the real action —
not the endpoint or a DOM shell. Worked pattern (DevExtreme, adapt to your framework): **acceptance-tests/DEVEXTREME-BROWSER-TESTING.md**.

## Determinism rules for `@browser`
- Wait for an explicit signal (e.g. the widget's own `content ready`, `waitForSelector`, `networkidle`) —
  **never** a fixed `sleep`.
- Prefer stable selectors (ids, `data-*`, role) over brittle CSS/text.
- On failure the hook saves a full-page screenshot to `reports/` — read it before assuming a flake.
- A scenario that only passes intermittently is NOT done; make the wait correct.

## The gate (done = green)
`openspec-verify-change` runs this suite for the change when `features.browser: true`. The change is done ONLY
when every effective-spec scenario passes. Never mark a change complete, and never archive, on red.
A scenario is proven by execution — not asserted.

## Config (`openspec/config.yaml`)
```yaml
features: { browser: true }
acceptance:
  stack: javascript
  app: <your-app>          # optional launch config name
  base_url: http://localhost:5001
  runner_dir: acceptance-tests
  browser_tag: "@browser"
```

## Preconditions
- Node 18+; first run installs deps + Chromium (`npm ci` runs `playwright install chromium`).
- The app's datastore must be reachable (whatever the stack uses).

## Beta scope
JavaScript/cucumber-js runner; two proof scenarios in
`openspec/specs/browser-test-beta/spec.md` (one HTTP, one `@browser`). Shipped for all four AI tools.
Authenticated flows and the git `pre-push` hook come after the beta is validated.
