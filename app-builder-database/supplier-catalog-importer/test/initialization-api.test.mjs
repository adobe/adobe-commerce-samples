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
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createCatalogApi } from "../src/dx-excshell-1/web-src/src/api.mjs";
import constants from "../src/dx-excshell-1/lib/constants.js";

const { PROVISION_POLL_INTERVAL_MS, PROVISION_MAX_POLLS } = constants;
const ims = { token: "fixture-token", org: "fixture-org" };
const pending = {
  initialized: false,
  provisioning: "REQUESTED",
  suppliers: [],
};
const complete = {
  initialized: true,
  provisioning: "PROVISIONED",
  suppliers: [{ supplierId: "acme" }],
  seededProducts: 9,
};

function pollingApi(t, results) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([options.method, new URL(url).pathname.split("/").at(-1)]);
    const result = results.length > 1 ? results.shift() : results[0];
    return Response.json(result, {
      status: options.method === "POST" && !result.initialized ? 202 : 200,
    });
  });
  const api = createCatalogApi(
    Object.fromEntries(
      ["initialize-workspace", "workspace-status"].map((action) => [
        `supplier-catalog/${action}`,
        `https://demo-stage.adobeio-static.net/api/v1/web/supplier-catalog/${action}`,
      ]),
    ),
  );
  return { api, calls };
}

test("pending initialization polls read-only status and resumes seeding only when provisioned", async (t) => {
  const { api, calls } = pollingApi(t, [
    pending,
    { ...pending, provisioning: "PROCESSING" },
    { ...pending, provisioning: "PROVISIONED" },
    complete,
  ]);
  const result = api.initializeWorkspace(ims);
  await setImmediate();
  assert.deepEqual(calls, [["POST", "initialize-workspace"]]);
  t.mock.timers.tick(PROVISION_POLL_INTERVAL_MS);
  await setImmediate();
  assert.equal(calls.length, 2);
  t.mock.timers.tick(PROVISION_POLL_INTERVAL_MS);
  const response = await result;
  assert.deepEqual(response.result, complete);
  assert.equal(response.method, "POST");
  assert.deepEqual(calls, [
    ["POST", "initialize-workspace"],
    ["GET", "workspace-status"],
    ["GET", "workspace-status"],
    ["POST", "initialize-workspace"],
  ]);
});

test("provisioning failures stop polling instead of automatically submitting another request", async (t) => {
  const { api, calls } = pollingApi(t, [
    pending,
    { ...pending, provisioning: "FAILED" },
  ]);
  const result = assert.rejects(
    api.initializeWorkspace(ims),
    /stopped before completion/,
  );
  await setImmediate();
  t.mock.timers.tick(PROVISION_POLL_INTERVAL_MS);
  await result;
  assert.deepEqual(calls, [
    ["POST", "initialize-workspace"],
    ["GET", "workspace-status"],
  ]);
});

test("leaving the page cancels a pending polling delay without another request", async (t) => {
  const { api, calls } = pollingApi(t, [pending]);
  const controller = new AbortController();
  const result = assert.rejects(
    api.initializeWorkspace(ims, undefined, controller.signal),
    { name: "AbortError" },
  );
  await setImmediate();
  controller.abort();
  await result;
  t.mock.timers.tick(PROVISION_POLL_INTERVAL_MS);
  assert.equal(calls.length, 1);
});

test("polling is bounded and a later explicit retry resumes without losing work", async (t) => {
  const { api, calls } = pollingApi(t, [pending]);
  const result = assert.rejects(
    api.initializeWorkspace(ims),
    /still in progress/,
  );
  await setImmediate();
  for (let poll = 0; poll < PROVISION_MAX_POLLS; poll++) {
    t.mock.timers.tick(PROVISION_POLL_INTERVAL_MS);
    await setImmediate();
  }
  await result;
  assert.equal(calls.length, PROVISION_MAX_POLLS + 1);
  assert.equal(calls.filter(([method]) => method === "POST").length, 1);
  t.mock.method(globalThis, "fetch", async () => Response.json(complete));
  assert.deepEqual((await api.initializeWorkspace(ims)).result, complete);
});
