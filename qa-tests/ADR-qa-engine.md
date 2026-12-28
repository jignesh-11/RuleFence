# ADR: QA Lane Execution Engine — deterministic run, AI authors & heals

Status: Accepted (2026-08-22) · Scope: the QA lane (`qa-tests/`, `/opsx:qa-*`) · Companion: [PORTABILITY.md](PORTABILITY.md)

## Context

The QA lane executes a change's approved test cases black-box against the running app and writes a machine
verdict (`.qa-result`). The lane exists because a task once reported PASS without real execution ("fake green"),
so the non-negotiable invariant is: **the verdict comes from real, deterministic execution with checkable
assertions — never from an AI narrating "looks right."**

We evaluated whether an AI browser agent (e.g. Claude for Chrome) should replace or complement Playwright, and
surveyed the 2026 market (Stagehand, Skyvern, Octomind, testRigor, mabl, Momentic, QA.tech, Meticulous). Findings:

- **Two self-healing architectures.** Rule-based *locator fallback* (ranked alternate selectors — cheap,
  predictable; Healenium) vs AI *intent-based resolution* (reason about what the element does — resilient, costly).
- **Cached AI resolution (Stagehand).** LLM is called only on an explicit AI step or when a cached action fails —
  learn a flow once, replay deterministically. Cost paid once, not per run.
- **Source-level healing + human review (Octomind).** Fixes are computed as permanent selector patches committed
  back to the repo, gated by review ("Zero Silent Commits") — never silent runtime patching.
- **Vision-first (Skyvern)** for DOM-hostile UIs (canvas widgets, legacy); everyone else is accessibility-tree based.
- **PR-time verification (QA.tech)** closes the gap between "CI is green" and "the change actually works" — our thesis.
- The market's core lesson: *adapting* to UI change ≠ *never needing selectors*. Intent/vision eliminate selector
  brittleness at higher cost/lower determinism; selector+AI-healing only reduces it.

## Decision

**AI writes and repairs; a deterministic engine runs and renders the verdict.** Concretely:

1. **Execution stays deterministic (Playwright).** The archived regression suite is frozen, fast, cheap, CI-runnable.
2. **AI assists authoring** (grounding the live app during `qa-generate`) and **repair** (proposing selector fixes) —
   never the runtime judge.
3. **A resolution ladder** handles UI drift per action:
   1. deterministic compiled locator →
   2. rule-based locator fallback (ranked `getByTestId`/`getByRole`/`getByText`/css) →
   3. AI intent-resolution over the accessibility tree, **cached** as a concrete locator (Stagehand pattern) →
   4. vision fallback for DOM-hostile widgets (Skyvern pattern; e.g. DevExtreme canvas).
4. **Healing is source-level and human-reviewed.** A successful fallback/resolution emits a **heal PROPOSAL**
   (written to `reports/heal-proposals.jsonl`); it patches the spec only after human review. No silent runtime green.
5. **Engine is configurable** (`qa.engine`), defaulting to `playwright`. `both` runs a periodic AI/vision cross-check
   to catch semantic regressions frozen selectors miss; CI stays on `playwright`.

### The one invariant that keeps healing safe

**A heal re-finds an element that *moved*; it must NEVER turn a failing *assertion* green.**
- Selector/locator miss → heal candidate (propose a source fix; the run may proceed via the fallback).
- Assertion miss → a real bug → **FAIL**, always. Never healed, never suppressed.

## QA lane ↔ scenario-test relationship (complete inventory + reuse, converge later)

The developer **scenario-test** lane (cucumber/Gherkin, `acceptance-tests/`, wired into apply/verify) proves the
change's spec scenarios execute — the automated pre-archive **dev gate**. The QA lane is the **superset** built on
top. To avoid duplication while missing nothing:

- **Complete inventory.** `qa-generate` puts *every* case in `test-cases.md` so QA reviews all of them — including
  the spec's Gherkin scenarios.
- **Reuse, don't repeat — but RE-VERIFY.** Scenarios the dev lane already runs are tagged `@covered-by-scenario-test`:
  no `.spec.js`, not in the manifest. By default (`qa.reuse.scenario_test: rerun`) `qa-gate` **re-executes
  scenario-test now** (self-contained: `acceptance-tests/scenario-gate.cjs` runs extract + cucumber) and credits the
  cases from the FRESH result — never trusting a possibly-stale stored file (mirrors the archive re-run). Credited
  only when scenario-test PASSES; missing/FAIL → the QA verdict fails. `result` mode trusts the stored file (fast,
  with a staleness warning). QA authors + executes only the *incremental* cases (negatives, boundaries, cross-role,
  regression, design), with advanced depth on top.
- **Lifecycle.** scenario-test = pre-archive dev gate (unchanged). QA new-case flow (human-gated) = post-archive
  phase — do **not** block apply/verify on it. The QA `@regression` suite may guard CI. Seeding `qa-generate` at
  archive is the clean hook.
- **Convergence (intent, not yet done).** Once the QA lane is proven at scale (low flake, ~10+ features), the
  reused scenarios migrate to run under the QA lane as its automated "dev-gate depth", and scenario-test retires —
  one lane, progressive depth. Reach it by *inclusion + migration*, never by deleting a working, hardened gate.

## Config (in `openspec/config.yaml` under `qa:`)

```yaml
qa:
  engine: playwright          # playwright | assisted | both   (default: playwright)
  ai:
    resolution: cached        # AI resolves a step ONCE → cache a deterministic locator → replay
    vision_fallback: true     # screenshot/vision only when DOM resolution fails (DevExtreme canvas)
    model: provider-agnostic  # Claude / GPT / Gemini via MCP
  heal:
    locator_fallback: true    # rule-based ranked alternates (cheap tier)
    mode: source              # source (patch the spec, human-reviewed) | off
    review: required          # Zero Silent Commits — a heal is a PROPOSAL until a human approves
```

## Lifecycle (Planner → Generator → Healer)

| Step | Role | Engine touchpoint |
|---|---|---|
| `qa-generate` | Planner (derive cases) + Generator (codegen Playwright, AI-assisted grounding) | AI at authoring time |
| `qa-verify` | human approves the cases | — |
| `qa-execute` | deterministic Playwright run; selector miss → Healer proposes a fix; assertion miss → FAIL | deterministic + heal proposals |
| `qa-archive` | freeze into the regression suite | deterministic |
| `engine: both` | periodic AI/vision cross-check (semantic regressions) | AI, out of the CI critical path |

## Consequences

- **Preserved:** determinism, speed, cost, the machine-written verdict, the anti-fake-green invariant.
- **Gained:** lower selector-maintenance cost (rule-based fallback now; AI resolution + vision as future tiers),
  a clear upgrade path to the market's converged best practice, and a config switch per project/stack.
- **Deferred (spec'd here, not yet built):** AI intent-resolution with caching (tier 3), vision fallback (tier 4),
  and the `both` cross-check. The first slice ships tiers 1–2 (deterministic + rule-based fallback) and the
  heal-proposal mechanism.

## Status of implementation

- ✅ `qa.engine` / `qa.ai` / `qa.heal` / `qa.visual` config (defaults preserve current behavior).
- ✅ Rule-based locator fallback + heal-proposal logging (`support/heal.js`); `heal.locator_fallback`/`mode` consumed.
- ✅ Gate surfaces pending heal proposals (non-blocking note; verdict unchanged).
- ✅ Progressive-depth gating: `@visual` cases ALWAYS run; `qa.visual.enabled` adds the deep computed-style +
  geometry layer, `qa.visual.ai_diff` adds the advisory AI-vision capture, and a false flag degrades the SAME case
  to a base render check (never skips it). `qa.engine=assisted|both` **warns loudly** (not implemented → runs
  Playwright) instead of silently degrading. Per-run overrides: `QA_VISUAL_ENABLED`, `QA_VISUAL_AI_DIFF`.
- ⏳ `qa.ai.*` (AI intent-resolution cached, vision fallback) and the `both` cross-check are **read but inert** —
  reserved config for the next slices. Selecting them warns; they do not silently pretend to run.
