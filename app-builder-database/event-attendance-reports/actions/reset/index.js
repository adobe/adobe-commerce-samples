/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { checkMethod, HttpError, errorResponse } = require("../../lib/validation");
const { connectDatabase } = require("../../lib/database");
const { closeResource } = require("../../lib/cleanup");
const { resetCollection } = require("../../lib/workspace");

exports.main = async function main(params) {
  let client;
  try {
    checkMethod(params, "POST");
    if (params.confirm !== true) {
      throw new HttpError("Confirm that all demo registrations should be deleted.");
    }
    client = await connectDatabase(params);
    return {
      statusCode: 200,
      headers: { "Cache-Control": "no-store" },
      body: await resetCollection(client),
    };
  } catch (error) {
    return errorResponse(error);
  } finally {
    await closeResource(client);
  }
};
