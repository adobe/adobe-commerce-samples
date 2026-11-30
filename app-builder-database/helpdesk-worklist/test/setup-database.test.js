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
  Core: { AuthClient: { generateAccessToken: jest.fn() } }
}))
jest.mock('@adobe/aio-lib-db', () => ({ init: jest.fn() }))

const { Core } = require('@adobe/aio-sdk')
const libDb = require('@adobe/aio-lib-db')
const setup = require('../scripts/setup-database')
const { TICKETS_COLLECTION, TICKET_COLLECTION_OPTIONS, TICKETS_INDEXES } = require('../actions/lib/db')
const originalEnv = process.env
let client, createIndex

beforeEach(() => {
  jest.resetAllMocks()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  process.env = {
    ...originalEnv,
    IMS_OAUTH_S2S_CLIENT_ID: 'test-client',
    IMS_OAUTH_S2S_CLIENT_SECRET: 'test-secret',
    IMS_OAUTH_S2S_ORG_ID: 'test-org',
    IMS_OAUTH_S2S_SCOPES: '["openid"]',
    DB_REGION: 'amer',
    AIO_runtime_namespace: 'test-namespace',
    __OW_NAMESPACE: 'test-namespace'
  }
  createIndex = jest.fn().mockResolvedValue('open_priority_createdAt')
  client = {
    listCollections: jest.fn().mockResolvedValue([]),
    createCollection: jest.fn().mockResolvedValue(),
    collection: jest.fn().mockReturnValue({ createIndex }),
    close: jest.fn().mockResolvedValue()
  }
  Core.AuthClient.generateAccessToken.mockResolvedValue({ access_token: 's2s-token' })
  libDb.init.mockResolvedValue({ connect: jest.fn().mockResolvedValue(client) })
})

afterEach(() => {
  process.env = originalEnv
  jest.restoreAllMocks()
})

test('creates the validated collection before creating its partial index', async () => {
  await setup()
  expect(client.listCollections).toHaveBeenCalledWith({ name: TICKETS_COLLECTION })
  expect(client.createCollection).toHaveBeenCalledWith(TICKETS_COLLECTION, TICKET_COLLECTION_OPTIONS)
  expect(createIndex).toHaveBeenCalledWith(TICKETS_INDEXES[0].key, TICKETS_INDEXES[0].options)
  expect(client.createCollection.mock.invocationCallOrder[0]).toBeLessThan(createIndex.mock.invocationCallOrder[0])
  expect(console.log).toHaveBeenCalledWith(
    `[post-deploy-db-setup] Index creation results. ${TICKETS_COLLECTION}: 1 created, 0 failed.`
  )
  expect(client.close).toHaveBeenCalledTimes(1)
})

test('leaves an existing collection unchanged and still ensures its index', async () => {
  client.listCollections.mockResolvedValue([{ name: TICKETS_COLLECTION }])
  await setup()
  expect(client.createCollection).not.toHaveBeenCalled()
  expect(createIndex).toHaveBeenCalledWith(TICKETS_INDEXES[0].key, TICKETS_INDEXES[0].options)
  expect(client.close).toHaveBeenCalledTimes(1)
})
