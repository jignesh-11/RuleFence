# Business Glossary

Terms in this file describe domain, product, user, workflow, and business concepts used across specification artifacts.

**How to use:** Add a row for every domain noun your team uses. Specs and proposals are
checked against this file — terms here must be used exactly as written; synonyms are
rejected. Seed this file before writing your first spec.

| Term | Definition | Use When | Avoid |
| --- | --- | --- | --- |
| RuleFence | The paid public Shopify App Store app "RuleFence: Order & Cart Limits". | Referring to the product as a whole. | Rule Fence, CartGuard, app clone |
| Merchant | A Shopify store owner or staff member using RuleFence inside the embedded Shopify Admin. | Describing the admin actor configuring rules. | user, tenant, admin user |
| Buyer | A shopper interacting with a merchant's storefront cart, standard checkout, or express checkout. | Describing the shopper subject to cart validation. | end user, visitor |
| Shop | An individual Shopify store installation identified by its permanent `myshopify.com` domain. | Scoping rules, sessions, entitlements, and webhooks. | store account, tenant record |
| Rule | A merchant-configured cart and checkout validation definition persisted in the database and synced to Shopify. | Referring to an order or cart limit record. | policy, constraint, validator |
| Order Subtotal Rule | A Rule enforcing a minimum and/or maximum cart subtotal (`order_min_max_subtotal`). | Referencing the active rule type implemented in the bootstrap Function and UI. | cart value limit, min/max spend |
| Quantity Limit Rule | A Rule enforcing minimum and/or maximum item quantities (`quantity_min_max`). | Referencing the modeled-only v1 rule type deferred for Function/UI activation. | item cap |
| Case-Pack Multiple Rule | A Rule requiring quantities to be bought in multiples of N (`case_pack_multiple`). | Referencing the modeled-only v1 rule type deferred for Function/UI activation. | pack size rule, step rule |
| Plan Tier | A shop's subscription entitlement level: `Free`, `Starter`, or `Pro`. | Describing feature and rule-count limits enforced server-side. | package, license, role |
| Sync Status | The state of pushing a shop's active rules to its Shopify Validation metafield (`synced` or `out_of_sync`). | Describing metafield synchronization feedback in the admin UI. | publish status, deploy status |
| Express Checkout | Accelerated checkout flows (Shop Pay, Apple Pay, PayPal, Google Pay) evaluated server-side by Shopify. | Describing checkout paths that skip intermediate UI steps. | fast checkout, one-click pay |
| Custom Error Message | A merchant-supplied checkout error template supporting bounded placeholders (`{{min}}`, `{{max}}`, `{{current}}`). | Describing the error text returned to buyers on rule violation. | alert text, toast |
| Privacy Compliance Webhook | Shopify's mandatory GDPR webhooks: `customers/data_request`, `customers/redact`, and `shop/redact`. | Describing mandatory Shopify App Store privacy lifecycle hooks. | GDPR hook, data hook |
