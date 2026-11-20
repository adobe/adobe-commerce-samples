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

jest.mock('@adobe/aio-sdk', () => ({
  Core: { Logger: jest.fn(), AuthClient: { generateAccessToken: jest.fn() } }
}))
jest.mock('@adobe/aio-lib-db', () => ({ init: jest.fn() }))

const { Core } = require('@adobe/aio-sdk')
const libDb = require('@adobe/aio-lib-db')
const { main: createTicket } = require('../actions/create-ticket')
const { main: listOpen } = require('../actions/list-open')
const { main: claimTicket } = require('../actions/claim-ticket')

const params = {
  DB_REGION: 'amer',
  ticketId: 'ticket-1'
}
let collection, cursor, client, logger

beforeEach(() => {
  jest.resetAllMocks()
  logger = { info: jest.fn(), error: jest.fn() }
  Core.Logger.mockReturnValue(logger)
  Core.AuthClient.generateAccessToken.mockResolvedValue({ access_token: 's2s-token' })
  cursor = {
    sort: jest.fn().mockReturnThis(),
    project: jest.fn().mockReturnThis(),
    toArray: jest.fn().mockResolvedValue([])
  }
  collection = {
    insertOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    find: jest.fn().mockReturnValue(cursor),
    findOneAndUpdate: jest.fn()
  }
  client = { collection: jest.fn().mockReturnValue(collection), close: jest.fn().mockResolvedValue() }
  libDb.init.mockResolvedValue({ connect: jest.fn().mockResolvedValue(client) })
})

describe('create-ticket', () => {
  test('inserts allowlisted input with server-owned fields and returns the document', async () => {
    const response = await createTicket({
      ...params,
      title: 'Checkout issue',
      priority: 1,
      description: 'Payment fails',
      _id: 'caller-id',
      status: 'closed',
      createdAt: 'caller-time',
      assigneeId: 'caller-assignee',
      claimedAt: 'caller-time'
    })
    expect(response.statusCode).toBe(201)
    expect(response.body).toEqual({
      _id: expect.any(String),
      title: 'Checkout issue',
      priority: 1,
      description: 'Payment fails',
      status: 'open',
      createdAt: expect.any(Date),
      assigneeId: null,
      claimedAt: null
    })
    expect(response.body._id).not.toBe('caller-id')
    expect(collection.insertOne).toHaveBeenCalledWith(response.body)
    expect(client.collection).toHaveBeenCalledWith('helpdesk_tickets')
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  test.each([400, 422, undefined])('returns database error details with status %s or a 500 fallback', async statusCode => {
    const error = Object.assign(new Error('Document failed validation'), {
      name: 'DbError', httpStatusCode: statusCode
    })
    collection.insertOne.mockRejectedValue(error)
    const response = await createTicket({ ...params, priority: 99 })
    expect(response).toEqual({
      statusCode: statusCode || 500,
      body: { error: 'Unable to create the ticket: Document failed validation' }
    })
    expect(collection.insertOne).toHaveBeenCalledWith(expect.objectContaining({ priority: 99, status: 'open' }))
    expect(collection.insertOne.mock.calls[0][0]).not.toHaveProperty('title')
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  test('returns a generic 500 for non-database errors without exposing internal details', async () => {
    collection.insertOne.mockRejectedValue(Object.assign(new Error('Validation service unavailable'), { httpStatusCode: 503 }))
    expect(await createTicket({ ...params, title: 'Issue', priority: 2 })).toEqual({
      statusCode: 500, body: { error: 'Unable to create the ticket' }
    })
    expect(logger.error).toHaveBeenCalledWith('Validation service unavailable')
    expect(client.close).toHaveBeenCalledTimes(1)
  })
})

describe('list-open', () => {
  test('returns all open tickets using the partial predicate, hint, sort and projection', async () => {
    const items = Array.from({ length: 101 }, (_, index) => ({
      _id: `ticket-${index}`, title: 'Issue', priority: 1
    }))
    cursor.toArray.mockResolvedValue(items)
    const response = await listOpen(params)
    expect(collection.find).toHaveBeenCalledWith({ status: 'open' }, { hint: 'open_priority_createdAt' })
    expect(cursor.sort).toHaveBeenCalledWith({ priority: 1, createdAt: 1 })
    expect(cursor.project).toHaveBeenCalledWith({
      _id: 1, title: 1, status: 1, priority: 1, createdAt: 1, assigneeId: 1
    })
    expect(response).toEqual({ statusCode: 200, body: { items } })
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  test('reports index failure without an unhinted retry and closes the client', async () => {
    cursor.toArray.mockRejectedValue(new Error('Hinted index is missing'))
    expect(await listOpen(params)).toEqual({
      statusCode: 500, body: { error: 'Unable to load open tickets' }
    })
    expect(collection.find).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith('Hinted index is missing')
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  test.each([400, 503, undefined])('returns database listing error details with status %s or a 500 fallback', async statusCode => {
    cursor.toArray.mockRejectedValue(Object.assign(new Error('Database query failed'), {
      name: 'DbError', httpStatusCode: statusCode
    }))
    expect(await listOpen(params)).toEqual({
      statusCode: statusCode || 500,
      body: { error: 'Unable to load open tickets: Database query failed' }
    })
    expect(logger.error).toHaveBeenCalledWith('Database query failed')
    expect(client.close).toHaveBeenCalledTimes(1)
  })
})

describe('claim-ticket', () => {
  test('uses the fixed demo assignee without caller authentication and returns the after-document directly', async () => {
    const claimed = { _id: 'ticket-1', status: 'claimed', assigneeId: 'demo-agent' }
    collection.findOneAndUpdate.mockResolvedValue(claimed)
    const response = await claimTicket({ ...params, assigneeId: 'spoofed-user', claimedAt: 'spoofed-time' })
    expect(libDb.init).toHaveBeenCalledWith({ token: 's2s-token', region: 'amer' })
    expect(collection.findOneAndUpdate).toHaveBeenCalledTimes(1)
    expect(collection.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'ticket-1', status: 'open', assigneeId: null },
      { $set: { status: 'claimed', assigneeId: 'demo-agent', claimedAt: expect.any(Date) } },
      { returnDocument: 'after' }
    )
    expect(response).toEqual({ statusCode: 200, body: claimed })
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  test('returns a conflict when the conditional update matches no ticket', async () => {
    collection.findOneAndUpdate.mockResolvedValue(null)
    expect((await claimTicket(params)).statusCode).toBe(409)
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  test('rejects a missing ticket ID before database calls', async () => {
    expect((await claimTicket({ ...params, ticketId: ' ' })).statusCode).toBe(400)
    expect(libDb.init).not.toHaveBeenCalled()
  })

  test('reports update failure and still closes the database client', async () => {
    collection.findOneAndUpdate.mockRejectedValue(new Error('Database unavailable'))
    expect(await claimTicket(params)).toEqual({
      statusCode: 500, body: { error: 'Unable to claim the ticket' }
    })
    expect(logger.error).toHaveBeenCalledWith('Database unavailable')
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  test.each([400, 503, undefined])('returns database claim error details with status %s or a 500 fallback', async statusCode => {
    collection.findOneAndUpdate.mockRejectedValue(Object.assign(new Error('Database update failed'), {
      name: 'DbError', httpStatusCode: statusCode
    }))
    expect(await claimTicket(params)).toEqual({
      statusCode: statusCode || 500,
      body: { error: 'Unable to claim the ticket: Database update failed' }
    })
    expect(logger.error).toHaveBeenCalledWith('Database update failed')
    expect(client.close).toHaveBeenCalledTimes(1)
  })
})
