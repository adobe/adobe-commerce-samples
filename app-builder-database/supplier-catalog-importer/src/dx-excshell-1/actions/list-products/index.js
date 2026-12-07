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
const {
  readRequest,
  generateResponse,
  errorResponse,
} = require("../../lib/http");
const database = require("../../lib/database");
const { listProducts } = require("../../lib/catalog");
const {
  supplierId,
  pageOffset,
  optionalReviewStatus,
} = require("../../lib/validation");

exports.main = async function main(params) {
  let client;
  try {
    const request = readRequest(params, "GET", {
      query: ["supplierId"],
      optional: ["offset", "reviewStatus"],
    });
    const supplier = supplierId(request.supplierId);
    const offset = pageOffset(request.offset);
    const status = optionalReviewStatus(request.reviewStatus);
    client = await database.connectDatabase(params);
    return generateResponse(
      await listProducts(
        client.collection(database.COLLECTION),
        supplier,
        offset,
        status,
      ),
    );
  } catch (error) {
    return errorResponse(error);
  } finally {
    await database.closeDatabase(client);
  }
};
