/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, errorResponse } = require("../../lib/validation");
const { getDatabase } = require("../../lib/database");
const { getProvisioningStatus } = require("../../lib/workspace");

exports.main = async function main(params) {
  try {
    checkMethod(params, "GET");
    return {
      statusCode: 200,
      headers: { "Cache-Control": "no-store" },
      body: await getProvisioningStatus(await getDatabase(params)),
    };
  } catch (error) {
    return errorResponse(error);
  }
};
