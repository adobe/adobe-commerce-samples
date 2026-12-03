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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const MUTATIONS = [
  "create",
  "update",
  "save-review",
  "delete-rejected",
  "initial-import",
  "batch-update-product",
];
const EMPTY_PRODUCT = { sku: "", name: "", price: 0, reviewStatus: "pending" };
const INITIAL_STATE = {
  initialized: null,
  checkingWorkspace: true,
  suppliers: [],
  supplierId: "acme",
  products: [],
  product: EMPTY_PRODUCT,
  saved: null,
  offset: 0,
  busy: false,
  error: "",
  notice: "",
  history: [],
  scan: null,
};

// Manage requests and catalog state; tutorial examples are generated separately from this hook.
export default function useWorkbench(ims, api) {
  const [state, setState] = useState(INITIAL_STATE);
  const [attempt, setAttempt] = useState(0);
  const active = useRef(null);
  const currentIms = useRef(ims);
  currentIms.current = ims;
  const ready = Boolean(ims.token && ims.org);
  const session = useMemo(
    () => ({ ready, org: ims.org, attempt }),
    [ready, ims.org, attempt],
  );

  const update = useCallback(
    (changes) => setState((current) => ({ ...current, ...changes })),
    [],
  );

  // Capture only the request and result, never Shell credentials, for the activity history.
  const send = useCallback(async (call, request, signal) => {
    const response = await call(currentIms.current, request, signal);
    signal.throwIfAborted();
    return { ...response, operation: request.operation, request };
  }, []);

  // Load saved readiness without repeating setup or restarting on token-only Shell updates.
  useEffect(() => {
    if (!session.ready) {
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    update({ checkingWorkspace: true, error: "", busy: true });

    // Load the first supplier's catalog only after the workspace reports that seeding is complete.
    async function openWorkspace() {
      try {
        const { result } = await send(
          api.getWorkspaceStatus,
          { operation: "status" },
          controller.signal,
        );
        update({
          initialized: result.initialized,
          suppliers: result.suppliers,
        });
        if (result.initialized) {
          const supplierId = result.suppliers[0].supplierId;
          const page = await send(
            api.listProducts,
            { operation: "list", supplierId, offset: 0 },
            controller.signal,
          );
          update({
            supplierId,
            products: page.result,
            product: page.result[0] || EMPTY_PRODUCT,
          });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          update({ error: error.message });
        }
      } finally {
        if (!controller.signal.aborted) {
          update({ checkingWorkspace: false, busy: false });
          active.current = null;
        }
      }
    }
    openWorkspace();
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [api, session, send, update]);

  // Apply confirmed results before follow-up reads, so refresh failures cannot hide saved writes.
  function applyResult({ operation, supplierId, sku, offset = 0 }, result) {
    switch (operation) {
      case "initialize":
        update({
          initialized: result.initialized,
          suppliers: result.suppliers,
        });
        break;
      case "list":
        update({ products: result, offset });
        if (supplierId !== state.supplierId) {
          update({
            supplierId,
            product: result[0] || EMPTY_PRODUCT,
            saved: null,
            scan: null,
          });
        }
        break;
      case "get":
      case "create":
      case "save-review":
        update({ product: result, saved: result });
        break;
      case "delete-rejected":
        update({
          product: EMPTY_PRODUCT,
          products: state.products.filter((product) => product.sku !== sku),
        });
        break;
      case "scan-pending":
        update({ scan: result });
        break;
    }
  }

  // Refresh only the data affected by a write and retain each successful follow-up request.
  async function refreshAfter(request, result, signal, followUps) {
    const initializing = request.operation === "initialize";
    if (!initializing && !MUTATIONS.includes(request.operation)) {
      return;
    }
    const supplierId = initializing
      ? result.suppliers[0].supplierId
      : request.supplierId;
    const page = await send(
      api.listProducts,
      { operation: "list", supplierId, offset: 0 },
      signal,
    );
    followUps.push(page);
    update({ products: page.result, offset: 0 });
    if (initializing || request.operation === "delete-rejected") {
      update({ supplierId, product: page.result[0] || EMPTY_PRODUCT });
    }
    if (request.operation === "update") {
      const detail = await send(
        api.getProduct,
        { operation: "get", supplierId, sku: request.sku },
        signal,
      );
      followUps.push(detail);
      update({ product: detail.result, saved: detail.result });
    }
    update({
      notice: initializing
        ? result.alreadyInitialized
          ? "Workspace already initialized. Your edits were preserved."
          : `${result.suppliers.length} suppliers and ${result.seededProducts} products are ready. Select any action to start learning.`
        : "Changes saved to the database. The catalog has been refreshed.",
    });
  }

  // Run a single user action, distinguishing a failed write from a failed subsequent refresh.
  async function perform(call, request) {
    if (active.current) {
      return;
    }
    const { operation } = request;
    const controller = new AbortController();
    active.current = controller;
    update({ busy: true, error: "", notice: "" });
    if (MUTATIONS.includes(operation)) {
      // Failed writes may still commit records, invalidating read-only snapshots.
      update({ scan: null, saved: null });
    }
    const id = crypto.randomUUID();
    const followUps = [];
    let response;
    try {
      response = await send(call, request, controller.signal);
      const entry = {
        ...response,
        id,
        followUps: [],
        supplierName:
          state.suppliers.find(
            (supplier) => supplier.supplierId === request.supplierId,
          )?.name || request.supplierId,
        switchedSupplier:
          operation === "list" && request.supplierId !== state.supplierId,
      };
      setState((current) => ({
        ...current,
        history: [entry, ...current.history].slice(0, 8),
      }));
      applyResult(request, response.result);
      await refreshAfter(
        request,
        response.result,
        controller.signal,
        followUps,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        update({
          error: response
            ? `${operation} succeeded, but the follow-up refresh failed. Inspect the saved result before retrying. ${error.message}`
            : error.message || "Request failed. Try again.",
        });
      }
    } finally {
      if (!controller.signal.aborted) {
        setState((current) => ({
          ...current,
          busy: false,
          history: current.history.map((entry) =>
            entry.id === id ? { ...entry, followUps } : entry,
          ),
        }));
        active.current = null;
      }
    }
  }

  // Support the product editor's functional state updates without exposing other workspace state.
  function setProduct(value) {
    setState((current) => ({
      ...current,
      product: typeof value === "function" ? value(current.product) : value,
    }));
  }

  return {
    ...state,
    ready,
    commands: {
      initializeWorkspace: () =>
        perform(api.initializeWorkspace, { operation: "initialize" }),
      listProducts: ({ supplierId = state.supplierId, offset = 0 } = {}) =>
        perform(api.listProducts, { operation: "list", supplierId, offset }),
      getProduct: ({ sku = state.product.sku } = {}) =>
        perform(api.getProduct, {
          operation: "get",
          supplierId: state.supplierId,
          sku,
        }),
      createProduct: ({ sku, product }) =>
        perform(api.createProduct, {
          operation: "create",
          supplierId: state.supplierId,
          sku,
          product,
        }),
      updateProduct: ({ sku = state.product.sku, product }) =>
        perform(api.updateProduct, {
          operation: "update",
          supplierId: state.supplierId,
          sku,
          product,
        }),
      saveReview: ({ sku = state.product.sku, reviewStatus }) =>
        perform(api.saveReview, {
          operation: "save-review",
          supplierId: state.supplierId,
          sku,
          reviewStatus,
        }),
      deleteRejectedProduct: () =>
        perform(api.deleteRejectedProduct, {
          operation: "delete-rejected",
          supplierId: state.supplierId,
          sku: state.product.sku,
        }),
      importCatalog: (rows) =>
        perform(api.importCatalog, {
          operation: "initial-import",
          supplierId: state.supplierId,
          rows,
        }),
      batchUpdateProduct: (rows) =>
        perform(api.batchUpdateProduct, {
          operation: "batch-update-product",
          supplierId: state.supplierId,
          rows,
        }),
      scanPending: () =>
        perform(api.scanPending, {
          operation: "scan-pending",
          supplierId: state.supplierId,
        }),
    },
    setProduct,
    setSaved: (saved) => update({ saved }),
    retry: () => setAttempt((value) => value + 1),
  };
}
