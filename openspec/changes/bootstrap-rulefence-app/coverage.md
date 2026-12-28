Readiness check: ready - 16 tasks, 38 scenarios, no gaps (API version aligned to 2026-07 / ApiVersion.July26 in JS React Router 7.18.2 per tasks.md and design.md Decision #1; Vitest installed in task 1.3; webhook routes return 401 on missing or invalid HMAC header; consolidated verify fixes ADV-01..ADV-23 applied with Option A for ADV-02/SEC-03, SEC-09 reconciled to 50-rule cap, ADV-18 currency-change auto-disable + warning banner, and public/rulefence-icon.png kept).

| Item | Status | Evidence |
| --- | --- | --- |
| Task 1.1 | done | `.gitignore:17-44`, `.env.example:1-6` |
| Task 1.2 | done | `shopify.app.toml:1-30` |
| Task 1.3 | done | `app/shopify.server.js:1-66`, `app/entry.server.jsx:1-51`, `app/db.server.js:1-21`, `app/lib/currency.js:1-46`, `vitest.config.js:1-13`, `package.json:18-24`, `README.md:10-24` |
| Task 2.1 | done | `prisma/schema.prisma:1-94` |
| Task 3.1 | done | `app/services/rule-schema.server.js:1-361`, `app/lib/currency.js:1-46` |
| Task 3.2 | done | `app/services/entitlements.server.js:1-135` |
| Task 3.3 | done | `app/services/rule-sync.server.js:1-535` |
| Task 3.4 | done | `app/services/rules.server.js:1-720` |
| Task 3.5 | done | `app/services/shop-lifecycle.server.js:1-375` |
| Task 4.1 | done | `app/lib/shop-auth.server.js:1-56`, `app/routes/_index/route.jsx:1-99`, `app/routes/auth.$.jsx:1-18`, `app/routes/auth.login/route.jsx:1-69` |
| Task 4.2 | done | `app/lib/webhook-http.server.js:1-65`, `app/routes/webhooks.app.uninstalled.jsx:1-60`, `app/routes/webhooks.compliance.jsx:1-79` |
| Task 4.3 | done | `app/components/RuleForm.jsx:1-149`, `app/routes/app.jsx:1-34`, `app/routes/app._index.jsx:1-398`, `app/routes/app.rules.new.jsx:1-123`, `app/routes/app.rules.$id.jsx:1-313` |
| Task 5.1 | done | `extensions/rulefence-validator/shopify.extension.toml:1-16`, `extensions/rulefence-validator/src/run.graphql:1-22` |
| Task 5.2 | done | `extensions/rulefence-validator/src/evaluator.js:1-389`, `extensions/rulefence-validator/src/index.js:1-2` |
| Task 6.1 | done | `vitest.config.js:1-13`, `app/services/__tests__/rule-schema.test.js:1-174`, `app/services/__tests__/entitlements.test.js:1-453`, `app/services/__tests__/rules.test.js:1-205`, `app/services/__tests__/rule-sync.test.js:1-714`, `app/services/__tests__/shop-lifecycle.test.js:1-534`, `app/routes/__tests__/webhooks.test.js:1-159`, `app/routes/__tests__/app-routes.test.js:1-183`, `extensions/rulefence-validator/__tests__/evaluator.test.js:1-320` |
| Task 6.2 | done | `extensions/rulefence-validator/package.json:14-25`, `extensions/rulefence-validator/schema.graphql:1-10` — `npm run build`, `npm run lint`, `npm test` (58/58), banned-marker scan, `shopify app config validate --json` (`valid: true`), `shopify app function schema`, `shopify app function build` (`dist/function.wasm` = `9,028` bytes / `8.82 KiB` < `256 KiB`), and `shopify app function run` (blocked `$49.99` → `$.cart` error, passed `$50.00` → `operations: []`) all passed. |
| Scenario: Authenticated Merchant loads Embedded App home | done | `app/routes/app._index.jsx:21-34` |
| Scenario: Missing or invalid Session Token is rejected | done | `app/routes/app._index.jsx:21-46`, `app/routes/app.rules.new.jsx:16-43`, `app/routes/app.rules.$id.jsx:22-55` |
| Scenario: Offline Session created during app install | done | `app/services/shop-lifecycle.server.js:61-76` |
| Scenario: Webhook with invalid HMAC signature returns 401 | done | `app/lib/webhook-http.server.js:23-26`, `app/routes/webhooks.app.uninstalled.jsx:13-32`, `app/routes/webhooks.compliance.jsx:15-34` |
| Scenario: Duplicate webhook delivery is processed idempotently | done | `app/services/shop-lifecycle.server.js:22-47`, `app/services/shop-lifecycle.server.js:186-195`, `app/services/shop-lifecycle.server.js:358-374` |
| Scenario: Privacy customer webhooks acknowledge without storing or logging PII | done | `app/routes/webhooks.compliance.jsx:39-47`, `app/services/shop-lifecycle.server.js:358-374` |
| Scenario: Normal uninstall deletes Offline Session and retains Rules | done | `app/services/shop-lifecycle.server.js:226-252` |
| Scenario: Delayed uninstall webhook after reinstall preserves new session | done | `app/services/shop-lifecycle.server.js:197-224` |
| Scenario: Reinstall within 48 hours restores Rules and reconciles Validation Resource | done | `app/services/shop-lifecycle.server.js:78-167` |
| Scenario: Shop redaction removes all persisted data for uninstalled Shop | done | `app/services/shop-lifecycle.server.js:311-355` |
| Scenario: Shop redaction for an unknown Shop returns 200 OK | done | `app/services/shop-lifecycle.server.js:295-300` |
| Scenario: Missing, null, or malformed Rule Metafield fails open | done | `extensions/rulefence-validator/src/evaluator.js:205-232`, `extensions/rulefence-validator/src/evaluator.js:275-286` |
| Scenario: Multiple failing Order Subtotal Rules return all errors deterministically | done | `extensions/rulefence-validator/src/evaluator.js:311-387` |
| Scenario: Empty cart skips minimum subtotal rule | done | `extensions/rulefence-validator/src/evaluator.js:270-273` |
| Scenario: Minimum subtotal does not block adding an item below the minimum during cart interaction | done | `extensions/rulefence-validator/src/evaluator.js:295-303`, `extensions/rulefence-validator/src/evaluator.js:352-363` |
| Scenario: Minimum subtotal blocks standard checkout and Express Checkout below threshold | done | `extensions/rulefence-validator/src/evaluator.js:295-303`, `extensions/rulefence-validator/src/evaluator.js:352-363` |
| Scenario: Exact minimum and maximum boundaries pass | done | `extensions/rulefence-validator/src/evaluator.js:352-374` |
| Scenario: Maximum subtotal blocks during cart interaction and checkout | done | `extensions/rulefence-validator/src/evaluator.js:365-374` |
| Scenario: Multi-currency checkout converts shop threshold accurately | done | `extensions/rulefence-validator/src/evaluator.js:121-155` |
| Scenario: Zero-decimal currency rounds safely | done | `extensions/rulefence-validator/src/evaluator.js:10-43`, `extensions/rulefence-validator/src/evaluator.js:146-154` |
| Scenario: Invalid Presentment Currency Rate fails open for that rule | done | `extensions/rulefence-validator/src/evaluator.js:132-136` |
| Scenario: Guest checkout with missing address and custom product line evaluates safely | done | `extensions/rulefence-validator/src/evaluator.js:264-300`, `extensions/rulefence-validator/src/run.graphql:1-22` |
| Scenario: Custom Error Message substitutes template tokens once | done | `extensions/rulefence-validator/src/evaluator.js:173-203` |
| Scenario: Invalid money bounds are rejected | done | `app/services/rule-schema.server.js:298-328` |
| Scenario: Unknown or unset template tokens and oversized messages are rejected | done | `app/services/rule-schema.server.js:154-221` |
| Scenario: Creating a 51st total Rule is rejected | done | `app/services/entitlements.server.js:76-83` |
| Scenario: Retry Sync refuses Free Shop holding more than 1 active Rule | done | `app/services/entitlements.server.js:103-116`, `app/services/rules.server.js:678-705` |
| Scenario: Enabling a second Order Subtotal Rule on Free is blocked server-side | done | `app/services/entitlements.server.js:85-97`, `app/services/rules.server.js:350-380` |
| Scenario: Saving a disabled draft Order Subtotal Rule on Free succeeds | done | `app/services/entitlements.server.js:85-99`, `app/services/rule-sync.server.js:84-93` |
| Scenario: Deferred rule types are blocked on Free plan | done | `app/services/entitlements.server.js:46-64`, `app/services/rules.server.js:285-315` |
| Scenario: Payload reaching 9,500 UTF-8 bytes is rejected before DB write | done | `app/services/rules.server.js:260-275`, `app/services/rules.server.js:385-410` |
| Scenario: First sync registers one Validation Resource with Fail Open enabled | done | `app/services/rule-sync.server.js:250-310` |
| Scenario: Re-sync reuses existing Validation Resource instead of creating duplicates | done | `app/services/rule-sync.server.js:212-285` |
| Scenario: Transient GraphQL error or userError marks Shop out_of_sync and keeps DB edit | done | `app/services/rule-sync.server.js:475-505` |
| Scenario: Cross-shop Rule ID access returns 404 | done | `app/services/rules.server.js:225-256`, `app/services/rules.server.js:455-480`, `app/routes/app._index.jsx:126-132`, `app/routes/app.rules.$id.jsx:130-143` |
| Scenario: New Merchant sees empty state and Plan Tier badge | done | `app/routes/app._index.jsx:178-198`, `app/routes/app._index.jsx:299-312` (live-verified on `jignesh-demo.myshopify.com`: `Free plan`, `Synced`, `0 / 1`, `0 / 50`, `24 / 9500 bytes`, `No rules configured yet`, `Create rule`) |
| Scenario: Merchant creates, toggles, edits, and deletes an Order Subtotal Rule | done | `app/routes/app._index.jsx:264-370`, `app/routes/app.rules.new.jsx:35-82`, `app/routes/app.rules.$id.jsx:47-148` (live-verified on `jignesh-demo.myshopify.com`: created `Minimum order 50` / `50.00 INR` → `gid://shopify/Validation/266436820` `synced`, disabled → `Draft`, edited → `75.00 INR`, deleted via confirmation dialog → `No rules configured yet`, `RULES=0`) |
| Scenario: Out-of-sync warning banner exposes Retry Sync action | done | `app/routes/app._index.jsx:242-262`, `app/routes/app.rules.$id.jsx:206-221` (live-verified on `jignesh-demo.myshopify.com`: simulated `out_of_sync` rendered `Shopify sync required` warning banner + `Retry Sync` button; clicking restored `Synced` and cleared the banner) |
