# Promotions: competitive comparison

How this app compares with Shopify and Salesforce Commerce Cloud, both **today** (what's
built) and **with the backlog** (every item in [backlog.md](./backlog.md) built).
Competitor facts come from a research pass over current documentation (November 2026).
Items marked *(unverified)* were not confirmed against an official page in that pass.

In the app column, **built** means implemented, tested and merged to `main`; it is not
yet deployed to the sandbox unless the row says so. **Backlog** means planned.

**Build status (4 Dec 2026):** 12 of 19 backlog items built: P1 maximum discount cap,
P2 "for every $X spent", P3 Buy X, get Y reward options, P4 pooled cheapest/most-expensive
Buy X, get Y, P5 quantity tiers, P6 product set price, P7 any N for a fixed price,
NR next-order reward (post-purchase voucher), C1 "spend $X more" messaging,
C2 promotion analytics, C3 gift with purchase / choice of bonus product and SC1 website/store/store view scopes.

## Where we stand today

| | vs Shopify | vs Salesforce B2C | vs Salesforce B2B/D2C |
|---|---|---|---|
| **Overall** | **Ahead on promotion depth**; behind on ecosystem, POS, AI | **Close to parity**; behind on gifts, A/B testing, AI | **Ahead on discount types and limits**; B2B pricing left to Commerce |
| Discount types | Ahead: caps, every-$X, quantity tiers, product sets and rich Buy X, get Y without apps or Functions | Ahead on parity for cheapest-free, quantity tiers and product sets; behind on "N for $X" / after-N (P7–P8) | Ahead |
| Stacking and limits | Ahead: priority, 4 modes, stop rules, exclusive groups; no 25-discount cap | Comparable (rank, exclusivity, class) | Ahead (no 5,000 / 100-per-cart limits) |
| Shopper messaging | Ahead: "spend $X more" and a public promotions feed (Shopify has neither natively) | Parity on "spend $X more"; behind on per-promotion callouts on cart lines (C5) | *unverified* |
| Multi-site | Parity: websites, stores and store views vs markets | Parity, with finer store-view targeting than per-site | Parity |
| Coupons | Comparable; ours guard against double use at order placement | Comparable | Comparable |
| Merchant tooling | Ahead: preview at any date with a reason per promotion | Ahead *(their preview unverified)* | Ahead of API-only simulation |
| Gaps | AI help (Sidekick), POS, ecosystem | Gifts / bonus products, A/B testing, Einstein | B2B pricing (by design) |

## Bottom line

- **Against Shopify:** the app already does more out of the box on promotions: maximum
  caps, "$Y off every $X", quantity tiers, product sets, rich Buy X, get Y rewards, stacking control, "spend $X more"
  messaging and a promotions feed, none of which Shopify offers natively without apps
  or Functions. Shopify stays ahead on ecosystem, point of sale and AI help.
- **Against Salesforce Commerce Cloud B2C:** close to parity today on discount types,
  coupons, stacking, multi-site scoping, analytics and "spend $X more". The remaining gaps are
  "any N for $X" and after-N discounts (P7–P8), gifts and bonus products (C3),
  and A/B testing and AI (C6, C7). With the backlog built, only A/B testing at
  Salesforce's maturity and AI stay open.
- **Against Salesforce B2B/D2C:** ahead on discount types and limits; behind on
  B2B-specific pricing, which this app deliberately leaves to Adobe Commerce.

## Capability comparison

| Area | This app | Shopify | Salesforce B2C | Salesforce B2B/D2C |
|---|---|---|---|---|
| Percent off, amount off, spend tiers, "$Y off every $X spent" | ✅ built | Percent/amount ✅; tiers need apps | ✅ | ✅ |
| Buy X, get Y (same product, across selected products, or different products; percent, amount or fixed price; per-order limit) | ✅ built | ✅ (basic) | ✅ incl. "buy 3 for $10" | partly *(unverified)* |
| Quantity tiers, product sets & "any N for $X" | ✅ built (P5, P6, P7) | Apps or Functions | ✅ | *unverified* |
| After N items | Backlog (P8) | Apps or Functions | Largely ✅ (some *unverified*) | *unverified* |
| Maximum discount cap | ✅ built (percent, every-$X and Buy X, get Y) | Via Functions only | "Maximum application" limit (similar idea) | *unverified* |
| Free shipping, threshold measured after all discounts | ✅ (verified on the sandbox) | Calculated after product and order discounts | Separate shipping promotions | Needs Salesforce support |
| **Gift with purchase / choice of bonus product** | ✅ built (C3) | Partly via Buy X Get Y | ✅ **native** | *unverified* |
| Next-order reward / voucher | ✅ built (NR) | Apps | Coupons / loyalty *(unverified)* | *unverified* |
| Catalog (product price) promotions | ✅ through Commerce catalog rules, managed in the app | Product discounts | Product promotions and price books | ✅ |
| Targeting | Products, categories, attributes, customer groups, individual customers | Segments, customers, markets | Customer groups, source codes, coupons | Buyer groups, stores |
| Coupons | Shared and unique codes, generation, import, global and per-customer limits, several codes per cart, guarded against double use at order placement | Up to 20M codes; 5 codes + 1 shipping code per order | Single, multi-use and generated codes; several per basket | Coupons inherit the promotion's rules |
| Stacking control | Priority, four stacking modes, stop rules, exclusive groups | Combination flags only; best deal for the customer, no ranking | Rank, exclusivity, class | Priority order |
| Promotion limits | No hard cap (publications validated up to 10,000) | 25 automatic discounts, 25 Functions | Not found | 5,000 per org; 100 evaluated per cart |
| Scheduling | To the minute for cart promotions; by day for catalog and free shipping (a Commerce limit) | ✅ plus staged rollouts | ✅ via campaigns | ✅ |
| Preview / simulation | ✅ any date, live prices (simple & configurable variants), explains why each promotion did or did not apply | Rollouts, Sidekick | Business Manager preview *(unverified)* | API simulation (evaluate endpoint) |
| Cart messaging | Promotion names and amounts in the cart summary; line savings without names (a Commerce limit) | Discount allocations per line | Callout messages per promotion | *unverified* |
| "Spend $X more" messaging | ✅ built: GraphQL `approachingPromotions`, priced by the checkout engine (storefront cart block pending) | Not native | ✅ native | *unverified* |
| Public promotions feed for banners and landing pages | ✅ GraphQL `activePromotions` | Not native | Promotion lookup by product, search filtering | Evaluate API (cart-based) |
| A/B testing, AI | ❌ | Sidekick (AI) | A/B testing and Einstein *(unverified)* | Einstein generative promotions |
| B2B pricing (contracts, volume, buyer catalogs) | Left to Adobe Commerce B2B | B2B catalogs *(unverified)* | n/a | ✅ |
| Multi-site scoping | ✅ built: any mix of websites, stores and store views for cart promotions; websites for free shipping and catalog; admin filter by scope; coupons on the app's store view only until SC2 | Per market | Per site | Per store |
| Multiple currencies | One base currency per promotion; websites in other currencies need their own promotions (amounts per currency: C4) | Markets | Per-site | Per store |
| Point of sale | ❌ | ✅ | Via partners | — |
| Custom logic | Own App Builder code (full control; checkout lookups capped at 500 ms) | Functions with an instruction cap; Shopify Scripts were shut down on 30 Jun 2026 | Hooks and scripts | Apex / APIs |

## Where the app leads

- **Stacking control:** priority, stacking modes, exclusive groups and stop rules go
  beyond Shopify's "best deal wins" combinations.
- **No small promotion caps:** Shopify allows 25 automatic discounts; Salesforce B2B
  evaluates 100 per cart.
- **Free shipping measured after every discount**, while carriers still show $0 natively.
- **Coupon integrity:** reservations, a check at order placement, and recovery for
  missed order signals.
- **Testing:** a preview at any date and time, with live prices (including configurable
  product variants) and a reason for every promotion.
- **A public GraphQL promotions feed** for banners and landing pages, plus
  "spend $X more" messages computed by the checkout engine itself, so they match the
  price shoppers pay to the cent (Shopify has no native equivalent).
- **Maximum discount caps without custom code:** Shopify needs Functions for them.
- **Store-view targeting:** a promotion can apply to individual store views (for
  example one language), finer than Salesforce B2C's per-site promotions.
- **No checkout calls from the storefront except coupons**, so pricing stays native to
  Commerce.

## Gaps

These are tracked in [backlog.md](./backlog.md) under "From the competitive comparison".

1. Promotion names on each cart line (C5, needs a Commerce change).
2. Coupons in multiple currencies (C4).
3. A/B testing and AI-assisted promotion authoring (C6, C7).
4. "N for $X" and after-N discounts (P7–P8), where Salesforce B2C is ahead today.
5. Coupons on store views other than the app's own (SC2).

Closed: Gift with purchase & bonus-product choice (C3), Next-order reward (NR), Pooled cheapest-free Buy X, get Y (P4), quantity tiers (P5), product set pricing (P6), promotion analytics (C2), "spend $X more" messaging (C1), and multi-site scoping (SC1) are built. The
"spend $X more" cart and mini-cart display still needs adding to the storefront.

## Caveats

- **Shopify (unverified):** Bundles, B2B, analytics and some storefront API details.
- **Salesforce (unverified):** A/B testing, Einstein, B2C promotion limits and some
  discount types. Salesforce Help pages were only seen as search excerpts.
- **This app:** rows marked "backlog" assume those items are built and tested. The app
  relies on Adobe Commerce for B2B pricing and point of sale.

## Sources

- Shopify: help.shopify.com/en/manual/discounts (discount types, discount codes,
  combinations), shopify.dev/docs/apps/build/discounts, shopify.dev/docs/api/functions/latest/discount,
  shopify.dev Functions instruction limits, Shopify Scripts deprecation changelog.
- Salesforce B2C: help.salesforce.com (campaigns and promotions, promotion compatibility
  and priority rules, multiple coupons in a basket), Trailhead "Personalize Selling with
  Campaigns and Promotions", developer.salesforce.com Commerce API promotion details and
  Storefront Next promotions guide.
- Salesforce B2B/D2C: developer.salesforce.com promotions limits and pricing/promotions
  APIs; Salesforce Help promotions guided workflow.
- Adobe Commerce: experienceleague.adobe.com cart price rules.
