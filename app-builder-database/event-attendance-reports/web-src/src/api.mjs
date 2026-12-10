/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
import constants from "../../lib/constants.js";

const { PROVISIONING_STATUS, PROVISION_POLL_INTERVAL_MS, PROVISION_MAX_POLLS } =
  constants;

function waitForNextCheck(signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, PROVISION_POLL_INTERVAL_MS);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export function createApi(context, actions) {
  async function request(action, { method = "GET", body, query, signal }) {
    signal?.throwIfAborted();
    const actionUrl = actions[`attendance/${action}`];
    if (!(actionUrl && context.token && context.org)) {
      throw new Error(
        "Open the deployed app through Experience Cloud with your workspace's organization.",
      );
    }
    const url = new URL(actionUrl);
    if (query) {
      url.search = new URLSearchParams(query).toString();
    }
    const response = await fetch(url, {
      method,
      headers: {
        ...(body && { "Content-Type": "application/json" }),
        Authorization: `Bearer ${context.token}`,
        "x-gw-ims-org-id": context.org,
      },
      body: body && JSON.stringify(body),
      signal,
    });
    let result;
    try {
      result = await response.json();
    } catch (cause) {
      throw new Error(
        `Action returned a non-JSON response (${response.status}). Check the deployment and action logs.`,
        { cause },
      );
    }
    if (!response.ok) {
      throw new Error(result.error || `Request failed (${response.status}).`);
    }
    return result;
  }

  async function waitForInitialization(result, signal, remainingPolls) {
    if (
      result.initialized &&
      result.provisioning === PROVISIONING_STATUS.PROVISIONED
    ) {
      return result;
    }
    if (
      ![PROVISIONING_STATUS.REQUESTED, PROVISIONING_STATUS.PROCESSING].includes(
        result.provisioning,
      )
    ) {
      throw new Error(
        "Database provisioning stopped before completion. Retry initialization; if it fails again, check workspace access with your administrator.",
      );
    }
    if (remainingPolls === 0) {
      throw new Error(
        "Database provisioning is still in progress. Retry initialization to resume; completed work will not be lost.",
      );
    }
    await waitForNextCheck(signal);
    const current = await request("provisioning-status", { signal });
    const next =
      current.provisioning === PROVISIONING_STATUS.PROVISIONED
        ? await request("initialize", { method: "POST", signal })
        : current;
    return waitForInitialization(next, signal, remainingPolls - 1);
  }

  return {
    initialize: async (_input, signal) =>
      waitForInitialization(
        await request("initialize", { method: "POST", signal }),
        signal,
        PROVISION_MAX_POLLS,
      ),
    provisioningStatus: (_input, signal) =>
      request("provisioning-status", { signal }),
    reset: (_input, signal) =>
      request("reset", { method: "POST", body: { confirm: true }, signal }),
    events: (_input, signal) => request("events", { signal }),
    inspect: ({ event, page = 1 }, signal) =>
      request("inspect", { query: { event, page }, signal }),
    report: ({ event, insight }, signal) =>
      request("report", { query: { event, insight }, signal }),
    generateData: ({ event, size }, signal) =>
      request("generate-data", {
        method: "POST",
        body: { event, size },
        signal,
      }),
    export: ({ event, type }, signal) =>
      request("export", { method: "POST", body: { event, type }, signal }),
  };
}
