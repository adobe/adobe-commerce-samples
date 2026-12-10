/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, validateEvent, validateInsight, errorResponse } = require("../../lib/validation");
const { connectDatabase } = require("../../lib/database");
const { closeResource } = require("../../lib/cleanup");
const { getReport } = require("../../lib/attendance");
const { COLLECTION } = require("../../lib/constants");

exports.main = async function main(params) {
  let client;
  try {
    checkMethod(params, "GET");
    const event = validateEvent(params.event);
    const insight = validateInsight(params.insight);
    client = await connectDatabase(params);
    return {
      statusCode: 200,
      headers: { "Cache-Control": "no-store" },
      body: await getReport(client.collection(COLLECTION), event, insight),
    };
  } catch (error) {
    return errorResponse(error);
  } finally {
    await closeResource(client);
  }
};
