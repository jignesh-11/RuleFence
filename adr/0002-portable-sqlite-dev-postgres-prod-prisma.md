# ADR-0002: Portable SQLite-Dev and PostgreSQL-Prod Prisma Schema Strategy

- **Status:** accepted
- **Date:** 2026-12-28

## Context

Local bootstrap development should work immediately with zero external service dependencies (no required Docker PostgreSQL container), while production hosting for a public Shopify App Store app requires managed PostgreSQL over TLS. Prisma cannot switch database providers dynamically inside a single schema at runtime, and SQLite-generated SQL migration DDL is incompatible with PostgreSQL.

## Decision

Maintain a **single** `prisma/schema.prisma` configured with `provider = "sqlite"` for local development using strictly portable column types (`String`, `Int`, `Boolean`, `DateTime`, `cuid()` primary keys). Native Prisma `enum`, `Json`, `@db.*` annotations, and autoincrement-dependent business identifiers are prohibited. Production deployment switches `provider = "postgresql"` and generates a fresh PostgreSQL baseline migration (`init_postgres`) rather than replaying SQLite migration SQL.

## Consequences

- **Positive:** Zero-friction local setup (`prisma migrate dev`), single source of truth for schema fields/relations, and predictable PostgreSQL compatibility.
- **Negative / Trade-off:** Requires strict discipline on column portability (including capping `Int` values below PostgreSQL `INT4` max `2,147,483,647` or migrating money columns to `BigInt`) and maintaining a documented PostgreSQL baseline migration regeneration step during release.
