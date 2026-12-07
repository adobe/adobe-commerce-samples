/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
export const initialWorkspaceState = {
  phase: "unprepared",
  completedOperation: null,
};

export function workspaceReducer(state, action) {
  if (!["prepare", "reset"].includes(action.operation)) {
    return state;
  }
  const pendingPhase = action.operation === "reset" ? "resetting" : "preparing";
  if (action.type === "start") {
    return { phase: pendingPhase, completedOperation: null };
  }
  if (state.phase !== pendingPhase) {
    return state;
  }
  if (action.type === "complete") {
    return { phase: "ready", completedOperation: action.operation };
  }
  return action.type === "fail" ? initialWorkspaceState : state;
}
