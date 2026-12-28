# ADR-0001: Single Shopify Function with Compact Versioned Rule Metafield

- **Status:** accepted
- **Date:** 2026-12-28

## Context

Shopify limits each store to 25 active Validation Resources and runs `cart.validations.generate.run` Functions inside WebAssembly (`< 256 KiB` binary cap) with zero network access. In addition, Shopify Admin API allows larger JSON metafields, but Function input queries silently return `null` when a metafield exceeds `10,000` bytes. Creating one Function per merchant rule would exhaust store caps quickly and prevent stores from scaling.

## Decision

RuleFence will deploy **one** zero-runtime-dependency Shopify Function extension (`rulefence-validator`, targeting `cart.validations.generate.run`, API `2026-01`) configured by **one** compact JSON Rule Metafield (`$app:rulefence` / `config`, schema version `v: 1`) attached to the Shop's single `Validation Resource` (`gid://shopify/Validation/...`). All saves and rule activations enforce a hard pre-write serialized UTF-8 byte ceiling of `< 9,500` bytes (`Buffer.byteLength(JSON.stringify(payload), "utf8")`). The `Rule Sync Service` matches `shopifyFunction.handle === "rulefence-validator"` before calling `validationCreate` and uses `metafieldsSet` with `compareDigest`.

## Consequences

- **Positive:** Supports all Shopify plans (Basic, Grow, Advanced, Plus) and Express Checkouts using only 1 of the 25 store validation slots, zero theme edits, and zero checkout calls to RuleFence's server. `$app:` namespace blocks merchant/other-app edits.
- **Negative / Trade-off:** A single `9,500`-byte metafield bounds how many active rules/selectors fit in one payload. Adding `Quantity Limit Rule`, `Case-Pack Multiple Rule`, and large product/tag lists in later changes may require metafield sharding or metaobjects; the `v: 1` payload schema key prepares for that migration cleanly.
