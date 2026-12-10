/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { STATUS_CODES } = require("node:http");

class HttpError extends Error {
  constructor(message, statusCode = 400, headers = {}) {
    super(message);
    this.statusCode = statusCode;
    this.headers = headers;
  }
}

function checkMethod(params, method) {
  if (params.__ow_method !== method.toLowerCase()) {
    throw new HttpError(`Use ${method}.`, 405, { Allow: method });
  }
}

function validateEvent(event) {
  if (typeof event !== "string" || !event.trim() || event.trim().length > 80) {
    throw new HttpError("Enter an event name of 1-80 characters.");
  }
  return event.trim();
}

function validateInsight(insight = "sessions") {
  if (!["overview", "sessions", "popular", "engagement"].includes(insight)) {
    throw new HttpError("Choose an available attendance insight.");
  }
  return insight;
}

function validatePage(page = 1) {
  const selectedPage = typeof page === "string" ? Number(page) : page;
  if (!Number.isInteger(selectedPage) || selectedPage < 1 || selectedPage > 99_999) {
    throw new HttpError("Page must be an integer from 1 to 99999.");
  }
  return selectedPage;
}

function validateExportType(type = "registrations") {
  if (!["registrations", "summary"].includes(type)) {
    throw new HttpError("Choose registrations or summary for the export.");
  }
  return type;
}

function validateSize(size = 5) {
  if (!Number.isInteger(size) || size < 1 || size > 100) {
    throw new HttpError("Number of registrations must be 1-100.");
  }
  return size;
}

function errorResponse(error) {
  let failure = error;
  if (!(error instanceof HttpError)) {
    let statusCode = 500;
    // The SDK does not export a DbError constructor.
    if (error instanceof Error && error.name === "DbError") {
      const status = error.httpStatusCode;
      if (Number.isInteger(status) && status >= 400 && status <= 599 && STATUS_CODES[status]) {
        statusCode = status;
      }
    }
    console.error("Attendance service request failed.");
    failure = new HttpError(STATUS_CODES[statusCode], statusCode);
  }
  return {
    statusCode: failure.statusCode,
    headers: {
      "Cache-Control": "no-store",
      ...failure.headers,
    },
    body: { error: failure.message },
  };
}

module.exports = {
  HttpError,
  checkMethod,
  validateEvent,
  validateInsight,
  validatePage,
  validateExportType,
  validateSize,
  errorResponse,
};
