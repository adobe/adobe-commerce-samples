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
const Logger = require("@adobe/aio-lib-core-logging");
const auth = require("@adobe/aio-lib-core-auth");
const db = require("@adobe/aio-lib-db");
const { COLLECTIONS, DEFAULT_DB_REGION } = require("./constants");

const logger = Logger("supplier-catalog");
const COLLECTION = COLLECTIONS.catalog.name;
const SUPPLIERS = COLLECTIONS.suppliers.name;

// Configure the SDK with Runtime-injected workspace credentials.
async function getDatabase(params) {
  // Runtime injects workspace S2S credentials; no browser DB credentials are needed.
  const token = await auth.generateAccessToken({
    __ims_oauth_s2s: params.__ims_oauth_s2s,
    __ims_env: params.__ims_env,
  });
  return db.init({
    token: token.access_token,
    region: params.AIO_DB_REGION || DEFAULT_DB_REGION,
  });
}

async function connectDatabase(params) {
  return (await getDatabase(params)).connect();
}

// A cleanup failure must not mask a successful write or the original error.
async function closeDatabase(client) {
  if (!client) {
    return;
  }
  try {
    await client.close();
  } catch {
    logger.warn("Database client cleanup failed.");
  }
}

module.exports = {
  COLLECTION,
  SUPPLIERS,
  getDatabase,
  connectDatabase,
  closeDatabase,
};
