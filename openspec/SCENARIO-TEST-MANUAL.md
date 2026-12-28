# Scenario-Test Lane — User Manual

**The developer acceptance gate of the PDLC.** Every scenario a change declares in its `spec.md` is
**executed against the running app** and must pass before the change can be verified or archived. It is
the machine-enforced answer to "is the behavior I specced actually true in the running product?"

> One-line mental model: **the green scenario suite IS the definition of done.**

---

## 1. What it is (and is not)

- It **runs the Gherkin scenarios** written in each change's `spec.md` against the **live app**, over the
  wire — HTTP for server-rendered checks, a real browser (Playwright) for `@browser` scenarios.
- It is **black-box**: it only talks to a running URL, so the app's language/stack is irrelevant
  (ASP.NET, React, Blazor, PHP, Node, Django… all work).
- It is the **pre-archive developer gate** — it runs *inside* `apply` and `verify`. (The QA lane is the
  separate, on-demand, post-archive lane — see the QA Lane Manual.)
- It is **not** a unit-test framework and **not** something you hand-write a PASS for. A dedicated gate
  script executes the real suite and writes the verdict itself.

## 2. When it runs (the wiring)

The lane is controlled by one switch in `openspec/config.yaml`:

```yaml
features:
  scenario_test: true   # the scenario-test lane is ON
```

With it **on**, the PDLC wires it automatically — you do not run it by hand in the normal flow:

| Stage | What happens |
|---|---|
| `propose` | `tasks.md` stays **implementation-only** — no "write tests" tasks are generated (the lane owns test authoring + execution). |
| `apply` | After the code is written, `apply` **authors the step-definition glue** for every scenario in the change's `spec.md`, **runs the gate**, and **fixes failures at the root** until green. |
| `verify` | **Re-runs the gate** as a hard, 100%-per-scenario pass requirement. A change cannot get a PASS verify result while any scenario is red or unexecuted. |
| `archive` | Blocked unless `verify` passed (which required the gate green). |

With it **off** (`scenario_test: false` or absent), every stage above **cleanly skips** the lane —
app-liveness checks still run, but no scenarios are authored or executed. There is no half-state.

## 3. One-time setup (any technology)

Run the setup command once per project — it is interactive and stack-agnostic:

```
/opsx:test-setup          # Claude Code
```

It asks you which lanes to set up (choose **Both** or **scenario-test only**), your app's **base URL**,
the **start command** (or ATTACH if an IDE runs the app), and whether the app needs **login** (if so it
opens a browser once for you to sign in — your password is never handled). It then scaffolds
`acceptance-tests/`, writes the `acceptance:` config block, installs dependencies, and runs a smoke check.

After setup, the lane runs itself as part of `apply`/`verify` — **you never invoke it manually in the
normal flow.**

## 4. How a spec becomes runnable tests

1. **Author scenarios in `spec.md`** (the `gherkin-authoring` skill produces these): each under a
   `#### Scenario:` heading with steps in a ` ```gherkin ` fence. Put `@browser` on the line **immediately
   above** the heading for anything that needs a real browser (clicks, grids, AJAX, rendered widgets); add
   `@auth` if the page requires login.
2. **Extraction** turns each `spec.md` into a runnable `.feature`.
3. **Step definitions** (authored by `apply`) map each Gherkin line to code, with all app interaction kept
   inside **Page Objects** — HTTP (cheerio) or browser (Playwright locators). Never regex raw HTML.
4. **The gate runs** the suite against the live app and writes the verdict.

## 5. The gate (the source of truth)

```
node acceptance-tests/scenario-gate.cjs <change>
```

- It **executes** the change's scenarios and **writes** `<change>/.scenario-test-result` (`PASS` or
  `FAIL: …`) and `.scenario-test-report.md` — **you must never hand-write these files.** Hand-authoring a
  PASS is the "fake green" this gate exists to stop.
- A change is **PASS only** when every declared scenario executed and passed (0 failed / 0 undefined /
  0 pending / 0 ambiguous) **and** every `@browser` scenario ran in a real browser and passed.
- Environment overrides: `ACCEPTANCE_BASE_URL`, `ACCEPTANCE_MANAGE_APP` (`attach` = use the running app,
  `1` = rebuild+boot), `ACCEPTANCE_HEADED=1` (watch it run), `ACCEPTANCE_SLOWMO=<ms>`.
- **Fix loop:** `node acceptance-tests/scenario-gate.cjs <change> --only failed` (or `--only "<name>"`) re-runs only the scenarios that did not pass, keeps the running app attached, and rebuilds it only when the app source changed since the harness booted it. It never records PASS (exit 3 = the re-run scenarios passed, 1 = some still fail), so finish with one full run: that is the only run that can record PASS, and it catches a fix that broke another scenario.

## 6. Spec accuracy — coverage + mechanism (enforced, any tech)

Before it runs, the gate checks the change's spec for two accuracy rules and **fails fast** on either:

- **Coverage** — every `### Requirement` has at least one `#### Scenario`. Nothing declared ships untested.
- **Mechanism** — every scenario describing **UI behavior** (click, toggle, drag, checkbox, dropdown,
  dialog, grid/list reload, "is visible", scheduler, calendar…) is `@browser`. An HTTP test false-greens
  while the widget is broken (data loaded on the wrong event, grid not reloaded). Escape hatch:
  `@server-only` for a genuine back-end-only check.

For `@browser` UI framework widgets (e.g. DevExtreme grids), assert on the **widget instance state** after
the real action, not the endpoint or a DOM shell.

## 7. Fixing failures — never fake green

A red scenario is either a **real code bug** (fix the implementation to match the spec) or a **test defect**
(fix the wait/selector/assertion, or author the missing glue). Never weaken an assertion, delete a scenario,
or retry-until-green. If a failure reveals the **spec** is wrong or needs a product decision, PAUSE and
surface it.

## 7a. What a green gate does NOT prove

The gate proves that every declared scenario **executed and passed against the running app**. It does not prove
more than that, and two limits are worth knowing before you read green as "this change is proven":

**1. It runs in ONE environment.** The harness starts the app in `Development` (`acceptance.app_env` /
`ACCEPTANCE_APP_ENV` overrides it). Behaviour that differs by environment — error pages, HSTS, anything behind
an `IsDevelopment()` branch — is therefore never exercised. A scenario describing such behaviour can pass
because the environment under test already behaved that way, while the code you actually changed never ran.

If your change touches an environment-conditional path, verify it in that environment separately and record the
evidence in the spec, so a later reader does not mistake the green gate for proof. A real example: a change that
stopped operational routes returning the HTML error page passed the gate without executing, because the page is
only registered outside Development.

**2. It cannot notice a MISSING requirement.** Spec accuracy enforces *every requirement has a scenario*. It has
no way to know that a requirement you never wrote should have existed — an unspecified behaviour is invisible to
it, not a failure. That gap is what the adversarial review exists to close.

Neither limit is a defect. Both are worth stating, because a green gate is easy to read as "everything about
this change is proven", and it is not.

## 8. Config reference (`acceptance:` block)

```yaml
acceptance:
  stack: javascript              # cucumber-js runner
  base_url: http://localhost:5001
  runner_dir: acceptance-tests
  browser_tag: "@browser"        # scenarios with this tag run in Playwright
  headed: false                  # true = open a visible browser to watch
  slowmo_ms: 0                   # per-action delay for headed runs
  manage_app: true               # harness owns app lifecycle (boot/rebuild/attach)
  # services:                    # optional multi-service lifecycle (any stack)
```

## 9. Per-tool invocation

The lane's **runner + gate are shared** across all AI tools (they live in `acceptance-tests/`). Only the
command *name* differs by tool:

| Tool | Setup | (Manual) run |
|---|---|---|
| Claude Code | `/opsx:test-setup` | `/opsx:scenario-test <change>` |
| Cursor | `/opsx-test-setup` | `/opsx-scenario-test <change>` |
| OpenCode | `/opsx-test-setup` | `/opsx-scenario-test <change>` |
| Codex | `openspec-test-setup` skill | `openspec-scenario-test` skill |

In normal use you rarely run it manually — `apply` and `verify` invoke the gate for you.

## 10. Troubleshooting

- **"0 scenarios" / nothing runs** → the spec used the wrong format. Steps must be in a ` ```gherkin `
  fence under a `#### Scenario:` heading, with `@browser`/`@auth` on the line **above** the heading.
- **Login redirect / not authenticated** → the scenario needs `@auth`, and a saved session must exist
  (re-capture via the setup command). Interactive sign-in only; passwords are never handled.
- **A `@browser` scenario flakes** → fix the wait to a real readiness signal (widget "content ready",
  explicit `waitFor`), never a fixed `sleep`. A flaky scenario is not done.
- **Build lock / stale app** → in `attach` mode the gate tests whatever is running; if you changed
  precompiled views/compiled code, rebuild + restart first (or use `ACCEPTANCE_MANAGE_APP=1`). The harness now rebuilds on its own when the app source changed since IT booted the app; an app started outside the harness (for example from an IDE) is still tested as it is.

---

**See also:** `QA-LANE-MANUAL.md` (the on-demand post-archive QA lane), `acceptance-tests/DEVEXTREME-BROWSER-TESTING.md`
(widget-level assertion standard), and the `acceptance-test-authoring` skill.
