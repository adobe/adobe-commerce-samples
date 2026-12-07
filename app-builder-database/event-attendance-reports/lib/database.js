/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const auth = require("@adobe/aio-lib-core-auth");
const libDb = require("@adobe/aio-lib-db");

function validateRegion(value) {
  if (!["amer", "emea", "apac", "aus"].includes(value)) {
    throw new Error("Set AIO_DB_REGION to amer, emea, apac or aus.");
  }
  return value;
}

// Access the workspace database with its service account.
async function getDatabase(params) {
  const selectedRegion = validateRegion(params.AIO_DB_REGION);
  const tokenResponse = await auth.generateAccessToken({
    __ims_oauth_s2s: params.__ims_oauth_s2s,
    __ims_env: params.__ims_env,
  });
  return libDb.init({
    token: tokenResponse.access_token,
    region: selectedRegion,
  });
}

async function connectDatabase(params) {
  return (await getDatabase(params)).connect();
}

module.exports = { getDatabase, connectDatabase };
