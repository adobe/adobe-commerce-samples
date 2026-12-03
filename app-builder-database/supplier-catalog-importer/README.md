# Supplier Catalog Importer

A development-only App Builder Database tutorial: import a supplier catalog into
staging, review products, and apply subsequent feeds. Its PIM-style catalog admin
console doubles as an interactive tutorial: initialize three suppliers, mutate
their records, then inspect the public JavaScript SDK calls behind each action.
The React Spectrum UI runs in Experience Cloud Shell, including when you serve
it locally with the Adobe I/O CLI. Do not use real supplier/customer data or
deploy this sample as a production ingestion system.

Follow the [interactive walkthrough](#interactive-walkthrough) to initialize sample
data, manage products, import supplier feeds and review pending products. Inspect
saved records in **Catalog workspace** and use **What happened?** to understand
the SDK calls behind each action. Initialization and product changes persist
across sessions, so you can return and continue exploring.

## What you will learn

| Capability | Where to read / try it |
| --- | --- |
| Create, find, update, delete | [`lib/catalog.js`](src/dx-excshell-1/lib/catalog.js): `insertOne`, `findOne`, `updateOne`, rejected-only `deleteOne` |
| Sort and projection | [`listProducts`](src/dx-excshell-1/lib/catalog.js): `find().sort({ updatedAt: -1, sku: 1 }).project(...)`, five rows per page |
| Supplier/SKU upsert | [`upsertProduct`](src/dx-excshell-1/lib/catalog.js): `updateOne` with `upsert: true`, `$set` and `$setOnInsert` |
| Return the saved review | [`saveReview`](src/dx-excshell-1/lib/catalog.js): `findOneAndUpdate`, `returnDocument: "after"`, `includeResultMetadata: false` |
| Bulk initial insert | [`importCatalog`](src/dx-excshell-1/lib/catalog.js): one ordered `insertMany` call for all submitted documents |
| Batch product updates | [`batchUpdateProduct`](src/dx-excshell-1/lib/catalog.js): one ordered `bulkWrite` call to update existing products or insert missing ones |
| Lazy iteration and counting | [`scanPending`](src/dx-excshell-1/lib/catalog.js): `countDocuments(filter)` plus `for await...of` on a paged `find()` cursor to collect a bounded SKU preview |
| Multiple collections and unique indexes | [`workspace.initialize()`](src/dx-excshell-1/lib/workspace.js), which owns provisioning, structure and seeding |
| Repeat-safe seed initialization | [`lib/workspace.js`](src/dx-excshell-1/lib/workspace.js), three suppliers and nine products from [`data/seed-data.json`](data/seed-data.json) |

These are public [`@adobe/aio-lib-db`](https://www.npmjs.com/package/@adobe/aio-lib-db)
APIs, not direct MongoDB connections. See the
[Database Storage guide](https://developer.adobe.com/app-builder/docs/guides/app_builder_guides/storage/database).
The app uses SDK `^1.1.0` to accept backward-compatible updates, including security patches.

## Code layout

- [`ext.config.yaml`](src/dx-excshell-1/ext.config.yaml) declares the dedicated
  authenticated Runtime web actions.
- Each controller in [`actions/<action-name>/index.js`](src/dx-excshell-1/actions/)
  validates its request, connects to the database, calls a named service
  function, and closes the client in `finally`.
  [`http.js`](src/dx-excshell-1/lib/http.js) parses Runtime request
  metadata and formats JSON responses. [`database.js`](src/dx-excshell-1/lib/database.js)
  handles workspace S2S credentials and client cleanup.
- [`web-src/src/api.mjs`](src/dx-excshell-1/web-src/src/api.mjs) exposes named
  browser methods such as `listProducts` and `saveReview`.
- [`web-src/src/useWorkbench.js`](src/dx-excshell-1/web-src/src/useWorkbench.js)
  manages UI requests, saved results and follow-up refreshes. Components render
  that state.
- [`web-src/src/tutorial/`](src/dx-excshell-1/web-src/src/tutorial/) owns activity
  descriptions, **What happened?** dialogs and initialization explanations.
  It builds read-only SDK excerpts in the browser from recorded requests and
  results. The service never imports this directory or generates lesson content.

[`lib/constants.js`](src/dx-excshell-1/lib/constants.js) defines
collection names, indexes, database defaults, and page, preview, cursor-batch
and offset limits shared by the backend and UI.
Tutorial examples explain the service; they are not executed to implement it.

## Prerequisites

- Node.js 22+ for local tooling; use Node.js 26 LTS to match the
  [Adobe I/O Runtime](https://developer.adobe.com/app-builder/docs/guides/runtime_guides/reference_docs/runtimes)
  action. Install the [Adobe I/O CLI](https://developer.adobe.com/app-builder/docs/get_started/).
- An App Builder **development** project/workspace with Runtime and Database
  access/entitlement, **App Builder Data Services API**, and OAuth Server-to-Server
  credentials for that workspace.
- The database API scopes `adobeio.abdata.read`, `adobeio.abdata.write`,
  `adobeio.abdata.manage` on the workspace credentials. Preserve any additional
  scopes supplied by Developer Console.
- Developer access to that workspace and an authenticated Experience Cloud Shell
  session in the same organization.

### Setup and deploy

Run commands from this directory:

```sh
npm ci
cp -n .env.example .env
aio auth login
aio app use
```

Select your development workspace. `aio app use` populates the standard Runtime
and `IMS_OAUTH_S2S_*` credentials in the ignored `.env`; do not duplicate them
under custom variable names. Configure the standard database region setting:

| Variable | Purpose |
| --- | --- |
| `AIO_DB_REGION` | Database region for provisioning and access; default `amer`, also `emea`, `apac`, `aus` |

**Confirm the namespace and credential workspace match before continuing.** Never
commit `.env`, Console exports, or tokens. Do not copy DB credentials into web code.
Runtime injects the selected workspace's S2S credentials into the secured actions.
Select **Initialize app** to prepare the sample data, whether the database is
already provisioned or not. Deployment can also provision the database when
[declarative auto-provisioning](https://developer.adobe.com/app-builder/docs/guides/app_builder_guides/storage/database)
is configured.

### Run the UI against deployed actions

After filling `.env`, run:

```sh
aio app run
```

`aio app run` serves the UI locally and deploys the actions
to the selected workspace. Open the **Experience Cloud Shell URL printed by
the CLI** for real IMS authentication. Database calls read and write the
**selected development workspace database**; S2S credentials stay on the
server.
See Adobe's [Local Development guide](https://developer.adobe.com/app-builder/docs/guides/app_builder_guides/development).

On startup, the app checks database-backed initialization status before offering
setup, so returning sessions open the existing catalog without flashing an
initialization prompt. Connection failures offer a read-only retry, not setup.
For a new workspace, a centered welcome page explains the sample data, database
changes and persisted setup above its only action, **Initialize app**. That button
checks provisioning, requests it if needed, waits by polling status, creates
missing collections/indexes, and saves the predefined supplier/catalog data.
Pending requests are not resubmitted. Polling stops after five minutes or on
failure; retry Initialize app to resume. Opening the app only checks initialization
status. **Initialize app** provisions the database if needed, creates collections
and indexes, and seeds sample data.

### Deploy to Experience Cloud Shell

```sh
npm run lint
npm run format:check
npm test
aio app build --web-optimize
aio app deploy --no-build
```

The deployment publishes the [named web actions](#http-api) from the extension manifest.
After deployment, **Initialize app** creates `supplier` with unique
`supplier_id_unique: { supplierId: 1 }`, plus `catalog` with
unique `supplier_sku_unique: { supplierId: 1, sku: 1 }`, then seeds missing records.
These names refer to collections, not separate databases. Existing workspaces
using the previous collection names are not migrated or renamed automatically;
the app uses the new collections and requires sample initialization there.
Existing records remain in the previous collections.
Repeated initialization preserves records and repeats the identical index definition.
Duplicate existing records, incompatible indexes, permission failures and
other service errors fail initialization; they are **not** treated as success.
It never drops indexes, collections or databases. If initialization fails, correct
the workspace/access/data issue and retry **Initialize app**. Completed writes
remain in place, insert-only seed upserts preserve edits, and completion markers
are saved only after all supplier/product writes succeed. Once marked complete,
retries do not restore deliberately deleted seed products. Redeployment is not
needed to retry initialization.

Open the **Experience Cloud Shell URL printed by the CLI**, not the asset URL.
The deployed action requires real Adobe authentication. Shell bootstrap follows the documented
[`init` callback, `ready` and `configuration` lifecycle](https://developer.adobe.com/app-builder/docs/guides/app_builder_guides/exc_app/aec-integration).
Locale and token updates merge into the existing Shell context.

### Authentication: two different responsibilities

The UI sends the current Shell bearer token to a web action protected by
`require-adobe-auth: true`. Runtime's `include-ims-credentials: true` injects the
workspace S2S credentials; `generateAccessToken` obtains the DB token server-side.
The action only forwards the injected auth metadata to that helper, not arbitrary
top-level client credential fields. The SDK derives its namespace from Runtime's
`__OW_NAMESPACE`, never a browser `namespace` parameter.

Unlike a caller-token database model, data access here is **workspace-shared**.
Supplier IDs organize records; they are **not tenant authorization boundaries**.
There are no per-supplier ACLs or reviewer roles. Do not expose this shared,
authenticated mutation endpoint to untrusted users. A production app needs
explicit caller/org/role authorization, audit records and supplier ownership.

## Interactive walkthrough

1. **Initialize app.** Provision the workspace database if needed, then create
   Acme Home (`acme`), Nordic Living (`nordic`), and
   Terra Outdoors (`terra`), with three products each. Initialization uses
   insert-only upserts and only marks readiness after seed writes succeed.
   Reloading discovers persisted readiness. Once initialized, repeating setup
   does not overwrite edits or restore deliberately deleted products.
   The **Database initialization** section in **Learn by doing** stays available
   independently of Recent activity, including after reload. **How initialization
   works** explains server-side ABDB client creation, provisioning and polling, collection/index setup,
   insert-only seed writes, readiness markers and client cleanup. It is a read-only
   reference, not a way to rerun setup. The guide and initialization activity
   lesson share credential-free SDK excerpts.
2. **Inspect the catalog.** Select a supplier and pick **Refresh latest
   products** to record the list query in Recent activity. **What happened?**
   shows how `find().sort().project()` orders by most recently updated and
   returns only SKU, name, price, and review status. Page through up to five
   products at a time. Select a row to fetch details, including creation and
   update timestamps. The same SKU may appear under
   different suppliers; this is application scoping, not tenant authorization.
3. **Create and find.** In **Catalog workspace**, open **Add product**, select
   **Generate product details**, optionally edit them, then **Create product**.
   Open the separate **Find product** tab to look up a SKU.
   Generated SKUs use UUIDs so subsequent imports do not collide with seed data.
   Selecting a table row retrieves its details and opens Find product. The Add
   product draft and Find lookup are separate from the loaded existing record.
   Update, Review and Delete show the loaded SKU as read-only, so typing another
   lookup or a failed Find cannot retarget edits to a different product.
4. **Update.** In **Update product**, change name/price and select
   **Update attributes**, which resets review status to pending. There is no
   separate Upsert product tab: batch product updates demonstrate updating
   existing SKUs or inserting missing ones while preserving existing `createdAt`.
5. **Review and delete.** In **Review product**, choose Approved or Rejected and
   **Save review**. Use **Delete product** for confirmed rejected-only deletion.
   The screen renders the saved after-image from `findOneAndUpdate`, not a second
   read. Only a rejected record can be deleted; other delete attempts explain the
   refusal rather than being permanently greyed out.
6. **Import in bulk.** In **Import studio**, **Generate initial catalog**
   creates editable JSON (five rows by default and at most five), then
   **Import initial catalog** sends all rows in one ordered `insertMany` call.
   **Generate batch updates** builds an update for a visible product when available
   plus new products; **Batch update products** sends all upserts in one
   ordered `bulkWrite` call. Generate again before another initial import rather than
   replaying duplicate SKUs.
7. **Stream reviews.** In **Review queue**, **Scan pending reviews** uses
   `countDocuments(filter)` for the pending total and `for await...of` over at most five
   preview products to collect their SKUs. It never loads the entire catalog
   into an array.
8. **Understand every action.** **Recent activity** describes the last eight
   successful user actions in plain language, such as "Added product DEMO-123".
   Its adjacent **What happened?** button opens public SDK calls, the saved
   result, and separately identified follow-up reads. Each explanation appears
   before its code, with JavaScript/JSON syntax coloring throughout read-only
   dialogs and scan results. **Show client setup** expands
   the shared server-side token, `init`, `connect` and `close` lifecycle without
   repeating it above every operation by default. A request reuses one client
   for its SDK calls; UI follow-up reads open their own clients. All displayed
   setup code uses parameter references, never credential or token values.
   The browser generates explanations separately from the service response;
   tutorial generation cannot change whether a database operation succeeds.
   Mutations automatically refresh the list. A successful write remains visible
   if refresh fails, with a warning not to blindly repeat it. The review-scan
   snapshot is invalidated before a write that might partially commit.
   Confirmed deletions are removed from the local selection and table
   even when the subsequent refresh fails.

Buttons are temporarily disabled only while a request is running, not because
the sample requires hardcoded auth or preselected data. Invalid inputs and
rejected-only deletion rules are enforced server-side and explained visibly.
## HTTP API

The browser uses the [web action URLs](https://developer.adobe.com/app-builder/docs/guides/runtime_guides/creating-actions#invoking-web-actions)
generated by the App Builder CLI. For a standard deployment, the base is
`https://<namespace>.adobeio-static.net/api/v1/web/supplier-catalog`, on
the same origin as the deployed UI. The last URL segment selects the action;
there is no separate API Gateway, resource path suffix, or `operation` field.
Use query parameters for reads and delete, and JSON for writes with a body.
Each action declares its required parameters; missing or null required parameters
return `400`. Undeclared top-level parameters are ignored, and optional parameters
are validated when supplied. Product attributes and feed rows retain their own
field and value validation.
Every action still requires IMS authentication.

| Method and action path | Query or JSON body | Result |
| --- | --- | --- |
| `GET /workspace-status` | None | Persisted readiness and predefined suppliers |
| `GET /list-suppliers` | None | Predefined suppliers |
| `POST /initialize-workspace` | None | Provision if needed; return 202 while pending, otherwise ensure structure, seed if needed and return readiness |
| `GET /list-products` | Query: `supplierId`, optional `offset` (0–10000) and `reviewStatus` | Up to five projected products |
| `POST /create-product` | JSON: `{ supplierId, sku, product: { name, price } }` | Created product (`201`) |
| `GET /get-product` | Query: `supplierId`, `sku` | Product, or `404` |
| `PATCH /update-product` | JSON: `{ supplierId, sku, product: { name and/or price } }` | Matched/modified counts, or `404` |
| `PUT /upsert-product` | JSON: `{ supplierId, sku, product: { name, price } }` | Upsert counts (`201` for an insert, otherwise `200`). The UI teaches upserts through batch product updates. |
| `PATCH /save-review` | JSON: `{ supplierId, sku, reviewStatus }` | Saved after-image, or `404` |
| `DELETE /delete-rejected-product` | Query: `supplierId`, `sku` | Deleted count, or `404` if no rejected product matches |
| `POST /import-catalog` | JSON: `{ supplierId, rows: [{ sku, name, price }] }` | SDK `insertMany` result, including `insertedCount` |
| `POST /batch-update-product` | JSON: `{ supplierId, rows: [{ sku, name, price }] }` | SDK `bulkWrite` result with write counts |
| `GET /scan-pending` | Query: `supplierId` | `pendingCount`, bounded `preview`, and `previewLimit` |

Example: read a product using the deployed web action base URL, an IMS user token, and
the active organization ID. Keep tokens out of source:

```sh
curl --fail-with-body \
  "$CATALOG_ACTION_BASE/get-product?supplierId=acme&sku=MUG-001" \
  -H "Authorization: Bearer $IMS_TOKEN" \
  -H "x-gw-ims-org-id: $IMS_ORG"
```

Successful responses contain the resource or operation result directly. Lesson
content is generated only by the browser and is not part of the API. Errors have
an `error` field. An unsupported method returns `405` with `Allow`, and an
unexpected path suffix returns `404`. Validation is 400 (oversize feed 413), missing products 404,
non-rejected deletion 404, and unexpected database/write failures 500. Service
4xx/5xx codes are preserved. A duplicate-key create/import fails visibly;
the sample does not parse backend error strings to classify it as a 409.
Client errors remain generic. Server logs include sanitized `DbError` messages
and request IDs for diagnosis, but not arbitrary errors, credentials or feed data.

## Data model and limits

**Yes, App Builder Database supports multiple collections.** Each project
workspace has one isolated database; this app stores suppliers separately from
their staged products. Records link through `supplierId`. The unique indexes
enforce identity, but there is no automatic foreign-key relationship or enforced
relational schema. **How initialization works** explains both collections and
their index definitions in [`lib/constants.js`](src/dx-excshell-1/lib/constants.js).

```js
{
  supplierId: "acme", sku: "MUG-001", name: "Stoneware mug", price: 12.5,
  reviewStatus: "pending", // pending | approved | rejected
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z"
}
```

The database has its own `_id`; projections deliberately omit it. Identity is
`(supplierId, sku)`, enforced by the unique index, not a check-then-insert.
Prices are finite non-negative demo USD numbers with at most two decimals, capped
at 1,000,000. Use integer minor units/decimal types and explicit currencies for
real financial work. Supplier IDs and SKUs must be non-empty strings;
names are non-empty, at most 200 characters.

**Demo teaching limits, not service maximums:**

- The generator creates at most five rows. Manually entered feeds still accept
  at most 500 rows and 512 KiB of serialized rows per invocation. All rows,
  duplicate SKUs and field types are validated **before the first write**.
- Each import/feed request uses one bulk SDK call. The complete request array
  is held in memory; this is not streaming ingestion. Split larger feeds across
  invocations to stay within payload and action-timeout limits.
- The web platform's overall request/response limit is 1 MB; split large catalogs
  across invocations. Do not simply raise limits for production ingestion.
- Pending reviews use a database count with no application scan cap, plus a
  preview cursor limited to five records, fetched in batches of up to two.
  The preview contains SKUs, while `pendingCount` covers all matching records.
  Offset list pages may shift under
  concurrent writes.

### Partial writes and retries

`ordered: true` stops the bulk operation at its first error. Earlier operations
may already be committed. There is **no transaction or automatic rollback**.
Successful responses return the SDK result directly. Failed responses preserve
the SDK's error status with a generic message, without claiming how many writes
were saved. Inspect the catalog before retrying.

Initial `insertMany` import is intentionally **not idempotent**. Inspect records
after a failure; do not blindly retry the whole initial import. Reconcile with
an explicit sync feed after inspecting what was saved. Sync feeds converge on
supplier/SKU identity, but replaying also changes `updatedAt` and resets reviews.
Do not retry over concurrent reviewer edits without a conflict policy. No
automatic retries are implemented. An aborted browser fetch does not roll back
an action that already started.
