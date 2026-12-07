/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const assert = require("node:assert/strict");
const test = require("node:test");
const { closeResource } = require("../lib/cleanup");
const { CLEANUP_WARNINGS } = require("../lib/constants");

test("resource cleanup closes once and skips resources that were never opened", async (t) => {
  const warning = t.mock.method(console, "warn", () => undefined);
  const resource = {
    close: t.mock.fn(() => Promise.resolve()),
  };
  await closeResource(resource);
  await closeResource(undefined);
  assert.equal(resource.close.mock.callCount(), 1);
  assert.equal(warning.mock.callCount(), 0);
});

test("synchronous and asynchronous close failures log only the safe constant", async (t) => {
  const warning = t.mock.method(console, "warn", () => undefined);
  const failure = new Error("Private connection details must not be logged");
  await closeResource({
    close() {
      throw failure;
    },
  });
  await closeResource({ close: () => Promise.reject(failure) });
  assert.deepEqual(
    warning.mock.calls.map((call) => call.arguments),
    [[CLEANUP_WARNINGS.DATABASE_CLOSE], [CLEANUP_WARNINGS.DATABASE_CLOSE]],
  );
});
