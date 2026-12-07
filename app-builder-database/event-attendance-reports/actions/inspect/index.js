/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, validateEvent, validatePage, errorResponse } = require("../../lib/validation");
const { connectDatabase } = require("../../lib/database");
const { closeResource } = require("../../lib/cleanup");
const { inspect } = require("../../lib/attendance");
const { COLLECTION } = require("../../lib/constants");

exports.main = async function main(params) {
  let client;
  try {
    checkMethod(params, "GET");
    const event = validateEvent(params.event);
    const page = validatePage(params.page);
    client = await connectDatabase(params);
    return {
      statusCode: 200,
      headers: { "Cache-Control": "no-store" },
      body: await inspect(client.collection(COLLECTION), event, page),
    };
  } catch (error) {
    return errorResponse(error);
  } finally {
    await closeResource(client);
  }
};
