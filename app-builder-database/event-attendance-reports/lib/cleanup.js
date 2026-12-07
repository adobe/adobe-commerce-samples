/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { CLEANUP_WARNINGS } = require("./constants");

async function closeResource(resource) {
  try {
    await resource?.close();
  } catch {
    console.warn(CLEANUP_WARNINGS.DATABASE_CLOSE);
  }
}

module.exports = { closeResource };
