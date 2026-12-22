# Subscriptions & Promotions: Better Together

**How Adobe Commerce Subscriptions works on its own — and what unlocks when paired
with Promotions and Pricing.**

> **Status note:** The Promotions and Pricing app prices normal renewal carts today using
> generic cart promotions. Subscription-specific conditions, cycle-limited retention
> codes, preview inputs and feed filters (`S1–S7` in the
> [integration design](../subscriptions-integration.md)) are **Coming soon** (planned,
> not yet shipped). Use the status labels from the [kit index](./README.md) in any
> external material.

---

## Executive summary

Merchants running recurring revenue on Adobe Commerce Cloud Service (ACCS) can adopt
the **Subscriptions** app independently to launch Subscribe & Save plans, recurring
billing, and shopper self-service. When paired with the **Promotions and Pricing** app,
merchants gain **one unified pricing brain** across one-time purchases and recurring
deliveries — eliminating double-discounting, manual promo-code workarounds, and
disconnected storefront messaging.

**Core architectural principle:** the Subscriptions app never calculates discounts. It
manages plans, cadences, billing, and subscriber lifecycle, and supplies trusted
subscription facts to Commerce carts and orders. The Promotions app prices every cart
(initial checkouts and renewals alike) through a single checkout webhook.

---

## Side-by-side: Without vs. With the Promotions App

| Capability | Subscriptions App Alone (Without Promotions) | Subscriptions + Promotions App (Better Together) | Status |
|---|---|---|---|
| **Plans, cadences & billing** (Auto-Replenish, Prepaid/Gift, Build-a-Box; 2-week / 30 / 45 / 60-day frequencies) | ✅ Included | ✅ Included (owned by Subscriptions) | Design |
| **Shopper My Account self-service** (view, skip, pause, resume, swap SKU, cancel) | ✅ Included | ✅ Included (owned by Subscriptions) | Design |
| **Recurring order generation & dunning retries** | ✅ Included | ✅ Included (owned by Subscriptions) | Design |
| **Prepaid multi-cycle plan pricing** (e.g., pay 12 months upfront, save 20%) | ✅ Handled in plan pricing | ✅ Handled in plan pricing | Design |
| **Generic sitewide or catalog promotions on renewal carts** | ⚠️ Native Commerce rules only | ✅ Automatic cart promotions stack cleanly on normal renewal carts | **Available** |
| **Member pricing for active subscribers** (e.g., 10% off one-time add-ons for "Subscribers" group) | ⚠️ Native group rules only | ✅ Targeted via Promotions customer-group rules + stacking guardrails | **Available** |
| **Subscribe & Save percentage/fixed discounts** (e.g., 10% off lines set to subscribe) | ❌ No unified cart-engine stacking | ✅ Condition: subscription line, priced alongside all other cart promos | **Coming soon** (`S1`) |
| **Introductory & free-trial offers** (e.g., "50% off first 3 cycles" or "First box free") | ❌ Static plan pricing only | ✅ Condition: `cycle ≤ N` with automatic full-price transition | **Coming soon** (`S1`) |
| **Progressive loyalty rewards** (e.g., "15% off starting on your 6th renewal") | ❌ Not supported in cart engine | ✅ Condition: `cycle ≥ N` or subscriber tenure | **Coming soon** (`S1`) |
| **Subscriber free shipping** (e.g., subscribers always ship free) | ❌ Not subscription-aware | ✅ Free shipping + subscription condition | **Coming soon** (`S1`) |
| **Retention & save-offer codes** (e.g., "Stay and get 50% off next 2 deliveries" on skip/pause/cancel) | ❌ Cannot enforce N-cycle redemption limits | ✅ Server-to-server issued codes tracked per `renewal_cycle_id` in the coupon ledger | **Coming soon** (`S2`, `S3`) |
| **Cycle-limited promo codes on renewals** (e.g., `WELCOME20` valid for first 3 renewals) | ❌ Single-order coupon limits only | ✅ Ledger counts 1 use per committed renewal cycle, immune to payment retries | **Coming soon** (`S2`) |
| **Unified cart preview & "what-if" testing** (simulate cycle 1 vs. cycle 6 with live prices) | ❌ Plan math only | ✅ Preview carts with subscription lines, plan ID, and cycle number | **Coming soon** (`S4`) |
| **Storefront badges & banners** ("Subscribe & save 10%" from live promotions feed) | ⚠️ Hardcoded widget text | ✅ `activePromotions(subscriptionOnly: true)` GraphQL feed | **Coming soon** (`S5`) |

---

## How it works WITHOUT the Promotions app

When a merchant installs **only the Subscriptions app**:

1. **Plan authoring & catalog assignment:** Merchants create Selling Plan Groups in the
   Subscriptions Admin (Auto-Replenish, Prepaid/Gift, Build-a-Box), assign eligible
   SKUs or categories, and configure delivery frequencies.
2. **Storefront & checkout:** Shoppers choose **Subscribe & Save** on the Product Detail
   Page (PDP), complete checkout, and manage deliveries (skip, pause, swap, cancel) in
   My Account.
3. **Recurring billing:** On each renewal date, Subscriptions creates a standard Commerce
   cart and order and charges the vaulted payment method via Adobe Payment Services.
4. **Discounting limits:**
   - Pricing is limited to **prepaid plan pricing** or whatever **native Commerce**
     catalog/cart rules exist on the store.
   - There is **no cycle-aware promotional engine** (e.g., introductory 50% off cycles
     1–3, loyalty bump at cycle 6) and **no per-cycle coupon ledger** for retention save
     offers ("Stay for 20% off your next 2 boxes").
   - If a merchant also runs sitewide sales in native Commerce, stacking between
     subscription discounts and sitewide promos is hard to preview and easy to
     over-discount.

---

## How it works WITH the Promotions app

When a merchant runs **both Subscriptions and Promotions**:

1. **Clear separation of concerns:**
   - **Subscriptions** owns plans, frequencies, prepaid terms, subscriber self-service,
     dunning, and *when* to present a retention offer.
   - **Promotions** owns *every* discount rule, stacking policy, cap, coupon ledger, and
     public promotions feed.
2. **Trusted facts at checkout (no double-counting):**
   - Subscriptions attaches authenticated subscription facts (`is_subscription`,
     `subscription_id`, `subscription_plan_id`, `cycle_number`, `subscriber_since`,
     `renewal_cycle_id`) to subscription cart lines and orders.
   - Commerce's checkout totals webhook sends the cart to Promotions, which evaluates
     automatic promotions, subscription-specific conditions, and coupons in **one
     deterministic pass**—respecting priorities, caps ("up to $50"), and exclusive
     groups.
3. **Resilient retention & win-back coupons:**
   - When a shopper clicks **Cancel** or **Skip** in My Account and accepts a save offer
     ("Get $10 off your next 2 deliveries"), Subscriptions calls Promotions
     server-to-server to issue a customer- and subscription-bound coupon valid for `N`
     renewal cycles.
   - Promotions reserves and commits usage against the stable `renewal_cycle_id` rather
     than a cart ID—so payment retries or replacement carts never burn an extra cycle.
4. **Accurate My Account renewal estimates & storefront badges:**
   - My Account can price an upcoming renewal using the same checkout engine so
     estimates reflect live sitewide sales and loyalty tiers.
   - Storefront PDPs and landing pages read the live `activePromotions` GraphQL feed to
     render accurate promotional badges automatically.

---

## Messaging & positioning takeaways

- **For merchants starting with Subscriptions:** *"Launch Subscribe & Save, recurring
  billing, and self-service today—and plug in Promotions & Pricing whenever you're ready
  for tiered loyalty rewards, retention save-offer coupons, and unified margin guardrails."*
- **For merchants already using Promotions & Pricing:** *"Your existing promotions,
  stacking rules, and margin caps automatically protect every recurring order—no
  duplicate discount engine to manage."*
- **Claims to avoid:** Do not state that cycle-based conditions (`S1`), N-cycle retention
  coupons (`S2–S3`), or subscription GraphQL feed filters (`S5`) are live today; refer to
  them as **Coming soon** until `S1–S7` are delivered.

---

## Competitive comparison: Shopify & Salesforce Commerce Cloud

How Adobe Commerce (**Promotions and Pricing** + **Subscriptions**) compares against
Shopify and Salesforce Commerce Cloud across both standard promotions and recurring
orders. See [competitive-comparison.md](../competitive-comparison.md) for the full
capability matrix and source notes.

| Dimension | Adobe Commerce (Promotions + Subscriptions) | Shopify (Discounts + Selling Plans / Functions) | Salesforce B2C / B2B Commerce |
|---|---|---|---|
| **Single pricing & stacking brain** | **One engine** prices one-time and renewal carts; 4 stacking modes (`ADDITIVE`, `COMPOUND`, `BEST_VALUE`, `EXCLUSIVE_GLOBAL`), priority order, and exclusive groups | Combination flags only ("best deal wins"); no priority ranking; capped at 25 automatic discounts and 25 Functions | B2C has rank, exclusivity & class; B2B is priority-order only with a 5,000-rule org cap / 100 evaluated per cart |
| **Margin guardrails** | **Built-in** per-order maximum discount caps (`"20% off, up to $50"`), reward-unit limits, and free-shipping thresholds measured **after** all other discounts | Per-order caps require custom **Shopify Functions** (with instruction limits; Shopify Scripts retired) | B2C supports maximum-application limits; B2B lacks several advanced discount types |
| **Discount depth without custom code** | Percent, fixed, spend tiers, "$Y off every $X spent", Buy X Get Y (free, %, amount, or fixed-price reward), catalog promos, and free shipping | Percent/amount and basic BXGY natively; spend tiers and step discounts require third-party apps or Functions | B2C is close to parity (and ahead on native Gift with Purchase); B2B requires custom Apex/APIs for several mechanics |
| **Subscriptions + Promotions integration** | **Unified by design:** Subscriptions supplies trusted facts (`cycle_number`, `renewal_cycle_id`); Promotions prices renewals in the same engine *(S1–S7 coming soon)* | Selling Plan discounts live inside subscription apps, separate from Shopify's native discount combinations—often causing double-discounting or custom Function workarounds | Subscription/replenishment modules vary by partner/B2B cartridge; promotions & retention coupons are not natively cycle-tracked by `renewal_cycle_id` |
| **Retention & cycle-limited coupons** | **Planned (`S2–S3`):** server-issued retention codes tracked per `renewal_cycle_id` so payment retries never burn a cycle | Native coupons have a 5-code + 1-shipping-code per-order limit and no built-in per-renewal-cycle ledger | Coupons inherit promotion rules; per-renewal-cycle idempotency across retries requires custom implementation |
| **Live preview & diagnostics** | **Built-in:** live cart impact preview inside the editor + full-cart Preview at any future date/time with per-promotion reasons | Rollouts / Sidekick (AI); no native "why didn't this fire" reason per promotion | B2B has API-only simulation; B2C Business Manager preview |
| **Storefront feed & "Spend $X more"** | **Built-in:** public `activePromotions` & `approachingPromotions` GraphQL APIs computed by the checkout engine itself | Neither a public promotions feed nor native "spend $X more" calculation | B2C has native "spend $X more" and product lookup; B2B is cart-evaluate API only |
| **Multi-site & store-view scoping** | **Website, store, and store-view** granularity for cart promotions | Per-market scoping | Per-site (B2C) / per-store (B2B), coarser than store-view |
| **Where competitors lead** | — | Larger third-party app ecosystem, native POS, and Sidekick AI | Native Gift with Purchase, mature A/B testing, Einstein AI, and native B2B contract pricing (left to Commerce B2B here) |

