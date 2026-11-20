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

jest.mock('../../web-src/src/config.json', () => ({
  'helpdesk-worklist/create-ticket': 'https://demo.adobeioruntime.net/create-ticket',
  'helpdesk-worklist/list-open': 'https://demo.adobeioruntime.net/list-open',
  'helpdesk-worklist/claim-ticket': 'https://demo.adobeioruntime.net/claim-ticket'
}), { virtual: true })

const { createApi } = require('../../web-src/src/api')
const originalFetch = global.fetch
const ims = { token: 'user-token', org: 'test-org' }
let api

beforeEach(() => {
  global.fetch = jest.fn()
  api = createApi(ims)
})

afterEach(() => { global.fetch = originalFetch })

function respond (body, status = 200) {
  global.fetch.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  })
}

test('posts creation with the current IMS headers and returns the actual document', async () => {
  const ticket = { _id: 'ticket-1', title: 'Issue', priority: 2 }
  respond(ticket, 201)
  await expect(api.createTicket({ title: 'Issue', priority: 2 })).resolves.toEqual(ticket)
  expect(global.fetch).toHaveBeenCalledWith('https://demo.adobeioruntime.net/create-ticket', expect.objectContaining({
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      authorization: 'Bearer user-token',
      'x-gw-ims-org-id': 'test-org'
    },
    body: '{"title":"Issue","priority":2}',
    credentials: 'omit',
    redirect: 'error'
  }))
})

test.each([
  [400, 'Request failed: Document failed validation'],
  [422, 'Document failed validation'],
  [503, 'Database unavailable.']
])('passes malformed creation unchanged and preserves HTTP %i and the database message', async (status, message) => {
  respond({ error: message }, status)
  await expect(api.createTicket({ priority: 99 })).rejects.toMatchObject({
    name: 'ActionError', status, message
  })
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ priority: 99 })
})

test.each([0, 1, 101])('loads a worklist of %i tickets using GET without query parameters or a request body', async count => {
  const items = Array.from({ length: count }, (_, index) => ({
    _id: `ticket-${index}`, title: 'Issue', priority: 1, status: 'open', createdAt: '2026-01-01T00:00:00.000Z'
  }))
  respond({ items })
  await expect(api.listOpen()).resolves.toEqual(items)
  expect(global.fetch).toHaveBeenCalledWith(
    'https://demo.adobeioruntime.net/list-open',
    expect.objectContaining({ method: 'GET' })
  )
  expect(global.fetch.mock.calls[0][1]).not.toHaveProperty('body')
})

test('posts only the ticket ID and preserves claim conflicts', async () => {
  respond({ error: 'Ticket unavailable.' }, 409)
  await expect(api.claimTicket('ticket-1')).rejects.toMatchObject({ status: 409 })
  expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ ticketId: 'ticket-1' })
})

test('does not send credentials when the session or action configuration is missing', async () => {
  await expect(createApi({}).listOpen()).rejects.toThrow('sign in')
  await expect(createApi(ims, { urls: {} }).createTicket({ priority: 2 })).rejects.toThrow('not configured')
  expect(global.fetch).not.toHaveBeenCalled()
})

test.each([null, {}, { items: null }, { items: [null] }, { items: [{ _id: 'ticket-1' }] }])('rejects a malformed worklist response %j instead of presenting it as an empty queue', async body => {
  respond(body)
  await expect(api.listOpen()).rejects.toThrow('invalid worklist response')
})
