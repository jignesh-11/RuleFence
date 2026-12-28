## Context

RuleFence: Order & Cart Limits is a greenfield paid public Shopify App Store app (`openspec/config.yaml:156`) targeting all Shopify plans (Basic, Grow, Advanced, Plus) and Express Checkouts (Shop Pay, Apple Pay, PayPal, Google Pay). This bootstrap change stands up the Embedded App (`@shopify/shopify-app-react-router`, API version `2026-07` / `ApiVersion.July26`, JavaScript React Router `7.18.2`), mandatory Privacy Compliance Webhooks, a single zero-dependency Shopify Function (`cart.validations.generate.run`, Wasm `< 256 KiB`), a portable Prisma ORM schema (SQLite dev / PostgreSQL-ready), server-side Entitlement Service (`Free`: 1 active Order Subtotal Rule), Rule Sync Service (`$app:rulefence` / `config`, `< 9,500` UTF-8 bytes), and minimal Polaris UI.

No repository ADRs apply to the app domain (`qa-tests/ADR-qa-engine.md` covers the PDLC QA engine only). No wireframe was provided; the UI uses baseline Polaris Embedded App patterns (`EmptyState`, `IndexTable`/`Card`, `FormLayout`, `Banner`, `Modal`).

## Goals / Non-Goals

**Goals:**
- Enforce server-side Order Subtotal Rules on all Shopify plans including Express Checkouts with zero theme edits and zero checkout calls to the app server.
- Keep all active rules inside **1** Validation Resource and **1** compact `$app:rulefence` / `config` (`v: 1`) Rule Metafield (well under Shopify's 25-validation cap and silent 10,000-byte Function input cap).
- Pass Shopify App Store technical review fundamentals from day one: GraphQL Admin API only, least-privilege scopes (`read_validations,write_validations`), `compliance_topics`, raw-body HMAC Verification (`401`), Offline Sessions with no PII, and Fail Open (`blockOnFailure: false`).
- Keep route loaders/actions thin, delegating schema validation, transactional entitlement gating, GraphQL sync, and webhook lifecycle logic to focused `app/services/*.server.ts` modules.
- Support zero-friction local dev (SQLite) while guaranteeing clean portability to PostgreSQL.

**Non-Goals:**
- Shopify Billing API (`appSubscriptionCreate`) and plan upgrade/downgrade flows (next change).
- Function evaluation, UI forms, and `read_products` picker for `Quantity Limit Rule`, `Case-Pack Multiple Rule`, tags/collections/customer-tag/country scoping, or schedule windows (next changes).
- Multi-metafield sharding beyond 9,500 UTF-8 bytes.
- Rule simulator/preview UI.

## Architecture Overview (C4 Diagrams)

### C4 Level 1 — System Context

```mermaid
flowchart LR
  merchant["Merchant (Store Staff)"]
  buyer["Buyer (Storefront / Express Checkout)"]
  rulefence["RuleFence Embedded App (React Router v7 + Wasm Function)"]
  shopifyAdmin["Shopify Admin & GraphQL API (2026-07)"]
  shopifyEdge["Shopify Checkout Edge Runtime"]

  merchant -->|"Configures Order Subtotal Rules (Session Token)"| rulefence
  rulefence -->|"GraphQL validationCreate / metafieldsSet (Offline Session)"| shopifyAdmin
  shopifyAdmin -->|"Webhooks: app/uninstalled, compliance_topics (HMAC)"| rulefence
  buyer -->|"Cart updates, checkout, Express Checkout"| shopifyEdge
  shopifyEdge -->|"Executes cart.validations.generate.run Wasm (zero app server calls)"| rulefence
```

**Key boundary:** Checkout traffic NEVER calls RuleFence's web server. Only admin configuration and Shopify webhooks touch our Node/React Router server.

### C4 Level 2 — Container Diagram

```mermaid
flowchart TB
  subgraph MerchantBrowser["Merchant Browser (Shopify Admin iframe)"]
    polaris["Polaris + App Bridge UI"]
  end

  subgraph AppServer["RuleFence Server (Node 22 + React Router v7)"]
    routes["Routes (app.* / webhooks.* / auth.*)"]
    services["Services: rules, rule-schema, entitlements, rule-sync, shop-lifecycle"]
    prisma["Prisma ORM"]
    db[("Database (SQLite dev / PostgreSQL prod)")]
  end

  subgraph ShopifyCloud["Shopify Platform (API 2026-07)"]
    gql["GraphQL Admin API"]
    validation["Validation Resource (gid://shopify/Validation/...)"]
    metafield["Rule Metafield ($app:rulefence / config, JSON v1, < 9,500 B)"]
    wasm["Shopify Function Wasm (cart.validations.generate.run, < 256 KiB)"]
  end

  polaris -->|"HTTPS + Session Token"| routes
  routes --> services
  services --> prisma
  prisma --> db
  services -->|"Offline Session (GraphQL only)"| gql
  gql --> validation
  validation --> metafield
  metafield -->|"Input Query Variable"| wasm
```

**Responsibilities:**
- `routes`: Thin HTTP adapters; authenticate via Session Token or raw-body HMAC; validate method (`POST` for mutations); map service errors to responses.
- `services`: Pure domain validation, transactional `Plan Tier` enforcement, idempotent `Validation Resource` reconciliation, compact JSON compilation, and webhook lifecycle guards.
- `wasm`: Zero-dependency pure evaluator; fixed-point minor-unit math; Fail Open on invalid metafield or invalid `Presentment Currency Rate`.

### C4 Dynamic — Rule Save & Checkout Evaluation

```mermaid
sequenceDiagram
  participant M as Merchant UI
  participant R as app.rules.* POST Action
  participant E as Entitlement + Schema Services
  participant DB as Prisma DB
  participant S as Rule Sync Service
  participant G as Shopify GraphQL Admin API
  participant W as Function Wasm (Checkout Edge)

  M->>R: POST rule form (Session Token)
  R->>E: Validate schema, template tokens, active count & byte ceiling
  alt Invalid / Free limit / >= 9,500 UTF-8 B
    E-->>R: Reject before DB write
    R-->>M: 400/403 with field error
  else Valid
    E->>DB: Transaction: upsert/toggle Rule + check active count
    R->>S: syncShopRules(shopId)
    S->>G: Query validations by functionHandle + metafieldsSet(compareDigest)
    alt Transient API / userErrors
      S->>DB: Mark syncStatus = out_of_sync
      R-->>M: Saved + out_of_sync warning (Retry Sync)
    else Success
      S->>DB: Save validationId, metafieldDigest, syncStatus = synced
      R-->>M: Saved + synced
    end
  end
  Note over W: Later, Buyer checks out (no call to RuleFence server)
  W->>W: Read $app:rulefence/config v1 -> evaluate Order Subtotal Rules -> operations[].validationAdd.errors[]
```

## Decisions

### 1. Stack & API Pinning
- **Decision:** Build on the already-scaffolded **JavaScript** React Router `7.18.2` app (`@shopify/shopify-app-react-router ^4.0.7`, `app/*.js/*.jsx`, `vite.config.js`, `future.expiringOfflineAccessTokens: true`), Polaris UI, App Bridge, GraphQL Admin API only. Align one pinned API version (`2026-07` / `ApiVersion.July26`, already used by `app/shopify.server.js`) consistently across `shopify.app.toml`, webhooks, `app/shopify.server.js`, and `extensions/rulefence-validator/shopify.extension.toml`. Remove template demo configs/routes (`[product.metafields.app.demo_info]`, `[metaobjects.app.example]`, `[events]`, `webhooks.products.update.jsx`, `app.additional.jsx`).
- **Why:** Reuses the existing repo scaffold cleanly while keeping the `cart.validations.generate.run` output contract (`operations[].validationAdd.errors[]` targeting `"$.cart"`) uniform across app, webhooks, and extension.
- **Alternative rejected:** Legacy Remix template (deprecated maintenance path); REST Admin API (deprecated and disallowed by project rules); rewriting the scaffolded JS app to TS during bootstrap.

### 2. Single Shopify Function + Compact Versioned Rule Metafield
- **Decision:** One zero-runtime-dependency Wasm Function targeting `cart.validations.generate.run`, reading `$app:rulefence` / `config` (`type: "json"`) on the `Validation Resource` (`gid://shopify/Validation/...`). Compact payload schema:
  ```json
  {
    "v": 1,
    "c": "USD",
    "r": [
      { "k": 1, "t": "s", "p": 0, "mn": 5000, "mx": 20000, "m": "Min {{min}}, cart {{current}}." }
    ]
  }
  ```
  Keys: `v` (schema version `1`), `c` (shop ISO currency code), `r` (active rules sorted by priority `p` ascending then `k`), `k` (compact per-shop integer key), `t` (`"s"` = Order Subtotal Rule), `mn`/`mx` (optional non-negative minor-unit integers), `m` (optional validated Custom Error Message).
- **Why:** Keeps stores well under the 25-validation cap, prevents silent `null` reads above Shopify's 10,000-byte Function metafield limit (hard pre-write rejection at `>= 9,500` UTF-8 bytes via `Buffer.byteLength`), and protects the `< 256 KiB` Wasm cap. `$app:` reserved namespace blocks edits by merchants or other apps.
- **Alternative rejected:** One Function per rule (hits 25-function store cap); Shop/AppInstallation metafield (cannot be resolved by Function input query variables); sharded metafields (premature complexity before stores reach 9.5 KB).

### 3. Fixed-Point Minor-Unit Math & `buyerJourney.step` Gating
- **Decision:** Parse decimal GraphQL `Money` / `Decimal` strings (`subtotalAmount.amount`, `presentmentCurrencyRate`) directly into scaled integers without floating-point arithmetic or external decimal libraries. Use a compact built-in ISO currency exponent table (`0` for JPY/KRW/VND/etc., `3` for KWD/BHD/OMR/JOD/TND, `2` default).
  - Empty cart (`lines.length === 0`): always pass (`operations: []`).
  - Minimum subtotal (`mn`): evaluate only when `buyerJourney.step` is `CHECKOUT_INTERACTION` or `CHECKOUT_COMPLETION` (so `CART_INTERACTION` never blocks adding an item below the minimum).
  - Maximum subtotal (`mx`): evaluate at all `buyerJourney.step` values (including `CART_INTERACTION`, standard checkout, and Express Checkout).
  - Multi-currency: convert `mn`/`mx` from shop currency `c` to checkout currency using `presentmentCurrencyRate`. Missing, unparseable, `<= 0`, or non-finite rate skips that rule (fail open).
  - If `subtotalAmount.currencyCode` mismatches or `subtotalAmount` is missing, fail open without throwing.
- **Why:** Avoids floating-point rounding bugs (`0.1 + 0.2`), protects `/cart/add` usability, preserves Express Checkout blocking, and keeps Wasm binary tiny.

### 4. Portable Prisma Schema (SQLite Dev → PostgreSQL Prod)
- **Decision:** Single `prisma/schema.prisma` using `provider = "sqlite"` for dev with strictly portable types (`String`, `Int`, `Boolean`, `DateTime`, `cuid()` PKs; NO native `enum`, `Json`, autoincrement-dependent business logic, or `@db.*` annotations):
  - `Session`: standard schema required by `@shopify/shopify-app-session-storage-prisma` (Offline Sessions only; optional PII fields left unused/null) plus `createdAt DateTime @default(now())` for scoping uninstall session deletion and verifying live reinstalls.
  - `Shop`: `id` (`cuid`), `shop` (`@unique`), `planTier` (`"free"` | `"starter"` | `"pro"`), `currencyCode`, `previousCurrencyCode` (`String?`), `currencyChangedAt` (`DateTime?`), `syncStatus` (`"synced"` | `"out_of_sync"`), `syncError`, `validationId`, `metafieldDigest`, `nextRuleKey` (`Int`, monotonically incremented per Shop for compact metafield `k`), `lastInstalledAt` (`DateTime`, updated **only** in `afterAuth`), `lastUninstalledAt` (`DateTime?`, preserved across reinstalls for Option A `shop/redact` guarding), `uninstalledAt`, `createdAt`, `updatedAt`.
  - `Rule`: `id` (`cuid`), `shopId` (FK to `Shop`, indexed, plus `@@unique([id, shopId])` for IDOR-safe scoping), `compactKey` (`Int`, unique per `[shopId, compactKey]`), `name`, `type` (`"order_min_max_subtotal"` | `"quantity_min_max"` | `"case_pack_multiple"`), `enabled` (`Boolean`), `priority` (`Int`), `minAmountMinor` (`Int?`, capped safely below PostgreSQL `INT4` max `2,147,483,647`), `maxAmountMinor` (`Int?`, capped safely below `INT4` max), `minQuantity` (`Int?`), `maxQuantity` (`Int?`), `casePackMultiple` (`Int?`), `scopeType` (`"all"` | `"products"` | `"variants"`), `scopeIdsJson` (`String?`), `customMessage` (`String?`), `createdAt`, `updatedAt`.
  - `WebhookReceipt`: `id` (`cuid`), `webhookId` (`@unique`), `topic`, `shop`, `receivedAt` (inserted inside the same `prisma.$transaction` as webhook mutations).
- **Why:** Zero-dependency local dev without Docker; clean move to PostgreSQL by switching `provider = "postgresql"` and regenerating the baseline migration.
- **Alternative rejected:** Maintaining two divergent Prisma schemas during bootstrap; SQLite-only DDL replayed on PostgreSQL (fails due to incompatible types).

### 5. Idempotent Sync & Optimistic Concurrency
- **Decision:** `Rule Sync Service` runs a per-Shop serialized sync with outbound `AbortSignal.timeout`:
  1. Ensure `validationId` exists by querying `validations(first: 25)` and matching `shopifyFunction.handle === "rulefence-validator"` (app-owned only). Reuse if found; call `validationCreate` with `functionHandle`, `enable: true`, and `blockOnFailure: false` only if absent.
  2. If the cached `validationId` returns `NOT_FOUND` on update or was manually disabled, re-reconcile from `validations` and re-enable on active rules (syncing `r: []` cleanly when `0` active rules exist after delete or last-disable).
  3. Write `$app:rulefence` / `config` via `metafieldsSet` passing the live `compareDigest` when known. On digest mismatch, re-read current digest and retry once; mark `out_of_sync` if the retry fails.
  4. Check **both** top-level GraphQL `errors` and mutation `userErrors`. Store updated `metafieldDigest` and `syncStatus: "synced"`. On transient errors, mark `syncStatus: "out_of_sync"` with a safe mapped error summary (no tokens or raw stack traces) while keeping the DB save.
- **Why:** Prevents duplicate Validation Resources toward the 25-validation cap and protects concurrent updates without silent overwrites.

### 6. Entitlement Service & Code-Marker Hygiene
- **Decision:** Define `PLAN_ENTITLEMENTS` map with `free` (`maxActiveOrderSubtotalRules: 1`, `allowQuantityRules: false`, `allowCasePackRules: false`), `starter`, and `pro` entries marked with billing-pending metadata (no `TODO`, `FIXME`, `mock`, or `placeholder` words in production code). Enforce a global **50 total Rules per Shop cap** (including disabled drafts) and `Free` active limit inside `prisma.$transaction` on create, edit, enable, and `Retry Sync` (refusing `Retry Sync` if a `Free` Shop holds `> 1` active rule until extras are disabled). Staff access uses Shopify Admin app-access permissions with Offline Sessions only for v1.
- **Why:** Server-side enforcement prevents UI/request tampering before Billing API lands while bounding DB/UI growth. Disabled draft rules remain allowed on `Free` up to the 50-rule total cap.

### 7. Custom Error Message Single-Pass Token Renderer
- **Decision:** Shared pure logic contract (server validates, Function renders): max `250` UTF-8 bytes, plain text only, strip ASCII control characters, reject unknown tokens (anything other than `{{min}}`, `{{max}}`, `{{current}}`) and tokens whose bound is unset. Render via single-pass string scan (no regex backtracking, no `eval`). Default messages when blank:
  - Minimum: `"Order subtotal must be at least {{min}}. Your current subtotal is {{current}}."`
  - Maximum: `"Order subtotal must be at most {{max}}. Your current subtotal is {{current}}."`

### 8. Webhook Lifecycle & Out-of-Order Safety
- **Decision:** Place `webhooks.app.uninstalled.tsx` and `webhooks.compliance.tsx` outside `/app` middleware. Do NOT call `request.json()`/`text()` before `authenticate.webhook(request)` so Shopify's HMAC check sees the raw body and returns `401 Unauthorized` on mismatch (`405` on non-`POST`; return `500` on DB outages so Shopify retries).
  - Insert `X-Shopify-Webhook-Id` into `WebhookReceipt` inside the **same `prisma.$transaction`** as handler mutations (catching unique constraint `P2002` idempotently with `200 OK` and matching `topic` + `shop`).
  - `app/uninstalled`: compare `X-Shopify-Triggered-At` against dedicated `Shop.lastInstalledAt` inside a transaction (never `Shop.updatedAt`); if `X-Shopify-Triggered-At` is missing or unparseable, ignore deterministically without deleting sessions or marking uninstalled (logged without PII; `shop/redact` remains GDPR backstop). Otherwise delete Offline Sessions with `createdAt <= eventTime`, set `uninstalledAt`, and advance `lastUninstalledAt`, retaining `Rule` rows for 48 hours.
  - `afterAuth`: upsert `Shop` (`planTier: "free"`), update `lastInstalledAt`, clear `uninstalledAt`, **preserve `lastUninstalledAt`**, and trigger non-blocking `Rule Sync Service` reconcile (catching transient errors as `out_of_sync`). If `Shop.currencyCode` changed since the prior install/auth, auto-disable existing enabled `order_min_max_subtotal` rules (preserving minor-unit integers) and record `previousCurrencyCode` / `currencyChangedAt` so `/app` displays a dismissible warning banner until the merchant reviews and re-enables them (`ADV-18`). Keep `GET /app` strictly read-only.
  - `shop/redact` (Option A / `SEC-03`): if `Shop` is absent, return `200 OK`. Skip erasure only when (a) `eventTime !== null && lastInstalledAt > eventTime`, OR (b) `uninstalledAt === null && lastUninstalledAt !== null && lastInstalledAt > lastUninstalledAt` AND a live offline `Session` exists with `createdAt > lastUninstalledAt`. Zero outbound calls during webhooks are preserved. *Residual trade-off:* if Shopify completely drops `app/uninstalled` AND the merchant reinstalls within 48h, `lastUninstalledAt` remains `null`, so `shop/redact` erases the shop and the merchant re-authenticates on next open. When redacting, delete `Session`, `Rule`, `WebhookReceipt`, and `Shop` in a transaction.
  - `customers/data_request` / `customers/redact`: return `200 OK` immediately without logging or storing buyer payload fields.

## Risks / Trade-offs

- **[Risk] Express Checkout / theme cart drawer error rendering variance** → Mitigation: Verify on a real Shopify dev store during runtime verification (standard checkout, Shop Pay/test express flow, cart updates).
- **[Risk] Single 9,500-byte Rule Metafield ceiling fills up when later changes add product/tag/collection lists** → Mitigation: Versioned compact payload (`v: 1`) allows clean migration to sharded metafields or metaobjects in a future change.
- **[Risk] Concurrent sync across multiple Node instances** → Mitigation: `metafieldsSet` `compareDigest` optimistic concurrency handles multi-instance races safely alongside the per-Shop single-flight guard within a process.
- **[Risk] Tax-inclusive stores include tax in `cart.cost.subtotalAmount`** → Mitigation: Document clearly in the admin form helper text so Merchants know the rule compares against the checkout subtotal as configured in Shopify Admin.
- **[Risk] Shopify automated review hits live HTTPS endpoints** → Mitigation: Partner Dashboard URLs, privacy policy URL, and HTTPS deployment are tracked outside repo as release prerequisites.

## Migration Plan

### Initial Deployment (Greenfield)
1. **Dev (SQLite):** Run `npm install`, `npx prisma migrate dev --name init`, build the Shopify Function (`npm run build`), verify Wasm size `< 256 KiB`, and run `shopify app dev` / `shopify app deploy` against a dev store.
2. **Production (PostgreSQL):** Change `provider = "sqlite"` to `provider = "postgresql"` in `prisma/schema.prisma`, remove SQLite-specific `prisma/migrations/**`, run `npx prisma migrate dev --name init_postgres` (baseline migration for PostgreSQL), apply via `npx prisma migrate deploy`, configure production env vars (`SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `SCOPES=read_validations,write_validations`, `DATABASE_URL`), and deploy the app + extension (`shopify app deploy`).

### Rollback Strategy
- **Database rollback (dev / greenfield prod):** Because this change introduces only new tables (`Session`, `Shop`, `Rule`, `WebhookReceipt`) with no existing data, rollback drops the bootstrap schema (`prisma migrate reset` in dev, or restore pre-deploy database snapshot / reverse DDL dropping `WebhookReceipt`, `Rule`, `Shop`, `Session` in FK order in prod).
- **Shopify Extension rollback:** Re-deploy the previous release version via Shopify Partner Dashboard or set the Validation Resource `enable: false` via GraphQL `validationUpdate` (with `blockOnFailure: false` already protecting live checkouts).
- **Rehearsal status:** Not rehearsed yet (greenfield change prior to apply).

## Security Considerations

> *Security review ran **unpinned** under AGY advisory model policy (`model_policy.enforcement.agy: advisory` in `.pdlc/agent-policy.yaml`). Greenfield repo: grounded in planning artifacts, `openspec/config.yaml`, `glossary/*.md`, and `.gitignore` (no app controllers exist yet; RuleFence has no in-app user/RBAC role table — authorization is Shop-scoped via Shopify Session Tokens and server-side Plan Tier entitlements).*
>
> **CRITICAL unresolved risks:** None. Address the `HIGH` findings (`SEC-01`–`SEC-07`) and confirm the human decisions (`SEC-15`) prior to or during apply.

### Trust Boundary

- **Merchant Browser → `/app/*` routes (untrusted client inside Shopify Admin iframe):** Authenticate every loader and action via Shopify Session Token (`authenticate.admin(request)`); derive `shop` strictly from the verified session, never from URL query or form parameters. Require embedded CSP headers (`frame-ancestors` scoped to Shopify Admin and the verified shop via `addDocumentResponseHeaders` in `app/entry.server.tsx`) — never `frame-ancestors *` or `X-Frame-Options: DENY`.
- **Shopify Platform → `/webhooks/*` routes (unauthenticated internet edge):** Place `webhooks.app.uninstalled.tsx` and `webhooks.compliance.tsx` outside `/app` auth/layout middleware and ensure `app/root.tsx` performs no admin auth. Pass the raw request untouched to `authenticate.webhook(request)` (no prior `request.json()`/`text()`), enforce `POST`-only (`405` otherwise), enforce a route body-size ceiling, and guarantee ErrorBoundaries never convert a `401 Unauthorized` into `302` or `500`. In `webhooks.compliance.tsx`, dispatch topics via an exhaustive `switch` (`CUSTOMERS_DATA_REQUEST`, `CUSTOMERS_REDACT`, `SHOP_REDACT`).
- **Pre-auth route (`auth.login` / `auth.$.tsx`):** Validate any user-supplied `?shop=` parameter strictly against `^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$` to prevent open-redirect/SSRF abuse, and restrict post-action redirects to hardcoded internal paths (`/app`, `/app/rules/${saved.id}`).
- **App Server → Shopify GraphQL Admin API (`2026-07`):** Outbound calls use Offline Sessions exclusively over GraphQL (no REST Admin API), least-privilege scopes (`read_validations,write_validations` only — `read_products` deferred), explicit request timeouts (`AbortSignal.timeout`), and zero outbound calls during webhook handling or checkout.
- **Checkout Edge (Buyer → Shopify Function Wasm):** Zero network calls to RuleFence's server. The `$app:rulefence` / `config` Rule Metafield is namespace-reserved from merchants and other apps, yet treated as untrusted input inside Wasm (strict schema validation + Fail Open `blockOnFailure: false`).

### Data Sensitivity

- **`Session.accessToken` (and `refreshToken`, if expiring offline tokens are ever enabled):** Stored solely server-side in Prisma (`Session`). Never returned from loaders/actions (use explicit Prisma `select` projections — never serialize raw `Session` or `Shop` entities), never placed in client bundles or `$app:rulefence` metafields, and never logged (configure the Shopify SDK logger so `Authorization` headers, cookies, and HMAC headers are never dumped on error).
- **Zero buyer/staff PII:** Offline Sessions (`isOnline: false`) must not populate `firstName`, `lastName`, `email`, `accountOwner`, `collaborator`, or `userId`. `customers/data_request` and `customers/redact` handlers return `200 OK` immediately without logging or storing request bodies or buyer fields. Minimize `extensions/rulefence-validator/src/run.graphql` to `buyerJourney.step`, `presentmentCurrencyRate`, `cart.lines { id }`, and `cart.cost.subtotalAmount { amount currencyCode }` (do not query `buyerIdentity`, `customer`, or `deliveryAddress` in bootstrap).
- **Internal operational metadata:** Do not expose `Shop.metafieldDigest`, internal `Shop.id`, or raw GraphQL/Prisma stack traces to the client; scrub `Shop.syncError` to safe, mapped summaries.
- **Local secrets & DB files:** Update `.gitignore` before scaffolding `.env` or running `prisma migrate dev` to ignore `.env`, `.env.*` (except `.env.example`), `*.sqlite*`, `*.db*`, `prisma/*.db*`, `.shopify/`, `node_modules/`, and `build/`/`dist/`. Production uses managed PostgreSQL over TLS (`sslmode=require`).

### Auth & Authorization

- **Multi-tenant isolation (IDOR prevention):** Scope every `Rule` query and mutation by both `id` and `shopId` from the verified Session Token (`@@unique([id, shopId])`, returning HTTP `404` when absent or mismatched). Never accept `shopId`, `shop`, `planTier`, `syncStatus`, `validationId`, `metafieldDigest`, or `compactKey` from client payloads.
- **Allowlisted inputs (mass-assignment defense):** Server-side Rule handlers explicitly pick validated fields only and reject `type !== "order_min_max_subtotal"` and `scopeType !== "all"` during bootstrap.
- **`POST`-only mutations & embedded CSRF protection:** All Rule mutations (create, edit, toggle, delete) and `Retry Sync` run strictly in `POST` actions (`405` on disallowed methods). Authenticate `POST` actions via App Bridge Bearer Session Token with no ambient `SameSite=None` cookie fallback; `afterAuth` handles reinstall upsert/sync so `GET /app` stays read-only.
- **Transactional server-side Entitlement Service:** Acquire a per-Shop row lock inside `prisma.$transaction` before counting active rules, incrementing `nextRuleKey`, and checking `Buffer.byteLength(JSON.stringify(payload), "utf8") < 9500` so concurrent requests under PostgreSQL `READ COMMITTED` cannot bypass the `Free` cap or exceed 10,000 bytes.

### Injection Surfaces

- **SQL / ORM:** Prisma parameterized queries only; forbid `$queryRawUnsafe`, `$executeRawUnsafe`, and interpolated SQL.
- **GraphQL:** Typed GraphQL variables for every query/mutation; never string-interpolate `shop`, `customMessage`, or IDs.
- **Custom Error Message template engine:** Plain-text only, max `250` UTF-8 bytes after sanitization. Strip ASCII C0/C1 control chars (`U+0000–U+001F`, `U+007F–U+009F`) and Unicode BiDi override/isolate controls (`U+202A–U+202E`, `U+2066–U+2069`). Reject unknown or stray `{{`/`}}` tokens. Render in Wasm via a single-pass linear scan (no regex backtracking, no `eval`, never re-scan substituted output).
- **Wasm `JSON.parse` & fixed-point math:** Wrap `JSON.parse` in `try/catch` and validate every field type and `v === 1`. Use a strict digit-only decimal parser, `Object.hasOwn`/`switch` currency exponent lookup, and overflow-safe `BigInt`/checked arithmetic (fail open on overflow). Hardcode output `target: "$.cart"`.

### AI features

This change calls no LLM or language model (no AI SDK, prompt, retrieval, tool calling, or model endpoint); OWASP Top 10 for LLM Applications (2025) does not apply.

### Security Findings & Mitigations

See [review-coverage.md](review-coverage.md) for the complete tracked findings table (`SEC-01` through `SEC-16`), including the 7 `HIGH` pre-build hygiene/concurrency items (`SEC-01`–`SEC-07`) and the 4 human product/security decisions (`SEC-15a–d`: staff access model, `Retry Sync` over-entitlement policy, per-Shop draft/total rule cap, and `Fail Open` acceptance).

### Security Checklist

- [ ] **Auth (Admin):** Every `/app/*` loader and action verifies Shopify Session Token via `authenticate.admin(request)`; derives `shop` solely from session (`SEC-07`, `SEC-10`).
- [ ] **Auth (Webhooks):** `webhooks.app.uninstalled.tsx` and `webhooks.compliance.tsx` sit outside `/app` middleware and `root.tsx` auth; raw-body HMAC Verification returns `401` (never `302`/`500`), `405` on non-`POST`, body-size capped, exhaustive topic `switch` (`SEC-10`, `SEC-16`).
- [ ] **Embedded CSP & Pre-auth:** `app/entry.server.tsx` applies `addDocumentResponseHeaders`; `auth.login` validates `?shop=` strictly against `*.myshopify.com`; redirects use hardcoded internal paths (`SEC-10`).
- [ ] **Multi-tenant IDOR & Mass Assignment:** `@@unique([id, shopId])` returning `404` on mismatch; explicit field allowlist rejecting deferred `type`/`scopeType` and server-owned columns (`SEC-08`).
- [ ] **POST-only & CSRF:** All mutations are `POST`-only; `afterAuth` handles reinstall upsert/sync so `GET /app` is read-only; no ambient cookie-only auth on `POST` (`SEC-07`, `SEC-12`).
- [ ] **Entitlement & Byte Ceiling Concurrency:** Per-Shop row lock inside `prisma.$transaction` serializes `Free` cap, `nextRuleKey`, and `Buffer.byteLength(JSON.stringify(payload), "utf8") < 9500` (`SEC-04`).
- [ ] **Pagination & Draft Cap:** `/app` list paginated with explicit field `select`; total rule/draft cap enforced (`SEC-09`, `SEC-15c`).
- [ ] **Injection & Parsing:** Prisma parameterized queries only; GraphQL variables only; single-pass plain-text Custom Error Message renderer (C0/C1 + BiDi stripped, stray `{{`/`}}` rejected); strict `JSON.parse` + digit-only decimal parser + `Object.hasOwn`/`switch` exponent lookup; `INT4` / `BigInt` overflow protection (`SEC-05`, `SEC-13`).
- [ ] **Secrets & Zero PII:** `.gitignore` ignores `.env`, `*.sqlite*`, `*.db*`, `.shopify/`, build outputs before scaffolding; `Session.accessToken` never in loaders/bundles/metafields/logs; `isOnline: false` with null PII fields asserted; `customers/*` payloads never logged; minimal `run.graphql`; scrubbed `syncError` (`SEC-06`, `SEC-14`).
- [ ] **Webhook Lifecycle & Integrity:** `WebhookReceipt` inserted inside handler transaction; `app/uninstalled` compares `X-Shopify-Triggered-At` against `Shop.lastInstalledAt`; `shop/redact` missing-uninstall edge case mitigated; DB outage returns `500` so Shopify retries (`SEC-01`, `SEC-02`, `SEC-03`, `SEC-16`).
- [ ] **Shopify Sync & Availability:** `read_validations,write_validations` least-privilege scopes; match `shopifyFunction.handle === "rulefence-validator"`; read live `compareDigest`; check both top-level `errors` and `userErrors`; `AbortSignal.timeout`; `blockOnFailure: false` (Fail Open); delete/last-disable syncs `r: []` (`SEC-11`).
- [ ] **AI / LLM:** Confirmed no LLM/language model is called.
- [x] **Human Decisions Recorded:** `SEC-15a` (Shopify Admin app-access permissions + offline sessions only), `SEC-15b` (refuse `Retry Sync` when Free holds `> 1` active rule), `SEC-15c` (50 total rules per Shop cap including drafts), `SEC-15d` (`Fail Open` / `blockOnFailure: false` confirmed).

## Open Questions

- None blocking implementation. Runtime verification on a Shopify development store will confirm exact Wasm binary size and Express Checkout error presentation for `2026-07`.
- New durable ADRs to record in `adr.md`: (1) Single Shopify Function + compact `$app:` Rule Metafield architecture; (2) Portable SQLite-dev / PostgreSQL-prod Prisma schema strategy; (3) Fail Open (`blockOnFailure: false`) & 48-hour uninstall retention lifecycle.
