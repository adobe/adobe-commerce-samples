/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const assert = require("node:assert/strict");
const test = require("node:test");
const { HttpError, checkMethod, errorResponse } = require("../lib/validation");

test("unexpected errors return a generic 500 without leaking error details", (t) => {
  const log = t.mock.method(console, "error", () => undefined);
  const failures = [
    new Error("Private server details"),
    { statusCode: 400, message: "Untrusted error details" },
    null,
    undefined,
  ];
  for (const failure of failures) {
    assert.deepEqual(errorResponse(failure), {
      statusCode: 500,
      headers: { "Cache-Control": "no-store" },
      body: { error: "Internal Server Error" },
    });
  }
  assert.equal(log.mock.callCount(), failures.length);
  assert.ok(
    log.mock.calls.every(
      (call) =>
        call.arguments.length === 1 &&
        call.arguments[0] === "Attendance service request failed.",
    ),
  );
});

test("DbError preserves recognized HTTP error statuses without exposing database details", (t) => {
  t.mock.method(console, "error", () => undefined);
  for (const [statusCode, message] of [
    [400, "Bad Request"],
    [403, "Forbidden"],
    [404, "Not Found"],
    [409, "Conflict"],
    [429, "Too Many Requests"],
    [503, "Service Unavailable"],
  ]) {
    const failure = Object.assign(new Error("Private database details"), {
      name: "DbError",
      httpStatusCode: statusCode,
      requestId: "private-request-id",
    });
    assert.deepEqual(errorResponse(failure), {
      statusCode,
      headers: { "Cache-Control": "no-store" },
      body: { error: message },
    });
  }
});

test("DbError with no recognized HTTP error status falls back to 500", (t) => {
  t.mock.method(console, "error", () => undefined);
  for (const status of [undefined, null, "429", 200, 399, 499, 600, 400.5]) {
    const failure = Object.assign(new Error("Private database details"), {
      name: "DbError",
      httpStatusCode: status,
    });
    assert.deepEqual(errorResponse(failure), {
      statusCode: 500,
      headers: { "Cache-Control": "no-store" },
      body: { error: "Internal Server Error" },
    });
  }
});

test("explicit application errors retain their HTTP status and safe message", () => {
  for (const failure of [
    new HttpError("Invalid input."),
    new HttpError("Database provisioning is unavailable.", 503),
  ]) {
    assert.deepEqual(errorResponse(failure), {
      statusCode: failure.statusCode,
      headers: { "Cache-Control": "no-store" },
      body: { error: failure.message },
    });
  }
});

test("method rejection returns 405 with the required Allow header", () => {
  assert.throws(
    () => checkMethod({ __ow_method: "post" }, "GET"),
    (failure) => {
      assert.deepEqual(errorResponse(failure), {
        statusCode: 405,
        headers: { "Cache-Control": "no-store", Allow: "GET" },
        body: { error: "Use GET." },
      });
      return true;
    },
  );
});
