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
const {
  databaseStatusCode,
  logDatabaseError,
} = require("../src/dx-excshell-1/lib/errors");
const database = require("../src/dx-excshell-1/lib/database");
const auth = require("@adobe/aio-lib-core-auth");
const db = require("@adobe/aio-lib-db");
require("@adobe/aio-lib-core-logging");

const DATABASE_ERROR = {
  error:
    "Database operation failed. Check workspace access, provisioning and action logs.",
};
const GET_PRODUCT = {
  __ow_method: "get",
  supplierId: "acme",
  sku: "A",
};

// Reproduce the SDK's documented error shape without relying on its unexported constructor.
function dbError(message, requestId, httpStatusCode) {
  return Object.assign(new Error(message), {
    name: "DbError",
    requestId,
    httpStatusCode,
  });
}

// Reload the action with isolated database and logger dependencies, without any real SDK requests.
function actionFor(
  t,
  { error, collection, closeError, name = "get-product" } = {},
) {
  const close = mock.fn(async () => {
    if (closeError) {
      throw closeError;
    }
  });
  const logger = { error: mock.fn(), warn: mock.fn() };
  t.mock.method(
    require.cache[require.resolve("@adobe/aio-lib-core-logging")],
    "exports",
    () => logger,
  );
  const databasePath = "../src/dx-excshell-1/lib/database";
  delete require.cache[require.resolve(databasePath)];
  t.mock.method(require(databasePath), "connectDatabase", async () => ({
    collection: () =>
      collection || {
        findOne: async () => {
          throw error;
        },
      },
    close,
  }));
  const entry = `../src/dx-excshell-1/actions/${name}/index.js`;
  delete require.cache[require.resolve(entry)];
  delete require.cache[require.resolve("../src/dx-excshell-1/lib/http")];
  return {
    main: require(entry).main,
    close,
    logger,
  };
}

test("HTTP error statuses preserve the full integer error range", () => {
  for (const code of [400, 422, 599]) {
    assert.equal(databaseStatusCode({ httpStatusCode: code }), code);
  }
  for (const code of [399, 600, "404", 400.5]) {
    assert.equal(databaseStatusCode({ httpStatusCode: code }), 500);
  }
});

test("the public SDK's unexported DbError is recognized without importing private paths", async () => {
  const logger = { error: mock.fn() };
  await assert.rejects(
    db.init({ ow: { namespace: "sample-workspace" } }),
    (error) => {
      logDatabaseError(logger, error);
      assert.equal(error.name, "DbError");
      assert.equal(
        logger.error.mock.calls[0].arguments[1].message,
        error.message,
      );
      return true;
    },
  );
});

test("client cleanup errors do not hide a successful write", async (t) => {
  const insertOne = mock.fn(async () => ({}));
  const action = actionFor(t, {
    name: "create-product",
    collection: { insertOne },
    closeError: new Error("Untrusted cleanup detail"),
  });
  const response = await action.main({
    __ow_method: "post",
    supplierId: "acme",
    __ow_headers: { "content-type": "application/json" },
    sku: "A",
    product: { name: "Example", price: 2 },
  });
  assert.equal(response.statusCode, 201);
  assert.equal(insertOne.mock.callCount(), 1);
  assert.equal(action.close.mock.callCount(), 1);
  assert.deepEqual(action.logger.warn.mock.calls[0].arguments, [
    "Database client cleanup failed.",
  ]);
});

test("the database connection uses injected credentials and the configured region", async (t) => {
  const credentials = { clientId: "workspace-fixture" };
  const generate = t.mock.method(auth, "generateAccessToken", async () => ({
    access_token: "database-fixture-token",
  }));
  const client = {};
  const init = t.mock.method(db, "init", async () => ({
    connect: async () => client,
  }));
  assert.equal(
    await database.connectDatabase({
      __ims_oauth_s2s: credentials,
      __ims_env: "prod",
      __ow_headers: { authorization: "Bearer browser-fixture-token" },
    }),
    client,
  );
  assert.deepEqual(generate.mock.calls[0].arguments, [
    {
      __ims_oauth_s2s: credentials,
      __ims_env: "prod",
    },
  ]);
  assert.deepEqual(init.mock.calls[0].arguments, [
    {
      token: "database-fixture-token",
      region: "amer",
    },
  ]);
  await database.getDatabase({
    AIO_DB_REGION: "emea",
    __ims_oauth_s2s: credentials,
    __ims_env: "prod",
  });
  assert.equal(init.mock.calls[1].arguments[0].region, "emea");
});

test("a wrapped SDK error logs only sanitized diagnostics and returns its status with a generic body", async (t) => {
  const cause = dbError("Sanitized diagnostic", "request-123", 504);
  cause.headers = { authorization: "private-value" };
  const action = actionFor(t, {
    error: new Error("Unsafe wrapper detail", { cause }),
  });
  const response = await action.main(GET_PRODUCT);
  assert.equal(response.statusCode, 504);
  assert.deepEqual(response.body, DATABASE_ERROR);
  assert.equal(action.close.mock.callCount(), 1);
  assert.deepEqual(action.logger.error.mock.calls[0].arguments, [
    "Database operation failed",
    { code: 504, message: "Sanitized diagnostic", requestId: "request-123" },
  ]);
});

test("unknown action errors become generic 500 responses", async (t) => {
  const action = actionFor(t, {
    error: new Error("Unsafe credential details"),
  });
  const response = await action.main(GET_PRODUCT);
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.body, DATABASE_ERROR);
  assert.deepEqual(action.logger.error.mock.calls[0].arguments[1], {
    code: 500,
  });
});

test("a failed bulk feed preserves the SDK status without progress claims or retries", async (t) => {
  const bulkWrite = mock.fn(async () => {
    throw dbError("Conflict", "request-123", 409);
  });
  const action = actionFor(t, {
    collection: { bulkWrite },
    name: "batch-update-product",
  });
  const response = await action.main({
    __ow_method: "post",
    supplierId: "acme",
    __ow_headers: { "content-type": "application/json" },
    rows: Array.from({ length: 5 }, (_, index) => ({
      sku: `SKU-${index}`,
      name: "Sample",
      price: 10,
    })),
  });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.body, DATABASE_ERROR);
  assert.equal(bulkWrite.mock.callCount(), 1);
  assert.equal(bulkWrite.mock.calls[0].arguments[0].length, 5);
  assert.equal(action.close.mock.callCount(), 1);
});
