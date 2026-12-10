/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  initialWorkspaceState,
  workspaceReducer,
} from "../web-src/src/workspace-state.mjs";

function preparedState() {
  const pending = workspaceReducer(initialWorkspaceState, {
    type: "start",
    operation: "prepare",
  });
  return workspaceReducer(pending, { type: "complete", operation: "prepare" });
}

test("successful reset returns to ready and replaces preparation details with reset details", () => {
  const prepared = preparedState();
  assert.equal(prepared.completedOperation, "prepare");
  const pending = workspaceReducer(prepared, {
    type: "start",
    operation: "reset",
  });
  assert.equal(pending.phase, "resetting");
  assert.equal(pending.completedOperation, null);
  const complete = workspaceReducer(pending, {
    type: "complete",
    operation: "reset",
  });
  assert.equal(complete.phase, "ready");
  assert.equal(complete.completedOperation, "reset");
  assert.equal(
    workspaceReducer(complete, { type: "complete", operation: "request" }),
    complete,
  );
});

test("failed reset leaves preparation retryable and never reports a successful reset", () => {
  const pending = workspaceReducer(preparedState(), {
    type: "start",
    operation: "reset",
  });
  const failed = workspaceReducer(pending, {
    type: "fail",
    operation: "reset",
  });
  assert.equal(failed.phase, "unprepared");
  assert.equal(failed.completedOperation, null);
  const retry = workspaceReducer(failed, {
    type: "start",
    operation: "prepare",
  });
  assert.equal(
    workspaceReducer(retry, { type: "complete", operation: "prepare" }).phase,
    "ready",
  );
});

test("unrelated and stale completions cannot finish an active reset", () => {
  const pending = workspaceReducer(preparedState(), {
    type: "start",
    operation: "reset",
  });
  assert.equal(
    workspaceReducer(pending, { type: "complete", operation: "prepare" }),
    pending,
  );
  assert.equal(
    workspaceReducer(pending, { type: "complete", operation: "request" }),
    pending,
  );
});
