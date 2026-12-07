/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, validateEvent, validateExportType, errorResponse } = require("../../lib/validation");
const { connectDatabase } = require("../../lib/database");
const { closeResource } = require("../../lib/cleanup");
const { COLLECTION } = require("../../lib/constants");
const { createCsvExport } = require("../../lib/export");

exports.main = async function main(params) {
  let client;
  try {
    checkMethod(params, "POST");
    const event = validateEvent(params.event);
    const type = validateExportType(params.type);
    client = await connectDatabase(params);
    return {
      statusCode: 201,
      headers: { "Cache-Control": "no-store" },
      body: await createCsvExport(client.collection(COLLECTION), event, type),
    };
  } catch (error) {
    return errorResponse(error);
  } finally {
    await closeResource(client);
  }
};
