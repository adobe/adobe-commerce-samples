# Promotions backlog

Promotion features to build over time, in priority order. P items fit the existing four-step authoring flow and checkout webhook (no new webhooks or checkout calls).

**Progress (4 Dec 2026):** 12 of 19 built: P1, P2, P3, P4, P5, P6, P7, NR, C1, C2, C3 and SC1, with tests and
README docs. Follow-ups: add the
C1 cart and mini-cart message block to the storefront, and optionally add CSV export and
custom date-range filtering to C2 Analytics. Preview also supports configurable products
and child variants (selecting a configurable parent loads its variants via
`productVariants`, prices them via Catalog Service `variants(sku)`, and inherits parent
categories/attributes) and renders live Product card, Mini-cart, and Full cart mockups.
**Next up:** SC2 (Coupons on every store view) / C4 (Coupons in multiple currencies).

Build order (one list across all items; IDs match the sections below):

| Order | ID | Item | Effort |
|---|---|---|---|
| 1 | P1 | ✅ Maximum discount cap per promotion (built) | low (≈1 session) |
| 2 | P2 | ✅ For every $X spent, get $Y off (built) | low (≈1 session) |
| 3 | P3 | ✅ Buy X, get Y reward options: amount off, fixed price, per-order limit (built) | low (≈1 session) |
| 4 | C1 | ✅ "Spend $X more" messaging for shoppers (built; storefront UI pending) | low (≈1 session) |
| 5 | SC1 | ✅ Promotion scopes: website, store, store view (built; coupons on other views: SC2) | medium–high (≈3 sessions) |
| 6 | P4 | ✅ Buy N, get the cheapest free across selected products (built) | medium (≈2 sessions) |
| 7 | P5 | ✅ Quantity tiers (built) | medium (≈2 sessions) |
| 8 | C2 | ✅ Promotion analytics (built) | medium (≈2 sessions) |
| 9 | P6 | ✅ Product set price (built) | medium (≈2 sessions) |
| 10 | P7 | ✅ Any N for a fixed price (built) | medium (≈1–2 sessions) |
| 11 | P8 | Discount every item after the first N | medium (≈1 session) |
| 12 | P9 | Extra percent off the cart for every $X spent | low–medium (≈1 session) |
| 13 | NR | ✅ Next-order reward (post-purchase voucher) (built) | medium–large |
| 14 | C3 | ✅ Gift with purchase and bonus-product choice (built) | medium–high (≈3 sessions) |
| 15 | C4 | Coupons in multiple currencies | medium (≈2 sessions) |
| 16 | SC2 | Coupons on every store view | medium (≈1–2 sessions) |
| 17 | C5 | Promotion names on each cart line (blocked on Commerce) | low once Commerce ships the change |
| 18 | C6 | A/B testing for promotions (needs C2) | high |
| 19 | C7 | AI-assisted promotion authoring | medium |

P items come from a gap review against Amasty Special Promotions; C items from the
[competitive comparison](./competitive-comparison.md) with Shopify and Salesforce.
SC items are platform capabilities (scopes).
Subscription-related work (S items) is tracked in
[subscriptions-integration.md](./subscriptions-integration.md).

---

## P1 · Maximum discount cap per promotion

**Effort: low (≈1 session)**

**Status: built** — `maximum_discount` on percent and every-$X cart promotions and on Buy X, get Y (fixed and tiered promotions are already fixed amounts, so they don't take one). Both pricing paths scale the capped discount across lines proportionally. Tests: `stacking`, `offers`, `promotion-engine-adapter` (parity), `promotion-preview`, `storefront-promotions`.

#### Summary
Let any cart promotion cap its total discount per order, for example "20% off, up to $50".

#### Why
The most-requested safeguard for percent promotions; it bounds margin exposure on large carts.

#### Design
- Optional `maximum_discount` (store currency) on cart promotions (percent, fixed, spend-tier) and Buy X, get Y.
- Checkout applies the promotion as today, then scales its allocation down proportionally across lines so the total never exceeds the cap (rounding to the currency's minor unit, residual on the largest line).
- Authoring: "Maximum discount (optional)" in the Offer step; review shows "up to $50".
- Preview explanation: "Applied: $50.00 off (capped)". GraphQL `summary` includes "up to $50.00"; add `maximumDiscount` field.

#### Acceptance criteria
- [x] Cap is respected exactly per order, including with stacking and coupons.
- [x] Per-line allocations still sum to the capped total; label amounts match.
- [x] Field is optional; existing promotions are unchanged.
- [x] Preview, list summary and GraphQL show the cap.
- [x] Unit tests: under cap, at cap, multi-line rounding, stacked promotions.

---

## P2 · For every $X spent, get $Y off

**Effort: low (≈1 session)**

**Status: built** — rule `kind: 'STEP'` with `step_amount` (X) and `value` (Y); authored as "For every amount spent". The preview and `approachingPromotions` report the exact spend checkout measured.

#### Summary
A repeating spend promotion: "Get $10 off for every $100 spent", with an optional maximum.

#### Why
Common for sales events; simpler for shoppers than tiers and scales with basket size.

#### Design
- New cart promotion kind "For every $X spent" with `step_amount` (X), `step_discount` (Y) and optional `maximum_discount` (reuses item 1).
- Discount = floor(eligible subtotal / X) × Y, capped; eligible subtotal respects product/category targeting and is measured after earlier promotions per the stacking policy.
- Template under Discounts: "For every $X spent, get $Y off".
- Preview explains the shortfall to the next step ("Spend $23.50 more for another $10 off"). GraphQL type `SPEND_MORE_SAVE_MORE` with summary "$10 off every $100".

#### Acceptance criteria
- [x] Correct step counts at and around boundaries; cap respected.
- [x] Targeting limits the eligible subtotal.
- [x] Preview shows the amount to the next step.
- [x] Unit + UI tests.

---

## P3 · Buy X, get Y reward options: amount off, fixed price, per-order limit

**Effort: low (≈1 session)**

**Status: built** — `reward_type` (`PERCENT` default, `AMOUNT_OFF`, `FIXED_PRICE`), `reward_amount`, `maximum_rewards` on BOGO offers; same-product offers now also accept a percent reward. The Promotion Engine gained `maxUnits` and optional same-product reward reductions.

#### Summary
Extend Buy X, get Y rewards beyond percent off: a fixed amount off ("get a camera $50 off") or a fixed price ("get a tie for $9.99"), and a per-order limit ("limit 2 rewards").

#### Why
Matches how merchants phrase companion offers; the limit protects margin on bulk carts.

#### Design
- Reward type: Percent off (today), Amount off, Fixed price. Amount/price never raise a unit above its Commerce price.
- Optional `maximum_rewards` (reward units per order).
- Same-product and cross-product modes both supported; cheapest reward units first.
- Promotion Engine mapping: reduction FIXED / TARGET_PRICE; selection CHEAPEST; repeat capped by sets.
- Summaries: "Buy 2, get 1 tie for $9.99", "... (limit 2)".

#### Acceptance criteria
- [x] Each reward type prices correctly; fixed price above the unit price gives no discount.
- [x] Limit caps rewarded units across all reward lines.
- [x] Checkout and Promotion Engine paths agree.
- [x] Preview explanations and GraphQL summaries reflect the type and limit.
- [x] Unit + UI tests.

---

## SC1 · Promotion scopes: website, store, store view

**Effort: medium–high (≈3 sessions) · Priority: high**

**Status: built** with the proposed defaults. `website_ids` / `store_view_ids` on
rules and offers (`src/types/scope.ts`); store map read from Commerce on admin load
and carried by publications; checkout scopes with `snapshotForStoreView`; website
picker for free shipping and catalog promotions; Scope filter, Where column, preview
store view; GraphQL `storeViewCode` / `Store` header. Tests: `tests/scopes.test.ts`,
catalog, publication, preview and UI suites.
**Follow-up:** coupons on other store views, tracked as SC2.

#### Summary
Let merchants choose where each promotion applies (any combination of websites, stores
and store views), and filter the admin list by scope.

#### Why
The app is currently tied to one store view (`COMMERCE_STORE_ID`). Carts from any other
store view are rejected (`STORE_MISMATCH` / `CART_CONTEXT_MISMATCH`) and get none of the
app's promotions. Multi-site merchants can't target one brand, region or language.

#### Commerce's model
| Level | What it controls | Can native rules target it? |
|---|---|---|
| Website | Prices, base currency, customer accounts | Yes: cart and catalog price rules are website-scoped |
| Store (store group) | Root category | No |
| Store view | Language and labels | No (labels only) |

#### Design
- **Data model:** `scope: { websiteIds: string[], storeViewIds?: string[] }` on rules and
  offers. Websites are required. An empty `storeViewIds` means every store view of those
  websites; a filled one narrows to those views. "Store" isn't saved: picking a store in
  the editor ticks all its store views.
- **Store-view scoping:**
  - App-priced cart promotions (percent, fixed, tiers, every $X, Buy X, get Y) can be
    scoped down to store view; checkout reads the store view from `quote.store_id`.
  - Free shipping and catalog promotions are website-only, because Commerce's native
    rules can't target a store view. The editor greys out the store-view level for them.
  - The native rules the app manages get `website_ids` from the promotion's scope.
- **Currency:** a promotion's websites must share one base currency, and the editor
  checks this. Amounts per website come later with C4.
- **Checkout:**
  - Publishing reads websites, stores and store views from Commerce and stores a map of
    store view → website → base currency, store codes and Catalog Service headers. One
    publication holds every scope.
  - The totals hook resolves the cart's store view and keeps only the promotions in
    scope, then prices as today.
  - The store-mismatch rejection is removed; `COMMERCE_STORE_ID` becomes only the admin
    default.
  - Product lookups use the cart's own store codes.
  - Coupons follow their promotion's scope; the ledger stays keyed by store.
- **Admin:**
  - **Scope switcher** at the top of Promotions: "All websites", or a website, store or
    store view (Commerce Admin pattern).
  - **List filter:** shows promotions that *apply in* the selected scope, so a promotion
    for a whole website appears under each of its store views.
  - **Scope column:** short labels like "Main Website", "US · English" or "3 store views".
  - **Editor:** a Website → Store → Store view checkbox tree in the "Who and what
    qualifies?" step.
  - **Preview:** a store view selector.
- **Storefront:** `activePromotions` and `approachingPromotions` filter by the store view
  the request comes from (`Store` header or a `storeViewCode` argument).
- **Existing data:** promotions get the website of the currently bound store, so live
  carts don't change.

#### Phases
1. Data model, the store map from Commerce, scope filtering at checkout, migration of
   existing data.
2. Editor scope picker, admin scope switcher and list filter, Scope column.
3. Website mapping for free shipping and catalog promotions; storefront feed and
   approaching messages by store view; preview store view; docs.

#### Defaults (proposed; confirm before building)
- [x] List filter means "applies in this scope", not an exact match.
- [x] One base currency per promotion for now.
- [x] "Store" is only a way to pick a group of store views.
- [x] Existing promotions are scoped to the current website.

#### Acceptance criteria
- [x] A cart from a store view outside a promotion's scope never gets it; one inside
      does, priced exactly as today.
- [x] Carts from any store view on the instance are evaluated (no store-mismatch failure).
- [x] Free shipping and catalog promotions can't be scoped below website, and their
      native rules carry the right `website_ids`.
- [x] Mixed base currencies in one promotion are rejected with a clear message.
- [x] The admin scope switcher filters the list, and the preview honours the chosen
      store view.
- [x] The storefront feed and approaching messages list only promotions in the
      requester's store view.
- [x] Existing promotions migrate to the current website with no pricing change.
- [x] Unit tests (scope matching, migration, multi-store checkout, currency guard) and
      UI tests (picker, switcher, filter).

---

## P4 · Buy N, get the cheapest free across selected products

**Effort: medium (≈2 sessions)**

**Status: built** — `pool_across_products` and `selection` (`CHEAPEST` / `MOST_EXPENSIVE`) on `BOGO` offers (`src/types/offers.ts`), mapped to `BUY_X_GET_Y` with `SEPARATE_UNITS` overlap reservation in `src/promotion-engine/`, authored in `PricingOfferEditor.tsx`, and explained in Preview and `approachingPromotions`. Tests: `tests/offers.test.ts`, `tests/promotion-preview.test.ts`.

#### Summary
"Buy 3, get the cheapest free" (or most expensive, or each Nth item at N% off) across a mix of selected products, not just the same product.

#### Why
Popular mix-and-match mechanic for apparel and accessories.

#### Design
- New Buy X, get Y mode "Across selected products": pool all eligible units, sort by price (cheapest or most expensive first, merchant's choice), discount every Nth unit by the reward (percent, amount or fixed price from item 3).
- Optional limit per order (item 3).
- Reuses the Promotion Engine BUY_X_GET_Y overlap handling (`SEPARATE_UNITS`) so a unit never both qualifies and is rewarded.

#### Acceptance criteria
- [x] Deterministic unit selection with ties broken by line ID.
- [x] Mixed prices and quantities; partial groups get nothing.
- [x] Never double-discounts a unit already rewarded by another Buy X, get Y.
- [x] Preview explains "Add 1 more eligible item to get the cheapest free".
- [x] Unit + UI tests.

---

## P5 · Quantity tiers

**Effort: medium (≈2 sessions)**

**Status: built** — `kind: 'QUANTITY_TIERS'` with `quantity_tiers` and `tier_aggregation` (`TARGET` / `LINE`) on `Rule` (`src/types/rules.ts`), mapped to Promotion Engine `TIERS` (`QUANTITY`, `ALL_UNITS`), authored in `OfferTemplates.tsx` / `PromotionEditor.tsx`, and explained in Preview and `approachingPromotions`. Tests: `tests/offers.test.ts`, `tests/promotion-preview.test.ts`, `tests/promotion-ux.test.mjs`.

#### Summary
Quantity tiers on selected products: "Buy 2 save 10%, buy 3 save 15%, buy 5 save 30%".

#### Why
Classic volume incentive; the Promotion Engine already supports TIERS (QUANTITY), it is just not in the standard flow.

#### Design
- New cart promotion kind "Quantity tiers": tiers of (minimum units, percent or amount off per unit), applied to all eligible units at the highest tier reached (all-units mode).
- Counting per product or across the selection (merchant choice).
- Template under Discounts; tiers editor with validation (ascending, unique thresholds).
- Preview: "Add 1 more to reach 15% off".

#### Acceptance criteria
- [x] Highest reached tier applies to all eligible units.
- [x] Per-product vs. pooled counting both correct.
- [x] Checkout and Promotion Engine agree.
- [x] Unit + UI tests.

---

## P6 · Product set price

**Effort: medium (≈2 sessions)**

**Status: built** — `kind: 'PRODUCT_SET'` with `set_items`, `set_discount_type` (`SET_PRICE` / `PERCENT`), and optional `set_limit` on `Rule` (`src/types/rules.ts`), evaluated via repeating `PRODUCT_SET` in `src/promotion-engine/benefits.ts` with proportional line allocation, authored in `OfferTemplates.tsx` / `PromotionEditor.tsx`, and explained in Preview and `approachingPromotions`. Tests: `tests/offers.test.ts`, `tests/promotion-preview.test.ts`, `tests/promotion-ux.test.mjs`.

#### Summary
Price a set of specific products together: "Phone + case + charger for $999" or "20% off when bought together".

#### Why
Bundles without building Commerce bundle products; the Promotion Engine already has PRODUCT_SET.

#### Design
- New kind "Product set": list of SKUs (each with a required quantity), reward as set price or percent off the set; repeats per complete set, optional limit.
- Discount allocated across set lines proportionally to price.
- Preview: "Add the charger to complete the set".

#### Acceptance criteria
- [x] Only complete sets are discounted; multiple sets repeat.
- [x] Set price above the sum gives no discount.
- [x] Unit + UI tests.

---

## P7 · Any N for a fixed price

**Effort: medium (≈1–2 sessions)**

**Status: built** — `kind: 'GROUP_PRICE'` (`group_size`, `group_selection`, `group_limit`) on `Rule` (`src/types/rules.ts`), mapped to `GROUP_PRICE` in `src/promotion-engine/benefits.ts` & `engine.ts`, authored in `OfferTemplates.tsx` / `PromotionEditor.tsx`, and surfaced in Preview and `activePromotions` / `approachingPromotions`. Tests: `tests/all-promotions.test.ts`, `tests/promotion-ux.test.mjs`.

#### Summary
"Any 3 for $50" across selected products or categories.

#### Why
Mix-and-match bundle pricing common in grocery, beauty and apparel.

#### Design
- New kind "Group price": group size N and group price; eligible units are grouped (most expensive first, so the shopper gets the best deal, merchant can choose), each complete group priced at the group price; leftover units at full price.
- Optional limit of groups per order.

#### Acceptance criteria
- [x] Grouping is deterministic; group price above the units' total gives no discount.
- [x] Preview explains how many more items complete a group.
- [x] Unit + UI tests.

---

## P8 · Discount every item after the first N

**Effort: medium (≈1 session)**

#### Summary
"Every item after the first 5 is 20% off" for selected products.

#### Why
Encourages bulk purchase without tier tables.

#### Design
- New kind "After N items": skip N eligible units (cheapest or most expensive first, merchant's choice), discount the rest by percent or amount; optional limit.

#### Acceptance criteria
- [ ] Correct skip ordering and discount on the remaining units.
- [ ] Preview explains the threshold.
- [ ] Unit + UI tests.

---

## P9 · Extra percent off the cart for every $X spent

**Effort: low–medium (≈1 session)**

#### Summary
"For every $100 spent, take an extra 2% off the whole cart, up to 10%".

#### Why
Niche variant of item 2 for percent-based events.

#### Design
- Variant of "For every $X spent" (item 2) with a percent step and a maximum percent; reuses its eligible-subtotal and cap logic.

#### Acceptance criteria
- [ ] Percent grows per step and stops at the maximum.
- [ ] Preview shows the amount to the next step.
- [ ] Unit tests.

---

## NR · Next-order reward (post-purchase voucher)

**Status: built** — `NEXT_ORDER` offer in `src/types/offers.ts`, idempotent issuance/binding/revocation/redemption in `src/coupons/next-order-rewards.ts`, `rewards` operation in `shopper-coupons` (`src/coupons/shopper.ts`), `coupon-reconcile` / `coupon-order-cancel` lifecycle hooks, `nextOrderRewards` in `src/runtime/dashboard.ts` + `Analytics.tsx`, and authoring/preview in `PricingOfferEditor.tsx` / `promotion-preview.ts`. Tests: `tests/next-order-rewards.test.ts`, `tests/promotion-ux.test.mjs`.

#### Summary

Add a **Next-order reward** promotion type. Instead of discounting the current order, a
qualifying order earns a single-use voucher (fixed amount or percent off) that the same
customer can redeem on a later order within a time box (for example 30 days). This
protects current-order margin and drives repeat purchase.

#### Why

- Spends the incentive only when the customer returns; no margin loss on the earning order.
- Measurable: issued, redeemed and expired rewards, outstanding liability, revenue on the
  redeeming order.

#### What already exists

- Unique single-use coupon codes with an atomic reservation ledger.
- Order guard / confirmation / cancellation webhooks and the `coupon-reconcile` worker,
  which commits usage exactly once from verified Commerce order data.
- Customer identity: customer ID for logged-in shoppers, HMAC of email for guests.
- Shared four-step authoring flow, preview with explanations, storefront GraphQL endpoint.

#### Proposed design (minimal version)

1. **Earn rule** authored like any cart promotion (Create cart promotion > Next-order
   reward): conditions (minimum subtotal, products/categories, customer groups), reward
   (fixed amount or percent), validity window (default 30 days), optional minimum spend on
   the redeeming order.
2. **Issuance:** after a verified order, the reconcile worker issues exactly one unique code
   per qualifying order (idempotent, like coupon commits), bound to the customer.
3. **Timing:** issue at invoice/shipment (recommended), or at placement with a pending
   period until the return window passes.
4. **Revocation:** full cancellation of the earning order revokes an unused reward (existing
   cancellation hook). Refunds need a credit-memo event (follow-up).
5. **Redemption:** existing coupon flow plus three checks: issued customer only, never on
   the earning order, within the validity window.
6. **Delivery:** order confirmation page and a "My rewards" view via a customer-scoped
   query; an event/feed for email via Adobe Journey Optimizer or the merchant's ESP.
7. **Reporting:** issued / redeemed / expired / outstanding value per promotion.

#### Decisions needed

- [ ] Voucher code (recommended first; works for guests) vs. Commerce store credit
      (logged-in only; requires the store credit feature).
- [ ] Issue at placement, invoice or shipment; return-window length.
- [ ] Guests eligible (bound to email) or logged-in customers only.
- [ ] Limits: one reward per order, maximum per customer per period, minimum spend to redeem.
- [ ] Delivery: email, confirmation page, or both.

#### Acceptance criteria (minimal version)

- [x] Merchant can author, schedule, preview and archive a next-order reward in the shared flow.
- [x] A verified qualifying order issues exactly one code, even with retried or duplicate
      order signals.
- [x] The code is rejected for other customers, on the earning order, and after expiry.
- [x] Fully cancelling the earning order revokes an unused reward.
- [x] Shopper can see the reward on the order confirmation page.
- [x] Reporting shows issued, redeemed, expired and outstanding value.
- [x] Unit tests for issuance idempotency, binding, expiry and revocation; live sandbox check.

#### Out of scope (follow-ups)

- Store credit / cashback balance.
- Email delivery through Journey Optimizer or ESP.
- Refund-based revocation and clawback after redemption.

---

# From the competitive comparison

Gaps found against Shopify and Salesforce Commerce Cloud in
[competitive-comparison.md](./competitive-comparison.md), in priority order.

---

## C1 · "Spend $X more" messaging for shoppers

**Effort: low (≈1 session)**

**Status: built** — GraphQL `approachingPromotions(cart: { items: [{ sku, quantity, price }] }, customerGroupId, limit)`. Design change: the storefront sends unit prices instead of category IDs; categories come from the live product lookup checkout uses, and the cart is priced by the checkout engine itself. Also tells shoppers to add earned reward products not yet in the cart. Remaining: storefront cart/mini-cart block in the storefront repo.

#### Summary
Tell shoppers how close they are to the next promotion: "Spend $23.50 more for free
shipping", "Add 1 more item to get the cheapest free". Salesforce B2C has this natively;
Shopify does not.

#### Why
Proven basket-size lever; the preview already computes the exact reasons and shortfalls.

#### Design
- Extend the storefront GraphQL with `approachingPromotions(cart: { subtotal, items: [{ sku, quantity, categoryIds }] }, customerGroupId)`
  returning promotion, `summary`, `amountNeeded` or `itemsNeeded`, and a shopper message.
- Reuse the preview's explanation logic so messages match checkout exactly.
- Read-only, no cart access; the storefront sends what it already shows. Uncached by
  default (cart-specific), fast path from the in-memory snapshot.
- Storefront: show the closest one or two messages in the cart and mini-cart.

#### Acceptance criteria
- [x] Shortfalls are exact at and around thresholds (spend, quantity, free shipping after discounts).
- [x] Promotions already earned or not applicable are not shown.
- [x] Coupon-only and individually targeted promotions are never exposed.
- [x] Unit tests and a storefront example.

---

## C2 · Promotion analytics

**Effort: medium (≈2 sessions)**

**Status: built** — **Analytics** tab (`web-src/src/components/Analytics.tsx`) backed by the `dashboard` management operation (`src/runtime/dashboard.ts`) showing 14-day store order totals, per-promotion discount attribution from `order_promotion_records`, and persisted coupon usage/capacity. Tests: `tests/dashboard.test.ts`, `tests/promotion-ux.test.mjs`. Note: CSV export and custom date-range filtering are not yet added.

#### Summary
Per promotion: orders, discount cost, revenue, average order value, coupon codes issued
vs. redeemed, and trend over time.

#### Why
Merchants need to know which promotions pay off; both competitors offer reporting.

#### Design
- Record per-order promotion allocations already captured at order placement
  (`order_promotion_records`) and from verified order data in the reconcile worker.
- Admin "Performance" view per promotion and across promotions, with date range.
- Export as CSV.

#### Acceptance criteria
- [x] Figures reconcile with Commerce orders (discount amounts and counts).
- [x] Cancelled orders are excluded or shown separately.
- [x] Unit tests for aggregation; UI test for the view.

---

## C3 · Gift with purchase and bonus-product choice

**Effort: medium–high (≈3 sessions)**

**Status: built** — `GWP` offer in `src/types/offers.ts` (`gift_sku`, `gift_skus`, `buy_quantity`, `gift_quantity`, `minimum_subtotal`), loop-free checkout pricing in `src/promotion-engine/engine.ts`, unearned-gift order guard (`assertEarnedGifts` in `src/coupons/orders.ts`), storefront `activePromotions` & `approachingPromotions` guidance, and 4-step authoring/preview in `PricingOfferEditor.tsx` & `promotion-preview.ts`. Tests: `tests/offers.test.ts`, `tests/storefront-promotions.test.ts`, `tests/promotion-ux.test.mjs`.

#### Summary
"Buy $100 of skincare, get a free sample" with the gift added to the cart automatically,
or a choice of bonus products. Salesforce's biggest native edge.

#### Why
High-converting mechanic; today shoppers must add the reward product themselves.

#### Design
- Promotion defines gift SKUs (or a choice list) and the qualifying conditions.
- Storefront adds or removes the gift through Commerce cart mutations when the cart
  qualifies (driven by C1's qualification check), and the checkout webhook prices it at
  zero; the order guard verifies the gift is still earned.
- Guard against loops and duplicates; the gift is removed if the cart stops qualifying.

#### Acceptance criteria
- [x] Gift appears once when earned and is removed when not; never charged when earned.
- [x] Choice-of-bonus lets the shopper pick within the allowed list.
- [x] Orders with an unearned gift are blocked at placement.
- [x] Unit, UI and live sandbox tests.

---

## C4 · Coupons in multiple currencies

**Effort: medium (≈2 sessions)**

#### Summary
Apply and remove coupons on carts in converted display currencies, not only the base currency.

#### Why
Today coupon status, apply and remove return HTTP 422 for converted-currency quotes.

#### Design
- Evaluate in base currency (as checkout already does) and convert amounts for display
  using the quote's rate; keep fingerprints in base currency.

#### Acceptance criteria
- [ ] Coupons apply, display and remove correctly on converted-currency carts.
- [ ] Order guard and reconciliation remain base-currency exact.

---

## SC2 · Coupons on every store view

**Effort: medium (≈1–2 sessions)**

#### Summary
Let coupon codes work in every store view their promotion is scoped to, not only the
app's own store view.

#### Why
SC1 scopes automatic promotions to any website, store or store view. The coupon ledger
(reservations, usage limits, order fencing) is still keyed by the app's own store view
(`COMMERCE_STORE_ID`), so carts from other store views get automatic promotions only.

#### Design
- Key reservations and cart identity by the cart's store view, keeping usage limits
  global per code (a code shared across websites counts once).
- The shopper coupon API resolves the store view from the `Store` header and checks the
  promotion's scope before reserving.
- Order guard and confirmation accept orders from any store view in the store map.
- Migration: existing reservations stay readable under the app's store view.

#### Acceptance criteria
- [ ] A code applies in every store view its promotion is scoped to, and is rejected
      with a clear message elsewhere.
- [ ] Usage limits stay exact across store views, including concurrent orders.
- [ ] Existing reservations and codes keep working after the change.
- [ ] Unit tests for scoped reservation, limits and order fencing.

---

## C5 · Promotion names on each cart line

**Effort: low once Commerce ships the change**

#### Summary
Show which promotion discounted each cart line. Blocked on the Commerce out-of-process
totals collector accepting a per-item discount breakdown (request filed with the
Commerce team).

#### Design
- When available, return a per-item breakdown from the checkout webhook and update the
  storefront to read native per-line discount labels.

#### Acceptance criteria
- [ ] Each line shows its promotion names and amounts; the summary amounts stay correct.

---

## C6 · A/B testing for promotions

**Effort: high**

#### Summary
Run two variants of a promotion (or promotion vs. none) on split traffic and compare
conversion, AOV and discount cost.

#### Why
Shopify Spring '26 introduced native A/B testing via Rollouts, and Salesforce B2C offers A/B testing; C2 Analytics now provides the attribution base needed to measure split tests.

#### Design
- Assignment by a stable shopper key passed in the cart; variant recorded on the order.
- Results built on C2 analytics.

#### Acceptance criteria
- [ ] Stable assignment; variants priced correctly at checkout; results per variant.

---

## C7 · AI-assisted promotion authoring

**Effort: medium**

#### Summary
Describe a promotion in plain language ("20% off accessories this weekend for logged-in
customers, up to $50") and get a pre-filled draft in the standard flow for review.

#### Why
Shopify Sidekick creates discounts and customer segments via natural language across the admin, and Salesforce offers Einstein generative promotions.

#### Design
- Generates a draft only; the merchant reviews every step and saves as usual.
- Uses the same validation as manual authoring.

#### Acceptance criteria
- [ ] Drafts open in the standard flow and never publish without review.
- [ ] Unsupported requests explain what can't be expressed.

