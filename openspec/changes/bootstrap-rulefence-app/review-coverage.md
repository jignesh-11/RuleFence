# Review Coverage — `bootstrap-rulefence-app`

## Files reviewed
- [x] `.dockerignore` *(template baseline commit `7673fe4`)*
- [x] `.editorconfig` *(template baseline commit `7673fe4`)*
- [x] `.env.example`
- [x] `.eslintignore`
- [x] `.eslintrc.cjs`
- [x] `.gemini/extensions/shopify-dev-mcp/gemini-extension.json` *(template baseline commit `7673fe4`)*
- [x] `.gitignore`
- [x] `.graphqlrc.js` *(template baseline commit `7673fe4`)*
- [x] `.marscode/deviceInfo.json` *(template baseline commit `7673fe4`)*
- [x] `.mcp.json` *(template baseline commit `7673fe4`)*
- [x] `.npmrc` *(template baseline commit `7673fe4`)*
- [x] `.prettierignore` *(template baseline commit `7673fe4`)*
- [x] `CHANGELOG.md` *(template baseline commit `7673fe4`)*
- [x] `CLAUDE.md` *(template baseline commit `7673fe4`)*
- [x] `Dockerfile` *(template baseline commit `7673fe4`)*
- [x] `HOME-HANDOFF.md` *(setup & handoff notes; contains non-secret client_id and org ID, no credentials)*
- [x] `README.md`
- [x] `acceptance-tests/step_definitions/rules-management.steps.js` *(new: step definitions matching the 3 `@browser` scenarios in `rules-management-sync/spec.md`)*
- [x] `acceptance-tests/support/pages/rules.page.js` *(new: Page Object for embedded Shopify Admin Polaris UI with iframe support and explicit waits)*
- [x] `acceptance-tests/support/shop-db.js` *(new: lazy, non-destructive Prisma fixture helper for local dev SQLite)*
- [x] `adr/0001-single-shopify-function-compact-metafield.md` *(template baseline commit `7673fe4`)*
- [x] `adr/0002-portable-sqlite-dev-postgres-prod-prisma.md` *(template baseline commit `7673fe4`)*
- [x] `adr/0003-fail-open-and-48h-uninstall-retention.md` *(template baseline commit `7673fe4`)*
- [x] `app/components/RuleForm.jsx`
- [x] `app/db.server.js`
- [x] `app/entry.server.jsx`
- [x] `app/lib/currency.js`
- [x] `app/lib/shop-auth.server.js`
- [x] `app/lib/webhook-http.server.js`
- [x] `app/root.jsx` *(template baseline commit `7673fe4`)*
- [x] `app/routes.js` *(template baseline commit `7673fe4`)*
- [x] `app/routes/__tests__/app-routes.test.js` *(updated: added allowlisted embedded launch params redirect preservation test)*
- [x] `app/routes/__tests__/webhooks.test.js`
- [x] `app/routes/_index/error.server.jsx` *(template baseline commit `7673fe4`)*
- [x] `app/routes/_index/route.jsx` *(updated: allowlist of Shopify embedded launch query params preserved on redirect to `/app`; non-allowlisted params dropped)*
- [x] `app/routes/_index/styles.module.css` *(template baseline commit `7673fe4`)*
- [x] `app/routes/app._index.jsx`
- [x] `app/routes/app.jsx` *(updated: added `rel="home"` to `/app` `<s-link>` in `<s-app-nav>` so clicking RuleFence in Shopify Admin sidebar navigates to `/app` instead of `/`)*
- [x] `app/routes/app.rules.$id.jsx`
- [x] `app/routes/app.rules.new.jsx`
- [x] `app/routes/auth.$.jsx`
- [x] `app/routes/auth.login/error.server.jsx` *(template baseline commit `7673fe4`)*
- [x] `app/routes/auth.login/route.jsx`
- [x] `app/routes/webhooks.app.uninstalled.jsx`
- [x] `app/routes/webhooks.compliance.jsx`
- [x] `app/services/__tests__/entitlements.test.js`
- [x] `app/services/__tests__/rule-schema.test.js`
- [x] `app/services/__tests__/rule-sync.test.js`
- [x] `app/services/__tests__/rules.test.js`
- [x] `app/services/__tests__/shop-lifecycle.test.js`
- [x] `app/services/entitlements.server.js`
- [x] `app/services/rule-schema.server.js`
- [x] `app/services/rule-sync.server.js`
- [x] `app/services/rules.server.js`
- [x] `app/services/shop-lifecycle.server.js`
- [x] `app/shopify.server.js`
- [x] `engineering-guidelines.md`
- [x] `extensions/rulefence-validator/__tests__/evaluator.test.js`
- [x] `extensions/rulefence-validator/package.json` *(updated: added `codegen` config pointing to `schema.graphql` and `src/*.graphql`)*
- [x] `extensions/rulefence-validator/schema.graphql` *(generated via `shopify app function schema`, API `2026-07`, 5,445 lines)*
- [x] `extensions/rulefence-validator/shopify.extension.toml`
- [x] `extensions/rulefence-validator/src/evaluator.js`
- [x] `extensions/rulefence-validator/src/index.js`
- [x] `extensions/rulefence-validator/src/run.graphql`
- [x] `package.json`
- [x] `pnpm-workspace.yaml` *(template baseline commit `7673fe4`)*
- [x] `prisma/migrations/20240530213853_create_session_table/migration.sql` *(template baseline commit `7673fe4`)*
- [x] `prisma/migrations/20261228091703_add_rulefence_models/migration.sql`
- [x] `prisma/migrations/20261228093214_add_lifecycle_and_currency_fields/migration.sql`
- [x] `prisma/migrations/migration_lock.toml`
- [x] `prisma/schema.prisma`
- [x] `public/rulefence-icon.png` *(brand app icon asset — official 1200x1200 RuleFence icon uploaded to Shopify Dev Dashboard; listed in `spec-sync-allow.txt`)*
- [x] `scripts/setup-local.ps1` *(idempotent Windows PowerShell setup script; no hardcoded secrets, copies `.env.example` only if `.env` absent)*
- [x] `scripts/setup-local.sh` *(idempotent macOS/Linux setup script; `set -euo pipefail`, no hardcoded secrets, copies `.env.example` only if `.env` absent)*
- [x] `shopify.app.toml`
- [x] `shopify.web.toml` *(template baseline commit `7673fe4`)*
- [x] `tsconfig.json` *(template baseline commit `7673fe4`)*
- [x] `vite.config.js` *(template baseline commit `7673fe4`)*
- [x] `vitest.config.js`

## Exposure review
- [x] `/app`, `/app/rules/new`, `/app/rules/:id` — newly exposed Embedded App routes; all gated by `authenticate.admin(request)` (Bearer Session Token) and `POST`-only mutations scoped by `@@unique([id, shopId])`.
- [x] `/webhooks/app/uninstalled`, `/webhooks/compliance` — unauthenticated edge endpoints outside `/app` middleware; gated by `POST`-only (`405`), `content-length` + streaming body cap (`413`), raw-body HMAC verification (`401`), and `ErrorBoundary` returning `null`.
- [x] `/auth/*`, `/` — pre-auth routes; `?shop=` strictly validated against `*.myshopify.com` or exact validated `SHOP_CUSTOM_DOMAIN`, `POST` guarded by `isAllowedOrigin`, redirects hardcoded to `/app`.

## Findings

| id | severity | file:line | fix-or-decision |
| --- | --- | --- | --- |
| SEC-01 | HIGH | `design.md` | Fix: insert `WebhookReceipt` inside the same `prisma.$transaction` as `app/uninstalled`/`shop/redact` mutations (verify HMAC first, catch `P2002` → `200 OK`, match `topic` + `shop`) so failed runs are retried by Shopify. |
| SEC-02 | HIGH | `design.md` | Fix: add dedicated `Shop.lastInstalledAt` (updated only in `afterAuth`, never `Shop.updatedAt`); compare `X-Shopify-Triggered-At` inside a transaction with deterministic missing/unparseable-header behavior. |
| SEC-03 | HIGH | `design.md`; `app/services/shop-lifecycle.server.js:311-345` | decision -> fix: Option A — track `Shop.lastUninstalledAt` (preserved across reinstalls) + `Session.createdAt`; skip `shop/redact` only when `uninstalledAt === null` and a live reinstall (`lastInstalledAt` + offline session `createdAt`) occurred strictly after `lastUninstalledAt` (also skip if `eventTime !== null && lastInstalledAt > eventTime`). Zero outbound calls during webhooks preserved; residual trade-off (dropped `app/uninstalled` + reinstall within 48h erases shop) documented in `design.md`. |
| SEC-04 | HIGH | `design.md`; `specs/rules-management-sync/spec.md` | Fix: acquire a per-Shop row lock inside `prisma.$transaction` before counting active rules, incrementing `nextRuleKey`, and checking `< 9,500` serialized UTF-8 bytes to prevent PostgreSQL `READ COMMITTED` TOCTOU races. |
| SEC-05 | HIGH | `design.md`; `specs/rules-management-sync/spec.md` | Fix: cap `minAmountMinor`/`maxAmountMinor`/`priority` below PostgreSQL `INT4` (`2,147,483,647`) or use `BigInt`, and use `BigInt`/overflow-safe math for Wasm `presentmentCurrencyRate` multiplication (fail open on overflow). |
| SEC-06 | HIGH | `.gitignore` | Fix: update `.gitignore` (`.env`, `.env.*` except `.env.example`, `*.sqlite*`, `*.db*`, `prisma/*.db*`, `.shopify/`, `node_modules/`, `build/`, `dist/`) before creating `.env` or running `prisma migrate dev`. |
| SEC-07 | HIGH | `proposal.md`; `specs/rules-management-sync/spec.md` | Fix: verify embedded `POST` actions require Bearer Session Token with no ambient `SameSite=None` cookie fallback; add `Origin`/`Sec-Fetch-Site` checks on cookie-backed pre-auth routes (`auth.login`, `_index`). |
| SEC-08 | MEDIUM | `design.md`; `specs/rules-management-sync/spec.md` | Fix: allowlist `Rule` input fields (`type === "order_min_max_subtotal"`, `scopeType === "all"`, ignore server-owned fields) and add `@@unique([id, shopId])` returning `404` on mismatch. |
| SEC-09 | MEDIUM | `design.md`; `specs/rules-management-sync/spec.md` | decision -> fix: Matched `SEC-15c` — enforce **50 total rules per Shop** (including disabled drafts) and paginate `/app` rule list with explicit field `select` and pre-query page clamping. |
| SEC-10 | MEDIUM | `proposal.md`; `design.md` | Fix: specify `addDocumentResponseHeaders` embedded CSP in `app/entry.server.tsx`, strict `*.myshopify.com` (plus optional `SHOP_CUSTOM_DOMAIN`) `?shop=` validation, hardcoded internal redirect targets, and ErrorBoundary preserving webhook `401`. |
| SEC-11 | MEDIUM | `design.md` | Fix: assert `shopifyFunction.handle === "rulefence-validator"` (app-owned) before updating validations; read live `compareDigest`; set `out_of_sync` if single retry fails; add `AbortSignal.timeout`; sync `r: []` on delete/last-disable. |
| SEC-12 | MEDIUM | `proposal.md`; `design.md` | Fix: move reinstall `Shop` upsert, `uninstalledAt` clearing, and initial sync out of `GET /app` into `afterAuth` (catching transient sync errors as `out_of_sync`) so `GET` loaders stay read-only. |
| SEC-13 | MEDIUM | `design.md`; `specs/checkout-validation-function/spec.md` | Fix: strict digit-only decimal parser, `Object.hasOwn`/`switch` currency exponent lookup, full `JSON.parse` field validation, strip C0/C1 + BiDi controls (`U+202A–U+202E`, `U+2066–U+2069`), reject stray `{{`/`}}`, measure `JSON.stringify` UTF-8 bytes, and minimize `run.graphql`. |
| SEC-14 | LOW | `design.md`; `specs/app-lifecycle-webhooks/spec.md` | Fix: explicit Prisma `select` projections, scrubbed `Shop.syncError`, redacted Shopify SDK logger, protect `refreshToken`, test `isOnline: false` + null PII fields, and prune aged `WebhookReceipt` rows on active shops. |
| SEC-15 | MEDIUM | `design.md`; `specs/app-lifecycle-webhooks/spec.md` | **Decided:** (a) Shopify Admin app-access permissions + offline sessions only; (b) refuse `Retry Sync` if a `Free` Shop holds `> 1` active rule until extras disabled; (c) cap at **50 total rules per Shop** (including disabled drafts); (d) `Fail Open` (`blockOnFailure: false`) confirmed. |
| SEC-16 | LOW | `proposal.md`; `design.md` | Fix: enforce `POST`-only (`405` otherwise) on webhook routes, exhaustive `switch` on `topic` in `webhooks.compliance.jsx`, webhook body-size ceiling (content-length + streaming), and return `500` (not `200`) on DB outage so Shopify retries. |
| ADV-01 | CRITICAL | `app/routes/webhooks.app.uninstalled.jsx:57-60`; `app/routes/webhooks.compliance.jsx:76-79` | fix (done): `ErrorBoundary()` now returns `null` so React Router preserves thrown HTTP status codes (`401`/`405`/`400`). |
| ADV-02 | CRITICAL | `app/services/shop-lifecycle.server.js:311-345` | decision -> fix: Option A applied — added `Shop.lastUninstalledAt` (preserved across reinstalls) and `Session.createdAt`; `handleShopRedact` skips erasure only when `uninstalledAt === null` and a live reinstall occurred strictly after `lastUninstalledAt` (or `lastInstalledAt > eventTime`). Zero outbound calls during webhooks preserved; residual dropped-webhook trade-off documented in `design.md`. |
| ADV-03 | MAJOR | `app/services/shop-lifecycle.server.js:197-240` | fix (done): deterministic guard ignores missing/unparseable `X-Shopify-Triggered-At` without deleting sessions or marking uninstalled, and scopes session deletion to `createdAt <= eventTime`. |
| ADV-04 | MAJOR | `app/routes/app.rules.$id.jsx:223-224` | fix (done): keyed `<RuleForm key={`${rule.id}:${rule.updatedAt}`} ... />` so Quick Action toggle updates form state cleanly and Save never reverts stale `enabled`. |
| ADV-05 | MAJOR | `prisma/schema.prisma:14`; `app/db.server.js:3-11`; `app/services/rules.server.js:19-40` | fix (done): replaced hardcoded SQLite URL with `url = env("DATABASE_URL")`, configured SQLite `PRAGMA busy_timeout = 5000;` via parameterized `$queryRaw`, and added `runTransactionWithRetry` for transient `SQLITE_BUSY`/`P2034`. |
| ADV-06 | MAJOR | `app/components/RuleForm.jsx:62,74,82,102,122`; `app/routes/auth.login/route.jsx:59` | fix (done): switched `<s-text-field>` handlers from `onChange` to `onInput` so UTF-8 byte counter and React state update live per keystroke. |
| ADV-07 | MAJOR | `app/routes/app._index.jsx:169-173,273-290`; `app/routes/app.rules.$id.jsx:264-295` | fix (done): cleared delete confirm state via `useEffect` after `actionData` finishes instead of synchronous unmount in `onSubmit`, and added `disabled={isSubmitting}` on delete/confirm-delete buttons. |
| ADV-08 | MAJOR | `app/routes/app._index.jsx:126-132`; `app/routes/app.rules.$id.jsx:130-143` | fix (done): returned `Response.json({ ok: false, intent, error: error.message, code: error.code }, { status: 404 })` so UI error banners render `actionData?.error`. |
| ADV-09 | MINOR | `app/services/rules.server.js:170-185` | fix (done): clamped `clampedPage` against `totalPages` before computing `skip` in `getShopOverview`. |
| ADV-10 | MINOR | `app/services/rules.server.js:285-315,405-435` | fix (done): moved deferred rule-type check inside locked `$transaction` and passed parsed `targetEnabled` instead of hardcoded `true` in both `createRule` and `updateRule`. |
| ADV-11 | MINOR | `app/services/rule-sync.server.js:212-310` | fix (done): paginated `validations(first: 25, after: $after)`, skipped `validationCreate` when `0` active rules and no existing resource, and enforced `blockOnFailure: false` on existing validations. |
| ADV-12 | MINOR | `app/services/rule-sync.server.js:390-400` | fix (done): passed Shopify's `liveDigest` directly without falling back to stale cached `shop.metafieldDigest` when `metafield: null`. |
| ADV-13 | MINOR | `app/lib/webhook-http.server.js:31-65` | fix (done): added `enforceWebhookBodyLimit(request)` streaming body-size cap (1 MiB) for chunked requests without `content-length`, invoked before `authenticate.webhook`. |
| ADV-14 | MINOR | `app/routes/app._index.jsx:308-310` | fix (done): replaced nested `<s-link><s-button>` with `<s-button href="/app/rules/new" variant="primary">`. |
| ADV-15 | MINOR | `app/routes/app._index.jsx:210-217`; `app/routes/app.rules.$id.jsx:197-204` | fix (done): rendered `tone="warning"` banner instead of green `tone="success"` when DB save succeeded but `syncStatus === "out_of_sync"`. |
| ADV-16 | MINOR | `app/routes/app.rules.$id.jsx:58-77,180-221`; `app/routes/app.rules.new.jsx:64-67` | fix (done): exposed `Retry Sync` on edit route `out_of_sync` banner and passed `?created=1&syncStatus=...` on post-create redirect with feedback banner. |
| ADV-17 | MINOR | `app/lib/shop-auth.server.js:1-56`; `app/routes/_index/route.jsx:34-55`; `app/routes/auth.$.jsx:1-14`; `app/routes/auth.login/route.jsx:1-40` | fix (done): added `POST`-only (`405`) and `isAllowedOrigin` (`403`) checks to `_index` action; shared `isAllowedShopDomain` supporting `process.env.SHOP_CUSTOM_DOMAIN` allowlist across all auth routes. |
| ADV-18 | MINOR | `app/services/shop-lifecycle.server.js:78-128`; `app/routes/app._index.jsx:219-239` | decision -> fix: On store currency change in `afterAuth`, auto-disable existing enabled `order_min_max_subtotal` rules (preserving minor-unit integers), persist `previousCurrencyCode` / `currencyChangedAt` on `Shop`, and display a dismissible warning banner on `/app` until the merchant reviews and re-enables them. |
| ADV-19 | MINOR | `app/services/rule-schema.server.js:223-239` | fix (done): defaulted omitted/null `enabled` to `false` (safe draft) in `parseEnabledFlag`. |
| ADV-20 | MINOR | `app/services/shop-lifecycle.server.js:358-374`; `app/routes/webhooks.compliance.jsx:39-47` | fix (done): deduplicated customer compliance webhooks by `webhookId` metadata only (zero buyer PII read/logged/persisted). `shop/redact` deletes all `WebhookReceipt` rows for the redacted shop per GDPR spec wording. |
| ADV-21 | MINOR | `app/lib/currency.js:1-46`; `app/services/rule-schema.server.js:1-3` | fix (done): removed duplicated `getCurrencyExponent` / `formatMinorUnits` in `rule-schema.server.js` and re-exported them from `app/lib/currency.js` with consistent invalid-input return `""`. |
| ADV-22 | MINOR | `proposal.md`; `design.md`; `specs/checkout-validation-function/spec.md:4` | decision -> fix: Aligned remaining `2026-01` and TypeScript/`ts`/`tsx` mentions across `proposal.md`, `design.md`, and `specs/checkout-validation-function/spec.md` with API `2026-07` (`ApiVersion.July26`) and JavaScript (`*.js`/`*.jsx`). |
| ADV-23 | MINOR | `extensions/rulefence-validator/src/evaluator.js:254-260` | fix (done): rejected corrupted metafield entries where `entry.mn > entry.mx` in `isValidRuleEntry`. |
| ADV2-01 | MINOR | `app/services/entitlements.server.js:46-64` | follow-up: allow `targetEnabled === false` for deferred rule types on `Free` so downgraded/seeded active deferred rules can be disabled via `toggleRule`. |
| ADV2-02 | MINOR | `app/services/shop-lifecycle.server.js:116-129` | follow-up: set `previousCurrencyCode` / `currencyChangedAt` on store currency change even when only disabled draft subtotal rules exist. |
| ADV2-03 | MINOR | `app/db.server.js:3-11` | follow-up: await/log `PRAGMA busy_timeout = 5000;` initialization (or handle reconnects) instead of fire-and-forget `.catch(() => undefined)`. |
| ADV2-04 | MINOR | `app/lib/webhook-http.server.js:52-56` | follow-up: cancel `request.body` alongside cloned reader when exceeding `MAX_WEBHOOK_BODY_BYTES`. |
| ADV2-05 | MINOR | `app/routes/app.rules.$id.jsx:176, 221, 284-296` | follow-up: OR `?syncStatus=` with DB `syncStatus === "out_of_sync"`, disable `Retry Sync` when `overEntitled`, and clear `confirmDelete` on failed delete POST. |
| ADV2-06 | MINOR | `app/services/rules.server.js:342, 473` | follow-up: re-read `currencyCode` inside `acquireShopLock` before scaling decimal money input. |
| ADV2-07 | MINOR | `proposal.md:65`; `design.md:14, 166, 200`; `app/routes/_index/route.jsx:19-20`; `app/routes/auth.login/route.jsx:15, 36` | follow-up: align 4 leftover `.ts`/`.tsx` filenames in prose and mention allowed `SHOP_CUSTOM_DOMAIN` in auth error text. |
