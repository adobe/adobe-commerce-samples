# Feature catalog

Every capability with a merchant-friendly description, an example and its status. See
the [kit index](./README.md) for what each status means.

## Promotion types

| Promotion | What merchants can do | Shopper sees | Status |
|---|---|---|---|
| **Percentage discount** | Take a percent off the cart or selected products and categories, optionally capped per order | "20% off, up to $50" | Available |
| **Fixed-amount discount** | Take a fixed amount off qualifying items | "$15 off" | Available |
| **Spend more, save more** | Reward higher spend in steps; the highest tier reached applies | "Spend $100 save $10; spend $200 save $25" | Available |
| **For every amount spent** | A discount for every whole step of spend, optionally capped | "$10 off every $100 spent, up to $30" | Available |
| **Quantity tiers** | Per-unit percent or amount-off tiers counted across the selection or per product | "Buy 2 save 10%, buy 3 save 15%" | Available |
| **Product set** | Price a bundle of specific products together or take a percent off the complete set | "Phone + case + charger for $999" | Available |
| **Group price (Any N for $X)** | Price any N eligible items together for a fixed group price | "Any 3 for $50" | Available |
| **Buy X, get Y: same product** | Buy units of a product and get more of it free or discounted | "Buy 2, get 1 free" | Available |
| **Buy X, get Y: across selected products** | Pool units across selected products and discount the cheapest or most expensive item | "Buy any 3 shirts, get the cheapest free" | Available |
| **Buy X, get Y: different products** | Buying selected products earns a discount on other products | "Buy 2 shirts, get a tie for $9.99" | Available |
| **Gift with purchase / bonus choice** | Qualifying purchases earn a free gift or choice of bonus products | "Buy $100+, get a free sample" | Available |
| **Next-order reward** | Qualifying orders earn a single-use voucher for a future order | "Spend $100+, earn 10% off next order" | Available |
| **Free shipping over a threshold** | Free shipping once the cart, after all other discounts, reaches an amount; every shipping method shows $0 | "Free shipping on orders of $75 or more" | Available, verified on a live store |
| **Catalog promotions** | Discount product prices before the cart (percent or amount off, or a set price) for chosen customer groups and products | Lower prices on product and category pages | Available |

### Buy X, get Y reward options
- **Free**, **percent off**, **amount off each unit**, or **fixed price per unit** (a
  reward never costs more than its regular price).
- **Cheapest reward units first**, the way shoppers expect.
- **Limit reward units per order** ("limit 2") and **cap the total discount**.
- A unit is never discounted twice by two buy-X-get-Y offers.

## Targeting and eligibility

| Capability | Details | Status |
|---|---|---|
| Products and categories | Search Commerce products and categories, or apply to all products | Available |
| Customer groups and individual customers | VIP, wholesale, guest, or named customers | Available |
| Minimum cart spend | Require a minimum subtotal | Available |
| **Websites, stores and store views** | Any combination; tick a website or store to include all its store views. Free shipping and catalog promotions apply to whole websites | Available |
| Automatic or coupon | Promotions apply automatically or only with a code | Available (coupon checkout *in acceptance*) |

![Choosing where a promotion applies](./images/scope-picker.png)

## Scheduling

- Start and end **to the minute** for cart promotions; by day for free shipping and
  catalog promotions (a Commerce rule limit).
- **Draft**, **Scheduled**, **Enabled**, **Ended** and **Archived** states.
- Changes publish automatically on save and reach checkout in about five seconds.

![Creating a capped percentage sale](./images/editor-offer.png)

## Margin controls and stacking

| Control | What it does |
|---|---|
| **Maximum discount per order** | Caps percent, every-$X and buy-X-get-Y promotions ("up to $50") |
| **Reward limit** | Caps buy-X-get-Y reward units per order |
| **Priority** | Lower numbers run first |
| **Stacking modes** | *Additive* (percentages from the original price), *Compound* (on the reduced price), *Best value* (only the best of a group applies), *Exclusive* (replaces all other discounts) |
| **Exclusive groups** | Only one promotion from a group applies |
| **Stop rules** | Stop all later promotions, or later promotions of the same scope |
| **Free shipping after discounts** | Thresholds see the cart after every other promotion |

## Merchant tools

| Tool | What it does | Status |
|---|---|---|
| **Guided four-step editor with live preview** | Offer → Eligibility → Schedule → Review, with a side-by-side Live Cart Preview while editing | Available |
| **Command-center overview & detail drawer** | Live KPI summary strip (active, scheduled/draft, coupon-controlled, publication health) and a slide-over details drawer | Available |
| **Preview** | Price any cart at any date and time, for any customer group and store view, at live Commerce prices; explains every promotion | Available |
| **Promotions list** | Search and filter by status, stacking policy and **scope** (website, store, store view); shows where each promotion applies | Available |
| **Promotion details** | Slide-over detail drawer with a one-click summary of a promotion's terms and publication state | Available |
| **Archive and duplicate** | Retire or copy promotions safely, with confirmation | Available |
| **Promotion analytics** | 14-day store order revenue, discount totals, coupon-linked orders, per-promotion attribution, and coupon lifecycle | Available |
| **Commerce Admin integration** | Opens inside Commerce Admin with Adobe Spectrum design | Available |

![Preview explains every promotion](./images/preview.png)

## Coupons

| Capability | Status |
|---|---|
| Shared codes ("SUMMER20") and unique single-use codes | In acceptance |
| Generate codes in bulk or import existing codes | In acceptance |
| Total and per-customer usage limits | In acceptance |
| Several codes per cart | In acceptance |
| Codes reserved while shopping and confirmed when the order is placed, so limits can't be exceeded | In acceptance |
| Download, suspend and audit codes | In acceptance |

## Storefront and developer features

| Capability | What it does | Status |
|---|---|---|
| **Promotions feed (GraphQL)** | Public, read-only list of live promotions with shopper-ready summaries, filterable by customer group, product, category, type and store view, for banners, badges and landing pages | Available |
| **"Spend $X more" messages (GraphQL)** | Tells shoppers how close their cart is to the next reward: "Spend $23.50 more for free shipping" | Available as an API; cart and mini-cart banner coming soon |
| Discount labels in cart and order | Promotion names and amounts appear in the cart summary like native discounts | Available |
| No storefront calls for automatic promotions | Pricing happens inside Commerce checkout | Available |

Example feed result: `"20% off, up to $50.00"`, `"$10.00 off every $100.00 spent"`,
`"Buy 2, get 1 reward item for $9.99 (limit 2)"`,
`"Free shipping on orders of $75.00 or more"`.

## Roadmap (coming soon, no dates)

| Feature | Example |
|---|---|
| Any N for a fixed price | "Any 3 for $50" |
| Discount after the first N | "Every item after the first 5 is 20% off" |
| Extra percent per $X | "Extra 2% off for every $100, up to 10%" |
| Coupons in multiple currencies; coupons on every store view | — |
| A/B testing and AI-assisted authoring | — |
| Subscription promotions (with the Subscriptions app) | "First box 50% off", "Save 10% when you subscribe" |
