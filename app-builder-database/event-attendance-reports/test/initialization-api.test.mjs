/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import constants from "../lib/constants.js";
import { createApi } from "../web-src/src/api.mjs";

const { PROVISION_POLL_INTERVAL_MS, PROVISION_MAX_POLLS } = constants;
const STOPPED_MESSAGE = /stopped before completion/;
const ACCESS_MESSAGE = /Check workspace access/;
const PENDING_MESSAGE = /still in progress/;
const context = { token: "fixture-token", org: "fixture-org" };
const actions = Object.fromEntries(
  [
    "initialize",
    "provisioning-status",
    "inspect",
    "report",
    "generate-data",
    "export",
    "events",
    "reset",
  ].map((name) => [
    `attendance/${name}`,
    `https://fixture.adobeio-static.net/api/v1/web/attendance/${name}`,
  ]),
);
const ready = { initialized: true, provisioning: "PROVISIONED" };

function createApiFixture(t, responses) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  t.mock.method(globalThis, "fetch", (url, options) => {
    const action = url.pathname.split("/").at(-1);
    calls.push({ action, url: url.href, ...options });
    const result = responses.shift();
    assert.ok(result, `Unexpected request: ${action}`);
    return Promise.resolve({
      ok: !result.error,
      status: result.error ? 503 : 200,
      json: () => Promise.resolve(result),
    });
  });
  return { api: createApi(context, actions), calls };
}

async function advancePolling(t, count = 1) {
  t.mock.timers.tick(PROVISION_POLL_INTERVAL_MS);
  await setImmediate();
  if (count > 1) {
    return advancePolling(t, count - 1);
  }
}

test("initialization polls read-only status and resumes setup only when provisioned", async (t) => {
  const fixture = createApiFixture(t, [
    { provisioning: "REQUESTED" },
    { provisioning: "PROCESSING" },
    { provisioning: "PROVISIONED" },
    ready,
  ]);
  const result = fixture.api.initialize();
  await setImmediate();
  await advancePolling(t, 2);
  assert.deepEqual(await result, ready);
  assert.deepEqual(
    fixture.calls.map(({ action, method }) => `${method} ${action}`),
    [
      "POST initialize",
      "GET provisioning-status",
      "GET provisioning-status",
      "POST initialize",
    ],
  );
  assert.ok(
    fixture.calls.every(
      ({ headers }) =>
        headers.Authorization === "Bearer fixture-token" &&
        headers["x-gw-ims-org-id"] === "fixture-org",
    ),
  );
});

test("an already-ready database needs no polling", async (t) => {
  const fixture = createApiFixture(t, [ready]);
  assert.deepEqual(await fixture.api.initialize(), ready);
  assert.equal(fixture.calls.length, 1);
});

test("existing lesson methods retain their named actions and request parameters", async (t) => {
  const fixture = createApiFixture(
    t,
    Array.from({ length: 6 }, () => ({ message: "Done" })),
  );
  const event = "Team Conference";
  await Promise.all([
    fixture.api.inspect({ event, page: 2 }),
    fixture.api.report({ event, insight: "sessions" }),
    fixture.api.generateData({ event, size: 15 }),
    fixture.api.export({ event, type: "summary" }),
    fixture.api.events(),
    fixture.api.reset(),
  ]);
  assert.deepEqual(
    fixture.calls.map(({ action, method }) => `${method} ${action}`),
    [
      "GET inspect",
      "GET report",
      "POST generate-data",
      "POST export",
      "GET events",
      "POST reset",
    ],
  );
  assert.equal(new URL(fixture.calls[0].url).searchParams.get("event"), event);
  assert.equal(new URL(fixture.calls[0].url).searchParams.get("page"), "2");
  assert.equal(
    new URL(fixture.calls[1].url).searchParams.get("insight"),
    "sessions",
  );
  assert.deepEqual(
    fixture.calls
      .filter(({ body }) => body)
      .map(({ body }) => JSON.parse(body)),
    [{ event, size: 15 }, { event, type: "summary" }, { confirm: true }],
  );
});

test("failed provisioning stops polling without submitting another request", async (t) => {
  const fixture = createApiFixture(t, [
    { provisioning: "REQUESTED" },
    { provisioning: "FAILED" },
  ]);
  const result = assert.rejects(fixture.api.initialize(), STOPPED_MESSAGE);
  await setImmediate();
  await advancePolling(t);
  await result;
  assert.deepEqual(
    fixture.calls.map(({ action }) => action),
    ["initialize", "provisioning-status"],
  );
});

test("a status error is shown without automatically retrying initialization", async (t) => {
  const fixture = createApiFixture(t, [
    { provisioning: "PROCESSING" },
    { error: "Check workspace access." },
  ]);
  const result = assert.rejects(fixture.api.initialize(), ACCESS_MESSAGE);
  await setImmediate();
  await advancePolling(t);
  await result;
  assert.equal(fixture.calls.length, 2);
});

test("cancelling while waiting prevents further status or initialization requests", async (t) => {
  const fixture = createApiFixture(t, [{ provisioning: "REQUESTED" }]);
  const controller = new AbortController();
  const result = assert.rejects(fixture.api.initialize({}, controller.signal), {
    name: "AbortError",
  });
  await setImmediate();
  controller.abort();
  await result;
  await advancePolling(t);
  assert.equal(fixture.calls.length, 1);
});

test("an already-cancelled initialization makes no requests", async (t) => {
  const fixture = createApiFixture(t, []);
  await assert.rejects(fixture.api.initialize({}, AbortSignal.abort()), {
    name: "AbortError",
  });
  assert.equal(fixture.calls.length, 0);
});

test("polling is bounded and an explicit retry can resume later", async (t) => {
  const responses = Array.from({ length: PROVISION_MAX_POLLS + 1 }, () => ({
    provisioning: "PROCESSING",
  }));
  responses.push(ready);
  const fixture = createApiFixture(t, responses);
  const result = assert.rejects(fixture.api.initialize(), PENDING_MESSAGE);
  await setImmediate();
  await advancePolling(t, PROVISION_MAX_POLLS);
  await result;
  assert.equal(fixture.calls.length, PROVISION_MAX_POLLS + 1);
  assert.equal(
    fixture.calls.filter(({ action }) => action === "initialize").length,
    1,
  );
  assert.deepEqual(await fixture.api.initialize(), ready);
});
