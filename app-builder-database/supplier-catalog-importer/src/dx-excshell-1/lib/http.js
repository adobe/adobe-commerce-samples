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
const Logger = require("@adobe/aio-lib-core-logging");
const { InputError } = require("./validation");
const { databaseStatusCode, logDatabaseError } = require("./errors");

function isJsonContentType(contentType) {
  return (
    typeof contentType === "string" &&
    contentType.split(";")[0].trim().toLowerCase() === "application/json"
  );
}

function validateHttpRequest(params, method) {
  if (typeof params?.__ow_method !== "string") {
    throw new InputError("Request must include an HTTP method.");
  }
  if (params.__ow_path) {
    throw new InputError("Resource not found.", 404);
  }
  if (params.__ow_method.toUpperCase() !== method) {
    throw new InputError("Method not allowed.", 405, { Allow: method });
  }
}

function validateRequestBody(params, expectsBody) {
  const contentType = params.__ow_headers?.["content-type"];
  if (expectsBody && !isJsonContentType(contentType)) {
    throw new InputError("Use application/json.", 415);
  }
  if (params.__ow_body !== undefined && params.__ow_body !== "") {
    throw new InputError("Request body must be a JSON object.");
  }
}

function validateAndExtractParameters(
  params,
  requiredParameters,
  optionalParameterNames,
) {
  const input = {};
  for (const name of requiredParameters) {
    if (
      !Object.hasOwn(params, name) ||
      params[name] === undefined ||
      params[name] === null
    ) {
      throw new InputError(`${name} is required.`);
    }
    input[name] = params[name];
  }
  for (const name of optionalParameterNames) {
    if (Object.hasOwn(params, name)) {
      input[name] = params[name];
    }
  }
  return input;
}

/*
Controller-declared request contract for normal (non-raw) Runtime web actions:
1) params is Runtime's merged input: query fields, top-level JSON object fields,
   configured inputs, and HTTP/platform metadata. There is no params.body wrapper;
   nested JSON values remain nested, and body fields override matching query fields.
2) method is the uppercase HTTP method the controller expects, such as "POST".
3) query lists required field names when body is omitted. body lists required field
   names instead of query and, when supplied (even []), requires application/json.
   These declarations cannot enforce field origin after Runtime merges the inputs.
4) optional lists additional field names to copy if present; they are not required.
5) Return a new object containing only declared fields, ignoring extra inputs and
   platform metadata. Runtime already parsed the JSON; this helper does not coerce
   values or validate nested fields. Controllers perform business-value validation.
Invalid requests throw InputError; params itself is not modified.
*/
function readRequest(params, method, { query = [], body, optional = [] } = {}) {
  validateHttpRequest(params, method);
  validateRequestBody(params, Boolean(body));
  return validateAndExtractParameters(params, body || query, optional);
}

// Return JSON responses without caching workspace data in browsers or proxies.
function generateResponse(body, statusCode = 200, headers) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
    body,
  };
}

// Preserve safe input errors without exposing SDK diagnostics.
function errorResponse(error) {
  if (error instanceof InputError) {
    return generateResponse(
      { error: error.message },
      error.statusCode,
      error.headers,
    );
  }
  logDatabaseError(Logger("supplier-catalog"), error);
  return generateResponse(
    {
      error:
        "Database operation failed. Check workspace access, provisioning and action logs.",
    },
    databaseStatusCode(error),
  );
}

module.exports = { readRequest, generateResponse, errorResponse };
