/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { HttpError } = require("./validation");
const { COLLECTION, PROVISIONING_STATUS } = require("./constants");
const { closeResource } = require("./cleanup");

function parseProvisioningStatus(result) {
  const provisioning = typeof result?.status === "string" ? result.status.toUpperCase() : undefined;
  if (!Object.values(PROVISIONING_STATUS).includes(provisioning)) {
    throw new HttpError(
      "Database returned an unrecognized provisioning status. Retry initialization; if it persists, contact your administrator.",
      503,
    );
  }
  return provisioning;
}

async function getProvisioningStatus(database) {
  try {
    return {
      provisioning: parseProvisioningStatus(await database.provisionStatus()),
    };
  } catch (error) {
    if (error.httpStatusCode === 404) {
      return { provisioning: PROVISIONING_STATUS.NOT_PROVISIONED };
    }
    throw error;
  }
}

// Prepare the collection and indexes without changing attendance records.
async function initializeCollection(client) {
  const names = await client.listCollections();
  if (!names.some((entry) => entry.name === COLLECTION)) {
    try {
      await client.createCollection(COLLECTION);
    } catch (error) {
      // Ignore a concurrent creation only after verifying the collection exists.
      const current = await client.listCollections();
      if (!current.some((entry) => entry.name === COLLECTION)) {
        throw error;
      }
    }
  }
  const collection = client.collection(COLLECTION);
  await collection.createIndex({ event: 1, session: 1, attendeeId: 1 }, { name: "unique_registration", unique: true });
  // Keep both indexes so the lesson can compare their query coverage.
  await collection.createIndex({ event: 1, session: 1 }, { name: "event_sessions" });
  return {
    message: "Attendance collection and indexes ready. No registrations generated.",
  };
}

async function initializeWorkspace(database) {
  let { provisioning } = await getProvisioningStatus(database);
  if (
    [
      PROVISIONING_STATUS.NOT_PROVISIONED,
      PROVISIONING_STATUS.DELETED,
      PROVISIONING_STATUS.FAILED,
      PROVISIONING_STATUS.REJECTED,
    ].includes(provisioning)
  ) {
    provisioning = parseProvisioningStatus(await database.provisionRequest());
  }
  if ([PROVISIONING_STATUS.REQUESTED, PROVISIONING_STATUS.PROCESSING].includes(provisioning)) {
    return {
      initialized: false,
      provisioning,
      message: "Database provisioning is in progress.",
    };
  }
  if (provisioning !== PROVISIONING_STATUS.PROVISIONED) {
    throw new HttpError(
      "Database provisioning did not complete. Retry initialization; if it fails again, check workspace access with your administrator.",
      503,
    );
  }
  const client = await database.connect();
  try {
    return {
      ...(await initializeCollection(client)),
      initialized: true,
      provisioning,
    };
  } finally {
    await closeResource(client);
  }
}

async function resetCollection(client) {
  const names = await client.listCollections();
  if (names.some((entry) => entry.name === COLLECTION)) {
    await client.collection(COLLECTION).drop();
  }
  await initializeCollection(client);
  return {
    message: "Demo registrations cleared. Attendance collection and indexes recreated.",
  };
}

module.exports = {
  initializeWorkspace,
  getProvisioningStatus,
  resetCollection,
};
