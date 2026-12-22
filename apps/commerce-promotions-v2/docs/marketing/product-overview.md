# Promotions and Pricing for Adobe Commerce

**Every promotion your store needs, built right into Commerce Admin, priced by Commerce,
and live in seconds.**

![Promotions list](./images/promotions-list.png)

## The problem

Merchants on Adobe Commerce run promotions constantly: seasonal sales, bundles,
free-shipping thresholds, loyalty offers, coupon campaigns. Today that typically means:

- **Juggling screens:** cart price rules, catalog price rules and coupon tools each live
  in a different place, with different behavior.
- **Guessing:** it's hard to know which promotion will apply to a cart, in what order,
  and why one didn't fire.
- **Workarounds:** common mechanics such as "$10 off every $100", "get a tie for $9.99
  with any shirt" or "20% off, up to $50" need custom code or extensions.
- **Disconnected marketing:** banners, badges and "you're almost there" messages are
  maintained by hand and drift from what checkout actually charges.

## The solution

Promotions and Pricing is an Adobe App Builder app that adds a single **Promotions**
workspace to Commerce Admin. Merchants create every promotion in one guided flow,
preview exactly what a cart will get, and publish instantly. Checkout prices come from
Commerce itself, so promotions always build on the store's real prices.

## Who it's for

| Audience | What they get |
|---|---|
| **Merchandisers and promotion managers** | One place to create, schedule and track every offer, in four simple steps |
| **Ecommerce directors** | Control over margin: caps, limits, stacking rules and exclusive offers |
| **Marketing teams** | A live promotions feed for banners, badges and landing pages, plus "spend $X more" messages |
| **Multi-brand and multi-region retailers** | Promotions scoped to any website, store or store view |
| **Developers and partners** | A clean, documented GraphQL feed and an extension built on Adobe App Builder |

## Value pillars

### 1. Every promotion, one simple flow
Percent and amount off, spend tiers, "$Y off every $X", buy X get Y (with free, percent,
amount-off or fixed-price rewards), free shipping thresholds and catalog price
promotions, all created the same way: **Offer → Eligibility → Schedule → Review**, with
a live cart impact preview right beside the form and a command-center overview strip
tracking active, scheduled, coupon-controlled, and published status.

### 2. Know exactly what shoppers will pay
A built-in preview prices any cart at any date and time, for any customer group and
store view, using live Commerce prices. Every promotion shows why it applied or didn't
("Cart is $23.50 below the $100 minimum").

### 3. Protect your margin
Maximum discount per order ("20% off, up to $50"), limits on reward units, priorities,
four stacking modes, exclusive groups and stop rules. Free shipping thresholds are
measured **after** every other discount, so shoppers can't game them.

### 4. Turn promotions into marketing
A public promotions feed powers banners, product badges and landing pages, so
storefront messaging always matches what's live. "Spend $X more" messages tell shoppers
how close they are to the next reward, computed by the same engine checkout uses.

### 5. Native to Adobe Commerce
Runs inside Commerce Admin with Adobe's Spectrum design. Uses Commerce's own prices,
catalog price rules and free-shipping rules. No product data is copied or stored. Works
across websites, stores and store views.

## How it works (non-technical)

1. **Create:** a merchandiser picks a promotion type, sets the offer, chooses products,
   customers and where it applies, schedules it and reviews it.
2. **Preview:** they test a cart at any date and see the exact result and the reason for
   each promotion.
3. **Publish:** saving publishes the change automatically. Checkout picks it up within
   about five seconds; there's no code deployment.
4. **Checkout:** when a shopper's cart changes, Commerce asks the app to price it. The
   app applies the live promotions on top of Commerce's own prices and returns the
   discounts, which show in the cart and order like any native discount.
5. **Promote:** the storefront reads the live promotions feed to show banners, badges
   and "spend $X more" messages.

## Signature use cases

| Use case | Example | How |
|---|---|---|
| Sitewide sale with a margin guardrail | "20% off everything, up to $50 per order" | Percentage discount + maximum discount |
| Basket building | "$10 off every $100 you spend" | For every amount spent |
| Tiered event | "Spend $100 save $10, spend $200 save $25" | Spend more, save more |
| Companion offer | "Buy any 2 shirts, get a tie for $9.99" | Buy X, get Y with fixed-price reward |
| Classic BOGO with a limit | "Buy 2, get 1 free (limit 2 free per order)" | Buy X, get Y + reward limit |
| Free shipping that protects margin | "Free shipping on orders of $75 or more after discounts" | Free shipping over a threshold |
| Catalog sale | "30% off the Outdoor category this weekend" | Catalog promotion |
| Regional or brand promotion | "Outlet site only" or "French store view only" | Where it applies: website, store or store view |
| VIP pricing | "15% off for Wholesale and Gold customers" | Customer group targeting |
| Coupon campaign | Unique single-use codes for an email campaign | Coupons *(in acceptance)* |

## Frequently asked questions

**Does it replace Commerce's cart price rules?**
It replaces the *authoring* of them for the promotions it manages. Merchants work in
one Promotions workspace; where Commerce does something natively (free shipping, catalog
prices), the app creates and maintains the Commerce rule for them.

**Does it slow down checkout?**
It's designed for checkout: promotions are precompiled, a cart is priced in memory, and
the storefront makes no extra calls for automatic promotions.

**Where do prices come from?**
From Commerce. The app never stores products or prices, so price changes in Commerce
take effect immediately.

**Can promotions run on only some sites or languages?**
Yes. Each promotion can apply to any combination of websites, stores and store views.
Free shipping and catalog promotions apply to whole websites, because that's how
Commerce applies them.

**How do I know a promotion will work before it goes live?**
Use Preview: pick products, a date and time, a customer group and a store view. You'll
see the total and a plain-language reason for every promotion.

**Can several promotions apply to the same cart?**
Yes, with full control: priority order, additive or compounding percentages, best-value
selection, exclusive groups and "stop further promotions".

**Does it support coupons?**
Yes: shared or unique codes, generation and import, usage limits, and several codes per
cart, protected against double use when orders are placed. Coupon checkout is
**in acceptance** and available at launch pending certification.

**What about multiple currencies?**
Each promotion uses one base currency. Websites in other currencies get their own
promotions. Per-currency amounts are on the roadmap.

## What's next (roadmap)

*Coming soon, no dates:* "every item after the first 5", per-currency coupons, A/B testing and
AI-assisted promotion authoring. Shoppers' "spend $X more" banner for the cart and
mini-cart is being added to the storefront.

## Boilerplate

> **Promotions and Pricing** is an Adobe App Builder app for Adobe Commerce that brings
> every promotion into one guided workspace in Commerce Admin. Merchandisers create
> discounts, buy-X-get-Y offers, free-shipping thresholds and catalog sales in four
> steps, preview exactly what any cart will pay, and publish in seconds, all on
> Commerce's own prices and across every website, store and store view.
