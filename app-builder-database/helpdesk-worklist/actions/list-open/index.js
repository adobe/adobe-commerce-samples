/**
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

const { Core } = require('@adobe/aio-sdk')
const libDb = require('@adobe/aio-lib-db')
const { TICKETS_COLLECTION } = require('../lib/db')

async function main (params) {
  const logger = Core.Logger('list-open', { level: params.LOG_LEVEL || 'info' })
  let client
  try {
    const token = await Core.AuthClient.generateAccessToken(params)
    const db = await libDb.init({ token: token.access_token, region: params.DB_REGION })
    client = await db.connect()

    const items = await client.collection(TICKETS_COLLECTION)
      // Partial-index hint: include the index's open-ticket predicate in the query.
      .find({ status: 'open' }, { hint: 'open_priority_createdAt' })
      // Sort by urgency (1 first), then age (oldest first).
      .sort({ priority: 1, createdAt: 1 })
      // Projection: return only fields needed by the worklist, excluding description.
      .project({
        _id: 1,
        title: 1,
        status: 1,
        priority: 1,
        createdAt: 1,
        assigneeId: 1
      })
      .toArray()

    return { statusCode: 200, body: { items } }
  } catch (error) {
    logger.error(error.message)
    let message = 'Unable to load open tickets'
    let statusCode = 500
    if (error.name === 'DbError') {
      message = `${message}: ${error.message}`
      statusCode = error.httpStatusCode || statusCode
    }
    return { statusCode, body: { error: message } }
  } finally {
    if (client) await client.close()
  }
}

exports.main = main
