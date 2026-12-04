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
import constants from "../../lib/constants.js";

const { DB_STATUS, PROVISION_POLL_INTERVAL_MS, PROVISION_MAX_POLLS } =
  constants;

function isProvisioning(result) {
  return [DB_STATUS.REQUESTED, DB_STATUS.PROCESSING].includes(
    result.provisioning,
  );
}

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

export function createCatalogApi(actions) {
  // Use the CLI's direct web action URLs without rewriting their hosts.
  async function request(
    ims,
    method,
    action,
    signal,
    { query = {}, body } = {},
  ) {
    const actionUrl = actions[`supplier-catalog/${action}`];
    if (!actionUrl || !ims.token || !ims.org) {
      throw new Error(
        "Open the app through Experience Cloud Shell with the selected workspace's organization.",
      );
    }
    const url = new URL(actionUrl);
    if (
      url.protocol !== "https:" ||
      !/^[a-z0-9-]+\.(adobeio-static|adobeioruntime)\.net$/.test(
        url.hostname,
      ) ||
      url.pathname !== `/api/v1/web/supplier-catalog/${action}`
    ) {
      throw new Error(
        "The generated action URL is not an Adobe Runtime web action URL.",
      );
    }
    url.search = new URLSearchParams(
      Object.entries(query).filter(([, value]) => value !== undefined),
    ).toString();
    const response = await fetch(url.href, {
      method,
      redirect: "error",
      headers: {
        ...(body && { "Content-Type": "application/json" }),
        Authorization: `Bearer ${ims.token}`,
        "x-gw-ims-org-id": ims.org,
      },
      body: body && JSON.stringify(body),
      signal,
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error(
        `Catalog endpoint returned a non-JSON response (${response.status}). Check the action URL and logs.`,
      );
    }
    if (!response.ok) {
      throw new Error(
        result?.error || `Catalog request failed (${response.status}).`,
      );
    }
    return { method, path: `${url.pathname}${url.search}`, result };
  }

  async function initializeWorkspace(ims, _, signal) {
    let response = await request(ims, "POST", "initialize-workspace", signal);
    for (let poll = 0; isProvisioning(response.result); poll++) {
      if (poll >= PROVISION_MAX_POLLS) {
        throw new Error(
          "Database provisioning is still in progress. Retry initialization to resume checking; no completed work will be lost.",
        );
      }
      await waitForNextCheck(signal);
      const current = await request(ims, "GET", "workspace-status", signal);
      if (isProvisioning(current.result)) {
        response = { ...response, result: current.result };
      } else if (current.result.provisioning === DB_STATUS.PROVISIONED) {
        response = await request(ims, "POST", "initialize-workspace", signal);
      } else {
        throw new Error(
          "Database provisioning stopped before completion. Retry initialization; if it fails again, check workspace access with your administrator.",
        );
      }
    }
    return response;
  }

  return {
    getWorkspaceStatus: (ims, _, signal) =>
      request(ims, "GET", "workspace-status", signal),
    initializeWorkspace,
    listSuppliers: (ims, _, signal) =>
      request(ims, "GET", "list-suppliers", signal),
    listProducts: (ims, { supplierId, offset, reviewStatus }, signal) =>
      request(ims, "GET", "list-products", signal, {
        query: { supplierId, offset, reviewStatus },
      }),
    createProduct: (ims, { supplierId, sku, product }, signal) =>
      request(ims, "POST", "create-product", signal, {
        body: { supplierId, sku, product },
      }),
    getProduct: (ims, { supplierId, sku }, signal) =>
      request(ims, "GET", "get-product", signal, {
        query: { supplierId, sku },
      }),
    updateProduct: (ims, { supplierId, sku, product }, signal) =>
      request(ims, "PATCH", "update-product", signal, {
        body: { supplierId, sku, product },
      }),
    upsertProduct: (ims, { supplierId, sku, product }, signal) =>
      request(ims, "PUT", "upsert-product", signal, {
        body: { supplierId, sku, product },
      }),
    saveReview: (ims, { supplierId, sku, reviewStatus }, signal) =>
      request(ims, "PATCH", "save-review", signal, {
        body: { supplierId, sku, reviewStatus },
      }),
    deleteRejectedProduct: (ims, { supplierId, sku }, signal) =>
      request(ims, "DELETE", "delete-rejected-product", signal, {
        query: { supplierId, sku },
      }),
    importCatalog: (ims, { supplierId, rows }, signal) =>
      request(ims, "POST", "import-catalog", signal, {
        body: { supplierId, rows },
      }),
    batchUpdateProduct: (ims, { supplierId, rows }, signal) =>
      request(ims, "POST", "batch-update-product", signal, {
        body: { supplierId, rows },
      }),
    scanPending: (ims, { supplierId }, signal) =>
      request(ims, "GET", "scan-pending", signal, { query: { supplierId } }),
  };
}
