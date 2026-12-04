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
const seed = require("../data/seed-data.json");
const { initialize, status } = require("../src/dx-excshell-1/lib/workspace");
const {
  COLLECTIONS,
  DB_STATUS,
} = require("../src/dx-excshell-1/lib/constants");

// Keep committed writes across calls so retries exercise real partial-progress cases.
function workspaceDatabase(provisioning = DB_STATUS.PROVISIONED, failure) {
  const collections = new Map();
  const indexes = new Map();
  const calls = new Map();
  const error = new Error("Injected initialization failure");
  function checkpoint(phase) {
    const count = (calls.get(phase) || 0) + 1;
    calls.set(phase, count);
    if (failure?.phase === phase && count === (failure.occurrence || 1)) {
      throw error;
    }
  }
  const suppliers = () => [...(collections.get("supplier")?.values() || [])];
  const client = {
    async listCollections({ name }) {
      return collections.has(name) ? [{ name }] : [];
    },
    async createCollection(name) {
      checkpoint(`create:${name}`);
      collections.set(name, new Map());
    },
    collection(name) {
      const documents = collections.get(name);
      return {
        async createIndex(key, options) {
          checkpoint(`index:${name}`);
          indexes.set(name, { key, options });
        },
        find() {
          const cursor = {
            project: () => cursor,
            sort: () => cursor,
            limit: () => cursor,
            async toArray() {
              checkpoint("read-markers");
              return structuredClone(suppliers());
            },
          };
          return cursor;
        },
        async updateOne({ supplierId }, update) {
          if (update.$setOnInsert && !documents.has(supplierId)) {
            documents.set(supplierId, { ...update.$setOnInsert });
          }
          if (update.$set) {
            Object.assign(documents.get(supplierId), update.$set);
          }
          checkpoint(update.$set ? "marker" : "supplier");
        },
        async bulkWrite(operations, options) {
          assert.deepEqual(options, { ordered: true });
          for (const { updateOne } of operations) {
            const { supplierId, sku } = updateOne.filter;
            const key = `${supplierId}/${sku}`;
            if (!documents.has(key)) {
              documents.set(key, { ...updateOne.update.$setOnInsert });
            }
            checkpoint("product");
          }
        },
      };
    },
    close: mock.fn(async () => {}),
  };
  const database = {
    provisionStatus: mock.fn(async () => ({ status: provisioning })),
    provisionRequest: mock.fn(async () => {
      provisioning = DB_STATUS.REQUESTED;
      return { status: provisioning };
    }),
    connect: mock.fn(async () => {
      checkpoint("connect");
      return client;
    }),
  };
  return { database, client, collections, indexes, suppliers, calls, error };
}

test("initialization provisions only when needed and does not connect while pending", async () => {
  for (const initial of [
    DB_STATUS.NOT_PROVISIONED,
    DB_STATUS.DELETED,
    DB_STATUS.FAILED,
    DB_STATUS.REJECTED,
    DB_STATUS.REQUESTED,
    DB_STATUS.PROCESSING,
  ]) {
    const { database, collections } = workspaceDatabase(initial);
    const initialStatus = await status(database);
    assert.equal(initialStatus.initialized, false);
    assert.equal(initialStatus.provisioning, initial);
    assert.equal(database.provisionRequest.mock.callCount(), 0);
    const result = await initialize(database);
    assert.equal(result.initialized, false);
    assert.equal(database.connect.mock.callCount(), 0);
    assert.equal(collections.size, 0);
    const expectedRequests = [
      DB_STATUS.REQUESTED,
      DB_STATUS.PROCESSING,
    ].includes(initial)
      ? 0
      : 1;
    await initialize(database);
    assert.equal(
      database.provisionRequest.mock.callCount(),
      expectedRequests,
      initial,
    );
  }
});

test("only provisioning-status 404 means absent; errors and unknown states cannot trigger writes", async () => {
  const { database } = workspaceDatabase();
  database.provisionStatus = async () => {
    throw Object.assign(new Error("No database"), { httpStatusCode: 404 });
  };
  assert.equal(
    (await status(database)).provisioning,
    DB_STATUS.NOT_PROVISIONED,
  );
  assert.equal((await initialize(database)).provisioning, DB_STATUS.REQUESTED);
  assert.equal(database.provisionRequest.mock.callCount(), 1);
  for (const code of [401, 403, 429, 503]) {
    const error = Object.assign(new Error("Service failure"), {
      httpStatusCode: code,
    });
    database.provisionStatus = async () => {
      throw error;
    };
    await assert.rejects(initialize(database), (caught) => caught === error);
    await assert.rejects(status(database), (caught) => caught === error);
  }
  for (const value of [{}, { status: "UNKNOWN" }, { status: 1 }]) {
    database.provisionStatus = async () => value;
    const expected = {
      name: "Error",
      message: "Database returned an unrecognized provisioning status.",
    };
    await assert.rejects(initialize(database), expected);
    await assert.rejects(status(database), expected);
  }
  assert.equal(database.provisionRequest.mock.callCount(), 1);
  assert.equal(database.connect.mock.callCount(), 0);
});

test("a lost provisioning response is recovered by checking status before retrying", async () => {
  const { database } = workspaceDatabase(DB_STATUS.NOT_PROVISIONED);
  const request = database.provisionRequest;
  const failure = new Error("Response lost after request was accepted");
  database.provisionRequest = async () => {
    await request();
    throw failure;
  };
  await assert.rejects(initialize(database), (error) => error === failure);
  assert.equal((await initialize(database)).provisioning, DB_STATUS.REQUESTED);
  assert.equal(request.mock.callCount(), 1);
});

test("failed, rejected and unrecognized provisioning responses stop without seeding", async () => {
  for (const value of [
    { status: DB_STATUS.FAILED },
    { status: DB_STATUS.REJECTED },
    { status: "UNKNOWN" },
  ]) {
    const { database } = workspaceDatabase(DB_STATUS.NOT_PROVISIONED);
    database.provisionRequest = async () => value;
    await assert.rejects(
      initialize(database),
      value.status === "UNKNOWN"
        ? {
            name: "Error",
            message: "Database returned an unrecognized provisioning status.",
          }
        : { statusCode: 503 },
    );
    assert.equal(database.connect.mock.callCount(), 0);
  }
});

test("initialization resumes after failure at every structure, seed and marker step", async (t) => {
  for (const failure of [
    { phase: "connect" },
    { phase: "create:catalog" },
    { phase: "index:catalog" },
    { phase: "create:supplier" },
    { phase: "index:supplier" },
    { phase: "read-markers" },
    { phase: "supplier", occurrence: 2 },
    { phase: "product", occurrence: 4 },
    { phase: "marker", occurrence: 2 },
    { phase: "read-markers", occurrence: 2 },
  ]) {
    await t.test(`${failure.phase}/${failure.occurrence || 1}`, async () => {
      const model = workspaceDatabase(DB_STATUS.PROVISIONED, failure);
      await assert.rejects(
        initialize(model.database),
        (error) => error === model.error,
      );
      assert.equal(
        model.client.close.mock.callCount(),
        failure.phase === "connect" ? 0 : 1,
      );
      if (["supplier", "product"].includes(failure.phase)) {
        assert.ok(
          model.suppliers().every((supplier) => !supplier.initializedVersion),
        );
      }
      const existing = model.collections.get("catalog")?.values().next().value;
      if (existing) {
        existing.name = "Learner edit";
      }
      const result = await initialize(model.database);
      assert.equal(result.initialized, true);
      assert.equal(model.collections.get("catalog").size, seed.catalog.length);
      assert.equal(model.suppliers().length, seed.suppliers.length);
      assert.ok(
        model
          .suppliers()
          .every((supplier) => supplier.initializedVersion === seed.version),
      );
      if (existing) {
        assert.equal(existing.name, "Learner edit");
      }
      assert.equal(model.database.provisionRequest.mock.callCount(), 0);
    });
  }
});

test("completed initialization rechecks indexes but preserves edits and deleted seed products", async () => {
  const model = workspaceDatabase();
  assert.equal((await status(model.database)).initialized, false);
  assert.equal(model.collections.size, 0);
  assert.equal((await initialize(model.database)).initialized, true);
  for (const definition of Object.values(COLLECTIONS)) {
    assert.deepEqual(model.indexes.get(definition.name), {
      key: definition.key,
      options: definition.index,
    });
  }
  const products = model.collections.get("catalog");
  const [deleted, edited] = [...products.keys()];
  products.delete(deleted);
  products.get(edited).name = "Edited product";
  model.suppliers()[0].name = "Edited supplier";
  model.indexes.clear();
  const productWrites = model.calls.get("product");
  assert.equal((await status(model.database)).initialized, true);
  const result = await initialize(model.database);
  assert.equal(result.alreadyInitialized, true);
  assert.equal(model.calls.get("product"), productWrites);
  assert.equal(products.has(deleted), false);
  assert.equal(products.get(edited).name, "Edited product");
  assert.equal(model.suppliers()[0].name, "Edited supplier");
  assert.equal(model.indexes.size, 2);
});

test("an immediately provisioned response continues initialization in the same request", async () => {
  const { database } = workspaceDatabase(DB_STATUS.NOT_PROVISIONED);
  database.provisionRequest = async () => ({ status: DB_STATUS.PROVISIONED });
  const result = await initialize(database);
  assert.equal(result.initialized, true);
  assert.equal(result.provisioning, DB_STATUS.PROVISIONED);
});
