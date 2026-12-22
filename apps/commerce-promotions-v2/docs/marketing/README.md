# Promotions and Pricing for Adobe Commerce: marketing kit

Everything the marketing team needs to position, describe and demo the app.

| Document | Use it for |
|---|---|
| [Product overview](./product-overview.md) | The full story: who it's for, what it does, how it works, use cases, FAQ |
| [Feature catalog](./feature-catalog.md) | Every promotion type and capability, with merchant examples and status |
| [Messaging guide](./messaging-guide.md) | Taglines, pitches, value pillars, proof points, competitive talk track, claims to use and avoid |
| [Subscriptions & Promotions](./subscriptions-integration.md) | How the Subscriptions app works without vs. with Promotions, plus Shopify & Salesforce competitive comparison |
| [Demo script](./demo-script.md) | A 10-minute guided demo with talking points |
| [images/](./images/) | Product screenshots for decks, web pages and one-pagers |

## Screenshots

| Image | Shows |
|---|---|
| [promotions-list.png](./images/promotions-list.png) | The Promotions list: offers, where each applies, status and publication |
| [templates.png](./images/templates.png) | Choosing a promotion type |
| [editor-offer.png](./images/editor-offer.png) | Step 1: a 20% sale capped at $50 per order |
| [scope-picker.png](./images/scope-picker.png) | Step 2: choosing websites, stores and store views |
| [editor-review.png](./images/editor-review.png) | Step 4: reviewing before saving |
| [preview.png](./images/preview.png) | Preview: the cart total and why each promotion did or didn't apply |

Screenshots use demo data. Regenerate them after UI changes with
`node scripts/marketing-screenshots.mjs` (run `npx playwright install chromium` once).

## Status labels used throughout

| Label | Meaning | How to talk about it |
|---|---|---|
| **Available** | Built and tested in the current release candidate | "Includes…", "Lets merchants…" |
| **In acceptance** | Built; being certified on a live store before general availability | "Supports…, available at launch pending certification" |
| **Coming soon** | On the published roadmap, not built yet | "On the roadmap" only. No dates, no screenshots |

> **Before publishing externally:** the app is a pre-release build that is not yet
> generally available. Check the launch status with product management before any
> customer-facing use. Internal sources for every claim: `README.md`,
> [backlog](../backlog.md) and [competitive comparison](../competitive-comparison.md).
