# ADR-0003: Fail Open Runtime Policy and 48-Hour Uninstall Retention Lifecycle

- **Status:** accepted
- **Date:** 2026-12-28

## Context

Because all active merchant validation rules execute inside a single `Validation Resource`, configuring `blockOnFailure: true` would halt 100% of orders on a Merchant's store if the Function ever encountered an unexpected runtime crash or Shopify timeout. Separately, Merchants occasionally uninstall and immediately reinstall apps; wiping Rules immediately on `app/uninstalled` destroys merchant configuration, while failing to erase data on `shop/redact` (48 hours post-uninstall) violates Shopify App Store GDPR rules.

## Decision

1. Register the Validation Resource with `blockOnFailure: false` (**Fail Open**), and fail open on malformed metafields or invalid `Presentment Currency Rate` values so checkout never breaks due to unexpected errors.
2. On `app/uninstalled`, delete `Offline Sessions` immediately (guarded via `Shop.lastInstalledAt` against out-of-order deliveries arriving after a reinstall) and mark `Shop.uninstalledAt`, retaining `Rule` rows for up to 48 hours so reinstalls within that window recover configuration and reconcile via `Rule Sync Service`.
3. On `shop/redact`, delete all Shop data (`Session`, `Rule`, `WebhookReceipt`, `Shop`) idempotently within a database transaction, recording `WebhookReceipt` atomically inside the same transaction.

## Consequences

- **Positive:** Protects live store revenue from app/edge timeouts, provides graceful accidental-reinstall recovery, and meets Shopify App Store GDPR redaction requirements.
- **Negative / Trade-off:** During a rare Function crash or timeout, orders proceed without rule enforcement until resolved (accepted trade-off over halting all sales). Delayed/missing `app/uninstalled` webhooks must be handled carefully during `shop/redact` so GDPR erasure is never skipped.
