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
  const logger = Core.Logger('claim-ticket', { level: params.LOG_LEVEL || 'info' })
  if (typeof params.ticketId !== 'string' || !params.ticketId.trim()) {
    logger.info('Rejected request: missing or invalid ticketId.')
    return { statusCode: 400, body: { error: 'A ticketId is required.' } }
  }
  // Dummy assignee for this demo; a real application should use a verified user identity.
  const assigneeId = 'demo-agent'

  let client
  try {
    const token = await Core.AuthClient.generateAccessToken(params)
    const db = await libDb.init({ token: token.access_token, region: params.DB_REGION })
    client = await db.connect()

    // Conditional claim: check availability and update ownership in one atomic operation.
    const ticket = await client.collection(TICKETS_COLLECTION).findOneAndUpdate(
      { _id: params.ticketId, status: 'open', assigneeId: null },
      { $set: { status: 'claimed', assigneeId, claimedAt: new Date() } },
      // Return the claimed document rather than its previous state.
      { returnDocument: 'after' }
    )
    if (!ticket) {
      logger.info('Ticket is unavailable for claiming.')
      return { statusCode: 409, body: { error: 'The ticket is no longer open and unassigned, or is unavailable.' } }
    }
    return { statusCode: 200, body: ticket }
  } catch (error) {
    logger.error(error.message)
    let message = 'Unable to claim the ticket'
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
