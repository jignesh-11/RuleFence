# Technical Glossary

Terms in this file describe architecture, implementation, tool, platform, and protocol concepts used across specification artifacts.

**How to use:** Add a row for every tech term your team uses (framework names, component
names, patterns, infra concepts). This prevents specs from mixing "dxDataGrid" with "grid"
or "EF Core" with "ORM". Seed this file before writing your first spec.

| Term | Definition | Use When | Avoid |
| --- | --- | --- | --- |
| Embedded App | The Shopify React Router v7 application using `@shopify/shopify-app-react-router`, Polaris UI, and App Bridge inside Shopify Admin. | Describing the merchant-facing web application. | Remix app (for new code), admin portal |
| GraphQL Admin API | Shopify's GraphQL Admin API used for all server-to-Shopify reads and mutations (no REST Admin API). | Describing Admin API integrations such as `validationCreate`, `validationUpdate`, and `metafieldsSet`. | REST API, Admin REST |
| Shopify Function | The single WebAssembly (`Wasm`) extension targeting `cart.validations.generate.run` (budget: `< 256 KiB`). | Describing the edge-evaluated checkout validation engine. | Checkout Script, Shopify Script |
| Validation Resource | Shopify's `Validation` GraphQL object (`gid://shopify/Validation/...`) registered via `validationCreate` and owning the rule metafield. | Describing the active Function registration on a Shop. | CartValidation, validation hook |
| Rule Metafield | The single `$app:` JSON metafield attached to the `Validation` resource storing compact active rules (hard save limit `< 10,000` bytes). | Describing how rule configuration reaches the Shopify Function. | Shop metafield, AppInstallation metafield |
| Prisma ORM | The database access layer using a single SQLite schema in dev with portable column types and a documented PostgreSQL swap for production. | Describing database schema, migrations, and queries. | raw SQL, EF Core |
| Session Token | Shopify's signed JWT verified by `@shopify/shopify-app-react-router` on every embedded admin loader and action. | Describing authentication for admin requests. | cookie auth, API token |
| Offline Session | A shop-scoped Shopify session stored in Prisma without storing buyer or staff PII. | Describing how RuleFence authenticates Admin API calls for a Shop. | online session, user session |
| HMAC Verification | Cryptographic verification of Shopify's `X-Shopify-Hmac-Sha256` webhook signature, returning `401 Unauthorized` on mismatch. | Describing webhook authenticity validation. | signature check |
| Fail Open | Setting `blockOnFailure: false` on the Validation Resource so runtime crashes or timeouts in the Function allow checkout to proceed. | Describing crash/timeout resilience vs normal rule violations. | silent ignore |
| Presentment Currency Rate | Shopify's checkout `presentmentCurrencyRate` multiplier used to convert shop-currency thresholds into the buyer's checkout currency. | Describing multi-currency rule evaluation inside the Shopify Function. | FX API, live rate |
| Entitlement Service | The server-side service enforcing Plan Tier rule limits and rule-type gating before DB persistence and metafield sync. | Describing server-side Free/Starter/Pro enforcement. | UI gate, billing check |
| Rule Sync Service | The server-side service that compiles compact active rules, checks the `< 10,000`-byte limit, ensures the Validation Resource exists, and writes the Rule Metafield. | Describing database-to-Shopify rule synchronization. | metafield helper |
| Compliance Topics | The `compliance_topics` section in `shopify.app.toml` where mandatory Privacy Compliance Webhooks are registered. | Describing TOML configuration of privacy webhooks. | `topics` (for privacy webhooks) |
