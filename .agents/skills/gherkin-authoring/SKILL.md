---
name: gherkin-authoring
description: Write OpenSpec requirements as observable Gherkin-style behaviour.
---

# Gherkin Authoring

Write one business rule per `### Requirement:` block and at least one `#### Scenario:` block beneath it. Each scenario uses GIVEN known state, one meaningful WHEN event, and observable THEN outcomes. Use AND or BUT only for follow-on facts.

Use the terms defined in `glossary/business.md` and `glossary/technical.md`. Do not describe database tables, private methods, UI selectors, or implementation details unless they are part of the external contract.

For modified requirements, copy the complete existing requirement and all scenarios before editing it. Preserve OpenSpec delta headers exactly.

## Tag every scenario by MECHANISM (the scenario-test gate requires it)

Put the tag on its own line immediately BEFORE the `#### Scenario:` heading:

```markdown
@browser
#### Scenario: The grid shows the new column
```

| Tag | Use when | Runs as |
|---|---|---|
| `@browser` | the behaviour is only true once the UI renders it — anything a user SEES or CLICKS (a grid, chart, modal, client-side validation, widget state) | a real browser; assert the RENDERED state, not the endpoint behind it |
| `@server-only` | a genuine back-end check with no UI claim (an API status, a computed value, a rule) | HTTP — fast and deterministic |

**This is not optional formatting.** An HTTP test of a UI behaviour passes while the screen is broken: the
endpoint returns the right data and nothing ever renders it. `check-scenario-mechanism.cjs` therefore
REJECTS a
UI-sounding scenario carrying neither tag — so a spec written without tags fails the gate that ships alongside
it. If you are unsure which to use, ask whether a human would have to LOOK at the screen to know it worked.
