# Messaging guide

## Name and terminology

| Use | Avoid |
|---|---|
| **Promotions and Pricing** (product name); "the Promotions app" after first mention | "Promo engine", "the extension", internal code names |
| **Promotion** | "Rule", "campaign" (except for coupon campaigns) |
| **Buy X, get Y** | "BOGO" in headlines (fine in body copy) |
| **Catalog promotion** / **cart promotion** | "Catalog price rule" / "cart price rule" (Commerce's internal terms) |
| **Where it applies**: website, store, store view | "Scope" in shopper- or buyer-facing copy |
| **Spend more, save more**; **for every $X spent** | "Milestone", "step" |
| **Preview** | "Simulation", "dry run" |

## Taglines

- **Every promotion. One place. Live in seconds.**
- Promotions that build on your real prices.
- Know exactly what every cart will pay.
- From idea to live offer in four steps.

## Pitches

**10 words:** Create, preview and publish every Adobe Commerce promotion in one place.

**30 seconds:** Promotions and Pricing gives Adobe Commerce merchants one workspace for
every promotion: discounts, spend tiers, buy-X-get-Y, free shipping and catalog sales.
Merchandisers build an offer in four guided steps, preview exactly what any cart will
pay, and publish in seconds. It runs on Commerce's own prices, protects margin with caps
and stacking controls, and works across every website, store and store view.

**2 minutes:** Running promotions on Adobe Commerce usually means switching between cart
rules, catalog rules and coupon tools, then hoping they combine the way you intended.
Promotions and Pricing brings all of it into one Promotions workspace inside Commerce
Admin.

Every promotion follows the same flow: choose the offer, choose who and where it
applies, schedule it, review it. That covers sitewide percentages with a "$50 maximum",
"$10 off every $100", tiered spend rewards, "buy two shirts, get a tie for $9.99",
free-shipping thresholds that count every other discount, and catalog sales.

Before anything goes live, Preview prices a real cart at any date and time for any
customer group and store view, and explains every promotion in plain language. Saving
publishes automatically; checkout picks it up in about five seconds.

At checkout, the app prices the cart on Commerce's own prices, with full control over
priority and stacking. On the storefront, a live promotions feed drives banners, badges
and landing pages, and "spend $X more" messages encourage bigger baskets, all computed
by the same engine checkout uses.

## Value pillars and proof points

| Pillar | Message | Proof points |
|---|---|---|
| **One flow for every promotion** | Every offer is created the same way, in four steps | 8 promotion types today in one Offer → Eligibility → Schedule → Review flow; templates for each |
| **Certainty before launch** | See exactly what shoppers will pay | Preview at any date, time, customer group and store view, at live Commerce prices, with a reason for every promotion |
| **Margin protection** | Generous offers, controlled cost | Maximum discount per order; reward limits; priority; 4 stacking modes; exclusive groups; stop rules; free shipping measured after all discounts |
| **Promotions as marketing** | Storefront messaging always matches checkout | Public promotions feed for banners and badges; "spend $X more" messages from the checkout engine |
| **Native to Commerce** | Built for Adobe Commerce, not bolted on | Runs in Commerce Admin with Adobe Spectrum design; Commerce prices; Commerce free-shipping and catalog rules; websites, stores and store views; nothing copied or stored |
| **Fast and safe changes** | Change offers anytime without risk | Saves publish automatically in about 5 seconds; no code deployment; a failed save never publishes a partial change |

## Messages by audience

| Audience | Lead with | Supporting message |
|---|---|---|
| Merchandiser | "Every promotion in one place, in four steps." | Templates, preview, no developer needed |
| Ecommerce director | "Grow basket size without giving away margin." | Caps, limits, stacking, free shipping after discounts, every-$X and spend tiers |
| Marketing | "Your banners always match checkout." | Promotions feed, "spend $X more" messages, scheduling to the minute |
| Multi-site retailer | "One workspace for every brand, region and language." | Website, store and store view targeting, list filter by scope |
| Developer / partner | "A clean GraphQL feed and an App Builder app." | Read-only public GraphQL, store-view aware, no checkout calls from the storefront |

## Competitive talk track

Use positioning, not attacks. Competitor details reflect public documentation reviewed
in November 2026; re-check before external use.

- **Versus Shopify:** "Promotions and Pricing goes deeper out of the box. Spend tiers,
  '$10 off every $100', capped percentages and fixed-price rewards come built in, with
  fine control over how promotions combine and a preview that explains every result."
  *Don't claim:* anything about Shopify's ecosystem, POS or AI being weaker.
- **Versus Salesforce Commerce Cloud B2C:** "Comparable promotion depth and stacking,
  with 'spend $X more' messages, plus store-view targeting and a preview that explains
  every promotion." *Acknowledge if asked:* gift with purchase, A/B testing and
  promotion analytics are on our roadmap.
- **Versus extensions and custom code:** "No custom PHP and no copies of your catalog.
  It uses Commerce's own prices and rules, and changes go live in seconds without a
  deployment."

## Claims guidance

**Safe to say**
- "Create every promotion in one guided, four-step flow."
- "Preview any cart at any date and time, with a reason for every promotion."
- "Free shipping thresholds count every other discount."
- "Changes reach checkout in about five seconds, with no code deployment."
- "Works across websites, stores and store views."
- "Uses Commerce's own prices; no product data is copied."

**Say with care**
- Coupons: "supported; available at launch pending certification" until coupon
  checkout leaves acceptance.
- "Spend $X more": available as an API today; the ready-made cart banner is coming.
- Performance: "designed for checkout". Don't quote response times without a
  published benchmark.

**Don't say**
- "Generally available", "certified" or "production-proven" before launch sign-off.
- "Unlimited promotions" (say "no fixed limit on the number of promotions").
- "Supports multiple currencies in one promotion" (each promotion uses one base
  currency).
- "Gift with purchase", "A/B testing", "analytics" or "AI" as current features.
- Roadmap dates.

## Tone

Clear, confident, merchant-first. Lead with the outcome ("grow basket size"), then the
feature ("$10 off every $100"). Use real examples with numbers. Avoid jargon such as
webhooks, publications, snapshots and allocation.
