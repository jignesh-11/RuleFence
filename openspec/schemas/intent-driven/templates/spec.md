## ADDED Requirements

### Requirement: <!-- feature or business rule name -->
<!-- Optional Gherkin-style context, for example:
Feature: <capability>
Rule: <business rule>
-->

<!-- TAG EVERY SCENARIO — the scenario-test gate requires it.
     Put the tag on its OWN line immediately BEFORE the "#### Scenario:" heading:

       @browser
       #### Scenario: The grid shows the new column

     @browser      the behaviour is only true once the UI renders it — anything a user SEES or CLICKS
                   (a grid, a chart, a modal, client-side validation, a widget's state). Runs in a real
                   browser and must assert the RENDERED state, not the endpoint behind it.
     @server-only  a genuine back-end check with no UI claim (an API status, a computed value, a rule).
                   Runs over HTTP — fast and deterministic.

     Why it is mandatory: an HTTP test of a UI behaviour passes while the screen is broken — the endpoint
     returns the right data and nothing ever renders it. The gate rejects a UI-sounding scenario that
     carries neither tag, so an untagged spec written from this template WILL fail spec-accuracy.
     If you are unsure, ask whether a human would have to LOOK at the screen to know it worked. -->

@browser
#### Scenario: <!-- scenario name -->
- **GIVEN** <!-- starting context -->
- **WHEN** <!-- action or event -->
- **THEN** <!-- observable outcome -->

## MODIFIED Requirements

<!-- Copy the full existing requirement block from openspec/specs/<capability>/spec.md, then edit it so it represents the full desired behaviour after the change. -->

## REMOVED Requirements

### Requirement: <!-- removed feature or business rule name -->
**Reason**: <!-- why this behaviour is removed -->

**Migration**: <!-- how users or systems should adapt -->
