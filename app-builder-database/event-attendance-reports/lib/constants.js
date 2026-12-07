/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const COLLECTION = "demo_event_attendance";
const SESSIONS = ["keynote", "lab", "panel"];

const PROVISIONING_STATUS = {
  PROVISIONED: "PROVISIONED",
  REQUESTED: "REQUESTED",
  PROCESSING: "PROCESSING",
  FAILED: "FAILED",
  REJECTED: "REJECTED",
  NOT_PROVISIONED: "NOT_PROVISIONED",
  DELETED: "DELETED",
};
const PROVISION_POLL_INTERVAL_MS = 3000;
const PROVISION_MAX_POLLS = 100;
const CLEANUP_WARNINGS = {
  DATABASE_CLOSE: "Could not close an attendance database resource.",
  EXPORT_DELETE: "Could not delete an incomplete attendance export.",
};

module.exports = {
  COLLECTION,
  SESSIONS,
  CLEANUP_WARNINGS,
  PROVISIONING_STATUS,
  PROVISION_POLL_INTERVAL_MS,
  PROVISION_MAX_POLLS,
};
