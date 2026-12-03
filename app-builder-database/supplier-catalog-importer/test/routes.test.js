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
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const yaml = require("js-yaml");
const database = require("../src/dx-excshell-1/lib/database");
const { readRequest } = require("../src/dx-excshell-1/lib/http");
const {
  explain,
  describeActivity,
} = require("../src/dx-excshell-1/web-src/src/tutorial/lessons");

const action = (name) =>
  require(`../src/dx-excshell-1/actions/${name}/index.js`).main;
const jsonHeaders = { "content-type": "application/json" };
const ORIGIN = "https://demo-stage.adobeio-static.net";
const ACTION_PATH = "/api/v1/web/supplier-catalog";
const ACTION_BASE = `${ORIGIN}${ACTION_PATH}`;
const ims = { token: "fixture-token", org: "fixture-org" };
const supplier = { supplierId: "acme" };
const identity = { ...supplier, sku: "A" };
const product = { name: "Example", price: 2 };
const productInput = { ...identity, product };
const reviewInput = { ...identity, reviewStatus: "approved" };
const feedInput = { ...supplier, rows: [{ sku: "A", ...product }] };
const cases = [
  [
    "workspace-status",
    "getWorkspaceStatus",
    "GET",
    undefined,
    200,
    "initialized",
    false,
  ],
  [
    "initialize-workspace",
    "initializeWorkspace",
    "POST",
    undefined,
    200,
    "seededProducts",
    9,
  ],
  ["list-suppliers", "listSuppliers", "GET", undefined, 200, "length", 0],
  [
    "list-products",
    "listProducts",
    "GET",
    { ...supplier, offset: 5, reviewStatus: "approved" },
    200,
    "length",
    1,
  ],
  ["create-product", "createProduct", "POST", productInput, 201, "sku", "A"],
  ["get-product", "getProduct", "GET", identity, 200, "sku", "A"],
  [
    "update-product",
    "updateProduct",
    "PATCH",
    productInput,
    200,
    "modifiedCount",
    1,
  ],
  [
    "upsert-product",
    "upsertProduct",
    "PUT",
    productInput,
    200,
    "upsertedCount",
    0,
  ],
  [
    "save-review",
    "saveReview",
    "PATCH",
    reviewInput,
    200,
    "reviewStatus",
    "approved",
  ],
  [
    "delete-rejected-product",
    "deleteRejectedProduct",
    "DELETE",
    identity,
    200,
    "deletedCount",
    1,
  ],
  [
    "import-catalog",
    "importCatalog",
    "POST",
    feedInput,
    200,
    "insertedCount",
    1,
  ],
  [
    "batch-update-product",
    "batchUpdateProduct",
    "POST",
    feedInput,
    200,
    "matchedCount",
    1,
  ],
  ["scan-pending", "scanPending", "GET", supplier, 200, "pendingCount", 0],
];

test("the manifest deploys only the independently secured catalog actions", () => {
  const manifest = path.join(__dirname, "../src/dx-excshell-1/ext.config.yaml");
  const pkg = yaml.load(readFileSync(manifest, "utf8")).runtimeManifest
    .packages["supplier-catalog"];
  assert.equal(pkg.apis, undefined);
  assert.equal(Object.keys(pkg.actions).length, cases.length);
  for (const [name] of cases) {
    const config = pkg.actions[name];
    assert.equal(config.function, `actions/${name}/index.js`);
    assert.equal(config.web, "yes");
    assert.deepEqual(config.inputs, { AIO_DB_REGION: "$AIO_DB_REGION" });
    assert.equal(config.annotations["require-adobe-auth"], true);
    assert.equal(config.annotations["include-ims-credentials"], true);
  }
});

// Model the HTTP metadata supplied by Runtime for a direct action URL.
function requestParams(url, { method, body }) {
  const parsed = new URL(url);
  return {
    __ow_method: method.toLowerCase(),
    __ow_path: "",
    __ow_headers: body ? jsonHeaders : {},
    AIO_DB_REGION: "amer",
    __ims_oauth_s2s: {},
    __ims_env: "prod",
    ...Object.fromEntries(parsed.searchParams),
    ...(body && JSON.parse(body)),
  };
}

test("the browser accepts generated HTTPS action URLs regardless of hostname", async (t) => {
  const { createCatalogApi } = await import(
    "../src/dx-excshell-1/web-src/src/api.mjs"
  );
  const fetchRequest = t.mock.method(globalThis, "fetch", async () =>
    Response.json([]),
  );
  const signal = new AbortController().signal;
  const apiFor = (url) =>
    createCatalogApi({ "supplier-catalog/list-suppliers": url });
  for (const origin of [
    "https://demo-stage.adobeio-static.net",
    "https://demo-stage.adobeioruntime.net",
    "https://localhost:9080",
    "https://127.0.0.1:9080",
    "https://custom-runtime.invalid",
  ]) {
    const actionUrl = `${origin}${ACTION_PATH}/list-suppliers`;
    await apiFor(actionUrl).listSuppliers(ims, {}, signal);
    const [url, options] = fetchRequest.mock.calls.at(-1).arguments;
    assert.equal(url, actionUrl);
    assert.equal(options.headers.Authorization, "Bearer fixture-token");
    assert.equal(options.headers["x-gw-ims-org-id"], "fixture-org");
    assert.equal(options.signal, signal);
    assert.equal(options.redirect, "error");
  }
  for (const origin of [
    "http://localhost:9080",
    "http://demo-stage.adobeioruntime.net",
  ]) {
    await assert.rejects(
      apiFor(`${origin}${ACTION_PATH}/list-suppliers`).listSuppliers(ims),
      /HTTPS web action URL/,
    );
  }
  await assert.rejects(
    apiFor(`${ACTION_BASE}/create-product`).listSuppliers(ims),
    /HTTPS web action URL/,
  );
  assert.equal(fetchRequest.mock.callCount(), 5);
});

test("all named browser methods call the corresponding action with the expected parameters", async (t) => {
  const { createCatalogApi } = await import(
    "../src/dx-excshell-1/web-src/src/api.mjs"
  );
  const api = createCatalogApi(
    Object.fromEntries(
      cases.map(([name]) => [
        `supplier-catalog/${name}`,
        `${ACTION_BASE}/${name}`,
      ]),
    ),
  );
  const saved = { supplierId: "acme", sku: "A", reviewStatus: "approved" };
  const cursor = {
    sort: () => cursor,
    project: () => cursor,
    skip: () => cursor,
    limit: () => cursor,
    batchSize: () => cursor,
    toArray: async () => [saved],
    close: async () => {},
    async *[Symbol.asyncIterator]() {},
  };
  let closed = 0;
  const connect = t.mock.method(database, "connectDatabase", async () => ({
    listCollections: async () => [],
    createCollection: async () => {},
    collection: () => ({
      createIndex: async () => {},
      insertOne: async () => {},
      findOne: async () => saved,
      find: () => cursor,
      updateOne: async () => ({
        matchedCount: 1,
        modifiedCount: 1,
        upsertedCount: 0,
      }),
      findOneAndUpdate: async () => saved,
      deleteOne: async () => ({ deletedCount: 1 }),
      insertMany: async (rows) => ({ insertedCount: rows.length }),
      bulkWrite: async () => ({ matchedCount: 1 }),
      countDocuments: async () => 0,
    }),
    close: async () => {
      closed++;
    },
  }));
  t.mock.method(database, "getDatabase", async () => ({
    provisionStatus: async () => ({ status: "PROVISIONED" }),
    connect: () => connect(),
  }));
  const fetchRequest = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  );
  for (const [
    name,
    apiMethod,
    method,
    input,
    status,
    property,
    expected,
  ] of cases) {
    const query = method === "GET" || method === "DELETE";
    await api[apiMethod](ims, { ...input, operation: "not-sent" });
    const [url, options] = fetchRequest.mock.calls.at(-1).arguments;
    const expectedQuery =
      query && input ? `?${new URLSearchParams(input)}` : "";
    assert.equal(url, `${ACTION_BASE}/${name}${expectedQuery}`, name);
    assert.equal(options.method, method, name);
    assert.deepEqual(
      options.body && JSON.parse(options.body),
      query ? undefined : input,
      name,
    );
    const response = await action(name)(requestParams(url, options));
    assert.equal(response.statusCode, status, name);
    assert.equal(response.body[property], expected, name);
    assert.equal(response.headers["Cache-Control"], "no-store");
    if (name === "create-product") {
      assert.equal(response.headers.Location, undefined);
    }
  }
  assert.equal(closed, cases.length);
});

test("pending provisioning is reported as an accepted initialization, not a completed one", async (t) => {
  t.mock.method(database, "getDatabase", async () => ({
    provisionStatus: async () => ({ status: "REQUESTED" }),
  }));
  const status = await action("workspace-status")({ __ow_method: "get" });
  const initialize = await action("initialize-workspace")({
    __ow_method: "post",
  });
  assert.equal(status.statusCode, 200);
  assert.equal(initialize.statusCode, 202);
  assert.deepEqual(initialize.body, status.body);
  assert.equal(status.body.initialized, false);
  assert.equal(status.body.provisioning, "REQUESTED");
  assert.equal(initialize.headers["Cache-Control"], "no-store");
});

test("actions reject malformed HTTP requests and unsafe inputs before connecting", async (t) => {
  const connect = t.mock.method(database, "connectDatabase", async () =>
    assert.fail("Invalid requests must not connect"),
  );
  const list = action("list-products");
  const query = { __ow_method: "get", ...supplier };
  assert.equal((await list(null)).statusCode, 400);
  assert.equal(
    (await list({ ...query, __ow_path: "/unexpected-suffix" })).statusCode,
    404,
  );
  const wrongMethod = await list({ ...query, __ow_method: "post" });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.Allow, "GET");
  for (const input of [
    { offset: "-1" },
    { offset: "10001" },
    { offset: "1.5" },
    { reviewStatus: { $ne: null } },
    { supplierId: { $ne: null } },
  ]) {
    assert.equal((await list({ ...query, ...input })).statusCode, 400);
  }
  const update = action("update-product");
  const patch = { __ow_method: "patch", ...productInput };
  assert.equal((await update(patch)).statusCode, 415);
  assert.equal(
    (
      await update({
        ...patch,
        __ow_headers: jsonHeaders,
        __ow_body: "non-object body",
      })
    ).statusCode,
    400,
  );

  const importCatalog = action("import-catalog");
  const feed = {
    __ow_method: "post",
    ...feedInput,
    __ow_headers: jsonHeaders,
  };
  assert.equal((await importCatalog({ ...feed, rows: [] })).statusCode, 400);
  const oversized = [{ ...feed.rows[0], name: "x".repeat(512 * 1024) }];
  assert.equal(
    (await importCatalog({ ...feed, rows: oversized })).statusCode,
    413,
  );
  assert.equal(connect.mock.callCount(), 0);
});

test("requests ignore undeclared parameters and copy only required and optional inputs", () => {
  const extras = {
    filter: { $where: "ignored" },
    operation: "ignored",
    __unexpected: true,
    AIO_DB_REGION: "amer",
  };
  assert.deepEqual(
    readRequest(
      { __ow_method: "get", ...supplier, offset: "5", ...extras },
      "GET",
      { query: ["supplierId"], optional: ["offset", "reviewStatus"] },
    ),
    { ...supplier, offset: "5" },
  );
  assert.deepEqual(
    readRequest(
      {
        __ow_method: "post",
        __ow_headers: jsonHeaders,
        ...productInput,
        ...extras,
      },
      "POST",
      { body: ["supplierId", "sku", "product"] },
    ),
    productInput,
  );
});

test("every action rejects missing required parameters before connecting", async (t) => {
  const connect = t.mock.method(database, "connectDatabase", async () =>
    assert.fail("Missing required parameters must not connect"),
  );
  for (const [name, , method, input] of cases) {
    const requiredNames = Object.keys(input || {}).filter(
      (key) => name !== "list-products" || key === "supplierId",
    );
    for (const missing of requiredNames) {
      const params = {
        __ow_method: method.toLowerCase(),
        __ow_headers: jsonHeaders,
        ...input,
      };
      delete params[missing];
      const response = await action(name)(params);
      assert.equal(response.statusCode, 400, `${name}: ${missing}`);
      assert.equal(response.body.error, `${missing} is required.`);
    }
  }
  assert.equal(connect.mock.callCount(), 0);
});

test("JSON requests accept media type parameters and reject missing or invalid content types", () => {
  const readUpdate = (contentType, product) =>
    readRequest(
      {
        __ow_method: "patch",
        ...identity,
        product,
        __ow_headers: { "content-type": contentType },
      },
      "PATCH",
      { body: ["supplierId", "sku", "product"] },
    );
  assert.deepEqual(
    readUpdate(" Application/JSON ; charset=utf-8", product),
    productInput,
  );
  for (const type of [undefined, ["application/json"], "application/jsonp"]) {
    assert.throws(() => readUpdate(type, product), { statusCode: 415 });
  }
  assert.throws(() => readUpdate("application/json", null), {
    statusCode: 400,
    message: "product is required.",
  });
});

test("upsert returns 201 without a Location header when it inserts", async (t) => {
  t.mock.method(database, "connectDatabase", async () => ({
    collection: () => ({ updateOne: async () => ({ upsertedCount: 1 }) }),
    close: async () => {},
  }));
  const url = `${ACTION_BASE}/upsert-product`;
  const params = requestParams(url, {
    method: "PUT",
    body: JSON.stringify(productInput),
  });
  const created = await action("upsert-product")(params);
  assert.equal(created.statusCode, 201);
  assert.equal(created.headers.Location, undefined);
});

test("activity labels distinguish paging, supplier switches, and saved results", () => {
  const list = {
    request: { operation: "list", ...supplier, offset: 5 },
    result: [],
    supplierName: "Acme",
  };
  assert.match(describeActivity(list), /\bpage 2\b/i);
  const switched = describeActivity({ ...list, switchedSupplier: true });
  assert.match(switched, /\bAcme\b/);
  assert.doesNotMatch(switched, /\bpage 2\b/i);
  assert.match(
    describeActivity({
      request: {
        operation: "save-review",
        ...identity,
        reviewStatus: "pending",
      },
      result: { reviewStatus: "approved" },
      supplierName: "Acme",
    }),
    /\bapproved\b/i,
  );
});

test("tutorials still describe every operation without changing returned data", () => {
  const results = {
    status: { initialized: false, suppliers: [] },
    suppliers: [],
    initialize: { alreadyInitialized: true },
    create: { sku: "A" },
    get: { sku: "A" },
    list: [],
    update: { matchedCount: 1 },
    upsert: { upsertedCount: 1 },
    "save-review": { reviewStatus: "approved" },
    "delete-rejected": { deletedCount: 1 },
    "initial-import": { insertedCount: 5 },
    "batch-update-product": { matchedCount: 1, modifiedCount: 1 },
    "scan-pending": { pendingCount: 0, preview: [], previewLimit: 5 },
  };
  for (const [operation, result] of Object.entries(results)) {
    const snapshot = structuredClone(result);
    const lesson = explain(
      {
        operation,
        supplierId: "acme",
        sku: "A",
        offset: 0,
        reviewStatus: "approved",
      },
      result,
    );
    assert.ok(lesson.title && lesson.note && lesson.code, operation);
    assert.doesNotMatch(lesson.code, /undefined/, operation);
    if (operation === "initialize") {
      assert.match(lesson.code, /seed writes were not repeated/);
    }
    assert.deepEqual(result, snapshot, operation);
  }
});
