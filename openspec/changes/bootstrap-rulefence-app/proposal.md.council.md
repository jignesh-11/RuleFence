# Proposal Council Notes — `bootstrap-rulefence-app`

## Author Summary

Authored the greenfield proposal for **RuleFence: Order & Cart Limits** (`bootstrap-rulefence-app`) incorporating all 11 decisions from the 3-round `grill-me` interview (`@shopify/shopify-app-react-router`, single `cart.validations.generate.run` Function, single compact `$app:` Rule Metafield, portable SQLite→PostgreSQL Prisma schema, pre-discount subtotal, `presentmentCurrencyRate` conversion, `out_of_sync` + Retry Sync, server-side Free gating, 48h uninstall retention, `blockOnFailure: false`).

## Reviewer Challenges

Independent `adversarial-reviewer` pass raised 3 CRITICAL, 7 MAJOR, and 8 MINOR items:

1. **[CRITICAL]** `validationCreate` is not idempotent — risk of duplicate Validation Resources toward the 25-validation cap and manual disable/delete drift.
2. **[CRITICAL]** Running minimum subtotal checks during `CART_INTERACTION` can block `/cart/add` for items below the minimum; empty cart behavior was unstated.
3. **[CRITICAL]** Missing reinstall-within-48h recovery, out-of-order `app/uninstalled` / `shop/redact` guards, `X-Shopify-Webhook-Id` deduplication, raw-body webhook middleware placement, and zero-PII `Session` / privacy-webhook contracts.
4. **[MAJOR]** Unpinned Shopify API version and missing `operations[].validationAdd.errors[]` output contract for `cart.validations.generate.run`.
5. **[MAJOR]** Unspecified Rule Metafield namespace/key/type, `metafieldsSet` (`compareDigest`) vs `validationUpdate`, and payload schema version key (`v: 1`).
6. **[MAJOR]** Ambiguous byte-limit enforcement (save-time rejection vs `out_of_sync`), active-vs-total Free gating, missing Delete Rule action, and deferred rule-type DB handling.
7. **[MAJOR]** Missing `presentmentCurrencyRate` invalid-value handling, fixed-point precision, tax-inclusive subtotal note, inclusive bounds, and deterministic multi-error ordering.
8. **[MAJOR]** Missing Custom Error Message max byte length, template token validation, single-pass plain-text rendering, and fallback messages.
9. **[MAJOR]** Missing explicit tenant isolation (`id + shopId`, `404` on mismatch), `POST`-only mutations, GraphQL `errors` + `userErrors` checks, and secret-exposure guards.
10. **[MAJOR]** SQLite migration SQL incompatibility with PostgreSQL and missing Rollback / Migration Plan commitment.
11. **[MINOR]** Resolve `numeric IDs` vs portable Prisma IDs; clarify `placeholder` code-marker rule; align exact glossary terms and Impact Scope line counts (add `app/entry.server.tsx`, `.env.example`, `.gitignore`, `shopify.extension.toml`, unit tests, wireframe note); specify lazy `Shop` creation; keep deferred rule CRUD out of bootstrap.

## Resolutions

- **#1 Accepted:** Added `functionHandle`-based reconciliation querying existing `validations` before `validationCreate`, per-Shop serialization, `NOT_FOUND`/disabled recovery, and `0`-active-rule handling.
- **#2 Accepted (confirmed with developer):** Refined decision — empty cart (`0` lines) always passes; minimum subtotal checks run on `CHECKOUT_INTERACTION` / `CHECKOUT_COMPLETION` only; maximum subtotal checks run at all `buyerJourney` steps. Updated `.plan-qa.json`.
- **#3 Accepted:** Added 48h retention, reinstall recovery (`afterAuth`), out-of-order `app/uninstalled` and `shop/redact` guards, `WebhookReceipt` deduplication, `< 5s` response, raw-body routes outside `/app` middleware, and zero-PII `Session` constraint.
- **#4 Accepted:** Pinned API version `2026-01` across app, webhooks, and extension; specified `{ operations: [{ validationAdd: { errors: [{ message, target: "$.cart" }] } }] }`.
- **#5 Accepted:** Fixed namespace/key/type (`$app:rulefence` / `config` / `json`), payload version `v: 1`, and `metafieldsSet` with `compareDigest`.
- **#6 Accepted (Delete Rule confirmed with developer):** Save/enable rejects active UTF-8 payloads `>= 9,500` bytes before DB write (`out_of_sync` strictly for transient API errors); Free limits *active* Order Subtotal Rules inside a DB transaction (disabled drafts allowed); added Delete Rule (`POST` + confirm); deferred rule types skipped during compile. Updated `.plan-qa.json`.
- **#7–#10 Accepted:** Added fixed-point minor-unit math, invalid-rate fail-open, tax-inclusive subtotal note, inclusive bounds, deterministic ordering, 250-byte single-pass plain-text Custom Error Messages, `id + shopId` `404` scoping, `POST`-only actions, `errors`/`userErrors` checks, no `accessToken` exposure, portable Prisma types + PostgreSQL baseline migration regeneration note, and Rollback / Migration Plan commitment for `design.md`.
- **#11–#15 Accepted:** Compact rule key alongside portable `cuid()` PK; "template token" wording; exact glossary terms and Impact Scope line counts with all missing files; `afterAuth`/first-load `Shop` init; deferred CRUD excluded.

## Remaining Risks

- **Review mode:** `same-client` (ran `unpinned` under Antigravity CLI advisory model policy; `adversarial-reviewer` subagent invoked independently from author).
- **Platform UX variance:** Express Checkout and third-party AJAX cart drawer rendering of `validationAdd.errors` must be verified on a real Shopify dev store during runtime verification.
- **App Store submission checks:** Production HTTPS endpoints, Partner Dashboard URLs, public privacy policy, and non-Plus store test pass are external to this repository.
- **Future metafield ceiling:** Adding `Quantity Limit Rule`, `Case-Pack Multiple Rule`, and large product/tag lists in later changes may exceed 9,500 bytes, requiring sharding or metaobjects in a follow-up change (payload `v: 1` keeps that migration clean).
