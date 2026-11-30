# Store-scoped mock currency, tax and shipping

## Scope and evidence

This batch changes **mock mode only**, not live/record customer operations. Store identity comes from the editor's selected store and the existing captured store context. There is no special production store ID.

Removed the implicit SAR currency, 15% VAT, 25 shipping and 300 free-shipping threshold from the simulation. STUDIO10 and FREESHIP remain deliberately named **test coupons**, not claimed merchant coupons.

Inspected the saved `/store/settings` responses and the installed engine's `StoreSettings.tax` type. Actual saved tax settings contain registration number, certificate and `taxable_prices_enabled`; the installed type documents the latter as **prices include tax**. They do **not** establish a VAT percentage. Saved shipping settings expose availability/pickup metadata, not a tariff or a free-shipping threshold. A customer's `user.currency_code` varies across fixtures and is not base-pricing evidence. `buy_now.currency` is not treated as proof of the store's general base currency either.

## Policy resolution

`engine/server/store-api/simulation-commerce.mjs` resolves, per selected store:

1. Explicit local mock overrides, if supplied.
2. Owned successful `/store/settings` fixtures, newest available evidence first:
   - Explicit `store.currency_code`, `store.currency.code` or currency string.
   - Otherwise a **unique** currency entry with exchange amount 1. Ambiguous mappings do not choose arbitrarily.
   - Documented `settings.tax.taxable_prices_enabled` for inclusive/exclusive pricing only.
3. Currency from remembered product prices, only if unambiguous.
4. Otherwise `null` / `unavailable`, never an invented commercial default.

A settings fixture with a conflicting body store ID is ignored. Existing fixture ownership rules apply, including the established legacy-owner migration. The product cache now additionally separates currency, so identical product IDs in different recorded currencies do not overwrite each other's prices. Internal product lookups request the pricing currency. No guessed FX conversion is performed; incompatible cart currency requests return 409. Login/logout and historical order reads are not blocked by a display-currency mismatch.

The profile reports sources (`store-fixture`, `product-prices`, `local-override`, `unavailable`) and warnings. Currency precision uses `Intl.NumberFormat` (including zero-decimal JPY and three-decimal KWD), not a fixed two decimal places.

## Explicit local assumptions in the editor

In **المعاينة والنشر → محاكاة الزائر → تسعير المحاكاة لهذا المتجر**, configure:

- ISO pricing currency.
- Tax percentage (0 is explicitly zero tax).
- Whether prices include tax.
- Whether shipping is taxable.
- A flat **simulation-only** shipping cost (0 explicitly means free).
- An optional post-discount free-shipping threshold (0 is supported).

Empty inputs remove the corresponding override; they restore available store evidence or `unavailable`, **not zero**. Booleans have automatic/yes/no choices. Inputs show the effective value and its source.

`POST /api-studio/sim/commerce` accepts `{ "overrides": { ... } }` as a complete replacement of the local override object. Allowed keys are `currency`, `tax_rate_percent`, `prices_include_tax`, `shipping_taxable`, `shipping_cost`, `free_shipping_min`. Numbers must be finite, non-negative JSON numbers; tax is limited to 100, monetary settings to 1e9. Unknown keys, invalid currency codes and coerced boolean/numeric strings are rejected.

Writes require same origin and the selected `x-studio-store` (missing 428, stale 409), with store and mock-mode checks repeated after body reading. Live/record mode rejects this operation. Settings persist in the store's existing private simulation file as `commerce_overrides`; simulation reset retains this configuration. Nothing is written to Salla or to theme customization state.

## Calculation and incomplete data

- Use currency minor units and allocate percentage coupon discounts proportionally, conserving the discount total across lines.
- Calculate item tax **after** discounts. Respect explicit product `is_taxable`; unknown taxability remains unknown. Only the documented store/local inclusive-pricing flag determines whether tax is extracted or added; the undocumented product `with_tax` field is not used to infer tax policy.
- Inclusive tax is extracted from taxable amounts, not added again. Exclusive tax is added to the total.
- Shipping is zero only with positive evidence: no shipping-required lines, explicitly free-shipping products, FREESHIP, an explicitly configured threshold met after discount, or an explicitly zero tariff.
- Missing tariff stays unavailable, not "Free". A paid shipping charge needs explicit shipping taxability when a nonzero tax rate applies.
- Missing rates, currency, inclusion or taxability produce incomplete pricing rather than fabricated taxes. No country-based tax guesses, destination quotes or shipping-carrier integration are introduced.

SDK-compatible numeric cart/order aggregate fields remain numeric; for incomplete estimates they contain only calculable components. **They must not be interpreted as a final quote**. The authoritative availability fields are `pricing.complete`, `pricing.estimated`, `pricing.tax.amount`, `pricing.shipping.amount` and `pricing.warnings` (unknown amounts are null). `pricing.sources` explains provenance.

The official storefront cart receives a visible mock-pricing notice when configuration is incomplete, including on client navigation. The standalone checkout formats the actual currency, labels an estimated total, shows unknown tax/shipping explicitly, and does not invent a Riyadh address. Creating an incomplete local estimate requires an explicit checkbox; the server enforces the same consent. Currency-less or inconsistent-currency orders are rejected even with estimate consent. There are no real payments.

## Existing orders and persistence

Existing private simulation files need no destructive migration and are not rewritten merely by deployment. New orders snapshot their currency, amounts, line discounts/tax, and pricing availability/sources. Later configuration changes never recalculate stored orders. Estimate orders carry an explicit incomplete-estimate instruction and pricing snapshot. Old orders retain their historical shape and amounts.

The rate `1.00000000` in a new order is an identity exchange rate: both base and exchange currency equal that order's actual currency; it is not a SAR conversion.

## Validation

- Full Node suite: **153/153 passing**, including 15 new pricing tests.
- New unit/integration coverage: unavailable values, tax inclusion/exclusion, tax-free lines, unknown taxability, shipping tax, discounted tax bases, proportional allocation, free-shipping semantics, JPY/KWD precision, input validation, fixture/store evidence, customer-currency rejection, per-store persistence/reset/reload, mock-only overlays, currency-qualified product cache, explicit estimate consent and immutable order snapshots.
- Disposable mock browser check: **7 cases pass**, no page errors. Actual editor form, 428/409/400/403 write guards, real storefront notice and client-navigation removal, checkout unavailable states/consent, currency mismatch, historical snapshot, A/B/A settings restoration, and live-mode write rejection.
- Existing disposable resources/accounts/cart/orders browser regression: **7 cases pass**, no page errors. Checkout script now explicitly opts into an incomplete estimate instead of silently relying on the old hard-coded tax/shipping defaults.
- Read-only real live-home browser smoke: page hydrated, no mock pricing injected, no page errors or customer writes. This is a homepage smoke check, not a rerun of the full live multi-tab suite.
- JavaScript syntax, Python compilation and `git diff --check` pass.
- Saved user simulation-file hashes remain unchanged. Destructive browser operations ran only in a throwaway copy; the real preview is restored in its original live mode and selected store.

Run the new browser check **only against a disposable mock Studio with owned product/settings fixtures for both test stores**:

```sh
python3 engine/scripts/simulation-pricing-check.py \
  --base-url http://localhost:5182 \
  --other-store-id <second-test-store-id> \
  --disposable-studio
```

It intentionally creates local accounts, carts, orders and local override settings and temporarily switches the disposable configuration. It restores mock mode and the initial selected store at exit; it is not a read-only audit of saved user data.

## Deliberate limitations

This is not a live tax/shipping quotation engine, exchange-rate converter or a copy of merchant checkout rules. Public fixtures currently do not provide enough evidence for automatic tax rates/carrier tariffs. Local overrides are clearly labeled test assumptions. Official theme widgets still require numeric aggregate fields; checkout and the mock notice disclose missing information rather than breaking SDK components. Languages, pagination, query preservation and first-run/default-store audit items remain separate batches.
