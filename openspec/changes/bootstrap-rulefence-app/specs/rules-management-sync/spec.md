## ADDED Requirements

### Requirement: Rule input and Custom Error Message validation enforces explicit bounds
RuleFence SHALL validate every Order Subtotal Rule server-side before persistence: non-negative minor-unit money amounts, at least one of `minAmount` or `maxAmount` provided, `maxAmount >= minAmount` when both are provided, plain-text Custom Error Message max `250` UTF-8 bytes with control characters stripped, and only allowed template tokens (`{{min}}`, `{{max}}`, `{{current}}`) matching configured bounds.

@server-only
#### Scenario: Invalid money bounds are rejected
- **GIVEN** a Merchant submits an Order Subtotal Rule where `minAmount` is negative, both bounds are empty, or `maxAmount < minAmount`
- **WHEN** the server validates the request
- **THEN** the rule is rejected with field-level validation errors and nothing is persisted

@server-only
#### Scenario: Unknown or unset template tokens and oversized messages are rejected
- **GIVEN** a Merchant submits a Custom Error Message exceeding `250` UTF-8 bytes, containing `{{product}}`, or referencing `{{max}}` when no maximum is set
- **WHEN** the server validates the request
- **THEN** the rule is rejected with a clear validation error and nothing is persisted

### Requirement: Entitlement Service enforces Free Plan Tier limits transactionally on the server
Every newly installed Shop SHALL default to Plan Tier `Free`, allowing at most `1` active Order Subtotal Rule (disabled drafts remain allowed up to a cap of `50` total Rules per Shop including drafts). `Quantity Limit Rule` and `Case-Pack Multiple Rule` SHALL be blocked on `Free`. Enforcement SHALL execute inside a database transaction on create, edit, enable, and Retry Sync — refusing Retry Sync if a `Free` Shop holds more than `1` active Rule until extras are disabled — so concurrent requests cannot exceed the Plan Tier cap.

@server-only
#### Scenario: Creating a 51st total Rule is rejected
- **GIVEN** a Shop already has `50` total Rules in the database (active plus disabled drafts)
- **WHEN** a Merchant submits a request to create another Rule
- **THEN** the Entitlement Service rejects the request with a total-rule-cap error
- **AND** the database remains unchanged

@server-only
#### Scenario: Retry Sync refuses Free Shop holding more than 1 active Rule
- **GIVEN** a `Free` Shop holds `2` active Order Subtotal Rules (for example after a tier downgrade or seed)
- **WHEN** the Merchant triggers Retry Sync
- **THEN** the Entitlement Service refuses Retry Sync until extra active Rules are disabled down to `1`

@server-only
#### Scenario: Enabling a second Order Subtotal Rule on Free is blocked server-side
- **GIVEN** a `Free` Shop already has `1` active Order Subtotal Rule
- **WHEN** a Merchant submits a request to create or enable a second active Order Subtotal Rule
- **THEN** the Entitlement Service rejects the request with a Plan Tier limit error
- **AND** the database and Rule Metafield remain unchanged

@server-only
#### Scenario: Saving a disabled draft Order Subtotal Rule on Free succeeds
- **GIVEN** a `Free` Shop already has `1` active Order Subtotal Rule
- **WHEN** a Merchant creates a second Order Subtotal Rule with `enabled: false`
- **THEN** the draft Rule is saved in the database without counting against the active limit
- **AND** is excluded from the Rule Metafield

@server-only
#### Scenario: Deferred rule types are blocked on Free plan
- **GIVEN** a `Free` Shop attempts to activate a `Quantity Limit Rule` or `Case-Pack Multiple Rule`
- **WHEN** the Entitlement Service checks the request
- **THEN** the request is rejected server-side

### Requirement: Rule Sync Service enforces compact UTF-8 byte ceiling before writing
Rule Sync Service SHALL compile only active Order Subtotal Rules (skipping disabled drafts and deferred rule types) into compact `v: 1` JSON using short keys and compact rule identifiers. Before persisting a create, edit, or enable mutation, RuleFence SHALL reject the change if the compiled active UTF-8 payload is `>= 9,500` bytes (under Shopify's silent 10,000-byte Function limit).

@server-only
#### Scenario: Payload reaching 9,500 UTF-8 bytes is rejected before DB write
- **GIVEN** enabling or saving a Rule would produce a compiled active JSON payload of `9,500` UTF-8 bytes or more (including multi-byte Unicode characters)
- **WHEN** the Merchant submits the save or enable request
- **THEN** the request is rejected with a clear byte-budget error
- **AND** the database is not modified and Sync Status is not changed to `out_of_sync`

### Requirement: Rule Sync Service reconciles Validation Resource idempotently and handles transient failures
Rule Sync Service SHALL query existing app-owned Validations by `functionHandle` before calling `validationCreate` (with `blockOnFailure: false`, i.e., Fail Open), recover if a cached Validation Resource GID is missing or disabled, serialize concurrent syncs per Shop, write the Rule Metafield via GraphQL `metafieldsSet` with `compareDigest`, and inspect both top-level GraphQL `errors` and mutation `userErrors`. On transient Shopify API failure after a valid DB save, the Shop Sync Status SHALL be marked `out_of_sync` without losing the DB edit, and Retry Sync SHALL recover it. When `0` active rules remain, the Rule Metafield SHALL store an empty `v: 1` rule array cleanly.

@server-only
#### Scenario: First sync registers one Validation Resource with Fail Open enabled
- **GIVEN** a Shop has no Validation Resource registered yet and creates an active Order Subtotal Rule
- **WHEN** Rule Sync Service runs
- **THEN** it checks existing `validations`, creates one Validation Resource with `functionHandle` and `blockOnFailure: false`, and writes the `$app:rulefence` / `config` Rule Metafield
- **AND** sets Sync Status to `synced`

@server-only
#### Scenario: Re-sync reuses existing Validation Resource instead of creating duplicates
- **GIVEN** a Shop already has a Validation Resource registered in Shopify (even if the cached local GID was stale)
- **WHEN** Rule Sync Service reconciles during rule update or reinstall
- **THEN** it updates the existing Validation Resource and Rule Metafield without creating a duplicate Validation Resource

@server-only
#### Scenario: Transient GraphQL error or userError marks Shop out_of_sync and keeps DB edit
- **GIVEN** a Merchant saves a valid Order Subtotal Rule and Shopify responds with a network error, top-level GraphQL `errors`, or mutation `userErrors`
- **WHEN** Rule Sync Service executes
- **THEN** the saved Rule remains persisted in the database
- **AND** the Shop Sync Status becomes `out_of_sync` until Retry Sync succeeds

### Requirement: Tenant isolation and POST-only mutations protect every Rule endpoint
Every Rule read, edit, toggle, and delete operation SHALL scope queries by both `id` and `shopId` from the verified Session Token (returning `404` on mismatch) and SHALL execute state changes strictly via `POST` actions, never `GET` loaders.

@server-only
#### Scenario: Cross-shop Rule ID access returns 404
- **GIVEN** Shop A owns Rule `rule-a` and a Merchant authenticated for Shop B requests edit, toggle, or delete for `rule-a`
- **WHEN** the Embedded App handles the request
- **THEN** the server returns HTTP `404` without exposing or modifying Shop A's Rule

### Requirement: Embedded App UI provides empty state, CRUD, toggle, delete, Sync Status, and Plan Tier badge
The Embedded App UI SHALL render with Polaris components inside Shopify Admin, displaying the Shop's Plan Tier (`Free`), Sync Status indicator (`synced` or `out_of_sync` with Retry Sync button), UTF-8 byte budget, an empty state when no Rules exist, and forms/actions to create, edit, toggle, and delete (with confirmation) Order Subtotal Rules.

@browser
#### Scenario: New Merchant sees empty state and Plan Tier badge
- **GIVEN** a newly installed `Free` Shop has no Rules configured
- **WHEN** the Merchant opens the Embedded App home screen
- **THEN** Polaris displays an empty state with a primary Create Rule action and a `Free` Plan Tier badge

@browser
#### Scenario: Merchant creates, toggles, edits, and deletes an Order Subtotal Rule
- **GIVEN** a Merchant is on the Embedded App home screen
- **WHEN** the Merchant creates an active Order Subtotal Rule (`min: 50.00`), toggles it off, edits it to `75.00`, and later deletes it after confirming the dialog
- **THEN** the rendered rule list reflects each updated state
- **AND** shows `synced` when Shopify accepts the Rule Metafield

@browser
#### Scenario: Out-of-sync warning banner exposes Retry Sync action
- **GIVEN** a Shop's Sync Status is `out_of_sync` after a transient Shopify API failure
- **WHEN** the Merchant views the Embedded App home screen
- **THEN** a warning banner displays with a working Retry Sync button that re-runs Rule Sync Service and clears the banner on success
