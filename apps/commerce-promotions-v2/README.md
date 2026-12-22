# Commerce Promotions and Pricing

TypeScript promotion engine and Adobe App Builder integration for Adobe Commerce
as a Cloud Service. Runtime authenticates pricing webhooks with Adobe OAuth.
Pricing containers load immutable publications from native App Builder Database
Storage and refresh the live pointer every five seconds. An unchanged immutable
revision reuses its compiled configuration; legacy mutable publications are
reloaded. Expiry is still checked on every request. Calculation itself performs no I/O.

**Commerce is the only source of product data.** The app stores no catalog, prices,
costs or product attributes. Checkout prices come from the Commerce item prices in
the webhook payload (which already include native catalog price rules). Categories
and attributes, needed only by category- or attribute-targeted promotions, are read
live from Commerce Catalog Service (see [Live product data](#live-product-data)).

**Status:** locally runnable and tested implementation, not a deployed or
tenant-certified Commerce extension. The initial snapshot is deliberately empty:
production actions fail open until an authoritative snapshot is published.
Valid merchant saves publish automatically; no sample prices or rules are seeded.

## Local development

Use Node.js 24 LTS and npm. The installed Adobe generator's transitive tooling
recommends Node >=24.15 (or >=22.22.2). Local checks were also successful on
24.9.0, although npm emits engine warnings on that version.

```sh
npm ci
npm run verify
npm run benchmark
npm run dev
```

For an App Builder production bundle, use `npm run build:app` and then
`aio app deploy --no-build`. The build script enables App Builder's
`--web-optimize` option (off by default in the CLI), minifying the actual deployed
JavaScript/CSS/HTML rather than only the separate Vite output. Build a web-only
update with `npm run build:app -- --no-actions --web-assets`; action selectors
require a separate web-assets build. Keep all generated chunks together when
deploying. To run the same browser regressions against served production assets,
set `PROMOTION_UI_URL` when running `npm run test:ui`.

Open the Vite URL. The promotion manager provides searchable promotion lists and
a grouped chooser for the offer/control types described below, plus a gated coupon workspace. Create, edit,
duplicate, archive and schedule promotions without writing JSON. Its source is
[web-src](./web-src). No sample business data is loaded automatically.

### Quickstart

Before the first `aio app deploy`:

1. In the Adobe Developer Console project workspace for this app, add the
   **App Builder Data Services** API, which database access requires. This creates
   an **OAuth Server-to-Server** credential.
2. Copy the example environment file: `cp .env.example .env`.
3. Fill in the `AIO_COMMERCE_AUTH_IMS_*` values from that credential:

   | Variable | Credential field |
   |---|---|
   | `AIO_COMMERCE_AUTH_IMS_CLIENT_ID` | Client ID |
   | `AIO_COMMERCE_AUTH_IMS_CLIENT_SECRETS` | Client secret, as a JSON array: `["…"]` |
   | `AIO_COMMERCE_AUTH_IMS_TECHNICAL_ACCOUNT_ID` | Technical account ID |
   | `AIO_COMMERCE_AUTH_IMS_TECHNICAL_ACCOUNT_EMAIL` | Technical account email |
   | `AIO_COMMERCE_AUTH_IMS_ORG_ID` | Organization ID |
   | `AIO_COMMERCE_AUTH_IMS_SCOPES` | Scopes, as a JSON array: `["…", "…"]` |

   After selecting the workspace with `aio app use`, you can instead copy them with
   `node node_modules/@adobe/aio-commerce-lib-auth/bin/cli.mjs sync-ims-credentials`.
   Adding an API changes the credential's scopes, so copy the values again afterwards.

See [One-time connected manager setup](#one-time-connected-manager-setup) for the
remaining values.

### Catalog versus cart promotions

The **Cart promotions / Catalog promotions** segmented control on the Promotions
page separates two execution owners. Both lists share the same page header, toolbar
(search and status filters), table and per-row **Actions** menu, and both types are
created and edited in the same four-step flow: **Offer → Eligibility → Schedule →
Review**, choosing **Promotion state** (Draft or Enabled) in the Schedule step.
The Commerce cart and catalog price rule screens are not needed: the app creates and
updates any Commerce rules a promotion relies on.


- **Cart promotions** retain the existing App Builder webhook calculation,
  authoring, publication, coupon ledger and checkout flows. The only native cart

## Documentation

- [API Reference](./docs/api-reference.md) — Storefront GraphQL, Shopper Coupons, Admin Management, and Checkout/Order Webhooks with sample requests & responses
- [Technical Architecture](./docs/architecture.md) — Runtime topology, unified evaluation pipeline, caching, coupon ledger state machine, and DB schema
- [Marketing Kit](./docs/marketing/README.md) — Product overview, feature catalog, messaging guide, demo script, and [Subscriptions & Promotions](./docs/marketing/subscriptions-integration.md)
- [Competitive Comparison](./docs/competitive-comparison.md) — Feature comparison against Shopify and Salesforce Commerce Cloud
- [Subscriptions Integration Design](./docs/subscriptions-integration.md) — Cross-app contract and roadmap (`S1–S7`)
  price rules created are those backing free-shipping promotions (see
  [Free shipping](#free-shipping)); no native coupons are created.
- **Catalog promotions** are managed directly through ACCS
  `V1/catalogPriceRules` and `V1/catalogPriceRules/metadata`. They never enter
  custom pricing snapshots, so their catalog discount is not calculated again by
  the app. Product conditions use the attributes/operators the tenant advertises.
  Products (SKU) and categories are chosen with search pickers (stored as "is one of"
  lists); other attributes take their native values. Commerce only offers attributes
  flagged *Use for Promo Rule Conditions*; when SKU isn't offered, the app turns that
  flag on for the `sku` attribute the first time the catalog list loads (no other
  attribute setting changes).

Deploy both the updated management/pricing actions and web assets before use.
Cart promotions always apply to the Commerce item price at checkout, so native
catalog rules apply first and cart discounts build on the result. Custom Promotion
Engine catalog-scope definitions cannot be published (native catalog price rules own
catalog pricing), and native rules cannot be enabled while an enabled profile still
contains active ones. Native rules changed outside this app or concurrent
cross-system changes cannot be made atomic by this integration.

Catalog promotions save their customer groups, native conditions, dates, priority,
stop flag and state together; a new promotion defaults to Draft. Enabled promotions
can be edited directly, and the row menu also offers a confirmed Enable/Disable. A
promotion changed in Commerce Admin since the last read is rejected rather than
overwritten. The server binds
website scope from the associated store; multi-website rules are read-only.
There is deliberately no destructive delete control or automatic migration.
List pagination counts all native rules, while displayed rows are limited to the
associated website.

Date-only boundaries use Commerce **Admin timezone**, not necessarily website
timezone; explicit `YYYY-MM-DD HH:MM:SS` boundaries use UTC. Native catalog
propagation is asynchronous. A successful REST save does not certify storefront
prices, regional timezone behavior, or catalog-plus-cart checkout results.
Verify those separately, one test case at a time.

The [promotion acceptance test cases](./docs/testing/promotion-acceptance-tests.md)
document the manual cart/catalog scenarios, exact expected amounts, reported
results, and repricing limitations. A linked JSON specification provides fixtures,
actions, and minor-unit assertions for future live automation; it is not a runner.
Run `npm run test:acceptance` for the CI-safe backend and fixture-browser suite.
It covers the executable recorded scenarios without tenant credentials or live
changes; deferred/retired cases and known native/storefront limitations remain
explicit. See the linked cases for the exact coverage boundaries.

Edits compare the latest native rule fingerprint before writing, but the native
API does not expose atomic conditional updates. Writes are not automatically
retried. If a response is lost, close the retained form, reload and inspect rules
before saving again; the write may already have succeeded. Authentication,
unavailable endpoints, unsupported responses and native validation failures are
surfaced rather than falling back to custom execution.

### Adobe Spectrum UI

The merchant screens and simulator use the installed
[`@react-spectrum/s2`](https://react-spectrum.adobe.com/) components from Adobe's
[Spectrum design system](https://spectrum.adobe.com/): Provider, buttons, toggle
buttons, text/search fields, pickers, checkboxes and dialogs, plus TableView,
ActionMenu, StatusLight, InlineAlert, IllustratedMessage, LabeledValue, SegmentedControl,
Disclosure and DatePicker. Spectrum manages control styling, focus, keyboard
interaction and overlay behavior.

Layout uses Spectrum's `style` macro (`@react-spectrum/s2/style`, compiled at build
time by `unplugin-parcel-macros` in Vite and natively by Parcel in `aio app build`)
with Spectrum spacing tokens. Shared primitives keep screens consistent:
[Layout.tsx](./web-src/src/components/Layout.tsx) provides `Page`, `PageHeader`,
`Section`, `Toolbar`, `Stack` and `FieldGrid`; [ui.tsx](./web-src/src/components/ui.tsx)
provides `Notice`, `Status`, `RowActions`, `EmptyState`, `Help` and `ReviewList`.
New screens should compose these rather than add CSS. `studio.css` is limited to
the remaining dialog form internals, the offer-template chooser, product picker
and tier editor.

Every list follows one pattern: the page header holds the primary create action;
each section heading holds its secondary actions; a toolbar holds search and filters;
the row name opens the editor (or the coupon group); remaining actions live in the
row's **Actions** menu. Errors, warnings and confirmations use InlineAlert; static
guidance is a non-announced callout so it is not read as an alert on every render.

The app uses compact horizontal Spectrum tabs for Promotions, Coupon management,
Preview and Settings, leaving the left navigation
to its Commerce host. On narrow screens, Spectrum presents the sections in a picker.
Inside Commerce Admin the app is connected by its host, so it shows no connection
chrome; only a connection failure appears, with **Retry**. Connection details
(store view, currency, Commerce URL, workspace storage and registered webhooks) are
in **Settings → Connection**. Standalone development shows a **Not connected** note
linking to Settings, where **Manage connection** opens the credential dialog.
Secondary sections load their code on first use; pricing-preview code
is not downloaded on the initial promotions screen. Loading failures show an
explicit error without disabling the other sections. Workspace change comparisons
are memoized, and promotion publication lookups use ID maps instead of repeatedly
scanning every saved/deployed campaign. No workspace data or credentials are
persisted as part of these optimizations.

[SpectrumFields](./web-src/src/components/SpectrumFields.tsx) keeps native numeric,
date/time, required, pattern and step constraints on Spectrum TextField inputs.
This deliberately preserves existing validation, empty-cost handling, timezone
semantics and FormData submission rather than introducing numeric rounding or a
date-library conversion during a design-system migration.

Analytics is temporarily removed from merchant navigation. Its source and the
authenticated reporting API are retained for future work, but the screen is neither
bundled nor loaded by the merchant app. The former pricing simulator was deleted:
it modeled item-price and fee stages that no longer exist. The separate
**Preview** section remains available for checking saved promotions.

### Merchant dashboard

**Promotions** exposes status and stacking-policy filters. Each row's **Actions**
menu offers View details, Edit, Manage codes, Duplicate and Archive. **View details**
opens a read-only dialog for eligibility, schedule, processing stops and actual
store-wide webhook setup. Lower priority numbers run first.

**Preview** evaluates the saved workspace at the selected local date/time, with
1–50 distinct products chosen by Commerce search (including configurable products, where
choosing the parent loads its child variants via `productVariants`), positive quantities up to 1,000,000
and optional numeric customer/group IDs. The `previewProducts` management operation
reads each SKU's live Commerce price for that customer group, plus its categories and
attributes, from Catalog Service (using `variants(sku)` when `parentSku` is provided, and
inheriting the parent's categories and attributes); nothing is stored. Standalone SKUs
Catalog Service cannot price (such as bundle/grouped products or unlinked child SKUs without
`parentSku`) are rejected. Preview respects
real schedule windows, drafts and the enforcement switch, and uses a 100 ms local
evaluation budget. It also renders a **How shoppers see this** storefront preview
(Product card badges, Mini-cart with approaching messages, and Full cart breakdown).
It neither authorizes coupons nor changes a cart or order. Save
edits before previewing them.

After a run, every saved promotion shows why it did or did not apply to that cart:
applied (with the amount), not started or ended (with the date), draft, archived,
needs a coupon, a different customer group, no matching product or category, below
its minimum subtotal (with the shortfall), or not enough units for buy X, get Y.
Free shipping reports whether the cart qualifies; shipping itself isn't priced in the
preview.

**Coupon management** contains daily code operations and an **Import codes**
action with paginated import history, rather than a separate Imports tab or
settings page. **Manage codes** on a promotion filters its groups and import
choices to that promotion. In the unified creation flow, choose **Code source →
Import external codes later** to save the promotion with an empty shared or unique
group and open the import dialog with that group selected. No throwaway codes are generated.
Source labels are submitted metadata, not verified
AJO/Braze/POS connectors. Imports do not activate discounts; review and activate
the group through **View imported codes** and the existing activation safeguards.
In the coupon groups table, the group name opens its codes.
Import history also links directly to the group's codes and unfinished-batch recovery.
Groups whose parent promotion was deleted are hidden in Coupon management by default; select **Include historical groups
from deleted promotions** to inspect their retained history.

### Deferred analytics

The retained reporting API uses a 14-day UTC window including partial today,
excludes canceled orders, and reports base-currency merchandise subtotal plus the
native negative discount amount. Tax/shipping are excluded; refunds are not
deducted. Coupon-linked orders are distinct real order IDs joined to COMMITTED
reservations, not marketing attribution. Reservation counts retain FENCED
capacity. Usage capacity covers initialized ledgers only, not all issued or
currently redeemable codes. Bounded, nontransactional reads return explicit
incomplete results rather than false zero metrics. Independent ledger reads
await cursor cleanup before propagating errors. No background analytics or
latency collector is enabled.

The **Analytics** tab displays 14-day store order totals, per-promotion discount attribution, and persisted coupon usage.

## Creating and managing promotions

1. In **Settings**, review the Commerce connection and set the global pricing and
   stacking policies. The store currency comes from Commerce. Product selectors search
   Commerce only after typing; saved selections are resolved by exact ID.
2. Select **Create cart promotion** (or **Create catalog promotion** on the Catalog
   promotions list), choose a benefit, then follow **Offer → Eligibility →
   Schedule → Review**. Choose all products, specific products, or categories; choose
   everyone, customer groups, or specific customers. Only the selected targeting
   mode shows a search field. Minimum spend is optional. Existing mixed targeting
   is preserved until explicitly replaced with a new mode.
3. Keep it a **Draft**, or choose **Scheduled** / **Enabled** to make it eligible
   within its window after saving. Choosing **Enabled** moves a future start date
   to now and preserves the end date; use **Scheduled** to retain a future start.
   The editor also shows **Scheduled** for previously enabled records that still
   have a future start. Opening or saving without explicitly enabling does not
   move their dates. **Settings → Campaign behavior** controls priority,
   discount scope, stacking, exclusive groups and processing stops. These values are
   preserved when editing the offer. Save a draft first if you need custom behavior
   before activation. Lower priority numbers run first.
4. **Save promotion** persists the full workspace to App Builder Database Storage with optimistic
   version checks and automatically publishes valid changes. Without a connection, the form
   says **Add to this tab**; changes remain in the current tab only.
5. Active and Scheduled promotions refresh at checkout within five seconds.
   Drafts remain inactive. Archiving and changing settings also publish automatically.
   Existing carts must recalculate totals.

Cancel, the close button and Escape dismiss untouched forms immediately. Changed
forms use a Spectrum **Keep editing / Discard changes** confirmation instead of
browser-native dialogs, including inside Commerce Admin. Dismissal is disabled
while saving; failed saves retain form values.
Archive uses a Spectrum confirmation as well; Cancel leaves the campaign unchanged
and failed archive requests keep the confirmation open for retry.

Saves never download products. A publication contains promotions, settings and the
store's Catalog Service codes (see [Live product data](#live-product-data)). Commerce price, category and attribute changes take effect at checkout
without republishing. Saving and publishing happen atomically; an unsuccessful save
never activates a partial revision.

`npm run test:ui` runs isolated headless-browser regressions with synthetic
management responses and its own local Vite server; it never changes a live
workspace. Install its browser once with `npx playwright install chromium`.

The dashboard reports **Published**, **Saved draft**, or unsaved changes rather
than requiring a code deployment for each promotion. Invalid saves leave the
previous published revision unchanged. Publication expiry covers at least the next
30 days and all enabled/scheduled campaign end dates. Published campaigns still
follow their individual date windows.
The manager never stores access tokens in local/session storage. Refreshing
requires reconnecting; unsaved drafts have a leave-page warning.

### Promotion approvals

The cart promotion review step includes **Require approver(s)** only when the
earlier Schedule step is set to **Draft** or **Scheduled**. Selecting it
reveals an **Approvers** text field. Enter one email address at a time, then
press Enter or **Add approver** to create a removable email chip. Repeat to add
more approvers. Only added chips are requested: text still in the box when you
save is ignored. Invalid addresses are rejected and duplicates are ignored
case-insensitively. This uses Spectrum `TextField`, `TagGroup` and `Tag`, with no
organization-directory API or additional credentials.

Save the cart discount promotion as **Draft** or **Scheduled** to persist its approval request.
Only a requested recipient with an IMS-verified email sees **Approve** in that
promotion's three-dot menu. Any one requested recipient's approval satisfies the
requirement; the option then disappears for everyone. Pending scheduled promotions
retain their dates but are excluded from checkout publications. Approval publishes
the original schedule: the promotion can run during its date window, including
immediately if approval arrives after its start but before its end. Approval does
not activate drafts or coupon codes automatically; an administrator must enable
them afterward. The server enforces the same recipient and activation checks,
including concurrent requests.

Changing promotion details or recipients resets approval and requires another
draft or scheduled save and approval. Changing only lifecycle status preserves approval.
Once saved, the approval requirement cannot be removed through the checkbox or
by omitting it from a save. Deleting a promotion through the save API also
removes its approval entry; the UI only archives promotions, which keeps it.
Switching to another state hides the approval controls without removing an
already saved requirement. Unsaved approval selections are submitted only for
Draft or Scheduled promotions.
Approval data is stored in the private workspace document, not in
promotion rules or checkout publications. Pending coupon promotions are excluded from publications so active
codes cannot bypass approval. No email notifications are sent.

#### Approval storage

The workspace document has an `approvals` map keyed by promotion ID. Each entry
holds `approvers` (normalized emails), `fingerprint`, `approved` (boolean),
`approvedBy` (the approving user's authenticated Adobe profile name, present only
when approved), and `approvedAt` (server-generated timestamp, present only when approved).
If the profile has no name, `approvedBy` uses the verified email instead. The
grid's **Approved by** column displays this value. Pending or unrequested promotions show a dash.
There are no requester audit fields, rejection state,
per-recipient decisions or per-user request lists. Editing promotion content or
recipients resets `approved` to `false` and removes `approvedBy` and `approvedAt`.

Approvals are saved in the same versioned workspace update as the rules they
gate, so a save or approval either changes both or neither. Approval data counts toward the
workspace document's size budget. Whether the caller can approve is computed
from the loaded workspace and the caller's verified email.
Management API responses include a top-level `approvals` map keyed by promotion ID.
Each value is a `PromotionApprovalState`: the stored approval fields plus a
caller-specific `canApprove`. Promotions without an approval requirement are absent
from the map.

### Websites, stores and store views

Every promotion has a scope: where it applies across the instance's websites, stores
and store views. The **Eligibility** step shows a **Website → Store → Store view**
checkbox tree; ticking a website or store ticks all its store views.

- **Saved as** `website_ids` plus optional `store_view_ids` on each rule and offer.
  Whole websites save only `website_ids`; a partial selection also saves the chosen
  store views. "Store" is a way to pick a group of store views, not a separate level.
- **Existing promotions** without a scope apply to the website of the app's own store
  view (`COMMERCE_STORE_ID`), exactly as before. Editing one keeps it that way unless
  the scope is changed.
- **One currency:** amounts are in the store currency, so websites using another base
  currency can't be chosen (per-website amounts are backlog item C4).
- **Website-only types:** free shipping and catalog promotions are Commerce rules,
  which target websites, not store views. Their picker shows websites only, and the
  Commerce rule gets those `website_ids`. Catalog promotions can target any website
  that uses the store currency; rules that include another currency stay read-only.
- **List filter:** the **Scope** filter on the cart and catalog lists shows promotions
  that apply anywhere in the chosen website, store or store view, and the **Where**
  column labels each scope ("Main Website", "Main Store · French", "3 store views").
- **Preview:** a **Store view** selector evaluates the cart as checkout would for that
  view. Products are priced in the app's own store view.
- **Store map:** loading the admin reads websites, stores, store views and their
  currencies from Commerce (at most every five minutes). Publications carry this map,
  and when Commerce's stores change the live publication is rebuilt.

At checkout, the totals hook resolves the cart's store view (`quote.store_id`) and
evaluates only the promotions scoped to it, using that view's Catalog Service codes for
product lookups. Carts from any store view on the instance are priced; a store view in
another currency, or one created after the last publication, gets Commerce's own
prices. Coupons remain tied to the app's own store view (the coupon ledger is keyed by
it), so carts from other store views get their automatic promotions only.

### Coupons: gated checkout implementation

For percentage, fixed-amount, spend-milestone and BOGO promotions, **Activation**
can be **Automatic** or **Requires coupon**. Changing activation resets the form
to Draft. Coupon-required campaigns can only be saved as Draft or Archived:
management/publication schemas reject automatic activation. Only a valid checkout
reservation can authorize a request-local copy of the saved draft benefit.
They can coexist with published automatic promotions without changing those discounts.
Draft-only templates do not expose coupon activation.

Create the promotion and its coupons together:

1. Choose a discount or BOGO and **Activation → Requires coupon**.
2. Set the benefit, eligibility and dates. In **Schedule → Coupon codes**, enter
   **One shared code** and a total usage limit, or generate up to 1,000
   **Unique single-use codes**, optionally with an alphanumeric prefix.
   Code expiry inherits the promotion end date; the group name inherits its name.
   Generated suffixes contain 128 cryptographically random bits.
3. Review the complete promotion. **Save draft** saves the benefit and generates
   inactive codes. **Create & activate** additionally activates the codes, only
   when checkout readiness permits. It does not silently launch a saved draft.
4. The completed flow opens the generated codes in **Coupon management** for copy/download.
   Protect codes like credentials. The saved benefit's internal `DRAFT` state is
   shown as **Coupon-controlled**, not an ordinary automatic-promotion draft.

The creation flow defines **what the discount is and who qualifies**, then creates
the codes shoppers can redeem. **Coupon management** manages **those existing codes**
afterward: view/download, usage checks, activation of deliberately saved drafts,
and suspension. **Create & activate** does not require repeating setup in Coupon management.

**Coupon management** is not a second mandatory setup wizard. Search or
filter groups by promotion and state. **Manage codes** on a promotion opens its
groups; **Edit promotion / generate new codes** returns to the same editor.
Editing a coupon promotion preserves existing groups by default; opt into
**Generate new codes with this save** to create another group. Editing benefit or
eligibility invalidates the old group's fingerprint: review it, suspend, then
reactivate against the new benefit before using it again.

Open a saved code set to view/copy/download it after reload, expiry or suspension.
Per-code usage distinguishes inactive, available, reserved, fully redeemed,
scheduled, expired and changed-promotion states. An enabled group does **not** mean
every code remains unused. Remaining uses exclude outstanding reservations; refresh
usage to obtain a new snapshot. Exports include all codes in the selected set,
including redeemed codes. Exact-code lookup is read-only and always returns
`authorized: false`; it never evaluates a shopper's cart eligibility.

Creation saves the promotion, creates its group, issues codes, then optionally
activates them. These are separate acknowledged operations, not one transaction.
Failed in-tab retries retain stable promotion/group/batch IDs and lock submitted
details. A lost promotion-save response is reconciled against the saved workspace
before retrying. After reload, **Resume unfinished generation** in Coupon management completes
the persisted code list without requiring the original code settings or generating
replacements; activation remains an explicit subsequent action. Empty groups and
groups with unfinished generation batches cannot be activated. Existing empty
groups can be suspended or replaced by generating a new group from the promotion.
Draft unique groups still support additional batches; enabled groups require a
new group so existing code usage is not modified.

The workflow follows the promotion-centered approach documented by
[Shopify](https://help.shopify.com/en/manual/discounts/discount-types/percentage-fixed-amount)
(method, code, value, eligibility, limits and dates in the discount editor) and
[Adobe Commerce](https://experienceleague.adobe.com/en/docs/commerce-admin/marketing/promotions/cart-rules/price-rules-cart-coupon)
(specific codes or generated batches associated with a cart price rule).
The separate inventory/ledger records here remain implementation details.

Checkout redemption is **disabled by default and not production-certified**. The connected
shared sandbox uses explicit functional-only `SANDBOX` mode; performance optimization
is deferred there. The backend
includes shared/unique usage accounting, renewable reservations, multiple coupons,
required pre-order fencing, durable confirmation and a reconciliation worker.
The companion storefront includes endpoint-gated cart/checkout coupon controls;
they remain off until native acceptance is complete. Customer-locked inventory,
per-customer budgets, refunds/restoration, external ingestion and federation remain
out of scope. Inventory inspection never evaluates cart eligibility.
The legacy single-use-coupon specification type remains readable but is no longer
offered as a separate promotion template; codes belong to a discount/BOGO instead.

#### Storage and configuration

The existing Commerce-admin-authenticated management action owns inventory operations.
The separate gated `shopper-coupons` endpoint verifies native cart access; it does
not accept browser-supplied prices, quote IDs, customer IDs or store identity.
Inactive `status` reads verify current native cart access using identity fields
and re-read the server-side reservation, without loading a privileged quote or
publication. Active reservations and coupon mutations retain full validation;
live coupon authorization and inventory are never cached by this shortcut.
Full cart reads fetch the saved identity alongside connection discovery and
avoid rewriting an unchanged mapping, after native ownership and price checks.
The trusted deployment store ID scopes every lookup and uniqueness key.
`setup-database` provisions inventory and the `coupon_usage`, `coupon_reservations`,
`coupon_operations`, `coupon_order_signals` and `coupon_readiness` collections,
including worker indexes. Run it before using the new functionality.

Configure `COUPON_SECRET_KEY` **only** on the scoped server Runtime actions as 32 random
bytes encoded in 64 hex characters. Keep it in approved secret storage and retain
it for the lifetime of this inventory; rotation requires a migration and is not
implemented in this foundation. Never place the key in browser configuration,
published promotion snapshots, source control, or logs. Missing/invalid keys cause
issuance and inspection to fail explicitly.

Code lookup uses a store-scoped HMAC; `_id` uniqueness prevents the same normalized
code from being claimed by another pool in that store. Code documents contain only
the lookup identifier and a four-character hint. Recoverable batch exports are
AES-256-GCM encrypted with batch-bound authenticated data; plaintext codes are
returned only to authenticated administrators for viewing/download. Lists contain
only code-set metadata; the selected completed set is decrypted on demand.
The UI does not put
codes in local/session storage. It clears results on connection changes or leaving
the coupon screen. Export retention/deletion policy must be defined before production
coupon distribution; no automatic deletion is promised here.

#### Management API operations

Send POST JSON to the existing `promotions-admin` action with its normal Adobe
authentication. The discriminated contracts are in
[coupons.ts](./src/types/coupons.ts); `redemptionEnabled` reports the deployment
acceptance gate, not individual code eligibility.

| Operation | Inputs / behavior |
|---|---|
| `couponPools` | Optional `after` pool UUID; returns at most 50 pools and a `next` cursor. |
| `couponBatches` | `poolId`, optional `after` request UUID; returns at most 20 code-set metadata entries and `batchesNext`. Interrupted sets have `status: PENDING`. No plaintext codes. |
| `couponResumeBatch` | `poolId`, saved `requestId`, current pool `version`; completes the persisted encrypted code list for an unexpired draft group. Idempotent; requires editable workspace and never changes the original batch or generates replacement codes. |
| `couponViewBatch` | `poolId`, saved `requestId`; returns original completed codes and position-aligned `codeUsage` snapshots without generating or changing inventory. Works for expired/suspended groups and archived promotions; incomplete sets return 409. |
| `couponCreatePool` | Client-generated `id` UUID, `name`, saved draft `promotionId`, `type` (`SHARED`/`UNIQUE`), ISO `expiresAt`, optional immutable `maximumUses` (one for unique codes). The UUID is the retry key. |
| `couponIssue` | `poolId`, current pool `version`, stable `requestId` UUID, integer `count` 1–1,000, optional alphanumeric `prefix`; shared pools require `count: 1`, empty prefix and `sharedCode`. |
| `couponImport` | `poolId`, current pool `version`, stable `requestId` UUID, trimmed `source` (1–100 characters) and 1–1,000 unique `codes`. Draft groups only; shared groups accept exactly one code. Codes are encrypted and use durable batch recovery. |
| `couponImports` | Optional `after` cursor (`poolId:requestId`); returns at most 20 safe import audit entries and `importsNext`, without plaintext codes. Readable during rollout. |
| `couponInspect` | `code`; inventory and usage snapshot, including committed/reserved/remaining counts. Never authorizes a discount. |
| `couponActivatePool` | `poolId`, current `version`, positive `maximumUses`; requires the acceptance gate, at least one complete code set and no pending sets. Unique capacity is one per code; shared capacity is per shared code. A configured capacity is immutable; legacy groups set it on first activation. |
| `couponSuspendPool` | `poolId` and current `version`; optimistic update. Stops further authorization and order validation; already fully fenced orders remain bound for confirmation. |

Codes are trimmed, uppercased, and restricted to letters/digits with hyphen-separated
segments (4–64 characters). Shared pools bind to one fixed code.
Identical create/issue requests replay their original result; reusing an ID with
different details returns 409. Keep the same request ID and details after a timeout.
The UI preserves them for unchanged retries within the current screen; after
navigation/reload, use **View codes** to browse completed sets, or supply the original
IDs through the API. For additional unique codes, choose **Generate more codes**.
Generation writes a
persisted encrypted batch before bounded-concurrency code inserts; incomplete
batches resume using those same codes. A batch is returned only after all code
writes are acknowledged. This is intentionally not an atomic million-code import:
conflicting/failed batches can retain partial **inactive** inventory for recovery.
Never retry by blindly generating a new request ID.

Imports use the same code normalization, authenticated management ingress and
immutable retry receipts as generation. Keep the exact source and code list when
retrying an unknown outcome. A reused receipt with a different payload returns
409; collisions remain explicit rather than silently replacing codes. While the
import screen is open, pending inputs are locked for unchanged retries. After
navigation/reload, consult **Import history** and recover a pending batch through
**Resume unfinished generation** in Coupon management or `couponResumeBatch`.

The authenticated, read-only `{ "operation": "dashboard" }` request uses
[dashboard.ts](./src/types/dashboard.ts). Reporting bounds are 2,000 reservations,
500 initialized usage ledgers, 20,000 claims, 100-item pages, 20 Commerce pages and
a 30-second read budget. Bounds or unavailable sources produce explicit
`INCOMPLETE` results with `data: null`, not partial totals presented as complete.

#### Display metadata APIs (Promotion Engine backend foundation)

Localized labels, full plain-text offer terms, and `canBeDisplayed` are separate
from financial definitions. The opt-in Promotion Engine engine, product APIs, order decision
capture and coupon accounting are described below. Merchant forms, storefront
rendering and all automatic/choice gift functionality remain unchanged.

Use the existing authenticated `promotions-admin` action:

| Operation | Inputs / behavior |
|---|---|
| `promotionPresentation` | Reads the current store's metadata. Optional `revision` UUID reads an immutable historical metadata revision. A store with no metadata returns `version: 0`, `revision: null`, `settings: null`, and an empty `promotions` list. |
| `savePromotionPresentation` | Full replacement of `settings` and `promotions`, using the metadata `version` from the last read. References must identify saved promotions in the associated store. Returns the new metadata version and immutable revision. |

Example save request (replace `camera-promo` with a saved promotion ID):

```json
{
  "operation": "savePromotionPresentation",
  "version": 0,
  "settings": {
    "timeZone": "America/New_York",
    "storeViews": {
      "default": { "fallbackTerms": "Offer valid {start date} through {end date}." },
      "fr": { "fallbackTerms": "Offre du {start date} au {end date}." }
    }
  },
  "promotions": [{
    "promotionId": "camera-promo",
    "default": { "label": "Camera savings", "terms": "Full offer terms.\nLine breaks are retained." },
    "storeViews": { "fr": { "label": "Offre appareil photo" } },
    "canBeDisplayed": true
  }]
}
```

Labels and terms fall back independently: store-view text, then default text.
A missing label finally uses the existing promotion description/name. A cart
promotion without terms uses the store view's configured fallback, substituting
its dates as `YYYY-MM-DD` in the configured time zone. Missing end dates and
catalog promotions do not use fallback terms. Omit a text field to use fallback;
blank translations are rejected. Terms have no 500-character business limit,
preserve markup as literal plain text and retain line breaks; the existing
management request body size limit still applies.
The shared resolver treats catalog labels as always displayable. Metadata alone
never activates catalog pricing.

Metadata is stored separately from financial definitions in the workspace.
Saving writes an immutable `promotion_presentation_revisions` record before
switching the workspace pointer with optimistic concurrency. Concurrent
workspace changes or stale metadata versions return 409; reload before retrying.
Unconfirmed writes must not be treated as successful activation. Metadata saves
also advance the workspace version, so an already-open legacy editor must reload
before saving. They do not republish prices, change coupon benefit fingerprints,
activate campaigns, or alter existing coupon inventory. Metadata is live after
the successful save; pricing and metadata revisions are independent.

Metadata is used for captured order promotion records. Shoppers see promotions
from Commerce's own cart data, which the checkout webhook populates (see
[Storefront display](#storefront-display)).

#### Opt-in Promotion Engine calculation and read APIs

##### Testing from Commerce Admin

Open **Settings → Promotion Engine backend testing → Open Promotion Engine testing workspace**.
The controls use the existing authenticated Commerce Admin connection; no extra
navigation sidebar or separate sign-in is added. They are lazy-loaded when opened.
Save any existing workspace edits first.

1. Add engine promotions, including their status, date windows, targeting,
   benefit, priority and stacking controls. Promotion status is distinct from
   enabling the entire profile: use Active definitions when testing immediate
   eligibility, but keep the profile disabled. Guided fields cover common
   reductions and BOGO; validated benefit JSON exposes X/Y, product sets, tiers
   and shipping quotes. Advanced promotion/profile JSON retains the complete
   backend contract, including exclusions and website maps.
2. **Save disabled test profile**, then **Run Promotion Engine preview**. Enter
   SKUs and quantities (plus an optional parent SKU for configurable variants, priced live from Commerce Catalog Service), an optional ISO timestamp/customer context and
   optional authorized promotion IDs. Preview uses the saved profile, not
   unsaved edits; it returns readable decisions and savings plus complete
   integer minor-unit allocations. Preview authorization IDs do not authorize any
   real coupon. Shipping test inputs are quotes only, not native selected rates.
3. Use **Order promotion history** to read the promotions captured for a saved
   numeric order entity. Orders without captured decisions return an error rather
   than synthesized history.
4. Only when ready to affect shoppers, use **Review live activation** and
   explicitly confirm. Activation is disabled while edits are unsaved. Saving a
   disabled profile over an enabled profile also requires confirmation, because
   it deactivates Promotion Engine pricing. Backend compatibility/activation gates remain
   enforced; the controls do not certify unsupported native integrations.

Reload fetches the latest concurrency version and confirms discarding local
edits. Failed saves preserve edits and display the backend error. Profile saves
also refresh the main workspace version; existing legacy promotions/coupon
groups are not rewritten. Order lookup results are kept in component memory only
and cleared on close; they are not saved to browser storage.

Deploy both the updated merchant assets and backend actions before using these
controls. Do not remove authentication from management or cancellation actions
to make testing work. Automatic cancellation delivery,
native price arbitration/shipping, callback segments, agent/PPP and downstream
bindings remain gated.

Workspaces and snapshots without a promotion profile keep the legacy pricing path.
The profile is stored as `promotionProfile` / `promotionProfileRevision` on workspaces,
`promotion_profile` on publications, and in the `promotion_profile_revisions` collection.

**Rename from "Canon".** The Promotion Engine was previously called Canon. Old
records stay readable: immutable publications with a `canon` key are normalized on
every read, workspaces are migrated in place on first access (without bumping their
version), and the `post-app-deploy` database setup migrates remaining workspaces and
copies `canon_profile_revisions` into the new collection. The deprecated operation
names `canonProfile`, `saveCanonProfile` and `evaluateCanon` are still accepted.
Error codes use the `PROMOTION_PROFILE_*` / `PROMOTION_ENGINE_*` prefixes.

The authenticated `promotions-admin` action additionally supports:

| Operation | Inputs / behavior |
|---|---|
| `promotionProfile` | Reads the associated store's profile, workspace `version`, and immutable profile `revision`. Optional `revision` reads a historical profile. |
| `savePromotionProfile` | Accepts `version` and a complete `profile`. Persists an immutable profile and pricing publication before the workspace CAS. Cross-store/currency profiles and duplicate campaign IDs reject. |
| `evaluatePromotions` | Administrative preview using live Commerce prices, categories and attributes and an explicit time/customer context. Returns JSON arrays, integer minor-unit money (`minorUnitDigits` gives the currency's precision), decisions, item allocations and shipping-method quotes. It does not reserve coupons, mutate carts or place orders. Disabled profiles can be evaluated without activating them. |
| `orderPromotions` | Accepts saved numeric-string `orderId`. Fetches native REST proof before returning matching captured promotion amounts, labels, quote/native line IDs and available coupon codes. Never recreates old orders from current rules. |

Profile schema and benefit definitions are in [Promotion Engine types](./src/promotion-engine/types.ts).
A profile contains `schemaVersion: 2`, `enabled`, `websiteId`, `websites`
(`id`, `currency`, IANA `timeZone`, numeric `storeIds`) and `promotions`.
Authoring amounts use base currency units; calculation inputs/outputs use integer minor units.
Dates may be open-ended; website-local date-only ends include the entire day.
Promotion IDs must remain unique across legacy rules, offers and Promotion Engine definitions.

The pure engine supports category/attribute exclusions, targeted cart reductions, BOGO,
shopper-added X/Y benefits, product sets, explicit all-units tiers, quantity and
promotion caps, compound percentages, item-local stopping and same-priority cart
noncombination. Cart allocations apply to Commerce prices, which already include
native catalog price rules; catalog-scope definitions cannot be published.
Unsupported legacy global-exclusive/best-value combinations reject activation
rather than silently changing their semantics.

Once a promotion profile has been published, the order guard also validates automatic
promotions when no coupon reservation exists, including after the profile is
disabled so stale savings cannot bypass order validation. Accepted decisions are captured in
`order_promotion_records`, with immutable pricing/presentation references,
cart savings and per-line coupon references. Historical reads
verify native saved-order identity and the exact financial fingerprint before
using those records. Orders predating capture return 404 rather than fabricated
attribution. Existing downstream order payloads are not extended automatically.

**Integration gates, not production certification:** shipping-method reductions
are available as administrative quotes, but enabling native shipping definitions
is rejected until a verified shipping adapter exists. Public free-shipping
availability explicitly reports `NATIVE_SHIPPING_ADAPTER_NOT_VERIFIED`.
Catalog execution requires an authoritative original pre-engine price; native
special/group/tier lower-price arbitration is not implemented by substituting list
price. Segment targeting fails closed without trusted segment membership;
native shopper requests do not accept caller-supplied memberships. Agent/PPP
trusted application helpers are not a verified external ingress. Native order
extensions and downstream S21/tax/payment/fraud/email consumers still need their
tenant-specific bindings. Re-run native correctness and latency acceptance
before enabling the new profile in production. No deployment or acceptance proof
is implied by unit tests.

#### Reservation and order protocol

Coupon totals and order hooks use the same Developer Console OAuth and Runtime
`require-adobe-auth` sequence as automatic pricing. A separate Commerce webhook
signing public key is not required.

The [shopper contracts](./src/types/redemption.ts) support `status`, `apply` and
`remove` (all codes, or one optional `code`). Mutations require a stable UUID and
the current cart reservation version. Apply appends distinct codes, with five codes by default and
one entitlement per promotion. Existing priority, stacking, exclusivity, allocation
and discount-cap logic determines eligibility. Explicit zero-value tagging coupons
remain applied without requiring a positive discount; other coupons must qualify.
`COUPON_MAX_CART_COUPONS` overrides the maximum; unset/empty preserves five, and
invalid nonempty values reject. Codes cannot multiply the same benefit.
Authorized cart status recovers code text from encrypted receipts; codes are not
written to logs. Refusals/removals include stable `reasonCode` and `messageKey`.
Status, apply and native totals reconcile newly ineligible codes through the
same CAS coordinator, preserving eligible claims and the original lease expiry.
Unresolved order fences are never automatically released. Shopper segment
memberships come from Commerce `customerSegments` for the verified cart; missing
evidence is not treated as an empty membership set.
New segment-qualified coupon applications return `COUPON_SEGMENTS_UNVERIFIED`
without reserving capacity until native totals and order hooks have a verified
segment binding. A successful shopper lookup alone is not sufficient to admit
coupons that checkout cannot revalidate. Administrative segment previews remain
available. Promotion Engine preview quantities must be positive whole units.

Optional pool `promotionUsagePolicy.maximumUses` and
`promotionUsagePolicy.maximumUsesPerCustomer` coordinate promotion-wide usage
across codes through `coupon_promotion_policies` and existing CAS ledgers.
Logged-in identities and guest email come from native Commerce; guest email is
HMAC-derived for accounting. Native order hooks must include `customer_email`
when guest per-customer limits are configured.

The OAuth-protected `coupon-order-cancel` action accepts
`{"order":{"entity_id":"123"}}` or the native order-management argument
`{"id":123}`, reads fresh native REST order proof and releases
committed coupon/customer usage once only for a fully cancelled, unfulfilled,
unrefunded order. Partial cancellations, refunds and unknown fenced outcomes do
not release usage. Bind this callback to a verified tenant cancellation event;
an event's claimed cancellation state alone never authorizes release. Successful
callbacks return native webhook success operations, including unrelated orders.
Cancellation-event acceptance is separate from direct callback acceptance: both
`Authorization` and `x-gw-ims-org-id` must reach the protected Runtime sequence.
A successful Commerce cancellation alone does not prove delivery. Verify the
reservation transitions from `COMMITTED` to `CANCELLED`, committed usage decreases
once and available capacity is restored once; replay the authenticated callback
to verify those counts do not change again. A missing OAuth header must be fixed
in the subscription, not by removing Runtime authentication. Keep the event
binding disabled until this end-to-end check passes.
Coupon status, application, and removal currently require the store's base
currency; converted-currency quotes return HTTP 422 even after readiness passes.
This restriction does not change automatic pricing's currency support.
Status distinguishes cart ineligibility, unavailable current inventory, and
expired/stale reservations. Status and removal support emptied carts previously
verified by this service; removal does not require an available publication.
Database setup includes `coupon_shopper_carts`, a server-written masked-cart to
native-quote mapping. Empty-cart inspection/removal rechecks the shopper GraphQL
session and the native quote's current store/customer; the mapping alone never
authorizes access.
`canRemove` comes from the underlying coordinator phase, so an expired or
changed-customer **fully fenced** order can never be released by shopper controls.
Released guest claims do not prevent the newly verified cart customer from
starting a fresh reservation.

Reservations last at most 15 minutes, bounded by code expiry. A successful new
application renews the lease. Shared codes permit at most 1,000 outstanding claims;
temporary failures may hold capacity until recovery, but cannot authorize a partial
multi-code set. A changed customer must remove old-owner claims before reapplying.

```text
verified shopper cart -> PREPARING -> RESERVED -> FENCED
                             |           |          |
                             +-- lease expiry       +-> native order proof
                                        |                          -> COMMITTED
                                     RELEASED                         -> compact claims
```

This is a recoverable multi-document state machine, **not a database transaction**.
The cart coordinator alone controls expiry/release. Claims must never have
independent TTL deletion or be reclaimed solely from their resource timestamps.
One final coordinator CAS fences all already-held claims; synchronous order
validation does not update each code resource. Failed validation leaves the
reservation unchanged. Fully `FENCED` unknown order outcomes are never
automatically released, even after expiry.

The required `coupon-order-guard` verifies native order totals and each parent-line
allocation against fresh publication/inventory data, then atomically changes the
unchanged reservation from `RESERVED` to `FENCED` with one coordinator CAS.
Publication and held-code/pool reads run in parallel. Validation failure makes no
reservation writes; expiry, removal and competing orders defeat stale final writes.
A durable fence does not expire with its original soft lease. Exact retries remain
bound to the original order identity and financial fingerprint, never a new use.
The optional `coupon-order-confirm` persists an idempotent signal; failure returns
503 without manufacturing a post-placement checkout exception. The private
`coupon-reconcile` worker verifies native REST order proof before committing usage,
recovers missed callbacks, expires unfinished leases, and compacts committed claims.
Mismatched proof is quarantined as `REVIEW_REQUIRED`; transient/CAS failures retry.
Review records persist only a sanitized `reviewReason` and emit a
`coupon_order_quarantined` event with store and signal identifiers, never raw proof
or coupon codes. Missing-callback proof failures use a fence-keyed review signal
when no verified order ID exists; reviewed fences retain capacity and are not
automatically looked up again. Pending signals receive a 20-second share of the
45-second worker budget (plus any in-flight batch), leaving time to recover
expired leases, including interrupted `EXPIRED` cleanup, before native fence lookups.
Retry ordering prevents older failing signals from starving unprocessed orders.
Unknown fences and quarantined signals require monitored operational reconciliation.
An interrupted legacy `FENCING` attempt can return to `RESERVED` after its 30-second
grace period; its lease remains held, and the coordinator CAS rejects delayed
writes from the old attempt. Fully `FENCED` unknown outcomes are never reset.

Before-order payloads may have a null order entity ID. Simple lines may expose
`parent_item: { quote_item_id: null }`; this normalizes to no parent and matches
saved-order proof without that relation. Unresolved non-null parent IDs still fail.
Native Commerce SaaS can save a discounted `base_row_total` while retaining the
original `base_price`. Saved-order fingerprints restore the gross row only when
that row exactly equals rounded unit price times quantity minus its exact line
discount. Other row differences still reject; order, quote, customer, line identity,
quantity, prices and discount allocations remain bound to the original fence.
For configurable/bundle
children, the hook must expose `parent_item.quote_item_id` before native IDs exist;
REST proof must include each `item_id` and `parent_item_id`. Fingerprints normalize
both representations to stable quote-item relationships. These mappings, exact hook
timing and OAuth-authenticated payloads still require native acceptance, not inferred event names.

#### Activation, maintenance and performance gates

Keep `COUPON_REDEMPTION_ENABLED=false` until acceptance is complete. Enabling the
flag alone is insufficient. Production mode (the default, or explicit
`COUPON_CHECKOUT_MODE=PRODUCTION`) requires a private, unexpired `coupon_readiness`
record matching `coupon-redemption-v1`, verified native hooks, and at least 1,000 warm
samples with measured added p95 between 0 and 100 ms.

An explicitly authorized shared sandbox can instead use
`COUPON_CHECKOUT_MODE=SANDBOX` with the flag enabled. Its receipt must identify
`mode: SANDBOX`, the matching Runtime namespace, verified functional tests and native
hooks, the same contract, and a future expiry. This reports `SANDBOX_READY` to the
merchant UI and permits coupon activation without inventing latency measurements.
Sandbox receipts never satisfy production readiness. Sandbox callbacks have a
1,500 ms safety deadline; the production 100 ms deadline is unchanged.
There is no public readiness writer. Never hand-author a receipt to bypass testing.
Receipt binding to the exact
deployed build/hook configuration and an isolated acceptance bootstrap still need
completion before production activation.

The shopper gateway verifies access through shopper GraphQL, resolves a
store-scoped native item-to-quote mapping, then verifies that identity and ownership
against the supported admin `carts/{quoteId}` endpoint. The OAuth-protected
`coupon-cart-identity` adapter consumes quote-save fields from `data.data_object`.
The app also subscribes `observer.sales_quote_item_save_after`, mapping
`data.data_object.store_id`, `item_id` and `quote_id` to the corresponding `item`
fields. This links persisted first-add items immediately. Quote-save callbacks map
the whole `data.data_object.items` array to `quote.items`, not deep per-item fields;
empty quotes need no mapping writes. A missing/stale mapping fails explicitly; there is no masked-ID
REST fallback or shopper-cart scan. Isolated guest offline orders have verified
native totals and exactly-once worker commits. Store-wide sandbox acceptance also
verified fresh-cart creation, quantity changes, shipping/billing saves, guest
apply/remove/retry, and guest-to-signed-in ownership changes with rotated masked
cart IDs. Guest and signed-in offline coupon orders committed once through the actual
scheduler. Five distinct fixed-discount coupons also applied together, replayed
without duplicate reservation, and saved one native order with all five uses
committed exactly once. Their $15 combined benefit added to $197.40 automatic
discounts, producing $212.40 discount and $1,371.58 total with $10 shipping.
Native cart-merge and parent/child coverage remain separate acceptance work;
sandbox activation does not claim production certification.

An expiring, server-configured `COUPON_ACCEPTANCE_SCOPE` can authorize only named
test quotes and coupon groups while general redemption remains disabled. Merchant
readiness distinguishes this private sandbox state from normal readiness. The
existing totals action routes designated quotes through strict coupon validation
while preserving automatic pricing for other quotes. Native coupon totals have
been verified through this single callback; do not install an additional totals
subscription for the same quote. This is not a readiness receipt, and test order
subscriptions must remain restricted to designated quotes.
Callbacks for an unexpired, server-scoped private quote use a 500 ms failure
deadline for functional acceptance. Explicit shared-sandbox callbacks use 1,500 ms;
production callbacks retain their 100 ms deadline.
Neither deadline certifies the separate <=100 ms added warm-p95 release gate;
production redemption must remain disabled until that measured gate passes.

Two bounded native pilots have completed eight baseline/coupon pairs in the
connected sandbox. All 16 saved orders passed financial checks. Scheduled recovery
committed the eight shared-coupon orders exactly once across two pools, with no
outstanding claims; the older unresolved fence remains held. These pilots do not
replace signed-in, five-code, parent/child or full performance acceptance.
The three pairs without extra Runtime logging had added order latencies of
approximately 309, 70 and 395 ms. These are individual observations, not a warm-p95
estimate or a passing release result.

Successful synchronous Runtime activations are not persisted by default.
`X-OW-EXTRA-LOGGING: on` makes them inspectable but can itself degrade performance;
see [Adobe's activation guidance](https://developer.adobe.com/app-builder/docs/get_started/runtime_getting_started/activations).
The original pricing hooks do not enable this header. Missing activation records
must not be interpreted as missing callbacks or proof of warm execution.
Production-style measurements still require a verified warm/cold classification
strategy without treating diagnostic logging as free.

Required acceptance includes actual ABDB contention/failure behavior; guest and
authenticated ownership; native before/after payloads (including parent/child lines);
required fail-closed order rejection; optional durable confirmation; missing-callback
recovery; and end-to-end warm latency including gateway/native overhead.
The deployment manifest declares the one-minute `coupon-reconcile-minute` trigger
and `coupon-reconcile-minute-rule` rule for the private `coupon-reconcile` action.
They are installed in the connected sandbox; automatic execution and retention of
an unknown fenced outcome have been verified. Verify the schedule in each target
namespace before activation. Transient worker failures retain pending claims for
retry; operational monitoring must distinguish them from proof quarantines.

Production coupon webhooks enforce a 100 ms deadline with write checkpoints. This is a
fail-fast safety limit, **not proof** of the latency target. Authorization is read
from authoritative storage on every request; no positive entitlement cache is used.
Coupon hooks still check outstanding obligations when new redemption is disabled.
Unreserved carts retain automatic pricing; held coupons cannot bypass validation
through flag/scope removal. Exact existing fences can finish confirmation after
scope expiry without reopening capacity.
Verified shoppers can still inspect and remove existing leases after new coupon
admission is disabled or private scope is revoked.
Coupon storage/authentication failures fail closed rather than inheriting the
automatic engine's fail-open policy.

Database connections reuse only SDK-issued server authentication tokens with a
readable JWT/Adobe IMS expiry, a one-minute expiry margin and a five-minute maximum.
Credential, namespace or region changes invalidate reuse; acquisition failures
propagate and opaque tokens are not cached locally. This avoids repeated SDK IMS
context/token initialization; it does not cache coupon authorization or pool state.

The private `coupon-latency-probe` measures real Runtime-side reservation reads,
five-code fencing/commit and shared/unique contention using only generated synthetic
ledger IDs. It verifies cleanup acknowledgments and never writes shopper carts or
coupon inventory. Its timings exclude Commerce/gateway overhead and cannot create
an acceptance receipt. Unit/integration tests also exercise BSON Long timestamps:
safe integers are normalized at the DB boundary and unsafe integers fail closed.
Its private `checkout-read-timing` operation requires an unexpired sandbox scope
and measures initialization, actual test-reservation reads, fresh publication and
inventory reads without mutating inventory. These diagnostics are not native
checkout acceptance.

The companion `promotions-test` storefront enables its custom coupon slot only
when `shopper-coupons-endpoint` is configured with the HTTPS action URL. Without
that key it preserves native Coupons and does not load the coupon client.
Configure it only after the target sandbox or production acceptance appropriate
to that environment. The client sends only the masked
cart ID, optional shopper token, codes, reservation version and stable request UUID;
it never receives the server coupon secret. Unknown mutation outcomes retain their
exact retry body in memory. An acknowledged mutation retries native cart refresh
without repeating coupon application and can still be removed if refresh fails.
Cart/customer transitions fence late responses and clear entered codes. Native
totals and structured promotion display remain the only source of discount amounts.

### Original-specification coverage

The workspace provides **five executable promotion types**, plus the separate gated
coupon foundation. Types marked draft-only below need an integration first; they are
not offered when creating a promotion, and existing drafts stay editable from the list. Executable means implemented
in the local engine and publication pipeline, not tenant-certified or already live.

| Type | Authoring and runtime behavior |
|---|---|
| Percentage discount | Item/cart targeting, groups, minimum spend, stacking and stops; optional maximum discount per order ("20% off, up to $50") |
| Fixed discount | Fixed amount and targeted allocation |
| Cart milestones | Spend thresholds with fixed rewards |
| For every amount spent | "$10 off every $100": the step discount once per whole step of eligible spend (targeted products only, after earlier promotions per the stacking mode); optional maximum discount per order |
| Quantity tiers | Buy X+ units, save Y% or $Y off each unit (all-units mode), counted across the selection or per product |
| Product set | Bundle specific SKUs with required quantities for a fixed set price or percent off the set; repeats per complete set with an optional per-order limit, allocated proportionally across lines |
| Group price (Any N for $X) | Pool eligible items into complete groups of N (most expensive or cheapest first) at a fixed group price, with an optional per-order group limit; leftover units stay at regular price |
| Buy X, get Y | Same product (buy 2, get 1 free), across selected products (pool units and discount the cheapest or most expensive), or cross-product (buying X units of selected products discounts Y units of different reward products). Rewards are free, a percent off, an amount off each unit, or a fixed unit price (never above the Commerce price), with an optional per-order limit on reward units and an optional maximum discount. A unit is never discounted twice. Shoppers add reward products themselves; there's no gift insertion. Item-level savings at the Commerce price |
| Gift with purchase | Qualifying purchases (minimum spend and/or quantity) earn a free gift or choice of bonus products in the cart, capped per order with loop-free evaluation and order-placement verification |
| Freight-density credit | **Draft only:** trusted freight inputs, eligibility formula and credit adapter missing |
| Free shipping over a threshold | Cart subtotal after all other discounts; applied by Commerce so every carrier shows the free rate (see [Free shipping](#free-shipping)) |
| Next-order reward | Qualifying orders idempotently issue a single-use voucher code (percent or fixed amount off, time-boxed validity) bound to the customer, redeemable on a future order (never on the earning order), and revoked if the earning order is fully cancelled |
| Coupons | Shared/unique authoring, atomic reservation/fencing/commit/release and recovery implemented; **native checkout activation gated** pending tenant acceptance |
| Customer frequency cap | **Draft only:** trusted identity and order-time atomic redemption ledger missing |

Existing draft-only records capture requirements, not executable integrations. Both the UI
and server schemas reject their Enabled/Scheduled states, including forged API
requests. The supplied general SaaS REST reference does not establish these tenant
contracts or business formulas.

BOGO offers use `offers` in publications/snapshots; cart discounts retain `rules`.
IDs must be unique across both. Active offers are indexed by SKU and ordered by
priority, then ID; the first eligible BOGO for a SKU wins. BOGO records
`floor(qty / (buy + free)) × free` reward units as an item-level discount, and cart
rules run on the paid remainder. A per-order limit keeps the cheapest reward units; a
maximum discount scales the offer's line discounts down proportionally, so they
still add up to the capped total. A percent or every-amount-spent promotion's maximum
discount is likewise split across its lines in proportion to their value.

Rules-only API saves preserve authored offers and settings. Use one coordinated
source of truth per store.

### Dynamic Commerce REST data

Products, categories, customer groups and individual customers are searched and
paged through the authenticated management action. No REST URL, service secret,
OAuth server token, customer addresses or full REST response is bundled into the UI.
Customer selectors receive only ID and a display label (name/email); avoid exposing
this management action or granting its allowlist to unauthorized users.

After adding Commerce REST API in Developer Console, download the updated workspace
export and refresh the local configuration without overwriting custom inputs:

```sh
aio app use /path/to/updated-workspace.json --no-input
node node_modules/@adobe/aio-commerce-lib-auth/bin/cli.mjs sync-ims-credentials
```

Verify that you imported the intended org/project/workspace. Redeploy the management
action and UI after configuring its access policy and the synced
`AIO_COMMERCE_AUTH_IMS_*` inputs. Refresh user IMS tokens as needed for updated scopes.
Adding an API does not itself require rotating the client secret.

The backend resolves the tenant URL with the SDK's stored App Management association
on each discovery/refresh request. It selects the store view matching
`COMMERCE_STORE_ID` from REST store configuration and uses its base currency.
SaaS endpoints use `<tenant>/V1/...` plus the `Store` header, not `/rest/all/...`.
Unassociated production requests fail explicitly. A supplied test URL is accepted
only with `COMMERCE_REST_TEST_MODE=true`; an existing association always takes priority.
No testing tenant URL is hardcoded in the application.

**Connect backend** verifies REST and App Builder Database Storage access.
Database status is checked against the actual workspace collection, not inferred
from connection-string settings. Storage failures are surfaced explicitly; they
never silently switch saved data to in-tab drafts.

- Discount forms select live products, categories, customer groups and individual
  customers. BOGO forms select live products.
- No selected SKU/category means all products; otherwise SKU **or** category matches.
  No selected audience means all customers; otherwise group **or** customer matches.
- Individual customer eligibility uses OAuth-authenticated `quote.customer_id`; missing/guest
  identity never matches an individual-customer target. Ensure that your registered
  webhook includes this field.
- Commerce REST calls are **backoffice only**: search, connection status and the one-time
  store-code lookup. Saves never download products.
- Pricing reads the published native
  database revision on cold start (two-second read deadline) and refreshes it in the
  background once it is five seconds old, so a published change reaches a warm
  container within about five seconds plus one request. Cached calculations make no
  REST or database calls; category/attribute promotions make one live Catalog Service
  lookup (see [Live product data](#live-product-data)). If a refresh fails transiently, the last good publication
  keeps serving for at most 60 seconds (`PUBLICATION_MAX_STALE_MS`); after that the
  request waits for storage and fails per its webhook policy. A withdrawn publication
  (no live revision) or a store mismatch stops pricing immediately, and `expires_at`
  is always enforced.

Connection status also reports sanitized `V1/webhooks/list` metadata (method, hook
name and payload field names). It never exposes webhook OAuth settings, headers or
URLs, and never alters another app's registered hooks.

### Live product data

Commerce's totals webhook sends only SKU, price, quantity and row totals per line.
When an evaluable promotion (active, scheduled, or a coupon-controlled draft) targets
categories or product attributes, checkout reads them live from Commerce Catalog
Service GraphQL:

- **Categories:** one request with an aliased `productSearch` per referenced category
  (up to 10 per request), filtered by `categoryIds` and the cart SKUs (100 per request).
  A product matches when the search returns it. `ProductView.categories` is not used:
  tenants without category families return an empty list for every product.
- **Attributes:** in parallel, one batched `products(skus:)` query (100 SKUs per request),
  only when a promotion targets attributes.
- Only products visible in search are matched; configurable children rely on
  `parent_sku` (below).
- Results are memoized in the warm container for `PRODUCT_LOOKUP_TTL_SECONDS`
  (default 60; `0` = always live). Nothing is persisted. Carts whose promotions target
  only SKUs or everyone make no lookup.
- The lookup times out after 500 ms. A timeout, HTTP error or GraphQL error returns
  HTTP 503 from the hook, so Commerce applies the hook's own fallback policy instead of
  silently pricing without the promotion.
- Only storefront-visible attributes are available. Cost is never exposed, so margin
  protection is not supported.
- **Configurable products:** Catalog Service does not return configurable child SKUs,
  which are the SKUs on configurable cart lines. When an item carries `parent_sku`, the
  line also gets the parent's categories (union) and attributes (child values win).
  The shopper coupon flow always supplies the parent from Commerce GraphQL. **Checkout needs `parent_sku` in the webhook payload**, which is
  not part of Commerce's default totals payload: confirm the parent-SKU source path
  for `shippingAssignment.items[]` on your tenant (Admin **System > Webhooks** method
  schema, or `GET /V1/webhooks/supportedList`), then add a hook field mapping named
  `shippingAssignment.items[].parent_sku` with that source. Until then, configurable
  lines get no categories or attributes at checkout, and category/attribute
  promotions do not apply to them. A missing or null `parent_sku` is accepted.
  In **Preview**, selecting a configurable parent loads its child variants via
  `productVariants` and prices the chosen variant via Catalog Service `variants(sku)`
  while inheriting the parent's categories and attributes (`evaluatePromotions` also
  accepts an optional `parentSku` per item).
- Measured against a sandbox: about 200–300 ms for a cold lookup, 0 ms when memoized.
  Every lookup logs a `product_lookup` event (`durationMs`, `skus`, `fetchedSkus`,
  `fetchedMemberships`, `unresolved`); zero fetches mean the memo answered it.

Catalog Service needs a GraphQL URL plus the store view, store and website codes:

- **GraphQL URL:** checkout derives it from the App Management association (tenant
  base URL plus `/graphql`), memoized for five minutes. A URL recorded in the
  publication is used only when the association cannot be read.
- **Store codes:** recorded in the publication as `storefront` when a store
  publishes, and on the workspace the first time an administrator opens the
  Promotions admin (one Commerce REST lookup; a Commerce outage never blocks the
  admin). Checkout fills publications made without codes from the workspace, so
  **after upgrading, open the Promotions admin once per store**. No republish is needed.
  Until then category/attribute promotions fail with `STOREFRONT_BINDING_MISSING`.

Publishing category/attribute targeting requires the Commerce association.

### Storefront promotions GraphQL

`promotions/storefront-promotions` is a public, read-only GraphQL endpoint for
marketing content: banners, landing pages and product badges. It is not part of
checkout; cart prices still come only from the checkout webhook.

```text
GET  https://<namespace>.adobeioruntime.net/api/v1/web/promotions/storefront-promotions?query=...&variables=...
POST same URL, Content-Type: application/json, {"query": "...", "variables": {...}}
```

```graphql
# Homepage banner: everything live now for guests
{ activePromotions(customerGroupId: "0") { id name type summary endsAt } }

# Product page badge
query ($sku: String) { activePromotions(sku: $sku) { name summary rewardSkus } }

# Category landing page, free-shipping strip
{ activePromotions(categoryId: "9", types: [PERCENT_OFF, AMOUNT_OFF, BUY_X_GET_Y]) { name summary minimumSubtotal } }
{ activePromotions(types: [FREE_SHIPPING]) { summary minimumSubtotal } }

# Cart and mini-cart: "Spend $23.50 more for free shipping" (closest first)
query ($cart: CartInput!) {
  approachingPromotions(cart: $cart, customerGroupId: "0", limit: 2) { message amountNeeded itemsNeeded sku promotion { id type } }
}
# variables: { "cart": { "items": [{ "sku": "ADB-100", "quantity": 1, "price": 79.99 }] } }
```

`Promotion` fields: `id`, `name`, `type` (`PERCENT_OFF`, `AMOUNT_OFF`,
`SPEND_MORE_SAVE_MORE`, `BUY_X_GET_Y`, `FREE_SHIPPING`, `CATALOG_PRICE`), `scope`
(`CATALOG`, `CART`, `SHIPPING`), shopper-ready `summary` ("10% off on orders of
$100.00 or more", "20% off, up to $50.00", "Buy 2, get 1 for $9.99 (limit 2)"),
`value`, `minimumSubtotal`, `maximumDiscount`, `stepAmount` (every-amount-spent
promotions, which use type `SPEND_MORE_SAVE_MORE`), `currency`, `startsAt`, `endsAt`,
`appliesToAllProducts`, `skus`, `categoryIds`, `rewardSkus` and `customerGroupIds`
(empty = everyone). Results are ordered catalog, cart, then shipping, by priority.

- Lists only automatic promotions live now: cart promotions and free shipping
  from the published workspace (the same cached snapshot checkout uses), plus
  active catalog promotions for this website from Commerce (cached five minutes;
  if Commerce is unavailable they are omitted and the rest still return).
- Never lists coupon-only promotions or promotions aimed at individual customers.
- Catalog targeting is listed when it is a plain SKU/category list; other
  conditions return no `skus`/`categoryIds` and `appliesToAllProducts: false`.
- Standard GraphQL clients and introspection (GraphiQL, Postman, codegen) work over
  either method.
- Query-only schema (no mutations), queries up to 10,000 characters, responses
  `Cache-Control: public, max-age=60`. Any origin may read it (storefronts, landing
  pages, GraphQL tools): the data is public and read-only, unlike the coupon endpoint,
  which stays limited to storefront origins. Promotion Engine profile definitions are
  not listed.

Both queries take an optional `storeViewCode`; without it they use the request's
`Store` header, then the app's own store view. They list only that store view's
promotions, plus catalog promotions for its website. Responses send `Vary: Store`.

`approachingPromotions` tells shoppers how close they are to the next promotion. The
storefront sends the cart lines it already shows (SKU, quantity, unit price, at most
100 lines); categories come from the same live product lookup checkout uses, and the
cart is priced by the checkout engine itself, so amounts match checkout to the cent.
It returns spend shortfalls (minimum spend, the next spend tier, the next
every-amount-spent step, free shipping after discounts) and item shortfalls for
buy X, get Y (units to add, or earned reward products not yet in the cart), closest
spend first. Promotions already earned or capped, coupon-only and individually
targeted promotions, and promotions that don't apply to any product in the cart, are
never listed. Cart-specific responses are sent with `Cache-Control: no-store`.

### Free shipping

**Create cart promotion > Free shipping over a threshold** follows the same four-step
flow and lifecycle as every cart promotion: name and minimum cart subtotal, the whole
cart as eligibility, state and dates, then review. It appears in the cart promotions
list and is saved, published, edited and archived the same way.

Commerce applies free shipping natively so every carrier quotes $0 and orders record
it; checkout makes no app call. On save, the app keeps one Commerce cart price rule
per free-shipping promotion in step (no coupon, all customer groups, this website,
free shipping for every item, `base_subtotal_with_discount >= threshold`). Rules are tagged
`[commerce-promotions:<id>]` in their description; archiving or deleting the
promotion deletes its rule. Merchants never edit these rules directly.

- The threshold compares the cart subtotal **after every other discount**: Commerce
  prices (including catalog promotions), cart promotions and coupons. Commerce decides
  free shipping after the promotions webhook, from the shipping address's
  subtotal-with-discount; Commerce fills that before the webhook runs, so the webhook
  updates it with its own discounts (`shippingAssignment/shipping/address/
  base_subtotal_with_discount`). It covers all items, including virtual ones.
- Changing the Commerce rule format (`FREE_SHIPPING_RULE_FORMAT`) re-syncs saved
  free-shipping promotions the next time Promotions opens.
- Commerce schedules these rules by day, so start and end apply to whole days (UTC
  dates), and a newly enabled promotion can take about 30 seconds to reach carts.
- If Commerce can't be reached, the save still publishes your changes. The workspace
  records which version was last synced, and the next time Promotions opens (or the
  next save) the sync finishes automatically. This also covers promotions saved by an
  older deployment.
- Free shipping needs the Commerce association.
- The old *Shipping discount / free shipping* draft type is retired; existing drafts can
  only be archived.

### Removed features

The app keeps no product data, so features that depended on a stored catalog were
removed; Commerce provides their native equivalents:

- Stored catalog, catalog editor, REST catalog refresh and the SNAPSHOT/COMMERCE
  catalog price basis (prices always come from Commerce).
- Margin/COGS protection (cost is not available at checkout).
- UOM quantity tiers, family volume pricing, B2B contract prices and payment-terms
  rebates; hazardous-packaging and pallet fees; MOQ, case-pack and MAP safeguards.
- The item-prices, custom-fees and add-to-cart webhooks (`calculate-item-prices`,
  `calculate-custom-fees`, `product-add-gate`). Only the discount webhook remains.
- Custom Promotion Engine catalog-scope definitions (native catalog price rules own
  catalog pricing).

Existing campaigns of removed types stay readable but can only be archived; use
**Archive removed types** on the Promotions page. Publications reject them while
enabled. Older publications and workspaces still parse: stored `catalog`,
`contracts` and removed settings are ignored on read and unset from workspaces on
the next save, and checkout ignores removed offer types and catalog-scope engine
definitions in older publications. Unregister the three removed webhooks in Commerce
after deploying.

### Webhook subscriptions

Every Commerce webhook the app uses is declared in `app.commerce.config.ts`. When the
app is associated with a store, App Management subscribes them under
`commerce_promotions_*` names with the workspace's Developer Console credentials, and
removes `commerce_promotions_*` subscriptions no longer declared. No manual
subscription is needed.

| Hook | Commerce method | Required | Action |
|---|---|---|---|
| Promotions | `out_of_process_totals_collector ... execute` (after) | yes | `calculate-totals` |
| Coupon order guard | `observer.sales_order_place_before` (before) | yes | `coupon-order-guard` |
| Coupon order confirmation | `sales.api.order_management.place` (after) | no | `coupon-order-confirm` |
| Coupon order cancellation | `sales.api.order_management.cancel` (after) | no | `coupon-order-cancel` |
| Coupon cart identity | `observer.sales_quote_save_after` (after) | no | `coupon-cart-identity` |
| Coupon cart item identity | `observer.sales_quote_item_save_after` (after) | no | `coupon-cart-identity` |

Optional hooks never block carts or orders; the `coupon-reconcile` worker recovers
missed order signals. If credentials in the workspace change, re-associate the app so
the subscriptions pick up the new secret.

### One-time connected manager setup

The UI works locally for composing offers immediately. Real persistence and
automated activation remain disabled until these services are configured:

- Configure the `promotions/promotions-admin` Runtime action inputs via `.env`.
  `MANAGEMENT_IMS_CLIENT_ID` is the approved Adobe client ID.
  No individual user allowlist is required. After IMS validates the session and
  returns the user identity, the backend sends the caller's token to the associated
  Commerce tenant's read-only `GET /V1/modules` endpoint, which requires
  `Magento_Backend::admin`. Commerce verifies admin access; an arbitrary Adobe
  account or a browser-supplied organization ID does not grant management access.
  The check never substitutes server credentials for the caller's token.
- `MANAGEMENT_UI_ORIGIN` must exactly match the browser origin (scheme, host and
  port, no path or trailing slash). The action rejects any other browser origin
  before identity validation or data access.
  Set it to `http://127.0.0.1:4175` for local packaged-UI testing or the deployed
  frontend origin for production. Do not configure a wildcard.
  Runtime supplies the transport CORS headers on the public authentication
  sequence; the action must not add its own `Access-Control-Allow-*` headers,
  which would produce duplicate values and block browser requests. Keep Runtime's
  default OPTIONS handling: `web-custom-options: true` would send unauthenticated
  browser preflights through the IMS validator, which rejects them. Runtime's
  transport wildcard does not replace the exact action-side origin allowlist or
  the IMS/Commerce Admin authorization checks.
- Provision native App Builder Database Storage in `amer` (United States) and
  configure `COMMERCE_STORE_ID`. No external MongoDB server, URI or database name
  is required. The management collection is `promotion_workspaces`, keyed by store
  with a version counter. Other regions require updating the manifest, both
  control-plane action region inputs, and local/runner `AIO_DB_REGION` together.
  Add **App Builder Data Services** to the Console workspace and refresh its OAuth
  credentials if database access is denied. The app uses `@adobe/aio-lib-db`
  with a server IMS token generated by the existing Commerce SDK auth provider.
  The `post-app-deploy` hook creates required collections idempotently; it never
  seeds business data. For local setup, run:
  `node --env-file=.env scripts/run-tool.mjs setup-database`.
  Set business configuration through **Settings** or import an existing
  authenticated publication. No product data is supplied: prices, categories and
  attributes come from Commerce. A first publication does not require a prior
  revision. A missing base currency blocks active publication; the manager does not
  invent prices or seed a database.
- Build and deploy the app. Inside Commerce Admin, the UI automatically connects
  using the host IMS session exposed by `useIms`. It discovers Commerce through
  the backend's stored association, not a browser-supplied tenant URL.
  The build generates public connection settings from `MANAGEMENT_IMS_CLIENT_ID`
  and `AIO_RUNTIME_NAMESPACE` (or the CLI's `AIO_runtime_namespace`).
  Only the public Client ID and management action URL enter the UI bundle;
  server secrets and host tokens are never written to that configuration.
  Each request reads the current host token so session refreshes do not require
  reconnecting or replacing unsaved offers.
- The signed-in administrator must pass Runtime/IMS validation and Commerce's
  admin-access check for this tenant. Users do not need to be added individually;
  Commerce owns their authorization. Failed or unavailable checks deny access,
  including malformed responses, timeouts and redirects. Configure the approved
  IMS client before deploying. Failures are shown
  with **Retry connection**, not a manual credential prompt inside Commerce Admin.
- For standalone development, **Connect backend** still accepts the HTTPS web-action URL,
  Adobe client API key, IMS organization ID, and a current user IMS access token
  for that client. The organization ID is the `...@AdobeOrg` value from Developer
  Console or `AIO_COMMERCE_AUTH_IMS_ORG_ID`, not the numeric Console organization ID.
  The browser sends it as `x-gw-ims-org-id`, which the Runtime authentication
  gateway requires; Runtime's preflight echoes the requested header names.
  The action remotely validates the token with IMS and verifies the returned
  profile, then checks Commerce Admin access with that same user's token.
  It does not trust a browser-supplied user/org ID or tenant URL.
  Standalone credentials remain in tab memory only. Successful REST discovery
  enables live selectors after successful discovery. Saving requires a reachable
  App Builder database. If workspace loading fails after
  successful discovery, the error is shown without discarding live REST access.

### Legacy code-rollout tooling

The merchant save/publish workflow does **not** require GitHub Actions, a runner,
repository secrets, or rebuilding action bundles. The following tooling is retained
for older operator-driven deployments; do not use it to publish merchant changes
or run it concurrently with automatic publication.

The prepared workflow is
[promotions-rollout.yml](./.github/workflows/promotions-rollout.yml).
No repository, GitHub token, Adobe access policy or live database was provisioned
automatically. To enable it:

1. Put this project in a **private** GitHub repository and push the workflow to
   its default branch. Configure a protected `promotions-production` environment,
   ideally requiring approval for production deployment. One repository/runner
   configuration serves one Commerce store.
2. Set `ROLLOUT_GITHUB_REPOSITORY=owner/repository` and a narrowly scoped
   `ROLLOUT_GITHUB_TOKEN` on the management action. GitHub repository dispatch
   requires Contents: write permission. Keep the token server-side.
3. In the GitHub environment, configure secret `AIO_PROJECT_CONFIG`
   (the Adobe Developer Console workspace export JSON),
   `AIO_RUNTIME_NAMESPACE` and `AIO_RUNTIME_AUTH`.
   Add preview public key/issuer/audience settings if preview is enabled.
   Also supply the six `AIO_COMMERCE_AUTH_IMS_*` secrets shown in the workflow;
   they authenticate the runner to the same App Builder workspace database.
   Configure variables `AIO_DB_REGION` (default `amer`) and `COMMERCE_STORE_ID`.
   Database access uses Adobe's authenticated service API, not a public MongoDB port.
4. Verify that the imported Adobe project and Runtime namespace match that store.
   The workflow validates/builds the project, reads the exact immutable revision,
   bundles it, and deploys **only the pricing action** (`calculate-totals`). It does not overwrite
   UI, management credentials, publishing or unrelated extensions.
5. Test a non-production rollout and actual Commerce requests before production.
   A successful CLI deployment is not tenant acceptance or an end-to-end SLA.

GitHub receives only the rollout ID, revision and store ID in the dispatch event,
not promotion data. The runner needs confidential snapshot access; do not
upload snapshots/build bundles as public artifacts. Coordinate publishing
and management deployments; do not run the legacy publisher concurrently.

`QUEUED` / `RUNNING` are not live states. Network-ambiguous dispatches remain
`DISPATCH_UNKNOWN` and locked rather than being retried automatically.
Failed or interrupted deployments can leave mixed pricing revisions; deployment
is not atomic. Inspect the linked Actions run, reconcile the pricing action
revision, and redeploy a known unexpired revision before trusting storefront
pricing. If a runner fails before it can record status, an authorized database
operator must reconcile the corresponding `promotion_workspaces.rollout.id`
and mark it failed (incrementing the workspace version) **only after verifying
that no runner is active**. The UI never silently clears that lock.

## Implemented behavior

- Priority-ordered, category-aware stacking; additive and compound mathematics;
  exclusive-global replacement; global and scope-specific stops; exclusive groups.
- `BEST_VALUE` chooses the best eligible rule in a **contiguous BEST_VALUE priority
  block**, against a common pre-block baseline. Only the winner reserves an
  exclusive group or applies stop flags. Separate blocks compose normally.
  Equal values retain the first priority/ID-ordered candidate.
- Start-inclusive, end-exclusive campaign windows. `SCHEDULED` rules activate by
  time without scheduler writes. Draft, expired, and archived rules never apply.
- Proportional integer minor-unit allocation, with remaining pennies assigned to the
  largest qualifying line, stable input-order ties, and per-line caps.
- SKU/category and group/customer qualifiers (categories from live Catalog Service
  data), minimum subtotals, stepped cart milestones and visible BOGO item discounts.
- Runtime-enforced Adobe OAuth authentication before processing. Authenticated
  evaluation failures return a no-op success (`OPEN`), leaving Commerce's own
  totals untouched. A failed live product lookup instead returns HTTP 503 so
  Commerce applies the hook's fallback policy.
- Shadow simulation and bypass; shadow logs include revision and operation count,
  never shopper payloads or contract prices.

### Monetary assumptions

All calculation and allocation values use the store's **base currency** in integer
minor units: the ISO 4217 exponent, capped at Adobe Commerce's two-decimal price
precision (0 decimals for JPY, 2 for USD, and 2 for KWD because Commerce persists
amounts at two decimals). Conversion uses the decimal value as written and rounds
half up exactly, so binary floating-point artifacts (such as 10.075 → 10.07) cannot
change a result. Commerce handles display currency conversion.

The unit price is the Commerce item `base_price` from the webhook payload, which
already includes native catalog price rules; discounts are never applied to an
already app-discounted price, so they cannot recurse. BOGO rounds at row level: a
three-unit $100 BOGO 2+1 records a $100 line discount.

Only the selected Commerce instance/store and base currency are accepted.
Deploy independently per instance/store. Configure trustworthy customer group
sources; never substitute shopper-controlled headers for those identities.
Simple saleable quote lines are the supported baseline. Validate configurable,
bundle, multi-address and custom-product payloads in your tenant before enabling
enforcement for those cases (configurable lines get no live categories; see
[Live product data](#live-product-data)).

## Current Adobe contracts

The prompt's names and direct payload-mutating responses differ from current Adobe
documentation. The discount webhook uses:

```text
plugin.magento.out_of_process_totals_collector.api.get_total_modifications.execute
```

Configure `total`, `quote`, and `shippingAssignment` fields. The schemas require
`quote.store_id`, `quote.base_currency_code`, and numeric quote item IDs; make sure
those properties are present in your registered field set. Responses are JSON
Patch arrays:

Commerce numeric strings for store IDs, quantities and monetary fields are
validated and normalized to numbers. A null guest customer ID is treated as
absent. Blank, malformed, non-finite and out-of-range numeric inputs remain
errors; authenticated invalid payloads fail open with sanitized validation logs.

| Action | Result |
|---|---|
| calculate-totals | `result` fixed base discount and base/quote-currency item discount amounts |
| config-sync | authenticated publication acknowledgement, not a pricing webhook |

Commerce converts base amounts and recomputes its own totals. Do not patch invented
`custom_fee_amount` or totals fields. Fail-open returns `[{"op":"success"}]`, which
leaves the original Commerce state untouched, rather than echoing the input object
or clearing unrelated native discounts.

Each discounted item's `base_discount_amount` and `discount_amount` carry its own
effective monetary amounts. Storefronts should request
`itemsV2 { items { prices { price { value currency } row_total { value currency } total_item_discount { value currency } } } }`
for the line display. The cart summary uses one combined label/amount instead of
repeating the aggregate amount for every promotion. That label includes each
promotion's actual contribution, for example
`Diwali Discount ($89.00)\nFixed Amount Discount ($20.00)` with one aggregate
amount of `$109.00`. Each promotion is separated by a newline; storefront label
elements must preserve newlines (for example, CSS `white-space: pre-line`) or render
each line as text in its own element. Do not inject labels as HTML.
Contributions reflect stacking and rounding,
not the promotion's configured face value. BOGO also includes its contribution.
Label amounts use the store base currency; when line totals differ from their base
amounts, the label explicitly includes the base currency code rather than implying
that the numbers are converted checkout-currency amounts. This is a display string,
not structured per-promotion GraphQL data.
BOGO is included in totals
exactly once. Stacked allocations retain per-rule ownership and sum to the cart discount. Nested native
discount extension objects cannot be populated by the current webhook mapper;
do not rely on `prices.discounts` for a per-promotion line breakdown.

#### Storefront display

The storefront makes no calls to this app for prices or promotions. The checkout
webhook writes everything Commerce shows: each item's discount amount and the
cart discount with one label line per promotion and its actual contribution.
Storefronts read them from Commerce GraphQL
(`prices.discounts` and `itemsV2.items.prices.total_item_discount`). Per-item
promotion names are not available natively: the webhook can only set an item's
discount amount, so product rows show their total promotion savings and the cart
summary names every promotion. Only coupon application (`shopper-coupons`) calls
this app from the storefront.

### Explicit integration boundaries

These are intentional, visible limitations, not implemented features:

1. **GWP automatic cart insertion:** gift-with-purchase discounts free/bonus-choice
   gifts in the cart and verifies eligibility at order placement (`assertEarnedGifts`),
   while the storefront handles adding/removing the chosen gift SKU via Commerce cart
   mutations (driven by `approachingPromotions`).
2. **Shipping rules:** scope-aware shipping execution is supported in the pure
   engine and tested, but publication rejects `SHIPPING` rules until a verified
   shipping-discount wire adapter is supplied. No unsupported patch paths are
   emitted.
3. **Freight credits:** freight-density credits are draft-only. Add authoritative
   eligibility inputs and a totals-discount adapter before using that business case.
4. **Existing native discounts:** totals evaluation fails open if native item or
   cart discounts are already present, avoiding accidental replacement or
   duplication. Disable competing native promotion rules, or implement an explicit
   reconciliation adapter and contract tests first.
5. **Coupons and frequency caps:** no eventual-consistency shortcut can guarantee
   these in a zero-I/O pricing path. Saved coupon benefits remain draft and are
   authorized only through the gated reservation/fence/commit protocol above;
   they are never published as unconditional automatic promotions. Native
   acceptance and the measured checkout latency gate remain prerequisites.
   Customer frequency budgets are not implemented.
6. **Live snapshot refresh:** merchant workspace saves publish automatically, and
   pricing containers refresh within five seconds. Saving the separate native App
   Management form stages configuration only; save **Settings** to
   publish workspace settings. Store/website-level overrides are not read by this
   single-store implementation.
7. **Storefront preview:** IMS-token presence is not authorization. A trusted
   gateway must validate the IMS organization, Commerce Admin identity and ACL,
   then issue the short-lived capability described below. That gateway is an
   external prerequisite, not supplied by this project.

Consequently, a blanket zero-touch storefront guarantee would be misleading until
your tenant's webhook coverage and each intended mutation path are verified.

## Publication and rollout

### Provisioning prerequisites

- An App Builder Developer Console project, appropriate Commerce service, and
  authenticated Adobe CLI workspace.
- Developer Console OAuth configured on Commerce webhook subscriptions and
  `require-adobe-auth: true` on every pricing action. Runtime validates the token
  before invoking the secured, non-web handler; no Commerce public key is required.
- Only for the legacy config-sync publisher, a separate RSA keypair: `PUBLISH_PUBLIC_KEY` is a Runtime input; the
  private key remains in your trusted publishing service or local secret store.
- Native App Builder Database Storage provisioned for this workspace. The manifest
  declares automatic provisioning in `amer`; alternatively use
  `aio app db provision --region amer`. No standalone MongoDB deployment is needed.
- Adobe I/O State available to the configuration action using Runtime credentials.
- Populate [.env](./.env.example) locally. Never commit it, publisher private keys,
  or production snapshots.

App Builder action definitions are in [app.config.yaml](./app.config.yaml).
[app.commerce.config.ts](./app.commerce.config.ts) is the authoritative,
SDK-validated App Management configuration. All capabilities are enabled:
Admin UI, Business Configuration and the pricing (discount) Webhook.
`npm run generate` produces `commerce/extensibility/1`, `commerce/configuration/1`
and `commerce/backend-ui/2` resources.
Numeric business settings use text fields because
the current business-configuration schema has no numeric field type; publishing
validates their canonical numeric ranges.

The App Management library is pinned to `@adobe/aio-commerce-lib-app` `2.0.0`.
Association isolation trials with SDK 1.11, Admin UI only, and App Management
only did not resolve the reported extension-manager HTTP 500. The full
configuration and SDK 2.0 are restored for engineering investigation.
Local build or deployment success does not establish that association is fixed.

[install.yaml](./install.yaml) declares the same three Commerce extension points
for App Builder installation/workspace setup. Keep these declarations aligned
with [app.config.yaml](./app.config.yaml); generated Runtime actions alone do not
replace the installation manifest. For an existing workspace, verify in Developer
Console that all three extension points are enabled before retrying association.
Adding the manifest locally does not repair an existing remote registration or
prove that an Adobe extension-manager HTTP 500 is resolved.

Create a publication input in a private local JSON file:

```json
{
  "store_id": 1,
  "base_currency_code": "USD",
  "expires_at": "2030-01-01T00:00:00Z",
  "use_app_management_config": true,
  "rules": [],
  "offers": []
}
```

Populate rules before publishing; publications carry no product data. See the strict
[rule schemas](./src/types/rules.ts). Rule example:

```json
{
  "id": "campaign-1",
  "description": "10 percent campaign",
  "status": "SCHEDULED",
  "valid_from": "2026-11-20T00:00:00Z",
  "valid_to": "2026-12-01T00:00:00Z",
  "priority": 10,
  "scope": "CART",
  "kind": "PERCENT",
  "value": 10,
  "stacking_mode": "COMPOUND"
}
```

To supply canonical nested configuration directly instead, set
`use_app_management_config` to `false` and supply `config` matching
[configSchema](./src/types/config.ts). This does not update the App Management
form; choose one source of truth for your operational process.

For the legacy signed config-sync publisher only (not the merchant save workflow):

```sh
# Configure PUBLISH_URL, PUBLISH_PRIVATE_KEY_FILE, PUBLISH_IMS_TOKEN and
# PUBLISH_API_KEY in .env. Uses HTTPS and does not follow redirects.
npm run snapshot:publish -- /absolute/private/path/publication.json

# Copy the exact revision returned by the publication action.
npm run snapshot:export -- EXACT_COMMITTED_REVISION
npm run verify

# With your authenticated Adobe CLI workspace:
aio app build --force-build
aio app deploy --force-deploy --no-build
```

For selective application action deployment, use bare action names in both steps:
`aio app build --no-web-assets --action calculate-totals`, then
`aio app deploy --no-build --no-web-assets --no-publish --action calculate-totals`.
Do not pass `promotions/calculate-totals` to these App Builder selectors: this CLI
can report a successful overall deployment while deploying no matching actions.
Confirm the action deployment count and compare the deployed package with the
built artifact before treating a fix as live.

App Builder packages the frontend with Parcel/Babel, separately from the Vite
build used by `npm run verify`. The application's `pre-app-build` hook runs
`npm run build` to generate and typecheck all six custom action bundles before
App Builder reads `dist/actions`; a separate preliminary build is not required.
This also restores those bundles after a clean or workspace import. The frontend Babel configuration requires the
project's `@babel/preset-react` development dependency; install dev dependencies
on the build machine (`npm ci --include=dev`). Run `aio app build --force-build`
to validate App Builder packaging locally before deploying.

The web-only `commerce/backend-ui/2` extension includes an empty
`runtimeManifest.packages` map for compatibility with `aio app get-url`.
The CLI inspects every extension's Runtime manifest, including extensions with
no actions. Keep this empty map; it does not create any Runtime packages or actions.

Shared browser schemas use `import * as z from 'zod'`: App Builder's Parcel
bundler can incorrectly remove Zod 4's schema implementation when importing its
named `z` re-export. After changing schemas or bundling configuration, browser-test
the App Builder output as well as the Vite build; successful packaging alone
does not verify that the Studio initializes.

The SDK generates additional App Management actions beyond the six application
actions. The native Admin UI V2 menu is ACL protected; no V1 registration action is
fabricated. The configured view uses the project's root [web-src](./web-src), not
the SDK's unused default frontend scaffold.
Its entrypoint uses the Admin UI SDK's `createExtensionApp` to register Commerce
control frames, attach UI frames, and signal readiness to the Experience Cloud
shell. A standalone React mount does not perform this handshake and can leave
the embedded extension stuck loading. Standalone Vite development remains supported.
The `@parcel/resolver-default.packageExports` setting in `package.json` lets
App Builder resolve the SDK's `/web` entrypoint and its exported dependencies.

Automatic publication inserts a complete immutable `snapshots` document containing rules,
offers, catalog, contracts and business configuration, then atomically saves the
workspace and its `liveRevision` pointer with a version comparison. App Builder's SDK does not expose
MongoDB sessions or transactions; no transaction APIs are used. A failed immutable
insert leaves the workspace untouched. A failed pointer update may leave an
unreferenced complete revision, never a partial current publication; errors remain
explicit. Duplicate revision IDs cannot overwrite
existing immutable snapshots. Workspace edits retain atomic version comparisons.
Database handles use current server IMS credentials; the Commerce SDK caches/refreshes
tokens. A cold pricing container reads the workspace pointer and complete snapshot;
warm containers refresh at five-second intervals. Concurrent requests share a refresh.
Optional document lookups use `find().limit(1)` because the service's `findOne`
endpoint reports an error for an absent document rather than returning `null`.
This permits a fresh workspace without suppressing real database failures.

The legacy config-sync publisher additionally writes an immutable State key
`config_rev.STORE_ID.TIMESTAMP-UUID` is written with a 24-hour TTL. The dot-delimited
name avoids assuming that arbitrary colon-delimited keys are supported by the
SDK. This is a rollout notification, **not** a hot-path read or a claim that State
supports Redis-style arbitrary atomic counters. Consumers must reconcile against
App Builder Database's durable publication source rather than assume notifications never expire.

If notification fails after a database commit, the action returns HTTP 503 with
`committedRevision`. It does not report success or roll back an already-committed
publication. If Runtime terminates a publisher invocation, inspect the durable
current publication before retrying. Export by exact immutable revision, not an
unversioned pointer. Legacy bundle rollouts still require operational coordination;
merchant saves no longer invoke that workflow.

Use a publication lifetime that covers the intended campaign window. Stale,
missing, future-published, mismatched-store, or invalid snapshots fail open and
emit structured errors. Correct and save the workspace to publish another revision;
no code rebuild is needed. Expired snapshots do not silently become active again.

## Authenticated preview

Preview is disabled unless `PREVIEW_PUBLIC_KEY`, `PREVIEW_ISSUER` and
`PREVIEW_AUDIENCE` are configured. The trusted admin gateway signs an RS256 JWT:

```json
{
  "iss": "YOUR_CONFIGURED_ISSUER",
  "aud": "commerce-promotions-preview",
  "iat": 1900000000,
  "exp": 1900000060,
  "store_id": 1,
  "permissions": ["promotions:preview"]
}
```

Maximum lifetime is 300 seconds. Future issuance, expiration, wrong issuer,
audience, store, permissions, algorithm or signature reject the request.
Commerce's OAuth-authenticated request must carry both:

```text
x-promotions-preview-time: 2030-11-29T12:00:00Z
x-promotions-preview-authorization: Bearer SIGNED_CAPABILITY_JWT
```

Do not expose a JWT signing endpoint without IMS and Commerce ACL verification.
Ensure the Commerce-to-Runtime path forwards these headers only for an authorized
preview flow and that preview traffic never contaminates normal shopper carts.
The deployment public keys and credentials are Runtime inputs, not accepted from
the request JSON.

## Errors and logging

Intentional failures throw `AppError` (`src/errors.ts`) with a stable UPPER_SNAKE `code`,
an HTTP `status`, a `retryable` flag and optional log-safe `details` (identifiers only).
`ManagementError`, `CouponError`, `OrderProofError`, `PromotionDisplayError` and
`AuthenticationError` extend it. Structured logs include `code`, `retryable` and
`details` via `errorLogFields()`. A plain `Error`'s message is never logged or used as a
code, because dependency messages can contain shopper data; such failures log as
`UNEXPECTED_ERROR` (or their class name).

## Validation and latency

`npm run verify` typechecks application/tests/UI, validates the Adobe-generated
manifest/schema, bundles the custom actions, builds the UI, and
runs Jest. Tests cover staging and preview authorization, stacking modes/stops,
cent conservation over 1,000 deterministic carts, BOGO, live product lookup
(memoization, batching, failure handling), native-discount protection and fail-open.
Production snapshot imports are forbidden in the frontend build.

Property-based tests (`tests/properties.test.ts`, fast-check) check invariants over
random inputs: allocation conserves every minor unit, money conversion matches exact
integer arithmetic (including half-unit boundaries), stacking never exceeds a line,
the coupon ledger keeps `available + held + committed = capacity` across interleaved
carts, and the Promotion Engine matches the legacy engine exactly for COMPOUND rules.
For ADDITIVE percentages the engines split discounts across lines differently (legacy
by remaining value, the Promotion Engine by original value); `compareEngines` in
`src/engine/engine-comparison.ts` reports every difference for review before legacy
evaluation is retired. Coverage is collected for all backend source with global
thresholds in `jest.config.cjs`.

The `CI` GitHub workflow runs on every pull request and push to `main`: generation,
both type-checks, Jest with coverage thresholds, the latency benchmark gate and the
Playwright merchant UI regressions.

`npm run benchmark` uses 1,000 measured warm, signed requests per action after
warmup, with 100 cart lines, 50 rules and 50 indexed pricing/control offers.
It verifies real pricing, fee, quantity and discount responses rather
than timing a bypass. It gates local P95/P99 against the requested budgets.

Example local measurements on Node 24.9.0:

| Action | P95 ms | P99 ms |
|---|---:|---:|
| Product add | 0.048 | 0.103 |
| Item prices | 0.552 | 1.301 |
| Custom fees | 0.417 | 0.826 |
| Totals | 1.477 | 2.283 |

These are **not Adobe Runtime end-to-end measurements or SLAs**. They exclude
network, cold-start compilation, queueing, tenant load and Commerce processing.
The fail-open test separately asserts locally measured P99 <5 ms on immediate
cache/storage-fault signals. Avoiding network I/O prevents waiting for an upstream
timeout; it does not make an already elapsed network timeout disappear.

Cooperative checks enforce at most 20/25/25/40 ms of warm evaluation budget,
also bounded by `execution_timeout_ms` (default 35). JavaScript cannot preempt a
single synchronous operation or guarantee recovery within 5 ms under OS pauses.
Runtime action caps are 2,000 ms for pricing and 3,000 ms for publishing, not
millisecond-level transport guarantees.

Live database publication/State notifications, Adobe installation/deployment, IMS-to-preview
gateway authorization and actual storefront behavior must be acceptance-tested
with real tenant credentials before production enforcement. Dependency installation
currently reports five low-severity transitive advisories; no force upgrades were
applied.

## Official contract references

- [Catalog Service storefront categories](https://developer.adobe.com/commerce/services/optimizer/merchandising-services/categories-storefront-implementation)
- [Totals discounts](https://developer.adobe.com/commerce/extensibility/starter-kit/checkout/totals-collector-use-cases)
- [Webhook signatures](https://developer.adobe.com/commerce/extensibility/webhooks/signature-verification)
- [Business configuration](https://developer.adobe.com/commerce/extensibility/app-management/configuration-schema)
- [App Management build](https://developer.adobe.com/commerce/extensibility/app-management/build-deploy)
- [Admin UI SDK V2](https://developer.adobe.com/commerce/extensibility/app-management/installation/admin-ui-sdk)
