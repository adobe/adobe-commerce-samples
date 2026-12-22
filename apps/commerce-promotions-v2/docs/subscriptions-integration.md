# Subscriptions integration

Living document for how the **Subscriptions app** and this **Promotions app** work
together. Update it whenever either app changes the contract or ships a related item.

- **Status:** design, not started
- **Last updated:** 2026-11-27

**Handoff:** the subscription-specific fields, conditions, endpoints and GraphQL
additions below are proposals, not available APIs. The Subscriptions app can build its
plan management and lifecycle independently, but must not depend on these additions
until the contract is agreed and the corresponding Promotions work is delivered.

## Ownership

| Concern | Subscriptions app | Promotions app |
|---|---|---|
| Plans: frequency, prepaid terms, trial length, plan pricing | ✅ | |
| Merchant admin for creating and managing subscriptions | ✅ | |
| Storefront My Account: view, skip, pause, cancel, change frequency | ✅ | |
| Recurring orders and billing | ✅ (creates normal Commerce carts and orders) | |
| When to show save offers (skip, pause and cancel flows) | ✅ | |
| Promotion definitions, stacking, scheduling and preview | | ✅ |
| Promotion analytics / reporting | | Planned (backlog C2) |
| Pricing normal Commerce orders through the checkout totals webhook | | ✅ |
| Subscription-aware renewal pricing | Supplies trusted facts | Planned (S1, S6, S7) |
| Coupon codes, usage limits and the redemption ledger | | ✅ |
| Public promotions feed (GraphQL) | | ✅ |

**Principle:** the Subscriptions app never calculates discounts. It supplies subscription
facts; the Promotions app prices every order through the existing checkout webhook, so
one engine decides stacking and merchants manage all offers in one place.
Existing generic promotions can price normal renewal carts today; subscription-specific
eligibility and cycle limits are not implemented.

## Subscription promotions to support

| Promotion | Example | Owner |
|---|---|---|
| Subscribe & save | 10% off lines set to subscribe | Promotions (condition: subscription line) |
| Introductory price for first N cycles | 50% off the first 3 deliveries | Promotions (condition: cycle ≤ N) |
| Free trial / first box free | First cycle free, then full price | Promotions for the discount; Subscriptions for trial length and billing |
| Free shipping for subscription orders | Subscribers always ship free | Promotions (free shipping + subscription condition) |
| Loyalty after N renewals | 15% off from the 6th delivery | Promotions (condition: cycle ≥ N or tenure) |
| Member pricing for subscribers | 10% off one-time purchases for active subscribers | Promotions (customer group "Subscribers") |
| Retention / save offer | "Stay and get 50% off the next 2 deliveries" | Subscriptions decides when; Promotions issues and redeems a code valid for 2 cycles |
| Skip or pause incentive | "Pause instead of cancelling, get $5 off" | Same as retention |
| Prepaid plan discount | Pay 12 months upfront, save 20% | Subscriptions (plan pricing, not a promotion) |
| Referral credit | Give $10, get $10 | Promotions (codes; see backlog NR) |
| Coupons on renewals | WELCOME20 for the first 3 renewals | Promotions (coupon "valid for N cycles") |

## Contract

Agree on this before either app builds against it. Field names are proposals.

### 1. Subscription facts on cart lines and order items

Set by the Subscriptions app on every subscription line (first order and renewals) and
sent to the Promotions checkout webhook through Commerce custom fields and webhook field
mappings (`shippingAssignment.items[].*`), the same mechanism designed for `parent_sku`.

| Field | Type | Meaning |
|---|---|---|
| `is_subscription` | boolean | Line is part of a subscription |
| `subscription_id` | string | Subscription the line belongs to |
| `subscription_plan_id` | string | Plan identifier |
| `cycle_number` | integer ≥ 1 | 1 = first order, 2 = first renewal, … |
| `subscriber_since` | ISO date | When the customer's subscription started (tenure) |
| `renewal_cycle_id` | string | Stable identifier for one subscription delivery/billing cycle, including the first order; unchanged across retries and replacement carts |

These facts must originate from the authenticated Subscriptions backend and be
validated against the subscription, customer and cart line. Shopper-editable fields
alone are not proof of subscription eligibility. Define the authenticated write path
and validation mechanism before enabling subscription discounts.

Persist the facts on the order items as well as cart lines. The same validated facts
must reach totals evaluation, coupon eligibility, order validation and preview;
adding webhook fields alone is insufficient. Missing, invalid or mismatched facts must
not grant subscription-only benefits; return an explicit validation error through the
relevant API rather than silently accepting a retention code.

Open question: confirm that Commerce exposes these custom fields to the
`out_of_process_totals_collector` webhook payload on the tenant (same verification as
`parent_sku`).

### 2. "Subscribers" customer group

The Subscriptions app adds a customer to the group when they have at least one active
subscription and removes them when they have none. Promotions target it like any
customer group (member pricing, subscriber free shipping).
Commerce customer-group assignment must remain server-controlled. Agree how this
interacts with existing customer groups; do not assume a customer can belong to
multiple groups or overwrite an existing group without a migration policy.

### 3. Retention / incentive codes (server to server)

Proposed Promotions app endpoints (OAuth, server-to-server only; not implemented):

- **Issue:** `issueSubscriptionCode({ couponGroupId, customerId, subscriptionId, validCycles, expiresAt? })`
  returns `{ code, validCycles }`. The coupon group belongs to a coupon-controlled
  promotion authored in the Promotions app.
- **Revoke:** `revokeSubscriptionCode({ code, reason })` when the subscription is
  cancelled or the offer is withdrawn.
- The code is bound to the customer and subscription; the coupon ledger counts one use
  per distinct, successfully committed renewal cycle and stops after `validCycles`.
  The exact order/payment event that commits usage remains an open decision.
- The Subscriptions app attaches the code to the subscription and applies it to each
  renewal cart; the checkout webhook and order guard validate it like any coupon.
- Reserve and redeem against the stable `renewal_cycle_id`, not a cart ID or request
  attempt. Retries, duplicate callbacks and replacement carts must not spend another use;
  concurrent attempts for the same cycle must not produce multiple discounted orders.
  Reservation release, payment failure and order cancellation behavior must be agreed
  before implementation.

### 4. Renewal orders

- Created by the Subscriptions app as normal Commerce carts and orders, carrying the
  facts in section 1 and any attached code from section 3.
- Priced by the Promotions checkout webhook; billing charges the Commerce order total.
- Renewal price shown in My Account should come from a cart priced the same way, so it
  reflects current promotions. Treat it as an estimate until final order pricing;
  scheduling, eligibility and coupon availability can change before renewal.

### 5. Website, store view and currency

- Preserve the subscription's intended Commerce website, store and store view on
  renewal carts, order creation and pricing requests. Do not silently use the app's
  default store view.
- Automatic promotions already support website/store/store-view scopes (SC1). A renewal
  receives only promotions applicable to its actual store view.
- Coupon checkout is currently restricted to the app's configured store view.
  Subscription coupons on other store views depend on backlog **SC2**; scope support
  alone does not make cross-store-view coupons available.
- Current coupon checkout requires base-currency quotes. Converted-currency subscription
  coupons depend on backlog **C4**. Define supported renewal currencies explicitly;
  do not treat these proposals as multi-currency coupon support.

### 6. Promotions feed

Proposed storefront GraphQL additions (not implemented):

- `activePromotions(subscriptionOnly: Boolean)` filter.
- `Promotion.subscription { onlySubscriptions: Boolean!, cycles: { from: Int, to: Int } }`
  for "Subscribe & save 10%" badges and plan pages.

Preserve the existing feed's store-view scoping and visibility rules. Public feed
metadata is descriptive, not proof that a customer or renewal qualifies.

## Promotions app work

| ID | Item | Status |
|---|---|---|
| S1 | Subscription conditions on cart promotions and free shipping: subscription line, plan, cycle range, tenure | Not started |
| S2 | Coupon limit "valid for N renewal cycles" tracked in the ledger | Not started |
| S3 | Server-to-server issue / revoke endpoint for subscription codes | Not started |
| S4 | Preview inputs for subscription lines, plan and cycle number | Not started |
| S5 | Feed filter and subscription fields in `activePromotions` | Not started |
| S6 | Verify subscription custom fields reach the totals webhook on the tenant | Not started |
| S7 | Carry and validate trusted subscription facts through coupon eligibility, order validation and preview; persist facts on order items | Not started |

Dependencies outside this integration: SC1 scoping is built; SC2 cross-store-view
coupons, C4 converted-currency coupons and C2 analytics remain backlog. See
[backlog](./backlog.md). Do not mark S1–S7 delivered based on generic promotion or
coupon support alone.

## Open decisions

- [ ] Final field names and whether `cycle_number` counts the first order as 1.
- [ ] Free trial: promotion with 100% off cycle 1, or trial handled entirely by billing?
- [ ] Do subscription promotions stack with sitewide sales by default (stacking policy)?
- [ ] Retention codes: one per subscription or one per customer; expiry if unused.
- [ ] Which customer group ID is reserved for "Subscribers".
- [ ] Trusted fact transport and validation: who may write facts, and how Promotions
      verifies subscription/customer/line ownership without trusting shopper input.
- [ ] Stable cycle identity, including first order, skipped deliveries, reschedules and
      subscription changes.
- [ ] Usage commit event and reservation recovery for payment failure, cancellation,
      duplicate callbacks and concurrent renewal attempts.
- [ ] Supported store views/currencies at launch, and whether SC2 or C4 is a prerequisite.
- [ ] Customer-group coexistence and restoration when subscriber status changes.

## Change log

- 2026-11-26: Document created; ownership, promotion types, proposed contract and
  promotions-app work items S1–S6.
- 2026-11-27: Clarified the cross-app handoff and unimplemented API boundaries; added
  trusted facts, stable cycle identity, retry/usage requirements, scope/currency
  dependencies and work item S7. Corrected reporting status and clarified renewal
  estimates and customer-group ownership.
