# Plan approval — bootstrap-rulefence-app

_One page to approve the whole change. Generated from the artifacts (proposal / design / adr / specs /
tasks) — a summary, not a replacement: every gate still runs against the real artifacts. Approving this page
records you as the plan approver (A1 plan sign-off); the plan gate does not pass until every OPEN decision below
is resolved._

## What & why

RuleFence: Order & Cart Limits needs a greenfield, App Store–ready foundation before Merchants can create and enforce server-side cart and checkout limits across all Shopify plans (Basic, Grow, Advanced, Plus), including Express Checkouts (Shop Pay, Apple Pay, PayPal, Google Pay). Bootstrapping the Embedded App, mandatory Privacy Compliance Webhooks, single Shopify Function, Rule data model, and Free-tier admin workflow now establishes the production architecture (zero theme edits, zero checkout backend calls, GraphQL Admin API only) that Billing API and additional rule types will build on next.

### What changes

- **Embedded App Scaffold (JavaScript React Router `7.18.2`, API version `2026-07`):** Build on the already-scaffolded JavaScript Shopify Embedded App (`@shopify/shopify-app-react-router ^4.0.7`, `@shopify/shopify-app-session-storage-prisma ^11.0.7`, `app/*.js/*.jsx`, `vite.config.js`, `prisma ^6.16.3`, `future.expiringOfflineAccessTokens: true`), Polaris web components / UI, App Bridge, Prisma ORM (single SQLite schema in dev using portable column types: `String`, `Int`, `Boolean`, `DateTime`, and `cuid()` IDs — no native `enum`, `Json`, or `@db.*` features — with a documented PostgreSQL production swap and baseline migration regeneration note), Offline Sessions only (no buyer or staff PII persisted in `Session`; `refreshToken`/`refreshTokenExpires` protected server-side), `app/entry.server.jsx` document headers for embedded CSP, and GraphQL Admin API exclusively (no REST Admin API). Align API version consistently across `shopify.app.toml`, webhooks, `app/shopify.server.js` (`ApiVersion.July26` / `2026-07`), and `extensions/rulefence-validator/shopify.extension.toml` — removing template demo artifacts (`[product.metafields.app.demo_info]`, `[metaobjects.app.example]`, `[events]`, `webhooks.products.update.jsx`, `app.additional.jsx`).
- **Mandatory Webhooks & App Lifecycle:** Configure `shopify.app.toml` with `compliance_topics` (`Compliance Topics`) for `customers/data_request`, `customers/redact`, and `shop/redact`, plus `topics` for `app/uninstalled`. Place webhook routes outside `/app` auth/layout middleware and pass the raw request directly to `authenticate.webhook(request)` so HMAC Verification returns `401 Unauthorized` on invalid or missing signatures (never `302` or `500`). Deduplicate webhook deliveries via `X-Shopify-Webhook-Id` and return `200 OK` within 5 seconds.
  - **`app/uninstalled`:** Guard against out-of-order delivery arriving after a reinstall; delete Offline Sessions immediately; mark the Shop `uninstalledAt`; retain Rules for 48 hours so accidental reinstalls preserve configuration.
  - **Reinstall within 48h (`afterAuth` / first `/app` load):** Ensure the `Shop` row exists (defaulting `Plan Tier` to `Free`), clear `uninstalledAt`, preserve existing Rules, and trigger `Rule Sync Service` reconcile.
  - **`shop/redact`:** Idempotently delete all Shop data (Sessions, Rules, webhook dedupe records, Shop row) — guarded if the Shop is actively reinstalled — and return `200 OK` even if the Shop row does not exist.
  - **`customers/data_request` / `customers/redact`:** Return `200 OK` (no-op acknowledgement with zero buyer PII logged) because RuleFence stores no customer personal data.
- **Single Shopify Function Extension (`cart.validations.generate.run`):** Add one zero-runtime-dependency JS/TS-to-Wasm Shopify Function extension (well under 256 KiB) reading a single compact `$app:` Rule Metafield (namespace: `$app:rulefence`, key: `config`, type: `json`, payload schema version `v: 1`) attached to the Validation Resource (`gid://shopify/Validation/...`).
  - **Output contract (`2026-01`):** Return `{ operations: [{ validationAdd: { errors: [{ message, target: "$.cart" }] } }] }` with all failing errors in deterministic priority/order (empty `operations: []` when valid).
  - **Idempotent Validation Resource management:** Pass `functionHandle` (never a hardcoded `functionId`), query existing `validations` scoped to this app before calling `validationCreate`, serialize concurrent creation per Shop, recover if a cached `validationId` is `NOT_FOUND` or manually disabled, and use `blockOnFailure: false` (Fail Open).
  - **Order Subtotal Rule evaluation:** Empty cart (`0` lines) always passes. Minimum subtotal checks run on `CHECKOUT_INTERACTION` / `CHECKOUT_COMPLETION` (not `CART_INTERACTION`, so Buyers can add items below the minimum to build a cart); maximum subtotal checks run at all `buyerJourney` steps (cart updates, standard checkout, and Express Checkout). Compare `cart.cost.subtotalAmount` (pre-cart-discount; follows the Shop's tax-inclusive/exclusive subtotal setting) using fixed-point minor-unit integer arithmetic (no heavy decimal library in Wasm) and inclusive bounds (`subtotal < min` / `subtotal > max`). Convert thresholds via Presentment Currency Rate (`presentmentCurrencyRate`); if missing, unparseable, or `<= 0`, fail open for that rule rather than comparing mismatched currencies. Handle null/missing `buyerIdentity`, `customer`, `deliveryAddress`, and non-`ProductVariant` lines safely without throwing.
- **Rule Data Model, Validation & Service Layer:**
  - Model `Shop` (shop domain, `planTier`, `syncStatus`, `validationId`, `metafieldDigest`, `currencyCode`, `uninstalledAt`), `Session` (Prisma offline session storage compatible with `@shopify/shopify-app-session-storage-prisma`), `WebhookReceipt` (idempotency via `webhookId` + `topic` + `receivedAt`), and `Rule` covering all v1 rule types (`Order Subtotal Rule` / `order_min_max_subtotal`, `Quantity Limit Rule` / `quantity_min_max`, `Case-Pack Multiple Rule` / `case_pack_multiple`) plus basic product/variant scoping columns and Custom Error Message templates.
  - **Portable compact metafield IDs:** Store a compact integer or short deterministic key per Rule for the Rule Metafield while keeping portable `cuid()` primary keys in Prisma.
  - **Input & Custom Error Message validation:** Enforce explicit server-side schema bounds (non-negative minor-unit money amounts, `max >= min` when both set, at least one bound required, plain-text Custom Error Message max 250 UTF-8 bytes, control characters stripped, single-pass template token replacement with no regex/eval for `{{min}}`, `{{max}}`, and `{{current}}` only, rejecting unknown or unset bound tokens, with deterministic default messages when blank).
  - **Entitlement Service (server-side, transactional):** Default new Shops to `Free` (maximum `1` *active* Order Subtotal Rule; disabled drafts allowed up to a **50 total rules per Shop** cap including drafts; `Quantity Limit Rule` and `Case-Pack Multiple Rule` blocked on `Free`). Enforce inside a database transaction on create, edit, enable, and `Retry Sync` (refusing `Retry Sync` if a `Free` Shop holds `> 1` active rule until extras are disabled) so concurrent requests cannot bypass the limit. Define typed `Starter` and `Pro` tier records ready for the upcoming Billing API change (tested via DB seed and unit tests only; no unlock env flag). Staff access relies on Shopify Admin app-access permissions with offline sessions only for v1.
  - **Rule Sync Service:** Compile only *active* Order Subtotal Rules (skip disabled drafts and deferred rule types) into compact `v: 1` UTF-8 JSON. Measure UTF-8 byte length with `Buffer.byteLength` and **reject** create/edit/enable writes before persisting if the compiled active payload would be `>= 9,500` bytes (staying safely under Shopify's silent 10,000-byte Function input limit). Write the Rule Metafield via GraphQL `metafieldsSet` with `compareDigest` optimistic concurrency (or serialized per-Shop fallback) and check **both** top-level GraphQL `errors` and mutation `userErrors`. Reserve `syncStatus: "out_of_sync"` strictly for transient Shopify API/network errors, preserving the DB write and surfacing Retry Sync. Disable/update the Validation Resource cleanly when `0` active rules remain.
- **Minimal Embedded Admin UI & Security Invariants:**
  - Build Polaris embedded routes for empty state, rules list, create/edit/toggle/delete Order Subtotal Rule (delete as `POST` with confirmation dialog), Custom Error Message input with allowed template token guidance, UTF-8 byte-budget and Sync Status banner, Retry Sync action when `out_of_sync`, and current Plan Tier badge (`Free`).
  - Scope every DB read/write by both `id` and `shopId` from the verified Session Token (returning `404` on mismatch — never trusting `shop` or `shopId` from URL/form params). Keep all state-changing operations strictly `POST` actions (no mutations in `GET` loaders). Never expose `Session.accessToken` in loaders, client bundles, metafields, or logs.
  - Least-privilege scopes: `read_validations,write_validations` only (`read_products` is omitted until product/variant pickers ship).
  - **Wireframe Reference:** No wireframe file provided — baseline Polaris Embedded App UI (empty state, IndexTable/Card list, FormLayout).
- **Documentation & Hygiene:** Keep `glossary/business.md` and `glossary/technical.md` aligned with exact domain/technical terms; update `README.md` wording (`React Router v7`, active template tokens) or explicitly keep aligned during apply; record dev server + liveness configuration in `openspec/config.yaml` once scaffolded; keep production code free of `TODO`, `FIXME`, `mock`, and `placeholder` identifiers/comments (use "template token" in code identifiers/comments).

## Key decisions & trade-offs

- Context
- Goals / Non-Goals
- Architecture Overview (C4 Diagrams)
- Decisions
- Risks / Trade-offs
- Migration Plan
- Open Questions
- C4 Level 1 — System Context
- C4 Level 2 — Container Diagram
- C4 Dynamic — Rule Save & Checkout Evaluation
- In-Force ADRs Reviewed _(ADR)_
- New Durable ADRs Created _(ADR)_
- ADR Review Manifest _(ADR)_

## Scope

- Capabilities: app-lifecycle-webhooks, checkout-validation-function, rules-management-sync
- Requirements: **17**   Scenarios: **38**
- Tasks: **16** across 6 group(s)

<details><summary>Scenario list</summary>

- Authenticated Merchant loads Embedded App home
- Missing or invalid Session Token is rejected
- Offline Session created during app install
- Webhook with invalid HMAC signature returns 401
- Duplicate webhook delivery is processed idempotently
- Privacy customer webhooks acknowledge without storing or logging PII
- Normal uninstall deletes Offline Session and retains Rules
- Delayed uninstall webhook after reinstall preserves new session
- Reinstall within 48 hours restores Rules and reconciles Validation Resource
- Shop redaction removes all persisted data for uninstalled Shop
- Shop redaction for an unknown Shop returns 200 OK
- Missing, null, or malformed Rule Metafield fails open
- Multiple failing Order Subtotal Rules return all errors deterministically
- Empty cart skips minimum subtotal rule
- Minimum subtotal does not block adding an item below the minimum during cart interaction
- Minimum subtotal blocks standard checkout and Express Checkout below threshold
- Exact minimum and maximum boundaries pass
- Maximum subtotal blocks during cart interaction and checkout
- Multi-currency checkout converts shop threshold accurately
- Zero-decimal currency rounds safely
- Invalid Presentment Currency Rate fails open for that rule
- Guest checkout with missing address and custom product line evaluates safely
- Custom Error Message substitutes template tokens once
- Invalid money bounds are rejected
- Unknown or unset template tokens and oversized messages are rejected
- Creating a 51st total Rule is rejected
- Retry Sync refuses Free Shop holding more than 1 active Rule
- Enabling a second Order Subtotal Rule on Free is blocked server-side
- Saving a disabled draft Order Subtotal Rule on Free succeeds
- Deferred rule types are blocked on Free plan
- Payload reaching 9,500 UTF-8 bytes is rejected before DB write
- First sync registers one Validation Resource with Fail Open enabled
- Re-sync reuses existing Validation Resource instead of creating duplicates
- Transient GraphQL error or userError marks Shop out_of_sync and keeps DB edit
- Cross-shop Rule ID access returns 404
- New Merchant sees empty state and Plan Tier badge
- Merchant creates, toggles, edits, and deletes an Order Subtotal Rule
- Out-of-sync warning banner exposes Retry Sync action

</details>

## Risk & security

> *Security review ran **unpinned** under AGY advisory model policy (`model_policy.enforcement.agy: advisory` in `.pdlc/agent-policy.yaml`). Greenfield repo: grounded in planning artifacts, `openspec/config.yaml`, `glossary/*.md`, and `.gitignore` (no app controllers exist yet; RuleFence has no in-app user/RBAC role table — authorization is Shop-scoped via Shopify Session Tokens and server-side Plan Tier entitlements).*
>
> **CRITICAL unresolved risks:** None. Address the `HIGH` findings (`SEC-01`–`SEC-07`) and confirm the human decisions (`SEC-15`) prior to or during apply.

## Open decisions & assumptions _(the grill-me Q/A)_

**Assumptions the agent made** — confirm or correct:

- **Which rule types should this first change build in the Shopify Function and admin UI?** → Design the DB/service model for all three v1 rule types (Order Subtotal Rule, Quantity Limit Rule, Case-Pack Multiple Rule plus product/variant scoping), but implement the Shopify Function evaluator and Embedded App UI only for Order Subtotal Rule now. _(from user-decision (grill-me round 1))_
- **Should we scaffold with Shopify's React Router v7 template or the legacy Remix template?** → Use the already-scaffolded JavaScript Shopify React Router 7.18.2 app (@shopify/shopify-app-react-router ^4.0.7, app/*.js/*.jsx) instead of legacy Remix. _(from user-decision + inspected repo scaffold)_
- **How should we handle Shopify's silent 10,000-byte Function metafield input limit?** → Use one compact $app: JSON Rule Metafield (short keys, compact rule IDs, schema v: 1) attached to the Validation Resource, rejecting saves/activates that push active UTF-8 JSON >= 9,500 bytes (reserving out_of_sync strictly for transient Shopify API failures). _(from user-decision (grill-me round 1 + adversarial review reconciliation))_
- **How should Prisma support SQLite in dev and PostgreSQL in production?** → Use one SQLite Prisma schema for dev with strictly portable column types (String, Int, Boolean, DateTime, cuid()/uuid() IDs — no native enum/Json/@db.*), plus a documented PostgreSQL provider swap and baseline migration regeneration. _(from user-decision (grill-me round 1))_
- **For Order Subtotal Rules, should we compare against the subtotal before or after cart discounts?** → Compare against cart.cost.subtotalAmount (before cart-level discounts; follows store tax-inclusive/exclusive subtotal setting). _(from user-decision (grill-me round 2))_
- **How should multi-currency checkouts evaluate a shop-currency threshold?** → Convert the rule threshold using Shopify's Presentment Currency Rate (presentmentCurrencyRate) via fixed-point minor-unit arithmetic; fail open (skip rule) if the rate is missing, unparseable, or <= 0. _(from user-decision (grill-me round 2))_
- **What should happen if saving a rule to Prisma succeeds but syncing the Rule Metafield to Shopify fails?** → Keep the DB save, mark the Shop Sync Status as out_of_sync, and surface a Retry Sync action in the Embedded App. Byte-limit (>= 9,500 UTF-8 bytes) and Entitlement Service errors reject before DB write. _(from user-decision (grill-me round 2))_
- **How should Order Subtotal Rules handle cart updates vs standard/express checkout?** → Empty cart (0 lines) always passes. Minimum subtotal checks run on checkout/express checkout steps (not CART_INTERACTION, so buyers can add items below the minimum to build a cart); maximum subtotal checks run at all buyerJourney steps (cart updates, standard checkout, and Express Checkout). _(from user-decision (adversarial review follow-up))_
- **Should this bootstrap change include deleting a rule?** → Yes — include Delete Rule as a POST action with UI confirmation so Merchants can remove obsolete rules and reclaim Free Plan Tier slots and metafield byte budget. _(from user-decision (adversarial review follow-up))_
- **How should Free plan gating be enforced before Billing API is added?** → Default every new Shop to Free (1 active Order Subtotal Rule; disabled drafts allowed), enforce server-side inside a DB transaction in the Entitlement Service, and test Starter/Pro tiers via DB seed or unit tests only. _(from user-decision (grill-me round 3))_
- **When a merchant uninstalls the app, should saved rules be deleted immediately or retained until shop/redact?** → Delete Offline Sessions immediately on app/uninstalled (guarded against out-of-order delivery after reinstall), mark the Shop uninstalled, retain Rules for 48 hours for reinstalls (re-syncing on reinstall), and wipe all Shop data idempotently on shop/redact. _(from user-decision (grill-me round 3))_
- **If the Shopify Function crashes or times out at runtime, should checkout fail open or fail closed?** → Fail open (blockOnFailure: false) so a runtime error or timeout never halts all checkouts on a Merchant's store. _(from user-decision (grill-me round 3 + SEC-15d confirmed))_
- **Staff access model (SEC-15a): rely on Shopify Admin app-access permissions with offline sessions only?** → Yes — use Shopify Admin app-access permissions with offline sessions only for v1. _(from user-decision (SEC-15a))_
- **Retry Sync over-entitlement (SEC-15b): what if a Free Shop holds more than 1 active rule?** → Refuse Retry Sync until the Free Shop disables extra active rules (down to 1). _(from user-decision (SEC-15b))_
- **Per-Shop total rule cap (SEC-15c): how many total rules (including disabled drafts) may a Shop store?** → Cap at 50 total rules per Shop (including disabled drafts) to bound DB and UI growth. _(from user-decision (SEC-15c))_

## What you are approving

Approving this plan authorises apply to build **bootstrap-rulefence-app** as scoped above. It records you as the plan approver
(`plan_approved_by` in `.openspec.yaml`, via `.pdlc/plan-sign-off.cjs`). Resolve every OPEN item first.

