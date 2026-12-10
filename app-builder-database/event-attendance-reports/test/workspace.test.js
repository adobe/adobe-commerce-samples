/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const assert = require("node:assert/strict");
const test = require("node:test");

const {
  COLLECTION,
  CLEANUP_WARNINGS,
  PROVISIONING_STATUS,
} = require("../lib/constants");
const {
  initializeWorkspace,
  getProvisioningStatus,
} = require("../lib/workspace");

function createWorkspaceFixture(
  initialStatus = PROVISIONING_STATUS.PROVISIONED,
) {
  let provisioning = initialStatus;
  const calls = [];
  const collections = new Set();
  const collection = {
    createIndex: (_key, options) => {
      calls.push(options.name);
      return Promise.resolve();
    },
  };
  const client = {
    listCollections: () =>
      Promise.resolve([...collections].map((name) => ({ name }))),
    createCollection: (name) => {
      calls.push("createCollection");
      collections.add(name);
      return Promise.resolve();
    },
    collection: () => collection,
    close: () => {
      calls.push("close");
      return Promise.resolve();
    },
  };
  const database = {
    provisionStatus: () => {
      calls.push("status");
      return Promise.resolve({ status: provisioning });
    },
    provisionRequest: () => {
      calls.push("provision");
      provisioning = PROVISIONING_STATUS.REQUESTED;
      return Promise.resolve({ status: provisioning });
    },
    connect: () => {
      calls.push("connect");
      return Promise.resolve(client);
    },
  };
  return {
    database,
    client,
    collection,
    calls,
    collections,
    setStatus(value) {
      provisioning = value;
    },
  };
}

test("status is read-only for every known provisioning state", async (t) => {
  await Promise.all(
    Object.values(PROVISIONING_STATUS).map((state) =>
      t.test(state, async () => {
        const fixture = createWorkspaceFixture(state);
        assert.deepEqual(await getProvisioningStatus(fixture.database), {
          provisioning: state,
        });
        assert.deepEqual(fixture.calls, ["status"]);
      }),
    ),
  );
});

test("only a status 404 means absent; other errors and unknown states cannot trigger provisioning", async (t) => {
  const absent = createWorkspaceFixture();
  t.mock.method(absent.database, "provisionStatus", () =>
    Promise.reject(Object.assign(new Error("Absent"), { httpStatusCode: 404 })),
  );
  assert.deepEqual(await getProvisioningStatus(absent.database), {
    provisioning: PROVISIONING_STATUS.NOT_PROVISIONED,
  });
  assert.equal((await initializeWorkspace(absent.database)).initialized, false);
  assert.deepEqual(absent.calls, ["provision"]);
  await Promise.all(
    [401, 403, 429, 500].map((httpStatusCode) =>
      t.test(String(httpStatusCode), async (child) => {
        const fixture = createWorkspaceFixture();
        const error = Object.assign(new Error("Service failure"), {
          httpStatusCode,
        });
        child.mock.method(fixture.database, "provisionStatus", () =>
          Promise.reject(error),
        );
        await assert.rejects(
          initializeWorkspace(fixture.database),
          (failure) => failure === error,
        );
        assert.deepEqual(fixture.calls, []);
      }),
    ),
  );
  const unknown = createWorkspaceFixture("UNRECOGNIZED");
  await assert.rejects(initializeWorkspace(unknown.database), {
    statusCode: 503,
  });
  assert.deepEqual(unknown.calls, ["status"]);
});

test("missing and failed databases submit one request without connecting while pending", async (t) => {
  await Promise.all(
    ["NOT_PROVISIONED", "DELETED", "FAILED", "REJECTED"].map((state) =>
      t.test(state, async () => {
        const fixture = createWorkspaceFixture(state);
        const result = await initializeWorkspace(fixture.database);
        assert.equal(result.initialized, false);
        assert.equal(result.provisioning, PROVISIONING_STATUS.REQUESTED);
        assert.deepEqual(fixture.calls, ["status", "provision"]);
      }),
    ),
  );
});

test("pending initialization does not resubmit provisioning and resumes when ready", async (t) => {
  await Promise.all(
    ["REQUESTED", "PROCESSING"].map((state) =>
      t.test(state, async () => {
        const fixture = createWorkspaceFixture(state);
        assert.equal(
          (await initializeWorkspace(fixture.database)).initialized,
          false,
        );
        assert.deepEqual(fixture.calls, ["status"]);
        fixture.setStatus(PROVISIONING_STATUS.PROVISIONED);
        assert.equal(
          (await initializeWorkspace(fixture.database)).initialized,
          true,
        );
        assert.deepEqual(fixture.calls, [
          "status",
          "status",
          "connect",
          "createCollection",
          "unique_registration",
          "event_sessions",
          "close",
        ]);
      }),
    ),
  );
});

test("a lost provisioning response is recovered by checking status before retrying", async (t) => {
  const fixture = createWorkspaceFixture(PROVISIONING_STATUS.NOT_PROVISIONED);
  t.mock.method(fixture.database, "provisionRequest", () => {
    fixture.calls.push("provision");
    fixture.setStatus(PROVISIONING_STATUS.REQUESTED);
    return Promise.reject(new Error("Lost response"));
  });
  await assert.rejects(initializeWorkspace(fixture.database), {
    message: "Lost response",
  });
  assert.equal(
    (await initializeWorkspace(fixture.database)).initialized,
    false,
  );
  assert.deepEqual(fixture.calls, ["status", "provision", "status"]);
});

test("an immediately provisioned response continues collection setup", async (t) => {
  const fixture = createWorkspaceFixture(PROVISIONING_STATUS.NOT_PROVISIONED);
  t.mock.method(fixture.database, "provisionRequest", () =>
    Promise.resolve({ status: PROVISIONING_STATUS.PROVISIONED }),
  );
  assert.equal((await initializeWorkspace(fixture.database)).initialized, true);
  assert.equal(fixture.calls.at(-1), "close");
});

test("failed, rejected and unknown request responses stop without connecting", async (t) => {
  await Promise.all(
    ["FAILED", "REJECTED", "UNRECOGNIZED"].map((state) =>
      t.test(state, async (child) => {
        const fixture = createWorkspaceFixture(
          PROVISIONING_STATUS.NOT_PROVISIONED,
        );
        child.mock.method(fixture.database, "provisionRequest", () =>
          Promise.resolve({ status: state }),
        );
        await assert.rejects(initializeWorkspace(fixture.database), {
          statusCode: 503,
        });
        assert.deepEqual(fixture.calls, ["status"]);
      }),
    ),
  );
});

test("repeating setup recreates neither the collection nor lesson data", async () => {
  const fixture = createWorkspaceFixture();
  await initializeWorkspace(fixture.database);
  await initializeWorkspace(fixture.database);
  assert.equal(
    fixture.calls.filter((call) => call === "createCollection").length,
    1,
  );
  assert.equal(
    fixture.calls.filter((call) => call === "unique_registration").length,
    2,
  );
  assert.equal(
    fixture.calls.filter((call) => call === "event_sessions").length,
    2,
  );
  assert.equal(fixture.calls.filter((call) => call === "close").length, 2);
  assert.deepEqual([...fixture.collections], [COLLECTION]);
});

test("collection and index failures close the client and can be safely retried", async (t) => {
  await Promise.all(
    ["createCollection", "event_sessions"].map((step) =>
      t.test(step, async (child) => {
        const fixture = createWorkspaceFixture();
        const error = Object.assign(new Error("Setup interrupted"), {
          code: 48,
        });
        if (step === "createCollection") {
          child.mock.method(fixture.client, step, () => Promise.reject(error), {
            times: 1,
          });
        } else {
          let failed = false;
          child.mock.method(
            fixture.collection,
            "createIndex",
            (_key, options) => {
              if (options.name === step && !failed) {
                failed = true;
                return Promise.reject(error);
              }
              return Promise.resolve();
            },
          );
        }
        await assert.rejects(
          initializeWorkspace(fixture.database),
          (failure) => failure === error,
        );
        assert.equal(fixture.calls.at(-1), "close");
        assert.equal(
          (await initializeWorkspace(fixture.database)).initialized,
          true,
        );
        assert.equal(
          fixture.calls.filter((call) => call === "close").length,
          2,
        );
      }),
    ),
  );
});

test("a concurrent collection creation is ignored only after verifying it exists", async (t) => {
  const fixture = createWorkspaceFixture();
  t.mock.method(fixture.client, "createCollection", () => {
    fixture.collections.add(COLLECTION);
    return Promise.reject(new Error("Concurrent creation"));
  });
  assert.equal((await initializeWorkspace(fixture.database)).initialized, true);
});

test("cleanup failure does not hide success or the original index error", async (t) => {
  const warning = t.mock.method(console, "warn", () => undefined);
  const fixture = createWorkspaceFixture();
  t.mock.method(fixture.client, "close", () =>
    Promise.reject(new Error("Cleanup")),
  );
  assert.equal((await initializeWorkspace(fixture.database)).initialized, true);
  const error = new Error("Index conflict");
  t.mock.method(fixture.collection, "createIndex", () => Promise.reject(error));
  await assert.rejects(
    initializeWorkspace(fixture.database),
    (failure) => failure === error,
  );
  assert.deepEqual(
    warning.mock.calls.map((call) => call.arguments),
    [[CLEANUP_WARNINGS.DATABASE_CLOSE], [CLEANUP_WARNINGS.DATABASE_CLOSE]],
  );
});
