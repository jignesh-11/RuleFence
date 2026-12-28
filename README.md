# RuleFence

**RuleFence: Order & Cart Limits** — a paid public Shopify App Store app that enforces server-side cart and checkout rules on **all Shopify plans** (Basic, Grow, Advanced, and Plus) via a single **Shopify Function** (`cart.validations.generate.run`).

## Why RuleFence
- **Works on every plan** — public apps using Shopify Functions run natively on non-Plus stores, including express checkouts (Shop Pay, Apple Pay, PayPal, Google Pay).
- **Zero theme edits, zero checkout slowdown** — all rule configuration lives in a single `$app:` JSON metafield evaluated on Shopify's edge servers.
- **Flat, predictable pricing** — Free / Starter / Pro monthly tiers with no surprise per-order fees.

## Planned v1 Features
- Order value limits (min / max subtotal)
- Quantity & case-pack multiples (min / max total, per-product/variant, buy in multiples of N)
- Scoped rules (product tags, collections, customer tags for B2B/wholesale, countries)
- Custom checkout error messages with placeholders (`{{min}}`, `{{current}}`, `{{product}}`)
- Schedule windows (start/end dates for flash drops) & admin rule preview/tester

## Planned Stack
- **Embedded App:** Shopify React Router (Remix), Polaris UI, App Bridge, Prisma
- **API:** GraphQL Admin API only, Shopify Billing API (`appSubscriptionCreate`)
- **Validation Engine:** Single Shopify Function targeting `cart.validations.generate.run` (WebAssembly, < 256 KiB)
- **Workflow:** OpenSpec PDLC v3.16 with Antigravity (`agy`) CLI support

## Development Workflow (OpenSpec PDLC)
This repository uses OpenSpec PDLC (`openspec/config.yaml`, schema: `intent-driven`). See [AGENTS.md](AGENTS.md) and [AGY-GUIDE.md](AGY-GUIDE.md) for full instructions.

```bash
# Check setup
openspec doctor
node .pdlc/config-check.cjs
node .pdlc/model-gate.cjs

# Run full PDLC cycle in Antigravity (agy)
node .pdlc/phase-loop.cjs <change-name> --client agy --full-cycle
```
