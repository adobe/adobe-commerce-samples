# Technical Architecture

## 1. System Overview

**Commerce Promotions and Pricing** is an Adobe App Builder application extending
Adobe Commerce as a Cloud Service (ACCS). It separates **authoring & publication**,
**checkout pricing**, **distributed coupon redemption**, and **storefront discovery**
into bounded serverless actions backed by App Builder Database Storage (`@adobe/aio-lib-db`)
and Adobe I/O Runtime.

```text
Commerce Admin (Spectrum S2 UI) ──► promotions-admin ──► App Builder DB (workspaces, publications, coupons)
                                         │
                                         ▼ (auto-publish)
Storefront (GraphQL) ──► storefront-promotions ◄── published-cache (5s SWR, 60s max-stale)
                                                       ▲
Commerce Checkout ──► calculate-totals ────────────────┤
Commerce Order    ──► coupon-order-guard/confirm/cancel┴──► CouponLedger + order_promotion_records
```

---

## 2. Runtime Actions & Manifest (`app.config.yaml`)

| Action | Web | Auth | Timeout / Mem | Responsibility |
|---|---|---|---|---|
| `calculate-totals` | Yes | Adobe OAuth | 5s / 512MB | Checkout totals webhook; prices automatic & coupon-gated cart promotions |
| `promotions-admin` | Yes | Adobe OAuth | 60s / 256MB | Admin UI backend router (workspace, coupons, analytics, preview, native catalog) |
| `storefront-promotions` | Yes | Public | 10s / 256MB | Public GraphQL (`activePromotions`, `approachingPromotions`) |
| `shopper-coupons` | Yes | Origin check | 15s / 512MB | Shopper coupon `status`, `apply`, and `remove` |
| `config-sync` | Yes | Adobe OAuth + RSA | 60s / 256MB | Signed publication ingestion from external publishers |
| `coupon-cart-identity` | Yes | Adobe OAuth | 15s / 512MB | Cart identity verification for coupon workflows |
| `coupon-acceptance-totals` | Yes | Adobe OAuth | 5s / 512MB | Acceptance-gate shadow/sandbox totals check |
| `coupon-order-guard` | Yes | Adobe OAuth | 2s / 512MB | Order placement fence & `order_promotion_records` capture |
| `coupon-order-confirm` | Yes | Adobe OAuth | 2s / 512MB | Enqueues order confirmation signal |
| `coupon-order-cancel` | Yes | Adobe OAuth | 15s / 512MB | Releases/cancels coupon usage on order cancellation |
| `coupon-reconcile` | No | Alarm (1m) | 60s / 512MB | Background reconciliation for signals, leases, and fences |
| `coupon-latency-probe` | No | Internal | 60s / 512MB | Warm/cold latency certification probe |

---

## 3. Unified Evaluation Pipeline

All cart evaluation paths (`calculate-totals`, `approachingPromotions`, `PromotionPreview`,
`order-promotions`, and `coupon-order-guard`) execute through a **single** engine:

1. **Snapshot Compilation (`src/cache/compile-snapshot.ts`):**
   - `compileSnapshot` validates incoming publications once via `snapshotSchema.parse`,
     strips removed offer types, sorts rules/offers by `(priority, id)`, builds
     `offersBySku`, `promotionsById`, `lookup` needs, and pre-compiles `effectiveProfile`,
     `compiledLegacyRules`, and `legacyStacking`.
   - `snapshotForStoreView` filters a compiled snapshot for a specific store view using
     `compileValidatedSnapshot` (skipping redundant Zod schema parsing) and caches the
     result in a `WeakMap` per container.
2. **Engine Execution (`src/promotion-engine/engine.ts`):**
   - `evaluatePromotions` validates minor-unit integer arithmetic (`src/engine/money.ts`),
     evaluates active windows in the website's IANA timezone, enforces conditions
     (subtotals, quantities, customer groups, segments), applies benefits (`PERCENT`,
     `FIXED`, `TARGET_PRICE`, `BOGO`, `BUY_X_GET_Y`, `PRODUCT_SET`, `TIERS`,
     `SHIPPING_FREE`), and allocates discounts conservatively across lines via
     largest-remainder minor-unit allocation (`src/engine/allocator.ts`).
3. **Line Context & Extensibility (`src/engine/product-facts.ts`):**
   - `ProductFacts` / `VerifiedSubscriptionFacts` (`LineContext`) decouples live
     Commerce Catalog Service attributes/categories (and future verified subscription
     facts `S1–S7`) from pure pricing math.

---

## 4. Caching, Connection Pooling & Error Handling

- **Published Snapshot Cache (`src/cache/published-cache.ts`):**
  Stale-while-revalidate loader (`5s` refresh interval, `60s` max-stale window, `2s`
  read timeout). Authoritative storage errors (`SNAPSHOT_UNAVAILABLE`, `STORE_MISMATCH`)
  clear the cache immediately; transient errors serve stale until `maxStaleMs`.
- **Database Connection Pool (`src/db/connection-pool.ts`, `src/db/with-database.ts`):**
  Caches the IMS access token and base `@adobe/aio-lib-db` HTTP client per
  `(namespace, region, credentials)` while opening/closing per-request cursor sessions
  cleanly via `withDatabase(params, fn)`.
- **Error Hierarchy (`src/errors.ts`, `src/runtime/management-error.ts`):**
  `AppError` (with `ManagementError` and `PromotionDisplayError` subclasses) provides
  structured, PII-free `code`, `status`, `retryable`, and `details` fields for logs and
  HTTP responses.

---

## 5. Distributed Coupon Ledger & Reconciliation

- **Optimistic Concurrency (`src/coupons/ledger.ts`):**
  `CouponLedger` stores reservations (`coupon_reservations`) and usage counters
  (`coupon_usage`) with versioned `findOneAndUpdate` compare-and-swap and full-jitter
  exponential backoff (`RESOURCE_RETRIES = 5`).
- **State Machine (`src/types/redemption.ts`):**
  `PREPARING → RESERVED → FENCING → FENCED → COMMITTED` (or `FAILED` / `EXPIRED` /
  `RELEASED` / `CANCELLING` / `CANCELLED`), enforced by `RESERVATION_TRANSITIONS`.
- **Background Reconciliation (`src/coupons/reconcile.ts`):**
  Runs every minute via `/whisk.system/alarms/interval` to confirm pending order signals,
  reclaim expired `RESERVED` leases, and resolve `FENCED` orders against Commerce REST.

---

## 6. Database Collections (`scripts/setup-database.ts`)

| Collection | Purpose |
|---|---|
| `promotion_workspaces` | Draft/live merchant workspace state (`store:<id>`) |
| `snapshots` / `business_config` | Immutable published snapshots and active pointer |
| `promotion_profile_revisions` | Versioned Promotion Engine profile revisions |
| `promotion_presentation_revisions` | Storefront presentation text revisions |
| `order_promotion_records` | Captured per-order promotion decisions & coupon references |
| `coupon_pools` / `coupon_codes` / `coupon_batches` | Coupon pool definitions, HMAC-keyed codes, AES-256-GCM batches |
| `coupon_usage` / `coupon_reservations` / `coupon_operations` | Distributed usage ledger, cart reservations, idempotency keys |
| `coupon_order_signals` / `coupon_readiness` / `coupon_promotion_policies` | Order signals, deployment readiness gates, promotion usage policies |
| `coupon_shopper_carts` / `coupon_cart_items` / `coupon_acceptance_diagnostics` | Verified cart state and acceptance diagnostics |
