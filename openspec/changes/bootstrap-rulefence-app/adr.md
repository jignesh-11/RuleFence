# ADR Review Manifest

- Status: completed
- Review date: 2026-12-28

## Review Summary

ADR review completed for `bootstrap-rulefence-app`. No repository-level ADRs existed under `<repo>/adr/` prior to this change (`qa-tests/ADR-qa-engine.md` covers the PDLC QA engine only and is unrelated to app architecture). Three durable architectural decisions were recorded under `<repo>/adr/`.

## In-Force ADRs Reviewed

- None — `<repo>/adr/` had no prior in-force ADRs.

## New Durable ADRs Created

- [0001-single-shopify-function-compact-metafield.md](../../../adr/0001-single-shopify-function-compact-metafield.md) — Single `cart.validations.generate.run` Shopify Function configured via one compact `$app:rulefence` / `config` (`v: 1`) Rule Metafield (`< 9,500` UTF-8 bytes).
- [0002-portable-sqlite-dev-postgres-prod-prisma.md](../../../adr/0002-portable-sqlite-dev-postgres-prod-prisma.md) — Single portable Prisma schema (SQLite dev, PostgreSQL baseline migration regeneration in production).
- [0003-fail-open-and-48h-uninstall-retention.md](../../../adr/0003-fail-open-and-48h-uninstall-retention.md) — Fail Open (`blockOnFailure: false`) runtime policy and 48-hour uninstall retention / `shop/redact` GDPR lifecycle.
