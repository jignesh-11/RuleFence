# QA Lane — Portability & Per-Stack Setup

How the QA lane travels to other projects and technologies, what is reusable as-is, and what each new
project has to supply. Companion to [README.md](README.md) (lifecycle) and the `qa:` block in
`openspec/config.yaml` (per-project config).

---

## The core idea: black-box against a URL

The QA lane never imports application code. It drives the **running app** over the wire — a browser for the
UI, HTTP for the API. That is what makes it tech-agnostic: it does not care whether the page was rendered by
React, Next, Blazor, PHP, Magento, or a Salesforce org — only that it answers a URL.

The moment you want a *shortcut* into the app (impersonate a user without logging in, seed data straight into
the DB), that shortcut is stack-specific and lives in the app, not here. Those shortcuts are **optional
optimizations**, never requirements — the lane always works with a real login and the app's own public API/UI.

---

## Three layers, three levels of portability

| Layer | What it is | Files | Portability |
|---|---|---|---|
| **Orchestration** | The 4 commands, the gate, the test-case + manifest format, the verify → execute → archive discipline | `.claude/commands/opsx/qa-*.md`, `qa-tests/qa-gate.cjs` | **100% portable.** No app/stack knowledge. Copy as-is. |
| **Execution engine** | Playwright driving a browser + HTTP, config-driven by `qa:` | `qa-tests/playwright.config.js`, `support/*` | **Portable to any *web* app.** Native mobile needs a different engine (see below). |
| **App integration** | Impersonation hook, data seeding, identity discovery | `QaTestSupportController.cs`, `support/identities.js` | **Not portable.** Rebuilt per project, and only where you control the code. Optional. |

---

## The reusable kit

To stand the lane up on a new project you copy the **stack-agnostic** parts and supply the rest:

**Copy as-is**
- `qa-tests/qa-gate.cjs` — the enforced runner + hard gate.
- `qa-tests/support/fixtures.js`, `qa-config.js`, `global-setup.js`, `capture.js` — the harness.
- `qa-tests/playwright.config.js`, `package.json`.
- `.claude/commands/opsx/qa-generate|qa-verify|qa-execute|qa-archive.md` — the commands.

**Supply per project**
- The `qa:` block in `openspec/config.yaml`: `base_url`, `api_url`, `auth`, `scope`, `workers`.
- The auth method (see below).
- The generated test specs — obviously feature-specific.
- *(Optional)* a dev-only impersonation hook, if it is worth it and possible.

---

## Auth — the part people worry about, but it generalizes

Auth is configured, not coded. Two modes cover essentially everything:

- **Interactive (`auth.mode: interactive`)** — a human signs in **once** in a real browser window; the session
  is captured and reused across the run. This works for **any** auth scheme — Azure AD / Entra, Auth0, Okta,
  Cognito, a plain form login, SAML, whatever — because a real browser does the real login. No per-stack code.
  Passwords are never handled by the tooling.
- **Stored sessions (`auth.sessions`)** — named per-role session files, captured once per role
  (`node qa-tests/capture-session.cjs <role>`). Use for multi-identity suites when you have real accounts per role.

For pure-API projects you can instead point the `api` fixture at a token/OAuth flow — same black-box principle.

---

## Per-stack setup

### Web apps you own — React, Next.js, Blazor, PHP/Laravel, Magento (self-hosted)
The sweet spot. Works with minimal setup.
1. Copy the reusable kit; `cd qa-tests && npm install`.
2. Add the `qa:` block: set `base_url` (and `api_url` if the API is a separate origin).
3. Pick an auth mode — `interactive` needs zero code.
4. *(Optional)* add a dev-only impersonation endpoint (a Next API route / Blazor controller / Laravel route)
   mirroring `QaTestSupportController` — only if you want "all roles from one login".

> SPA note: React/Vue/Angular are usually **easier** to ground than server-rendered widget libraries — prefer
> `data-testid` and `getByRole`/`getByText` locators over generated CSS classes.

### Multi-repo (front end + separate API service)
Already supported: set `api_url` ≠ `base_url`. UI cases drive the front end; API/DB-effect cases hit the API
origin directly. Same suite, two origins.

### Mobile
The honest boundary.
- **Mobile web / PWA / responsive** → works today via Playwright device emulation (`resize`/device presets).
- **Native iOS / Android / React Native** → Playwright does **not** drive native apps. You swap the *execution
  engine* for Appium, Maestro, or Detox. The **orchestration layer still applies** — `test-cases.md`, the verify
  gate, `.qa-result`, archive-to-regression are unchanged — but `qa-execute` invokes the mobile runner instead of
  Playwright. This is a genuine build-out per mobile platform, not a config change.

### Third-party platforms — Salesforce, Dynamics 365 / Power Apps, Magento Cloud
Still browser UIs, so Playwright drives them black-box.
- **No impersonation hook** — you can't add code to the platform core. Use **real per-role test users in a
  sandbox** (interactive login per role), or the platform's own facilities (Salesforce **Login As**, Dynamics
  security roles / test users). The *concept* of covering every role survives; only our custom shortcut doesn't.
- **Selectors are harder** — Salesforce Lightning uses shadow DOM and volatile markup; Dynamics grids are
  dynamic. Playwright handles shadow DOM, but grounding against the live UI matters even more, and expect more
  maintenance. Prefer stable hooks (labels, ARIA roles) over generated ids.
- **Native alternatives exist** — Salesforce Apex tests / Provar, Dynamics EasyRepro. Black-box Playwright is
  the cross-platform option; teams may combine it with platform-native tests.

---

## What is portable vs rebuilt — quick reference

| Capability | Web (own code) | Multi-repo web | Mobile web | Native mobile | SaaS (SF / Dynamics) |
|---|---|---|---|---|---|
| Commands + gate + test-case format | ✅ as-is | ✅ | ✅ | ✅ (engine swap) | ✅ |
| Playwright execution | ✅ | ✅ | ✅ | ❌ Appium/Maestro | ✅ (fragile DOM) |
| Interactive login | ✅ | ✅ | ✅ | engine-specific | ✅ |
| Multi-role from ONE login (impersonation hook) | ✅ if you add it | ✅ if you add it | ✅ if you add it | app-specific | ❌ use real test users |
| Self-seed / self-clean via public API | ✅ | ✅ | ✅ | ✅ | ✅ (platform API) |

---

## Setup checklist for a new project

1. Copy the reusable kit into the repo; `cd qa-tests && npm install`.
2. Add the `qa:` block to `openspec/config.yaml` (`base_url`, `api_url`, `auth`, `scope`, `workers`).
3. Choose auth: `interactive` (any scheme, no code) or `sessions` (real per-role accounts).
4. Confirm the harness is wired: run the scaffold `smoke/health.spec.js` against `base_url`.
5. *(Optional, web-you-own only)* add a **Development-only** impersonation hook for cheap multi-role coverage.
   Guard it so it is inert outside Development (ours returns 404), and never ship it enabled.
6. For **native mobile**, replace the execution engine in `qa-execute` (Appium/Maestro/Detox); keep the rest.
7. Run the lifecycle: `/opsx:qa-generate → qa-verify → qa-execute → qa-archive`.

---

## Boundaries — stated plainly

- **Any web app, any backend:** works with config + an auth mode. Genuinely stack-agnostic.
- **The impersonation hook is an optimization, not a requirement.** On platforms where you can't add code, use
  real test accounts — the lane still runs.
- **Native mobile is the one real gap:** same orchestration, different execution engine — a real build-out.
- **SaaS UIs work but cost more maintenance** (dynamic/shadow DOM); lean on platform-native tests where they're
  cheaper and reserve black-box E2E for cross-cutting flows.
