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
const DEFAULT_DB_REGION = "amer";
// aio-lib-db does not publicly export provisioning statuses. Mirror the CLI
// plugin's values here instead of depending on its internal source path,
// CLI dependencies, and ESM/CommonJS interoperability.
const DB_STATUS = {
  PROVISIONED: "PROVISIONED",
  REQUESTED: "REQUESTED",
  PROCESSING: "PROCESSING",
  FAILED: "FAILED",
  REJECTED: "REJECTED",
  NOT_PROVISIONED: "NOT_PROVISIONED",
  DELETED: "DELETED",
};
const PROVISION_POLL_INTERVAL_MS = 3000;
const PROVISION_MAX_POLLS = 100;
const CATALOG_PAGE_SIZE = 5;
const PENDING_PREVIEW_LIMIT = 5;
const PENDING_CURSOR_BATCH_SIZE = 2;
const MAX_OFFSET = 10000;
const COLLECTIONS = {
  catalog: {
    name: "catalog",
    key: { supplierId: 1, sku: 1 },
    index: { unique: true, name: "supplier_sku_unique" },
  },
  suppliers: {
    name: "supplier",
    key: { supplierId: 1 },
    index: { unique: true, name: "supplier_id_unique" },
  },
};

module.exports = {
  DEFAULT_DB_REGION,
  DB_STATUS,
  PROVISION_POLL_INTERVAL_MS,
  PROVISION_MAX_POLLS,
  COLLECTIONS,
  CATALOG_PAGE_SIZE,
  PENDING_PREVIEW_LIMIT,
  PENDING_CURSOR_BATCH_SIZE,
  MAX_OFFSET,
};
