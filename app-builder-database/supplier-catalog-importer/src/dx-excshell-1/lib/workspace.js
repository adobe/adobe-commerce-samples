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
const seed = require("../../../data/seed-data.json");
const { COLLECTION, SUPPLIERS, closeDatabase } = require("./database");
const { COLLECTIONS, DB_STATUS } = require("./constants");
const { InputError } = require("./validation");

async function provisioningStatus(database) {
  let result;
  try {
    result = await database.provisionStatus();
  } catch (error) {
    if (error.httpStatusCode === 404) {
      return DB_STATUS.NOT_PROVISIONED;
    }
    throw error;
  }
  return checkedProvisioningStatus(result);
}

function checkedProvisioningStatus(result) {
  const state =
    typeof result?.status === "string"
      ? result.status.toUpperCase()
      : undefined;
  if (!Object.values(DB_STATUS).includes(state)) {
    throw new Error("Database returned an unrecognized provisioning status.");
  }
  return state;
}

// Status never provisions or repairs anything, including on the first visit.
async function status(database) {
  const provisioning = await provisioningStatus(database);
  if (provisioning !== DB_STATUS.PROVISIONED) {
    return { initialized: false, provisioning, suppliers: [] };
  }
  const client = await database.connect();
  try {
    return { ...(await initializationStatus(client)), provisioning };
  } finally {
    await closeDatabase(client);
  }
}

/*
Read-only initialization check:
1) Return uninitialized if the supplier collection is missing.
2) Read the expected seed suppliers and their initializedVersion fields.
3) Report initialized only when every expected supplier exists and its version
   matches seed.version. These fields are the completion markers; no separate
   collection or dummy record is needed.
4) Do not check product existence: deleting a product after initialization must
   not mark the workspace uninitialized or cause that product to be seeded again.
*/
async function initializationStatus(client) {
  const collections = await client.listCollections({ name: SUPPLIERS });
  if (!collections.some((entry) => entry.name === SUPPLIERS)) {
    return { initialized: false, suppliers: [] };
  }
  const suppliers = await client
    .collection(SUPPLIERS)
    .find({
      supplierId: {
        $in: seed.suppliers.map((supplier) => supplier.supplierId),
      },
    })
    .project({
      _id: 0,
      supplierId: 1,
      name: 1,
      country: 1,
      description: 1,
      initializedVersion: 1,
    })
    .sort({ name: 1 })
    .limit(seed.suppliers.length)
    .toArray();
  return {
    initialized:
      suppliers.length === seed.suppliers.length &&
      suppliers.every(
        (supplier) => supplier.initializedVersion === seed.version,
      ),
    suppliers,
  };
}

/*
Initialization workflow:
1) Check provisioning status. Request provisioning if missing or previously failed;
   return pending for REQUESTED/PROCESSING without submitting another request.
   The browser polls read-only status, then calls initialize again when ready.
2) Ensure collections and indexes exist, even if seeding previously completed.
3) Check supplier completion markers. If all match seed.version, skip seed writes
   to preserve user edits and intentional product deletions.
4) Otherwise, upsert missing suppliers, then missing products, using $setOnInsert
   so existing records remain unchanged.
5) Only after ALL supplier/product writes succeed, save initializedVersion on each
   supplier and read status again.
6) On failure, stop without rolling back completed writes. A retry rechecks the
   prerequisites and safely finishes missing records/markers. Initialization is
   complete only when every expected supplier marker matches seed.version.
*/
async function initialize(database) {
  let provisioning = await provisioningStatus(database);
  if (
    [
      DB_STATUS.NOT_PROVISIONED,
      DB_STATUS.DELETED,
      DB_STATUS.FAILED,
      DB_STATUS.REJECTED,
    ].includes(provisioning)
  ) {
    provisioning = checkedProvisioningStatus(await database.provisionRequest());
  }
  if ([DB_STATUS.REQUESTED, DB_STATUS.PROCESSING].includes(provisioning)) {
    return { initialized: false, provisioning, suppliers: [] };
  }
  if (provisioning !== DB_STATUS.PROVISIONED) {
    throw new InputError(
      "Database provisioning did not complete. Retry initialization; if it fails again, check workspace access with your administrator.",
      503,
    );
  }
  const client = await database.connect();
  try {
    for (const definition of Object.values(COLLECTIONS)) {
      const filter = { name: definition.name };
      const exists = (entries) =>
        entries.some((entry) => entry.name === definition.name);
      if (!exists(await client.listCollections(filter))) {
        try {
          await client.createCollection(definition.name);
        } catch (error) {
          // Only a verified concurrent collection creation is safe to ignore.
          if (!exists(await client.listCollections(filter))) {
            throw error;
          }
        }
      }
      await client
        .collection(definition.name)
        .createIndex(definition.key, definition.index);
    }
    const previous = await initializationStatus(client);
    if (previous.initialized) {
      return { ...previous, provisioning, alreadyInitialized: true };
    }
    const now = new Date().toISOString();
    for (const supplier of seed.suppliers) {
      await client
        .collection(SUPPLIERS)
        .updateOne(
          { supplierId: supplier.supplierId },
          { $setOnInsert: { ...supplier, createdAt: now } },
          { upsert: true },
        );
    }
    // Insert-only upserts make retries safe without overwriting a learner's edits.
    await client.collection(COLLECTION).bulkWrite(
      seed.catalog.map((product) => ({
        updateOne: {
          filter: { supplierId: product.supplierId, sku: product.sku },
          update: {
            $setOnInsert: {
              ...product,
              createdAt: now,
              updatedAt: now,
            },
          },
          upsert: true,
        },
      })),
      { ordered: true },
    );
    for (const supplier of seed.suppliers) {
      await client
        .collection(SUPPLIERS)
        .updateOne(
          { supplierId: supplier.supplierId },
          { $set: { initializedVersion: seed.version } },
        );
    }
    return {
      ...(await initializationStatus(client)),
      provisioning,
      seededProducts: seed.catalog.length,
      alreadyInitialized: false,
    };
  } finally {
    await closeDatabase(client);
  }
}

module.exports = { initialize, status };
