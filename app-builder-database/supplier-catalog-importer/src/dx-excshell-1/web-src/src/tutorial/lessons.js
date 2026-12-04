/*
Copyright 2026 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/
const seed = require("../../../../../data/seed-data.json");
const { initializationTutorial } = require("./initialization");
const {
  COLLECTIONS,
  CATALOG_PAGE_SIZE,
  PENDING_PREVIEW_LIMIT,
  PENDING_CURSOR_BATCH_SIZE,
} = require("../../../lib/constants");

const catalogName = JSON.stringify(COLLECTIONS.catalog.name);
const suppliersName = JSON.stringify(COLLECTIONS.suppliers.name);

// Each lesson owns its explanation and builds only the example for the selected operation.
const LESSONS = {
  initialize: {
    title: "Initialize a repeat-safe workspace",
    note: "Check provisioning and request it if needed. The browser polls pending provisioning, then resumes initialization. Ensure both collections and their unique indexes exist, check persisted readiness, seed missing records with insert-only upserts, and save readiness only after all seed writes succeed.",
    code: (_request, result) => {
      const { provisioning, structure, status, seedData, readiness } =
        initializationTutorial();
      return [
        provisioning.code,
        structure.code,
        status.code,
        result.alreadyInitialized
          ? "// Already initialized: seed writes were not repeated."
          : `${seedData.code}\n\n${readiness.code}`,
      ].join("\n\n");
    },
  },
  status: {
    title: "Read initialization state from the database",
    note: "Read supplier initialization markers without creating or changing records. If the supplier collection does not exist, the workspace is not initialized.",
    code: () => `await client.listCollections({ name: ${suppliersName} });
const suppliers = client.collection(${suppliersName});
const seedSupplierIds = ${JSON.stringify(seed.suppliers.map((supplier) => supplier.supplierId))};
await suppliers.find({ supplierId: { $in: seedSupplierIds } })
  .project({ _id: 0, supplierId: 1, name: 1, country: 1,
    description: 1, initializedVersion: 1 })
  .sort({ name: 1 }).limit(${seed.suppliers.length}).toArray();`,
  },
  create: {
    title: "Create a staged product with insertOne",
    note: "Insert a new product with pending review status and timestamps. The unique supplier/SKU index rejects existing products instead of overwriting them.",
    code: () => `await catalog.insertOne({
  supplierId, sku, ...product,
  reviewStatus: "pending",
  createdAt: now, updatedAt: now,
});`,
  },
  get: {
    title: "Find one supplier/SKU record",
    note: "Find one product using both supplier ID and SKU. Return projected details without changing the record; a missing product is reported as not found.",
    code: () =>
      "await catalog.findOne({ supplierId, sku }, { projection: detailFields });",
  },
  list: {
    title: "Sort and project a bounded product list",
    note: `Find this supplier's products, sort by most recently updated with a SKU tie-breaker, and project the list fields. Read at most ${CATALOG_PAGE_SIZE} records from the requested offset.`,
    code: (
      request,
    ) => `await catalog.find({ supplierId${request.reviewStatus ? `, reviewStatus: ${JSON.stringify(request.reviewStatus)}` : ""} })
  .sort({ updatedAt: -1, sku: 1 })
  .project({ _id: 0, sku: 1, name: 1, price: 1, reviewStatus: 1 })
  .skip(${request.offset ?? 0}).limit(${CATALOG_PAGE_SIZE}).toArray();`,
  },
  update: {
    title: "Update attributes with updateOne",
    note: "Change an existing product's attributes, reset review status to pending and refresh updatedAt. Missing products are not inserted; createdAt is preserved.",
    code: () => `await catalog.updateOne({ supplierId, sku }, {
  $set: { ...product, reviewStatus: "pending", updatedAt: now },
});`,
  },
  upsert: {
    title: "Update or insert by supplier and SKU",
    note: "Update or insert the matching product. Reset review status to pending, and set createdAt only on insertion.",
    code: () => `await catalog.updateOne({ supplierId, sku }, {
  $set: { ...product, reviewStatus: "pending", updatedAt: now },
  $setOnInsert: { createdAt: now },
}, { upsert: true });`,
  },
  "save-review": {
    title: "Return the saved review with returnDocument: 'after'",
    note: "Save the review and return the updated product in the same call. The review screen renders this after-image without a second detail read.",
    code: (request) => `const savedProduct = await catalog.findOneAndUpdate(
  { supplierId, sku },
  { $set: { reviewStatus: ${JSON.stringify(request.reviewStatus)}, updatedAt: now } },
  { returnDocument: "after", includeResultMetadata: false, projection: detailFields },
);`,
  },
  "delete-rejected": {
    title: "Delete only a rejected product",
    note: "Check supplier ID, SKU and rejected status in the same atomic delete. Pending or approved products cannot be deleted.",
    code: () =>
      'await catalog.deleteOne({ supplierId, sku, reviewStatus: "rejected" });',
  },
  "initial-import": {
    title: "Import new products with insertMany",
    note: "Validate the entire feed, then insert all rows in one ordered insertMany call. Existing SKUs are rejected. This is not a transaction: a failure can leave earlier writes committed. Inspect the catalog before retrying.",
    code: () => `const documents = rows.map(row => ({
  ...row, supplierId, reviewStatus: "pending",
  createdAt: now, updatedAt: now,
}));
const result = await catalog.insertMany(documents, { ordered: true });`,
  },
  "batch-update-product": {
    title: "Batch update products with bulkWrite upserts",
    note: "Validate the entire feed, then apply all rows in one ordered bulkWrite call. Each row updates an existing product or inserts a missing one using the same sku, name and price shape as initial imports. Preserve createdAt on existing products. Writes are not transactional; inspect the catalog after a failure before retrying.",
    code: () => `const operations = rows.map(row => ({ updateOne: {
  filter: { supplierId, sku: row.sku },
  update: {
    $set: { name: row.name, price: row.price,
      reviewStatus: "pending", updatedAt: now },
    $setOnInsert: { createdAt: now },
  },
  upsert: true,
} }));
const result = await catalog.bulkWrite(operations, { ordered: true });`,
  },
  "scan-pending": {
    title: "Read a cursor with for await...of",
    note: `Count pending products, then lazily collect a preview of at most ${PENDING_PREVIEW_LIMIT} SKUs, fetched in batches of up to ${PENDING_CURSOR_BATCH_SIZE}. Close the cursor in finally, including on iteration errors.`,
    code: () => `const filter = { supplierId, reviewStatus: "pending" };
const pendingCount = await catalog.countDocuments(filter);
const cursor = catalog.find(filter)
  .project({ _id: 0, sku: 1 })
  .sort({ sku: 1 }).limit(${PENDING_PREVIEW_LIMIT}).batchSize(${PENDING_CURSOR_BATCH_SIZE});
const preview = [];
try {
  for await (const product of cursor) {
    preview.push(product.sku);
  }
} finally {
  await cursor.close();
}
return { pendingCount, preview, previewLimit: ${PENDING_PREVIEW_LIMIT} };`,
  },
};

// Prefix catalog examples with their collection and identity; other values are excerpt parameters.
function catalogContext(request) {
  if (!request.supplierId) {
    return "";
  }
  const lines = [
    `const catalog = client.collection(${catalogName});`,
    `const supplierId = ${JSON.stringify(request.supplierId)};`,
  ];
  if (request.sku) {
    lines.push(`const sku = ${JSON.stringify(request.sku)};`);
  }
  return `${lines.join("\n")}\n`;
}

// Build a lesson only in the browser, using recorded application input and the saved result.
function explain(request, result) {
  const operation =
    request.operation === "suppliers" ? "status" : request.operation;
  const lesson = LESSONS[operation];
  return {
    title: lesson.title,
    note: lesson.note,
    code: catalogContext(request) + lesson.code(request, result),
  };
}

// Describe recorded results without coupling learner-facing text to request execution.
function describeActivity({ request, result, supplierName, switchedSupplier }) {
  const descriptions = {
    initialize: () => "Initialized the demo workspace",
    create: () => `Added product ${request.sku}`,
    get: () => `Found product ${request.sku}`,
    list: () =>
      switchedSupplier
        ? `Switched to ${supplierName}`
        : `Viewed catalog page ${Math.floor((request.offset || 0) / CATALOG_PAGE_SIZE) + 1}`,
    update: () => `Updated product ${request.sku}`,
    "save-review": () =>
      `Saved ${result.reviewStatus} review for ${request.sku}`,
    "delete-rejected": () => `Deleted rejected product ${request.sku}`,
    "initial-import": () => `Imported ${result.insertedCount} products`,
    "batch-update-product": () =>
      `Applied batch product updates (${request.rows.length} entries)`,
    "scan-pending": () => "Checked products awaiting review",
  };
  const label = descriptions[request.operation]();
  return request.supplierId && !switchedSupplier
    ? `${label} (${supplierName})`
    : label;
}

module.exports = { explain, describeActivity };
