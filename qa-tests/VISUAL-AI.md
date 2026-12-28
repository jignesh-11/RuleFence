# AI-Vision Semantic Diff — the smart layer on top of deterministic design QA

Companion to [ADR-qa-engine.md](ADR-qa-engine.md) and the deterministic design path (`support/design.js` +
`support/ui-change.js`). This layer answers the holistic question the computed-style/geometry checks can't:
**"does the rendered UI *look like* the design?"** — tolerant to rendering noise, catching what wasn't enumerated
as an assertion.

## Where it sits

```
Deterministic (FREE, the GATE)                 AI-vision (SMART, ADVISORY)
  support/design.js  assertStyles (tokens)       capture screenshot (free, support/visual.js)
  support/design.js  geometry/alignment           → vision model compares to a reference (Figma / baseline)
  exact, by value, no flakiness                    → structured gap list, tolerant to noise
                                                   → human/designer confirms before it blocks
```

The deterministic layer is the always-on gate. AI-vision is a **backstop**: non-deterministic, so it never
auto-fails the gate — it produces an advisory gap report a human confirms (same "Zero Silent Commits" spirit).

## How to run it

1. **Capture** the component (free, deterministic): `node qa-tests/visual-capture.cjs` →
   `reports/visual/<component>.reference.png` and `<component>.render.png`. Mask dynamic regions (names/dates) so
   the diff focuses on design, not content.
2. **Diff** the two images with a vision model, two modes:
   - **Interactive (covered by your Claude plan):** in a Claude Code session, hand Claude both images and the
     prompt below. No API key, no per-run charge — ideal for **design sign-off at feature delivery**.
   - **Automated (metered API):** call the Anthropic API with both images in CI. Pay-per-token (image tokens
     included); use sparingly (e.g. nightly, or only on `@visual`-tagged changes), never as the blocking gate.
3. **Report**: the model returns `reports/visual/<component>.gaps.json` (contract below). A designer confirms;
   real gaps become bugs; an intentional redesign becomes the new approved reference/baseline.

## The prompt (contract)

> Compare RENDER against REFERENCE for the same UI component. List every design difference in: alignment,
> spacing/padding, color, typography (size/weight/letter-spacing), border/radius, and missing/extra elements.
> IGNORE dynamic text (names, dates) and antialiasing/sub-pixel rendering. Output JSON only:
> `{ verdict: "PASS"|"FAIL", gaps: [{ element, issue, expected, actual, severity: "high"|"medium"|"low" }], ignored: [...] }`

## Output shape

```json
{
  "component": "dashboard-welcome-panel",
  "verdict": "FAIL",
  "gaps": [
    { "element": "welcome title", "issue": "color", "expected": "dark grey (~#333)", "actual": "red", "severity": "high" },
    { "element": "welcome title", "issue": "alignment", "expected": "vertically centered", "actual": "shifted down", "severity": "high" }
  ],
  "ignored": ["dynamic greeting text", "antialiasing"]
}
```

## Worked example (this repo)

`visual-capture.cjs` captures the dashboard welcome panel clean, then injects a runtime regression (red +
shifted + letter-spaced title, squeezed padding) and captures it again. Running the diff interactively produced
`reports/visual/welcome-panel.gaps.json` — correctly flagging color, vertical alignment, letter-spacing and
left-padding, while ignoring the dynamic user name. The deterministic layer catches the ones with a number
(color/padding); AI-vision adds the holistic "the title looks off and cramped" judgment.

## Rules

- **Advisory, not the gate.** AI-vision never blocks a merge on its own — a human confirms. The deterministic
  computed-style + geometry checks remain the enforced gate.
- **Cost-aware.** Prefer interactive (plan-covered) for delivery sign-off; reserve metered API runs for tagged
  changes / periodic sweeps.
- **Reference discipline.** A changed reference/baseline is a human-approved artifact (Figma export or an
  approved render) — never silently overwritten.
