## ADDED Requirements

### Requirement: Embedded App requests require a verified Session Token
Every Embedded App loader and action under `/app` SHALL authenticate the calling Merchant using a verified Shopify Session Token and derive the Shop scope exclusively from that verified session, never from URL or form parameters.

@server-only
#### Scenario: Authenticated Merchant loads Embedded App home
- **GIVEN** a Shop has an active Offline Session established via `afterAuth` and a Merchant opens the Embedded App with a valid Session Token
- **WHEN** the Embedded App receives the `GET /app` request
- **THEN** the Embedded App authenticates the Shop from the Session Token without mutating database state
- **AND** displays the Shop's persisted Plan Tier (`Free`)

@server-only
#### Scenario: Missing or invalid Session Token is rejected
- **GIVEN** an unauthenticated request or a request with an invalid Session Token targets an Embedded App action
- **WHEN** the Embedded App handles the request
- **THEN** the request is rejected or redirected to Shopify OAuth without mutating any Rule or Shop data
- **AND** no access token or Shop record details are returned

### Requirement: Offline Sessions store no buyer or staff personal data
RuleFence SHALL use Offline Sessions only for GraphQL Admin API calls and SHALL NOT persist buyer or staff personal data (email, first name, last name, account owner flag) beyond what Shopify requires to authenticate the Shop.

@server-only
#### Scenario: Offline Session created during app install
- **GIVEN** a Merchant installs RuleFence on a Shop
- **WHEN** RuleFence persists the Offline Session
- **THEN** the stored session is shop-scoped (`isOnline: false`)
- **AND** contains no buyer personal data or staff email/name values

### Requirement: Mandatory Privacy Compliance Webhooks and uninstall webhook enforce HMAC Verification
RuleFence SHALL register `customers/data_request`, `customers/redact`, and `shop/redact` under Compliance Topics and `app/uninstalled` under webhook topics in `shopify.app.toml`. Every webhook route SHALL sit outside Embedded App auth middleware, validate the raw request body via HMAC Verification, enforce `POST`-only (`405` otherwise), return `401 Unauthorized` on invalid or missing signatures, deduplicate deliveries using `X-Shopify-Webhook-Id` inside the same database transaction as state mutations, and respond with `200 OK` within 5 seconds on valid deliveries (returning `500` on transient database outages so Shopify retries).

@server-only
#### Scenario: Webhook with invalid HMAC signature returns 401
- **GIVEN** a Privacy Compliance Webhook or `app/uninstalled` request arrives with an invalid or missing HMAC header
- **WHEN** the webhook endpoint processes the raw request body
- **THEN** the endpoint returns HTTP `401 Unauthorized` (never `302` or `500`)
- **AND** no Shop, Session, or Rule records are changed

@server-only
#### Scenario: Duplicate webhook delivery is processed idempotently
- **GIVEN** a valid webhook with a given `X-Shopify-Webhook-Id` was already processed
- **WHEN** Shopify retries the same webhook with the same `X-Shopify-Webhook-Id`
- **THEN** the endpoint returns HTTP `200 OK`
- **AND** does not perform duplicate deletions or state mutations

@server-only
#### Scenario: Privacy customer webhooks acknowledge without storing or logging PII
- **GIVEN** a valid `customers/data_request` or `customers/redact` webhook arrives for a Shop
- **WHEN** the compliance webhook endpoint processes the request
- **THEN** the endpoint returns HTTP `200 OK`
- **AND** writes no buyer personal data from the webhook payload into logs or storage

### Requirement: Uninstall retains Rules for 48 hours and guards against out-of-order delivery
When a valid `app/uninstalled` webhook arrives, RuleFence SHALL compare `X-Shopify-Triggered-At` against the Shop's dedicated `lastInstalledAt` timestamp inside a database transaction, delete Offline Sessions created before or at the uninstall event, mark the Shop as uninstalled, and retain Rules for 48 hours to support accidental reinstalls. An out-of-order `app/uninstalled` arriving after a newer reinstall SHALL NOT delete the newer Offline Session or mark the reinstalled Shop as uninstalled.

@server-only
#### Scenario: Normal uninstall deletes Offline Session and retains Rules
- **GIVEN** a Shop has an active Offline Session and saved Rules
- **WHEN** a valid `app/uninstalled` webhook arrives for that Shop
- **THEN** the Offline Session is deleted immediately
- **AND** the Shop is marked uninstalled while its Rules remain stored until `shop/redact`

@server-only
#### Scenario: Delayed uninstall webhook after reinstall preserves new session
- **GIVEN** a Merchant uninstalled and then reinstalled RuleFence, creating a newer Offline Session
- **WHEN** a delayed `app/uninstalled` webhook from the earlier uninstall arrives
- **THEN** the newer Offline Session remains active
- **AND** the Shop remains active with HTTP `200 OK` returned

@server-only
#### Scenario: Reinstall within 48 hours restores Rules and reconciles Validation Resource
- **GIVEN** a Shop was marked uninstalled with retained Rules and no `shop/redact` has executed
- **WHEN** the Merchant reinstalls RuleFence and completes authentication
- **THEN** the Shop uninstalled marker is cleared
- **AND** the retained Rules remain available and Rule Sync Service reconciles the Validation Resource

### Requirement: Shop redaction deletes all Shop data idempotently
When a valid `shop/redact` webhook arrives for an uninstalled or missing Shop, RuleFence SHALL delete all Shop data (Offline Sessions, Rules, webhook receipt records, and the Shop record) and return HTTP `200 OK`. If the Shop has been actively reinstalled with a live Offline Session created after the uninstall, `shop/redact` SHALL NOT wipe the active reinstalled Shop.

@server-only
#### Scenario: Shop redaction removes all persisted data for uninstalled Shop
- **GIVEN** a Shop is marked uninstalled with retained Rules and webhook receipts
- **WHEN** a valid `shop/redact` webhook arrives for that Shop
- **THEN** all Offline Sessions, Rules, webhook receipts, and the Shop record are permanently deleted
- **AND** the endpoint returns HTTP `200 OK`

@server-only
#### Scenario: Shop redaction for an unknown Shop returns 200 OK
- **GIVEN** no Shop record exists (for example, already redacted or never opened)
- **WHEN** a valid `shop/redact` webhook arrives for that domain
- **THEN** the endpoint returns HTTP `200 OK` without throwing an error
