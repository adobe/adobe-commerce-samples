/*
Copyright 2026 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/
// Preserve HTTP error statuses, including failures wrapped with an error cause.
function databaseStatusCode(error) {
  const code = error.httpStatusCode ?? error.cause?.httpStatusCode;
  return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500;
}

// Log sanitized database diagnostics only; unknown errors may contain credentials or payloads.
function logDatabaseError(logger, error) {
  // SDK 1.1 exposes the DbError shape, but does not export its constructor.
  const databaseError = [error, error.cause].find(
    (candidate) => candidate instanceof Error && candidate.name === "DbError",
  );
  logger.error("Database operation failed", {
    code: databaseStatusCode(error),
    ...(databaseError
      ? { message: databaseError.message, requestId: databaseError.requestId }
      : {}),
  });
}

module.exports = { databaseStatusCode, logDatabaseError };
