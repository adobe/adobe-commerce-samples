/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, validateEvent, validateSize, errorResponse } = require("../../lib/validation");
const { connectDatabase } = require("../../lib/database");
const { closeResource } = require("../../lib/cleanup");
const { generateData } = require("../../lib/attendance");
const { COLLECTION } = require("../../lib/constants");

exports.main = async function main(params) {
  let client;
  try {
    checkMethod(params, "POST");
    const event = validateEvent(params.event);
    const size = validateSize(params.size);
    client = await connectDatabase(params);
    return {
      statusCode: 200,
      headers: { "Cache-Control": "no-store" },
      body: await generateData(client.collection(COLLECTION), event, size),
    };
  } catch (error) {
    return errorResponse(error);
  } finally {
    await closeResource(client);
  }
};
