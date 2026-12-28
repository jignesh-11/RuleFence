## ADDED Requirements

### Requirement: Single Shopify Function evaluates compact Rule Metafield with versioned schema
RuleFence SHALL run all active rules inside a single zero-runtime-dependency Shopify Function targeting `cart.validations.generate.run` (API `2026-07`, compiled Wasm `< 256 KiB`), reading a single `$app:rulefence` / `config` JSON Rule Metafield (`v: 1`) attached to the Validation Resource. It SHALL return `{ operations: [{ validationAdd: { errors } }] }` with target `"$.cart"` for all failing rules in deterministic priority order, or `{ operations: [] }` when no rule fails.

@server-only
#### Scenario: Missing, null, or malformed Rule Metafield fails open
- **GIVEN** the Rule Metafield is null, empty, invalid JSON, or carries an unsupported schema version
- **WHEN** the Shopify Function executes
- **THEN** it returns `{ operations: [] }` without throwing
- **AND** the Buyer can proceed through cart and checkout

@server-only
#### Scenario: Multiple failing Order Subtotal Rules return all errors deterministically
- **GIVEN** an active Rule Metafield contains two failing Order Subtotal Rules ordered by priority
- **WHEN** the Shopify Function evaluates a qualifying checkout
- **THEN** the response contains one `validationAdd` operation with both error messages in deterministic order targeting `"$.cart"`

### Requirement: Empty cart always passes validation
When a cart contains zero lines, the Shopify Function SHALL return no validation errors regardless of any configured Order Subtotal Rule minimum or maximum threshold.

@server-only
#### Scenario: Empty cart skips minimum subtotal rule
- **GIVEN** an active Order Subtotal Rule requires a minimum subtotal of `50.00`
- **WHEN** the Shopify Function evaluates a cart with `0` lines and subtotal `0.00`
- **THEN** it returns `{ operations: [] }`

### Requirement: Minimum and maximum subtotal rules gate by buyerJourney step
For Order Subtotal Rules comparing against `cart.cost.subtotalAmount` (pre-cart-discount, inclusive bounds `subtotal < min` and `subtotal > max`), minimum subtotal checks SHALL run only on `CHECKOUT_INTERACTION` and `CHECKOUT_COMPLETION` (not `CART_INTERACTION`, so Buyers can add items below the minimum to build a cart). Maximum subtotal checks SHALL run at all `buyerJourney` steps including cart updates, standard checkout, and Express Checkout.

@server-only
#### Scenario: Minimum subtotal does not block adding an item below the minimum during cart interaction
- **GIVEN** an active Order Subtotal Rule enforces a minimum subtotal of `50.00`
- **WHEN** the Buyer adds a `20.00` item during `CART_INTERACTION`
- **THEN** the Shopify Function returns `{ operations: [] }` so the Buyer can continue building the cart

@server-only
#### Scenario: Minimum subtotal blocks standard checkout and Express Checkout below threshold
- **GIVEN** an active Order Subtotal Rule enforces a minimum subtotal of `50.00`
- **WHEN** the Buyer attempts `CHECKOUT_INTERACTION` or `CHECKOUT_COMPLETION` (including Express Checkout) with a `49.99` subtotal
- **THEN** the Shopify Function returns a validation error targeting `"$.cart"` with the rendered Custom Error Message

@server-only
#### Scenario: Exact minimum and maximum boundaries pass
- **GIVEN** an active Order Subtotal Rule enforces minimum `50.00` and maximum `200.00`
- **WHEN** the Buyer checks out with a subtotal of exactly `50.00` or `200.00`
- **THEN** the Shopify Function returns `{ operations: [] }`

@server-only
#### Scenario: Maximum subtotal blocks during cart interaction and checkout
- **GIVEN** an active Order Subtotal Rule enforces a maximum subtotal of `200.00`
- **WHEN** the Buyer reaches a `200.01` subtotal during `CART_INTERACTION` or `CHECKOUT_INTERACTION`
- **THEN** the Shopify Function returns a validation error targeting `"$.cart"`

### Requirement: Multi-currency evaluation converts thresholds using Presentment Currency Rate and fails open on invalid rate
When the checkout currency differs from the rule's shop currency, the Shopify Function SHALL convert the rule threshold into the checkout currency using Shopify's Presentment Currency Rate via fixed-point minor-unit arithmetic (zero floating-point drift). If the Presentment Currency Rate is missing, unparseable, `NaN`, infinite, or `<= 0`, the rule SHALL fail open rather than comparing mismatched currencies.

@server-only
#### Scenario: Multi-currency checkout converts shop threshold accurately
- **GIVEN** a Shop currency `USD` has a minimum subtotal rule of `100.00` and checkout currency is `EUR` with Presentment Currency Rate `0.90`
- **WHEN** the Buyer checks out with `85.00 EUR`
- **THEN** the converted threshold is `90.00 EUR` and the Shopify Function blocks checkout with a validation error showing `90.00` and `85.00`

@server-only
#### Scenario: Zero-decimal currency rounds safely
- **GIVEN** a Shop currency `USD` has a minimum subtotal rule of `10.00` and checkout currency is `JPY` with Presentment Currency Rate `150`
- **WHEN** the Buyer checks out with `1499 JPY`
- **THEN** the Shopify Function evaluates against `1500 JPY` and blocks checkout cleanly

@server-only
#### Scenario: Invalid Presentment Currency Rate fails open for that rule
- **GIVEN** checkout currency differs from shop currency and Presentment Currency Rate is missing, `0`, negative, or non-numeric
- **WHEN** the Shopify Function evaluates the Order Subtotal Rule
- **THEN** it skips that rule without throwing and returns no error for it

### Requirement: Null and missing checkout fields never crash the Shopify Function
The Shopify Function SHALL tolerate guest checkouts (`buyerIdentity: null`), missing `customer` or customer tags, unset `deliveryAddress`, and non-`ProductVariant` cart lines without throwing runtime exceptions.

@server-only
#### Scenario: Guest checkout with missing address and custom product line evaluates safely
- **GIVEN** an active Order Subtotal Rule enforces a minimum of `50.00`
- **WHEN** a guest Buyer with `buyerIdentity: null`, no `deliveryAddress`, and a custom non-variant line of `30.00` enters `CHECKOUT_INTERACTION`
- **THEN** the Shopify Function returns the minimum-subtotal validation error cleanly without throwing

### Requirement: Custom Error Message rendering is single-pass plain text with bounded template tokens
The Shopify Function SHALL render Custom Error Messages using single-pass plain-text substitution (no regex or code evaluation) supporting only `{{min}}`, `{{max}}`, and `{{current}}`, falling back to a clear deterministic default message when no custom message is configured.

@server-only
#### Scenario: Custom Error Message substitutes template tokens once
- **GIVEN** an Order Subtotal Rule has minimum `100.00` and Custom Error Message `"Minimum order is {{min}}. Your cart is {{current}}."`
- **WHEN** a Buyer enters checkout with subtotal `60.00`
- **THEN** the returned error message reads `"Minimum order is 100.00. Your cart is 60.00."`
