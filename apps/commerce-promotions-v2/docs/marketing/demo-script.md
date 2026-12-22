# Demo script (10 minutes)

**Goal:** show that every promotion is created the same simple way, that merchants
know exactly what shoppers will pay, and that offers go live in seconds.

**Setup before the demo**
- Commerce Admin open on the **Promotions** menu item the app adds.
- A storefront tab with a product page and an empty cart.
- At least one website with two store views (for example English and French).
- Optional: a page using the promotions feed (banner or badge).

---

## 1. One place for every promotion (1 min)

**Show:** the Promotions list. Point out the **Where**, **Status** and **Publication**
columns and the **Scope** filter.

> "Every promotion lives here: cart discounts, buy-X-get-Y, free shipping and catalog
> sales. You can see where each one runs, whether it's live, and filter by website or
> store view."

![Promotions list](./images/promotions-list.png)

## 2. Create a capped sitewide sale (2 min)

**Do:** Create cart promotion → **Percentage discount**.
1. Name it "Weekend 20%". Set **20%**, tick **Limit the discount per order**, enter **50**.
2. Eligibility: All products, Everyone. Under **Where it applies**, keep **Main Website**.
3. Schedule: **Enabled**, this weekend.
4. Review, then **Save promotion**.

> "Four steps, the same for every promotion. The cap means a $1,000 cart saves $50, not
> $200. Saving publishes it; checkout has it in about five seconds."

![Choosing a promotion type](./images/templates.png)

## 3. A companion offer (2 min)

**Do:** Create cart promotion → **Buy X, get Y**.
1. "What customers get": **Different products**. Buy **2**, get **1**.
2. Reward: **Fixed price per unit**, **9.99**. Tick **Limit reward units per order**: **2**.
3. Customers buy: shirts. Customers get: ties.

> "Two shirts earn a tie for $9.99, at most two per order. The cheapest tie is
> discounted first, and a tie is never discounted twice."

## 4. Basket building: every $X and free shipping (1 min)

**Do:** create **For every amount spent**: save **10** for every **100**, up to **30**.
Then mention the existing **Free shipping over $75** promotion.

> "Shoppers save $10 for every $100, up to $30. And free shipping counts the cart
> after every discount, so it can't be gamed by stacking offers."

## 5. Preview: know before you launch (2 min)

**Do:** open **Preview**. Add two shirts, one tie and a $60 jacket. Pick the French
store view and a date next weekend. **Run preview**.

> "Here's the exact total, and every promotion explains itself: applied, not started
> yet, not for this customer group, or not available in this store view. Change the
> date, customer group or store view and see the difference instantly."

![Preview explains every promotion](./images/preview.png)

## 6. Promotions on the storefront (1 min)

**Show:** a banner or badge driven by the promotions feed, then add an item to the cart.

> "Banners and badges read the live promotions, so they never drift from checkout. The
> same engine tells shoppers 'Spend $23.50 more for free shipping'."

*(If the cart banner isn't on the demo store yet, show the feed response instead and
say the ready-made cart banner is coming.)*

## 7. Close (1 min)

> "Every promotion in one place, built on Commerce's own prices, previewed before
> launch, live in seconds, across every site and language. Next on the roadmap:
> per-currency coupons, A/B testing and AI-assisted authoring."

---

## Likely questions

| Question | Answer |
|---|---|
| Does it slow checkout? | It's designed for checkout: promotions are precompiled and carts are priced in memory, with no extra storefront calls. |
| Can I run it on one language only? | Yes, pick store views under **Where it applies**. |
| What if two promotions overlap? | You control it: priority, stacking mode, exclusive groups and stop rules. |
| Coupons? | Supported (shared, unique, generated, imported, with limits); available at launch pending certification. |
| Multiple currencies? | Each promotion uses one base currency; per-currency amounts are on the roadmap. |
