/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, errorResponse } = require("../../lib/validation");
const { getDatabase } = require("../../lib/database");
const { PROVISIONING_STATUS } = require("../../lib/constants");
const { initializeWorkspace } = require("../../lib/workspace");

exports.main = async function main(params) {
  try {
    checkMethod(params, "POST");
    const result = await initializeWorkspace(await getDatabase(params));
    return {
      statusCode: result.provisioning === PROVISIONING_STATUS.PROVISIONED ? 200 : 202,
      headers: { "Cache-Control": "no-store" },
      body: result,
    };
  } catch (error) {
    return errorResponse(error);
  }
};
