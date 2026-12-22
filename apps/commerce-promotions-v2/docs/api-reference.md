# API Reference

Complete reference for all HTTP, GraphQL, and Adobe Commerce webhook endpoints exposed by
the **Commerce Promotions and Pricing** App Builder package (`promotions`).

---

## 1. Storefront Promotions GraphQL API

- **Action:** `promotions/storefront-promotions` (`web: 'yes'`, `require-adobe-auth: false`)
- **Methods:** `GET`, `POST`, `OPTIONS`
- **Headers:**
  - `Content-Type: application/json`
  - `Store: <store_view_code>` *(optional; scopes results to the matching Commerce store view, defaulting to the app's configured store)*
- **Caching:**
  - `activePromotions` responses return `Cache-Control: public, max-age=60` and `Vary: Store`.
  - `approachingPromotions` (cart-personalized) responses return `Cache-Control: no-store`.

### 1.1 `activePromotions`

Returns live, automatic promotions (coupon-only promotions are never exposed).

**Request (`POST`):**
```json
{
  "query": "query ActivePromos($sku: String, $customerGroupId: ID) { activePromotions(sku: $sku, customerGroupId: $customerGroupId) { id name type scope summary value minimumSubtotal maximumDiscount currency startsAt endsAt appliesToAllProducts } }",
  "variables": {
    "sku": "COF-ETH-01",
    "customerGroupId": "1"
  }
}
```

**Response (`200 OK`):**
```json
{
  "data": {
    "activePromotions": [
      {
        "id": "summer-20",
        "name": "Summer 20% Off",
        "type": "PERCENT_OFF",
        "scope": "CART",
        "summary": "20% off, up to $50.00",
        "value": 20,
        "minimumSubtotal": 50,
        "maximumDiscount": 50,
        "currency": "USD",
        "startsAt": "2026-06-01T00:00:00.000Z",
        "endsAt": "2026-09-01T00:00:00.000Z",
        "appliesToAllProducts": true
      }
    ]
  }
}
```

### 1.2 `approachingPromotions`

Computes how close a cart is to unlocking the next automatic reward, priced by the same
checkout engine.

**Request (`POST`):**
```json
{
  "query": "query Approaching($cart: CartInput!, $customerGroupId: ID, $limit: Int) { approachingPromotions(cart: $cart, customerGroupId: $customerGroupId, limit: $limit) { amountNeeded itemsNeeded sku message promotion { id name type summary } } }",
  "variables": {
    "cart": {
      "items": [
        { "sku": "COF-ETH-01", "quantity": 2, "price": 24.0 }
      ]
    },
    "customerGroupId": "0",
    "limit": 3
  }
}
```

**Response (`200 OK`):**
```json
{
  "data": {
    "approachingPromotions": [
      {
        "amountNeeded": 27.0,
        "itemsNeeded": null,
        "sku": null,
        "message": "Spend $27.00 more for free shipping",
        "promotion": {
          "id": "free-ship-75",
          "name": "Free Shipping Over $75",
          "type": "FREE_SHIPPING",
          "summary": "Free shipping on orders of $75.00 or more"
        }
      }
    ]
  }
}
```

---

## 2. Shopper Coupons API

- **Action:** `promotions/shopper-coupons` (`web: 'yes'`, `require-adobe-auth: false`)
- **Method:** `POST` (origin validated against `MANAGEMENT_UI_ORIGIN` or `STOREFRONT_REPOSITORY`)
- **Operations:** `status`, `apply`, `remove`, `rewards`

### 2.1 Apply Coupon Codes

**Request:**
```json
{
  "operation": "apply",
  "cartId": "q9xK2mP7nR4vW8zL1cB5tY",
  "requestId": "550e8400-e29b-41d4-a716-446655440000",
  "version": 0,
  "codes": ["WELCOME20"]
}
```

**Response (`200 OK`):**
```json
{
  "cartId": "q9xK2mP7nR4vW8zL1cB5tY",
  "version": 1,
  "phase": "RESERVED",
  "expiresAt": 1796000000000,
  "coupons": [
    {
      "code": "WELCOME20",
      "promotionId": "welcome-20",
      "description": "Welcome 20% Off"
    }
  ]
}
```

### 2.2 Check Coupon Status / Remove Coupon

**Status Request:**
```json
{
  "operation": "status",
  "cartId": "q9xK2mP7nR4vW8zL1cB5tY"
}
```

**Remove Request (omit `code` to remove all):**
```json
{
  "operation": "remove",
  "cartId": "q9xK2mP7nR4vW8zL1cB5tY",
  "requestId": "660e8400-e29b-41d4-a716-446655440001",
  "version": 1,
  "code": "WELCOME20"
}
```

---

## 3. Management Admin API

- **Action:** `promotions/promotions-admin` (`web: 'yes'`, `require-adobe-auth: true`)
- **Method:** `POST`
- **Headers:**
  - `Authorization: Bearer <IMS_TOKEN>`
  - `x-gw-ims-org-id: <IMS_ORG_ID>`
  - `Content-Type: application/json`
- **Max Body:** 2 MB

### 3.1 Load Workspace (`load`)

**Request:**
```json
{ "operation": "load" }
```

**Response (`200 OK`):**
```json
{
  "version": 4,
  "rules": [],
  "approvals": {},
  "offers": [],
  "config": {
    "general": { "enabled": true, "execution_mode": "ACTIVE_ENFORCEMENT", "execution_timeout_ms": 40 },
    "stacking_behavior": { "default_stacking_mode": "COMPOUND", "allow_shipping_discount_override": true }
  },
  "storeId": 1,
  "currency": "USD",
  "baselineRevision": null,
  "liveRevision": "1795978372000-550e8400-e29b-41d4-a716-446655440000",
  "liveExpiresAt": "2027-01-01T00:00:00.000Z",
  "deployedRules": [],
  "deployedOffers": [],
  "deployedSetupFingerprint": "...",
  "setupFingerprint": "...",
  "stores": [
    { "id": 1, "code": "default", "name": "Default Store View", "storeCode": "main_website_store", "storeName": "Main Store", "websiteId": 1, "websiteCode": "base", "websiteName": "Main Website", "currency": "USD" }
  ],
  "rollout": null,
  "rolloutConfigured": false,
  "updatedAt": "2026-11-29T18:00:00.000Z"
}
```

`approvals` holds approval state keyed by promotion ID; promotions without an
approval requirement are absent. Each entry has the recipients, a content fingerprint,
`approved` (boolean), `approvedBy` (the approving user's authenticated Adobe profile
name, or verified email if no name is available), `approvedAt` (server timestamp),
and a caller-specific `canApprove` boolean. `approvedBy` and `approvedAt` are present
exactly when the promotion is approved. No requester audit fields or rejection state
are stored. `rules` are plain pricing rules.

### 3.2 Save & Auto-Publish Workspace (`save`)

**Request:**
```json
{
  "operation": "save",
  "version": 4,
  "currency": "USD",
  "rules": [
    {
      "id": "winter-15",
      "description": "Winter 15% Off",
      "status": "ACTIVE",
      "valid_from": "2026-11-01T00:00:00.000Z",
      "valid_to": "2027-02-01T00:00:00.000Z",
      "priority": 10,
      "scope": "CART",
      "stacking_mode": "COMPOUND",
      "kind": "PERCENT",
      "value": 15,
      "maximum_discount": 50,
      "skus": [],
      "category_ids": [],
      "customer_groups": [],
      "customer_ids": [],
      "minimum_subtotal": 0,
      "milestones": [],
      "stop_further_processing": false,
      "stop_scope_processing": false,
      "requires_redemption": false
    }
  ]
}
```

**`approvalRequests`** (optional) maps cart discount promotion IDs to 1–100 approver
emails, for example `{"winter-15": ["reviewer@example.com"]}`. Saving a Draft or
Scheduled promotion with an entry requests approval.

- Emails are trimmed, lowercased and deduplicated. An empty list is rejected (`400`).
- Leaving a promotion out of `approvalRequests` keeps its existing request, so a request
  cannot be removed. Leaving it out of `rules` deletes the promotion and its request.
- A promotion awaiting approval cannot be saved as Active (`409`). Saved as Scheduled,
  it keeps its dates but is left out of publications until approved.
- Changing a promotion's content or approvers resets it to pending; changing only its
  status does not.
- Approval state, approver names and times are set by the server.
- Approval changes are saved in the same versioned update as the rules, so both
  succeed or fail together.

### 3.3 Approve a Promotion (`approvePromotion`)

```json
{
  "operation": "approvePromotion",
  "version": 4,
  "promotionId": "winter-15"
}
```

Returns the updated workspace. The caller's verified IMS email must be on a pending
request (`403` otherwise); any one requested approver is enough. A stale `version`
returns `409`; reload before retrying.

Approval does not change the promotion's status. A Scheduled promotion is published
and runs within its dates, immediately if its start has passed. A Draft must still be
enabled. Coupon codes for a promotion cannot be activated until it is approved.

### 3.4 Analytics Dashboard (`dashboard`)

**Request:**
```json
{ "operation": "dashboard" }
```

**Response (`200 OK`):**
```json
{
  "storeId": 1,
  "asOf": "2026-11-29T18:30:00.000Z",
  "currency": "USD",
  "scope": "associated sandbox store",
  "definitions": {
    "revenue": "base_subtotal + base_discount_amount; excludes tax and shipping totals; refunds are not deducted",
    "discounts": "-base_discount_amount (native order discount is negative)",
    "couponLinked": "distinct order entity IDs from COMMITTED coupon reservations; not marketing attribution",
    "consistency": "bounded live reads, not a transactional snapshot"
  },
  "orders": {
    "source": "Commerce REST orders",
    "window": { "start": "2026-11-16T00:00:00.000Z", "endExclusive": "2026-11-29T18:30:00.000Z", "timezone": "UTC", "days": 14, "includesPartialToday": true },
    "result": {
      "status": "COMPLETE",
      "data": {
        "totals": { "orderCount": 42, "merchandiseNetRevenue": 4120.5, "discountAmount": 380.25 },
        "daily": []
      }
    }
  },
  "couponLinkedOrders": { "source": "Commerce REST orders joined to coupon_reservations COMMITTED orderId", "window": { "...": "..." }, "result": { "status": "COMPLETE", "data": { "totals": { "orderCount": 8, "merchandiseNetRevenue": 740.0, "discountAmount": 110.0 }, "daily": [] } } },
  "reservations": { "source": "coupon_reservations filtered by storeId", "coverage": "current persisted phases, all dates; expired/fenced states are not released", "result": { "status": "COMPLETE", "data": { "total": 12, "phases": { "PREPARING": 0, "RESERVED": 1, "FENCING": 0, "FENCED": 0, "COMMITTED": 8, "FAILED": 0, "RELEASED": 2, "EXPIRED": 1 } } } },
  "usageCapacity": { "source": "coupon_usage filtered by store-prefixed code IDs", "coverage": "initialized usage ledger only, all dates; not all issued codes or currently redeemable inventory", "result": { "status": "COMPLETE", "data": { "initializedCodes": 5, "capacity": 500, "available": 491, "committed": 8, "held": 1 } } },
  "promotionPerformance": {
    "source": "order_promotion_records filtered by storeId within the 14-day window",
    "window": { "...": "..." },
    "result": {
      "status": "COMPLETE",
      "data": {
        "recordedOrders": 40,
        "promotions": [
          { "promotionId": "winter-15", "description": "Winter 15% Off", "scope": "CART", "orderCount": 32, "couponOrderCount": 0, "discountAmount": 270.25 }
        ]
      }
    }
  }
}
```

### 3.5 Other Management Operations

| Operation | Purpose |
|---|---|
| `commerceStatus` | Returns Commerce SaaS association URL, currency, store code, and registered webhooks |
| `commerceSearch` | Searches Commerce `products`, `categories`, `customer_groups`, or `customers` |
| `productVariants` | Lists child variants of a configurable product SKU from Commerce REST |
| `previewProducts` | Fetches live Catalog Service prices, categories, and attributes for up to 50 SKUs or `{ sku, parentSku? }` items (including configurable variants) |
| `orderPromotions` | Returns captured `order_promotion_records` and coupon receipts for a Commerce `orderId` |
| `nativeCatalogList` / `nativeCatalogSave` / `nativeCatalogStatus` | Manages native Commerce Catalog Price Rules |
| `couponPools` / `couponCreatePool` / `couponActivatePool` / `couponSuspendPool` / `couponIssue` / `couponImport` / `couponBatches` / `couponViewBatch` / `couponResumeBatch` / `couponInspect` | Full coupon pool & encrypted batch lifecycle |
| `promotionProfile` / `savePromotionProfile` / `evaluatePromotions` | Promotion Engine profile management & preview simulation (supports optional `parentSku` per item for configurable variants) |

---

## 4. Commerce Checkout & Order Webhooks

All Commerce webhooks use `require-adobe-auth: true` and return JSON Patch operations (`[{ "op": "success" }]`, `add`, `replace`, or `exception`).

### 4.1 `calculate-totals` (Out-of-Process Totals Collector)

- **Timeout:** `5000ms` (internal evaluation budget: `40ms` automatic / `100ms` coupon)
- **Fail Policy:** Fail-open (`[{ "op": "success" }]`) for automatic pricing errors; fail-closed (`[{ "op": "exception", "message": "..." }]`) when an active coupon reservation is present and validation fails.

**Sample Request:**
```json
{
  "quote": {
    "entity_id": "1042",
    "store_id": 1,
    "base_currency_code": "USD",
    "customer_group_id": 1,
    "customer_id": 88
  },
  "total": {
    "subtotal": 100.0,
    "base_subtotal": 100.0,
    "base_shipping_amount": 10.0,
    "base_discount_amount": 0,
    "base_shipping_discount_amount": 0
  },
  "shippingAssignment": {
    "items": [
      {
        "item_id": "501",
        "sku": "COF-ETH-01",
        "qty": 2,
        "price": 50.0,
        "base_price": 50.0,
        "row_total": 100.0,
        "base_row_total": 100.0
      }
    ]
  }
}
```

**Sample Response (`200 OK`):**
```json
[
  {
    "op": "replace",
    "path": "result",
    "value": {
      "code": "discount",
      "base_discount": 15,
      "discount_type": "fixed",
      "discount_description_array": ["Winter 15% Off ($15.00)"],
      "discount_rule_id_array": ["winter-15"],
      "discount_item_id_array": ["501"]
    }
  },
  { "op": "add", "path": "shippingAssignment/items/0/base_discount_amount", "value": 15 },
  { "op": "add", "path": "shippingAssignment/items/0/discount_amount", "value": 15 }
]
```

### 4.2 Order Lifecycle Webhooks

| Action | Hook | Behavior |
|---|---|---|
| `coupon-order-guard` | Order placement guard | Verifies cart hash, owner, and coupon inventory; transitions reservation to `FENCED` and records `order_promotion_records` |
| `coupon-order-confirm` | Order confirmation | Enqueues `coupon_order_signals` for durable coupon commit (`COMMITTED`) |
| `coupon-order-cancel` | Order cancellation | Releases or cancels coupon claims and marks reservation `CANCELLED` |
| `coupon-reconcile` | Minute alarm trigger | Processes pending order signals, expires stale reservations, and resolves `FENCED` orders |
