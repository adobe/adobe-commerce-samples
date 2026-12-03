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
const MAX_ROWS = 500;
const { MAX_OFFSET } = require("./constants");
const MAX_BYTES = 512 * 1024;
const STATUSES = ["pending", "approved", "rejected"];

class InputError extends Error {
  constructor(message, statusCode = 400, headers = {}) {
    super(message);
    this.statusCode = statusCode;
    this.headers = headers;
  }
}

// Reject arrays and missing values where a JSON document is required.
function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InputError(`${label} must be an object.`);
  }
}

// Require non-empty strings for supplier IDs and SKUs.
function identifier(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InputError(`${label} must be a non-empty string.`);
  }
  return value;
}

// Normalize names without accepting empty or unbounded values.
function productName(value) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 200
  ) {
    throw new InputError(
      "name must be a non-empty string of at most 200 characters.",
    );
  }
  return value.trim();
}

// Keep demo prices finite, bounded and expressible to two decimal places.
function productPrice(value) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1_000_000 ||
    Math.abs(value * 100 - Math.round(value * 100)) > 0.000001
  ) {
    throw new InputError(
      "price must be between 0 and 1000000, with at most two decimals.",
    );
  }
  return value;
}

// Return only supported attributes, requiring a full product for creates and upserts.
function attributes(value, allowed, required) {
  object(value, "product");
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new InputError("Product contains unsupported fields.");
  }
  const result = {};
  if (value.name !== undefined) {
    result.name = productName(value.name);
  }
  if (value.price !== undefined) {
    result.price = productPrice(value.price);
  }
  if (required && (result.name === undefined || result.price === undefined)) {
    throw new InputError("name and price are required.");
  }
  if (!required && Object.keys(result).length === 0) {
    throw new InputError("Provide name or price to update.");
  }
  return result;
}

// Bound catalog pagination to keep database reads predictable.
function pageOffset(value) {
  if (value === undefined) {
    return 0;
  }
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new InputError("offset must be a non-negative integer.");
  }
  const offset = Number(value);
  if (!Number.isInteger(offset) || offset > MAX_OFFSET) {
    throw new InputError(
      `offset must be an integer between 0 and ${MAX_OFFSET}.`,
    );
  }
  return offset;
}

// Accept only the application's explicit review states.
function reviewStatus(value) {
  if (!STATUSES.includes(value)) {
    throw new InputError("Invalid reviewStatus.");
  }
  return value;
}

// Normalize the shared product row shape used by imports and synchronization.
function feedRow(row) {
  object(row, "row");
  const sku = identifier(row.sku, "sku");
  return {
    sku,
    ...attributes(row, ["sku", "name", "price"], true),
  };
}

// Validate the complete bounded feed before any database writes can begin.
function feedRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS) {
    throw new InputError(`rows must contain 1-${MAX_ROWS} products.`);
  }
  if (Buffer.byteLength(JSON.stringify(rows)) > MAX_BYTES) {
    throw new InputError("rows exceed the 512 KiB demo payload limit.", 413);
  }
  const seen = new Set();
  return rows.map((row) => {
    const product = feedRow(row);
    if (seen.has(product.sku)) {
      throw new InputError("Each SKU must appear only once per feed.");
    }
    seen.add(product.sku);
    return product;
  });
}

const supplierId = (value) => identifier(value, "supplierId");
const sku = (value) => identifier(value, "sku");
const product = (value) => attributes(value, ["name", "price"], true);
const productPatch = (value) => attributes(value, ["name", "price"], false);
const optionalReviewStatus = (value) =>
  value === undefined || value === "" ? undefined : reviewStatus(value);

module.exports = {
  InputError,
  supplierId,
  sku,
  product,
  productPatch,
  pageOffset,
  reviewStatus,
  optionalReviewStatus,
  feedRows,
};
