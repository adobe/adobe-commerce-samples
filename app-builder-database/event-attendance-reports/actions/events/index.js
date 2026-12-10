/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, errorResponse } = require("../../lib/validation");
const { connectDatabase } = require("../../lib/database");
const { closeResource } = require("../../lib/cleanup");
const { listEvents } = require("../../lib/attendance");
const { COLLECTION } = require("../../lib/constants");

exports.main = async function main(params) {
  let client;
  try {
    checkMethod(params, "GET");
    client = await connectDatabase(params);
    return {
      statusCode: 200,
      headers: { "Cache-Control": "no-store" },
      body: await listEvents(client.collection(COLLECTION)),
    };
  } catch (error) {
    return errorResponse(error);
  } finally {
    await closeResource(client);
  }
};
