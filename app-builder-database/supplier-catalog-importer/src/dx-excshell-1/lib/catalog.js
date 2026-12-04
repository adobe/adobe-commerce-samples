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
const { InputError } = require("./validation");
const {
  CATALOG_PAGE_SIZE: PAGE_SIZE,
  PENDING_PREVIEW_LIMIT,
  PENDING_CURSOR_BATCH_SIZE,
} = require("./constants");

const LIST_FIELDS = { _id: 0, sku: 1, name: 1, price: 1, reviewStatus: 1 };
const DETAIL_FIELDS = {
  ...LIST_FIELDS,
  supplierId: 1,
  createdAt: 1,
  updatedAt: 1,
};

// Count all pending records, then collect a bounded preview using a paged cursor.
async function scanPending(collection, supplierId) {
  const filter = { supplierId, reviewStatus: "pending" };
  const pendingCount = await collection.countDocuments(filter);
  const cursor = collection
    .find(filter)
    .project({ _id: 0, sku: 1 })
    .sort({ sku: 1 })
    .limit(PENDING_PREVIEW_LIMIT)
    .batchSize(PENDING_CURSOR_BATCH_SIZE);
  const preview = [];
  try {
    for await (const product of cursor) {
      preview.push(product.sku);
    }
  } finally {
    await cursor.close();
  }
  return {
    pendingCount,
    preview,
    previewLimit: PENDING_PREVIEW_LIMIT,
  };
}

// Insert a new supplier/SKU record; the unique index rejects duplicate identities.
async function createProduct(collection, supplierId, sku, product) {
  const now = new Date().toISOString();
  const record = {
    supplierId,
    sku,
    ...product,
    reviewStatus: "pending",
    createdAt: now,
    updatedAt: now,
  };
  await collection.insertOne(record);
  return record;
}

// Read the projected details for one supplier/SKU identity, or report a missing product.
async function getProduct(collection, supplierId, sku) {
  const product = await collection.findOne(
    { supplierId, sku },
    { projection: DETAIL_FIELDS },
  );
  if (!product) {
    throw new InputError("Product not found.", 404);
  }
  return product;
}

// Read one bounded catalog page, optionally restricted to a review status.
async function listProducts(collection, supplierId, offset, reviewStatus) {
  return collection
    .find({ supplierId, ...(reviewStatus ? { reviewStatus } : {}) })
    .sort({ updatedAt: -1, sku: 1 })
    .project(LIST_FIELDS)
    .skip(offset)
    .limit(PAGE_SIZE)
    .toArray();
}

// Change existing attributes and require another review without inserting missing products.
async function updateProduct(collection, supplierId, sku, product) {
  const result = await collection.updateOne(
    { supplierId, sku },
    {
      $set: {
        ...product,
        reviewStatus: "pending",
        updatedAt: new Date().toISOString(),
      },
    },
  );
  if (!result.matchedCount) {
    throw new InputError("Product not found.", 404);
  }
  return {
    matchedCount: result.matchedCount,
    modifiedCount: result.modifiedCount,
  };
}

// Update or insert by identity while setting createdAt only for new records.
async function upsertProduct(collection, supplierId, sku, product) {
  const now = new Date().toISOString();
  return collection.updateOne(
    { supplierId, sku },
    {
      $set: {
        ...product,
        reviewStatus: "pending",
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true },
  );
}

// Save the review and return its projected after-image in the same database operation.
async function saveReview(collection, supplierId, sku, reviewStatus) {
  const product = await collection.findOneAndUpdate(
    { supplierId, sku },
    { $set: { reviewStatus, updatedAt: new Date().toISOString() } },
    {
      returnDocument: "after",
      includeResultMetadata: false,
      projection: DETAIL_FIELDS,
    },
  );
  if (!product) {
    throw new InputError("Product not found.", 404);
  }
  return product;
}

// Check rejected status as part of the atomic delete.
async function deleteRejectedProduct(collection, supplierId, sku) {
  const result = await collection.deleteOne({
    supplierId,
    sku,
    reviewStatus: "rejected",
  });
  if (!result.deletedCount) {
    throw new InputError(
      "No rejected product with this supplier and SKU.",
      404,
    );
  }
  return { deletedCount: result.deletedCount };
}

// Insert all validated new products in one ordered SDK call.
async function importCatalog(collection, supplierId, rows) {
  const now = new Date().toISOString();
  return collection.insertMany(
    rows.map((row) => ({
      ...row,
      supplierId,
      reviewStatus: "pending",
      createdAt: now,
      updatedAt: now,
    })),
    { ordered: true },
  );
}

// Update existing products or insert missing ones in one ordered SDK call.
async function batchUpdateProduct(collection, supplierId, rows) {
  const now = new Date().toISOString();
  return collection.bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { supplierId, sku: row.sku },
        update: {
          $set: {
            name: row.name,
            price: row.price,
            reviewStatus: "pending",
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        upsert: true,
      },
    })),
    { ordered: true },
  );
}

module.exports = {
  createProduct,
  getProduct,
  listProducts,
  updateProduct,
  upsertProduct,
  saveReview,
  deleteRejectedProduct,
  importCatalog,
  batchUpdateProduct,
  scanPending,
};
