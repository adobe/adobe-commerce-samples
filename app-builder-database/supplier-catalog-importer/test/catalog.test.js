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
const assert = require("node:assert/strict");
const { test, mock } = require("node:test");
const catalog = require("../src/dx-excshell-1/lib/catalog");
const {
  feedRows,
  supplierId,
  sku,
} = require("../src/dx-excshell-1/lib/validation");
const {
  explain,
} = require("../src/dx-excshell-1/web-src/src/tutorial/lessons");

// Model a paged SDK cursor whose preview limit constrains how many records are consumed.
function previewCollection(products, pendingCount, failure) {
  let limit;
  const cursor = {
    project: mock.fn(() => cursor),
    sort: mock.fn(() => cursor),
    limit: mock.fn((value) => {
      limit = value;
      return cursor;
    }),
    batchSize: mock.fn(() => cursor),
    close: mock.fn(async () => {}),
    async *[Symbol.asyncIterator]() {
      for (const product of products.slice(0, limit)) {
        yield product;
        if (failure) {
          throw failure;
        }
      }
    },
  };
  return {
    cursor,
    countDocuments: mock.fn(async () => pendingCount),
    find: mock.fn(() => cursor),
  };
}

test("pending scan counts all matches but only collects the bounded preview", async () => {
  const collection = previewCollection(
    Array.from({ length: 8 }, (_, index) => ({
      sku: `SKU-${index}`,
    })),
    2500,
  );
  const result = await catalog.scanPending(collection, "acme");
  assert.equal(result.pendingCount, 2500);
  assert.equal(result.preview.length, 5);
  assert.deepEqual(result.preview, [
    "SKU-0",
    "SKU-1",
    "SKU-2",
    "SKU-3",
    "SKU-4",
  ]);
  assert.deepEqual(collection.countDocuments.mock.calls[0].arguments, [
    { supplierId: "acme", reviewStatus: "pending" },
  ]);
  assert.deepEqual(
    collection.find.mock.calls[0].arguments,
    collection.countDocuments.mock.calls[0].arguments,
  );
  assert.deepEqual(collection.cursor.project.mock.calls[0].arguments, [
    { _id: 0, sku: 1 },
  ]);
  const [batchSize] = collection.cursor.batchSize.mock.calls[0].arguments;
  assert.equal(batchSize, 2);
  assert.equal(collection.cursor.close.mock.callCount(), 1);
});

test("pending scan handles an empty supplier and closes its cursor after iteration errors", async () => {
  const empty = previewCollection([], 0);
  assert.deepEqual(await catalog.scanPending(empty, "acme"), {
    pendingCount: 0,
    preview: [],
    previewLimit: 5,
  });
  assert.equal(empty.cursor.close.mock.callCount(), 1);
  const failure = new Error("Cursor failed");
  const broken = previewCollection([{ sku: "A" }], 1, failure);
  await assert.rejects(
    catalog.scanPending(broken, "acme"),
    (error) => error === failure,
  );
  assert.equal(broken.cursor.close.mock.callCount(), 1);
});

test("initial imports make one ordered SDK call and propagate its failure without retrying", async () => {
  const failure = new Error("Import rejected");
  const calls = [];
  const collection = {
    async insertMany(rows, options) {
      calls.push({ rows, options });
      throw failure;
    },
  };
  const rows = Array.from({ length: 7 }, (_, index) => ({
    sku: `SKU-${index}`,
    name: "Sample",
    price: 1,
  }));
  await assert.rejects(
    catalog.importCatalog(collection, "acme", rows),
    (error) => error === failure,
  );
  assert.deepEqual(
    calls.map(({ rows }) => rows.length),
    [7],
  );
  assert.equal(calls[0].rows[0].supplierId, "acme");
  assert.equal(calls[0].rows[0].reviewStatus, "pending");
  assert.deepEqual(calls[0].options, { ordered: true });
});

test("batch product updates use one ordered bulkWrite to upsert every product and preserve creation timestamps", async () => {
  const sdkResult = {
    matchedCount: 2,
    modifiedCount: 2,
  };
  const bulkWrite = mock.fn(async () => sdkResult);
  const result = await catalog.batchUpdateProduct({ bulkWrite }, "acme", [
    { sku: "A", name: "Updated", price: 10 },
    { sku: "B", name: "Updated B", price: 20 },
    { sku: "C", name: "New C", price: 1 },
    { sku: "D", name: "New D", price: 2 },
    { sku: "E", name: "New E", price: 3 },
  ]);
  assert.deepEqual(
    bulkWrite.mock.calls.map(({ arguments: [batch] }) => batch.length),
    [5],
  );
  const [operations, options] = bulkWrite.mock.calls[0].arguments;
  assert.equal(operations[0].updateOne.upsert, true);
  assert.deepEqual(operations[0].updateOne.filter, {
    supplierId: "acme",
    sku: "A",
  });
  assert.equal(operations[0].updateOne.update.$set.name, "Updated");
  for (const { updateOne } of operations) {
    assert.equal(updateOne.upsert, true);
    assert.equal(updateOne.filter.supplierId, "acme");
    assert.equal(updateOne.update.$set.reviewStatus, "pending");
    assert.equal(updateOne.update.$set.createdAt, undefined);
    assert.equal(typeof updateOne.update.$setOnInsert.createdAt, "string");
  }
  assert.deepEqual(options, { ordered: true });
  assert.equal(result, sdkResult);
});

test("the generator caps both feed types at five and initial imports use one insertMany call", async () => {
  const { generateRows } = await import(
    "../src/dx-excshell-1/web-src/src/generate-data.mjs"
  );
  const products = [
    { sku: "A", name: "Existing A" },
    { sku: "B", name: "Existing B" },
  ];
  assert.throws(() => generateRows(6), /between 1 and 5/);
  assert.throws(() => generateRows(6, products), /between 1 and 5/);
  const rows = generateRows(5);
  const sdkResult = { insertedCount: rows.length };
  const insertMany = mock.fn(async () => sdkResult);
  const result = await catalog.importCatalog({ insertMany }, "acme", rows);
  assert.deepEqual(
    insertMany.mock.calls.map(({ arguments: [batch] }) => batch.length),
    [5],
  );
  assert.equal(result, sdkResult);

  const synced = generateRows(5, products);
  assert.equal(synced.length, 5);
  assert.equal(synced[0].sku, "A");
  assert.equal(synced[0].name, "Existing A");
  assert.ok(synced.slice(1).every(({ sku }) => !["A", "B"].includes(sku)));
  assert.deepEqual(feedRows(rows), rows);
  assert.deepEqual(feedRows(synced), synced);
  const emptyCatalogFeed = generateRows(5, []);
  assert.deepEqual(feedRows(emptyCatalogFeed), emptyCatalogFeed);
});

test("supplier IDs and SKUs allow unrestricted non-empty strings but reject query objects", () => {
  const value = `supplier/region: ${"A".repeat(65)}`;
  for (const validate of [supplierId, sku]) {
    assert.equal(validate(value), value);
    for (const invalid of ["", "   ", { $ne: null }, 42]) {
      assert.throws(() => validate(invalid), { statusCode: 400 });
    }
  }
  const row = { sku: value, name: "Sample", price: 10 };
  assert.deepEqual(feedRows([row]), [row]);
});

test("feed validation requires complete product rows and rejects commands and duplicate SKUs", () => {
  const row = { sku: "A", name: " Sample ", price: 10 };
  assert.deepEqual(feedRows([row]), [{ ...row, name: "Sample" }]);
  for (const rows of [
    [{ sku: "A" }],
    [{ ...row, type: "upsert" }],
    [{ ...row, price: -1 }],
    [row, row],
  ]) {
    assert.throws(() => feedRows(rows), { statusCode: 400 });
  }
});

test("the product review returns the saved after-image", async () => {
  const saved = { supplierId: "acme", sku: "A", reviewStatus: "approved" };
  const findOneAndUpdate = mock.fn(async () => saved);
  assert.equal(
    await catalog.saveReview({ findOneAndUpdate }, "acme", "A", "approved"),
    saved,
  );
  const [filter, , options] = findOneAndUpdate.mock.calls[0].arguments;
  assert.deepEqual(filter, { supplierId: "acme", sku: "A" });
  assert.equal(options.returnDocument, "after");
  assert.equal(options.includeResultMetadata, false);
});

test("catalog pages sort by latest update and project only the four list fields", async () => {
  const result = [
    { sku: "A", name: "Sample", price: 1, reviewStatus: "pending" },
  ];
  const cursor = { toArray: async () => result };
  for (const step of ["sort", "project", "skip", "limit"]) {
    cursor[step] = mock.fn(() => cursor);
  }
  const find = mock.fn(() => cursor);
  assert.deepEqual(
    await catalog.listProducts({ find }, "acme", 5, "pending"),
    result,
  );
  assert.deepEqual(find.mock.calls[0].arguments[0], {
    supplierId: "acme",
    reviewStatus: "pending",
  });
  assert.deepEqual(cursor.sort.mock.calls[0].arguments[0], {
    updatedAt: -1,
    sku: 1,
  });
  assert.deepEqual(cursor.project.mock.calls[0].arguments[0], {
    _id: 0,
    sku: 1,
    name: 1,
    price: 1,
    reviewStatus: 1,
  });
  assert.equal(cursor.skip.mock.calls[0].arguments[0], 5);
  assert.equal(cursor.limit.mock.calls[0].arguments[0], 5);
});

test("named product operations retain identity, insert-only timestamps and rejected-only deletion", async () => {
  const insertOne = mock.fn(async () => ({}));
  const updateOne = mock.fn(async () => ({
    matchedCount: 1,
    modifiedCount: 1,
  }));
  const deleteOne = mock.fn(async () => ({ deletedCount: 1 }));
  const collection = { insertOne, updateOne, deleteOne };
  const product = { name: "Sample", price: 12.5 };
  const created = await catalog.createProduct(collection, "acme", "A", product);
  assert.deepEqual(created, {
    supplierId: "acme",
    sku: "A",
    ...product,
    reviewStatus: "pending",
    createdAt: created.createdAt,
    updatedAt: created.createdAt,
  });

  await catalog.updateProduct(collection, "acme", "A", { price: 15 });
  assert.deepEqual(updateOne.mock.calls[0].arguments[0], {
    supplierId: "acme",
    sku: "A",
  });
  assert.equal(updateOne.mock.calls[0].arguments[1].$set.createdAt, undefined);
  assert.equal(
    updateOne.mock.calls[0].arguments[1].$set.reviewStatus,
    "pending",
  );
  await catalog.upsertProduct(collection, "acme", "A", product);
  const [, update, options] = updateOne.mock.calls[1].arguments;
  assert.equal(typeof update.$setOnInsert.createdAt, "string");
  assert.equal(update.$set.createdAt, undefined);
  assert.deepEqual(options, { upsert: true });

  await catalog.deleteRejectedProduct(collection, "acme", "A");
  assert.deepEqual(deleteOne.mock.calls[0].arguments[0], {
    supplierId: "acme",
    sku: "A",
    reviewStatus: "rejected",
  });
  await assert.rejects(
    catalog.getProduct({ findOne: async () => null }, "acme", "A"),
    { statusCode: 404 },
  );
  await assert.rejects(
    catalog.updateProduct(
      { updateOne: async () => ({ matchedCount: 0 }) },
      "acme",
      "A",
      { price: 1 },
    ),
    { statusCode: 404 },
  );
  await assert.rejects(
    catalog.saveReview(
      { findOneAndUpdate: async () => null },
      "acme",
      "A",
      "approved",
    ),
    { statusCode: 404 },
  );
  await assert.rejects(
    catalog.deleteRejectedProduct(
      { deleteOne: async () => ({ deletedCount: 0 }) },
      "acme",
      "A",
    ),
    {
      statusCode: 404,
      message: "No rejected product with this supplier and SKU.",
    },
  );
});

test("the displayed scan example performs the same count and bounded preview as the operation", async () => {
  const collection = previewCollection([{ sku: "A" }, { sku: "B" }], 40);
  const lesson = explain({ operation: "scan-pending", supplierId: "acme" }, {});
  const executeExample = new Function(
    "client",
    `return (async () => { ${lesson.code} })();`,
  );
  const expected = await catalog.scanPending(collection, "acme");
  assert.deepEqual(
    await executeExample({
      collection: (name) => {
        assert.equal(name, "catalog");
        return collection;
      },
    }),
    expected,
  );
  for (const method of ["limit", "batchSize"]) {
    assert.deepEqual(
      collection.cursor[method].mock.calls[1].arguments,
      collection.cursor[method].mock.calls[0].arguments,
    );
  }
});
