import libDb from '@adobe/aio-lib-db'
import { savePublication, readPublication } from '../src/db/repositories/publications'
import { testDatabase, missingDocumentError } from './database-fixture'
import { snapshot } from './fixtures'
import { findDocument } from '../src/db/documents'

jest.mock('@adobe/aio-commerce-sdk/auth', () => ({
  getImsAuthProvider: jest.fn(), resolveImsAuthParams: jest.fn()
}))
const { getImsAuthProvider, resolveImsAuthParams }: typeof import('@adobe/aio-commerce-sdk/auth') = require('@adobe/aio-commerce-sdk/auth')
const { connectDatabase }: typeof import('../src/db/connection-pool') = require('../src/db/connection-pool')

afterEach(() => jest.restoreAllMocks())

const serverCredentials: ReturnType<typeof resolveImsAuthParams> = {
  clientId: 'server-client', clientSecrets: ['server-secret'], technicalAccountId: 'technical-account',
  technicalAccountEmail: 'technical@example.test', imsOrgId: 'server-org', scopes: ['server-scope'],
  environment: 'prod', context: 'database-test'
}
const expiringToken = (expiresAt: number) =>
  `header.${Buffer.from(JSON.stringify({ exp: Math.floor(expiresAt / 1000) })).toString('base64url')}.signature`

test('warm connections reuse SDK-issued server tokens, refresh before expiry, and respect credential rotation', async () => {
  jest.replaceProperty(process, 'env', {})
  const db = await testDatabase()
  const start = Date.now()
  const clock = jest.spyOn(Date, 'now').mockReturnValue(start)
  jest.mocked(resolveImsAuthParams).mockReturnValue(serverCredentials)
  const token = jest.fn().mockResolvedValue(expiringToken(start + 120000))
  jest.mocked(getImsAuthProvider).mockReturnValue({ getAccessToken: token, getHeaders: jest.fn() })
  const init = jest.spyOn(libDb, 'init').mockResolvedValue(db.db)
  const params = { AIO_RUNTIME_NAMESPACE: 'cached-server-token', __ow_headers: { authorization: 'Bearer shopper-one' } }
  await (await connectDatabase(params)).close()
  await (await connectDatabase({ ...params, __ow_headers: { authorization: 'Bearer shopper-two' } })).close()
  expect(token).toHaveBeenCalledTimes(1)
  // The SDK base client is reused for an unchanged token; each caller still gets its own DbClient.
  expect(init).toHaveBeenCalledTimes(1)
  clock.mockReturnValue(start + 61000)
  token.mockResolvedValue(expiringToken(start + 180000))
  await (await connectDatabase(params)).close()
  expect(token).toHaveBeenCalledTimes(2)
  jest.mocked(resolveImsAuthParams).mockReturnValue({ ...serverCredentials, clientSecrets: ['rotated-server-secret'] })
  await (await connectDatabase(params)).close()
  expect(token).toHaveBeenCalledTimes(3)
})

test('concurrent warm-up shares token acquisition without sharing cursor clients', async () => {
  jest.replaceProperty(process, 'env', {})
  const db = await testDatabase()
  jest.mocked(resolveImsAuthParams).mockReturnValue(serverCredentials)
  let resolve!: (value: string) => void
  const token = jest.fn(() => new Promise<string>(done => { resolve = done }))
  jest.mocked(getImsAuthProvider).mockReturnValue({ getAccessToken: token, getHeaders: jest.fn() })
  const init = jest.spyOn(libDb, 'init').mockResolvedValue(db.db)
  const params = { AIO_RUNTIME_NAMESPACE: 'concurrent-server-token' }
  const pending = [connectDatabase(params), connectDatabase(params)]
  await Promise.resolve()
  resolve(expiringToken(Date.now() + 120000))
  const clients = await Promise.all(pending)
  expect(token).toHaveBeenCalledTimes(1)
  expect(init).toHaveBeenCalledTimes(1)
  expect(clients[0]).not.toBe(clients[1])
  await Promise.all(clients.map(client => client.close()))
})

test('Adobe IMS millisecond lifetime claims are cached with a five-minute maximum and workspace isolation', async () => {
  jest.replaceProperty(process, 'env', {})
  const db = await testDatabase()
  const start = Date.now()
  const clock = jest.spyOn(Date, 'now').mockReturnValue(start)
  jest.mocked(resolveImsAuthParams).mockReturnValue(serverCredentials)
  const value = `header.${Buffer.from(JSON.stringify({
    created_at: String(start), expires_in: '86400000'
  })).toString('base64url')}.signature`
  const token = jest.fn().mockResolvedValue(value)
  jest.mocked(getImsAuthProvider).mockReturnValue({ getAccessToken: token, getHeaders: jest.fn() })
  jest.spyOn(libDb, 'init').mockResolvedValue(db.db)
  const params = { AIO_RUNTIME_NAMESPACE: 'adobe-lifetime-token' }
  await (await connectDatabase(params)).close()
  await (await connectDatabase(params)).close()
  expect(token).toHaveBeenCalledTimes(1)
  clock.mockReturnValue(start + 300001)
  await (await connectDatabase(params)).close()
  expect(token).toHaveBeenCalledTimes(2)
  await (await connectDatabase({ ...params, AIO_RUNTIME_NAMESPACE: 'other-workspace' })).close()
  expect(token).toHaveBeenCalledTimes(3)
})

test('token acquisition failures are retried and opaque SDK tokens are never cached locally', async () => {
  jest.replaceProperty(process, 'env', {})
  const db = await testDatabase()
  jest.mocked(resolveImsAuthParams).mockReturnValue(serverCredentials)
  const token = jest.fn().mockRejectedValueOnce(new Error('IMS_UNAVAILABLE')).mockResolvedValue('opaque-sdk-token')
  jest.mocked(getImsAuthProvider).mockReturnValue({ getAccessToken: token, getHeaders: jest.fn() })
  jest.spyOn(libDb, 'init').mockResolvedValue(db.db)
  const params = { AIO_RUNTIME_NAMESPACE: 'retry-server-token' }
  await expect(connectDatabase(params)).rejects.toThrow('IMS_UNAVAILABLE')
  await (await connectDatabase(params)).close()
  await (await connectDatabase(params)).close()
  expect(token).toHaveBeenCalledTimes(3)
})

test('native database uses refreshed server IMS credentials and the runtime namespace, never the incoming user token', async () => {
  const db = await testDatabase()
  jest.replaceProperty(process, 'env', { ...process.env, __OW_NAMESPACE: 'trusted-workspace' })
  const token = jest.fn().mockResolvedValueOnce('first-server-token').mockResolvedValueOnce('refreshed-server-token')
  jest.mocked(getImsAuthProvider).mockReturnValue({ getAccessToken: token, getHeaders: jest.fn() })
  const init = jest.spyOn(libDb, 'init').mockResolvedValue(db.db)
  const params = { AIO_DB_REGION: 'amer', AIO_RUNTIME_NAMESPACE: 'ignored', __ow_headers: { authorization: 'Bearer user-session' } }
  const first = await connectDatabase(params)
  const second = await connectDatabase(params)
  expect(resolveImsAuthParams).toHaveBeenCalledWith(params)
  expect(init).toHaveBeenNthCalledWith(1, { token: 'first-server-token', region: 'amer', ow: { namespace: 'trusted-workspace' } })
  expect(init).toHaveBeenNthCalledWith(2, { token: 'refreshed-server-token', region: 'amer', ow: { namespace: 'trusted-workspace' } })
  await first.close(); await second.close()
})

test('missing namespace and unsupported region fail explicitly before token generation', async () => {
  jest.replaceProperty(process, 'env', {})
  const init = jest.spyOn(libDb, 'init')
  await expect(connectDatabase({})).rejects.toThrow('namespace')
  await expect(connectDatabase({ AIO_RUNTIME_NAMESPACE: 'workspace', AIO_DB_REGION: 'unknown' })).rejects.toThrow('region')
  expect(init).not.toHaveBeenCalled()
})

test('server token failure never falls back to the administrator session', async () => {
  jest.replaceProperty(process, 'env', {})
  jest.mocked(getImsAuthProvider).mockReturnValue({
    getAccessToken: jest.fn().mockRejectedValue(new Error('Server credentials expired')), getHeaders: jest.fn()
  })
  const init = jest.spyOn(libDb, 'init')
  await expect(connectDatabase({
    AIO_RUNTIME_NAMESPACE: 'workspace', __ow_headers: { authorization: 'Bearer user-session' }
  })).rejects.toThrow('Server credentials expired')
  expect(init).not.toHaveBeenCalled()
})

test('failed immutable insert never switches the current publication', async () => {
  const db = await testDatabase()
  const records = db.collection('records')
  jest.spyOn(db, 'collection').mockReturnValue(records)
  jest.spyOn(records, 'insertOne').mockRejectedValue(new Error('Database unavailable'))
  const replace = jest.spyOn(records, 'replaceOne')
  await expect(savePublication(db, snapshot())).rejects.toThrow('Database unavailable')
  expect(replace).not.toHaveBeenCalled()
})

test('unacknowledged immutable writes cannot switch the pointer', async () => {
  const db = await testDatabase()
  const records = db.collection('records')
  jest.spyOn(db, 'collection').mockReturnValue(records)
  jest.spyOn(records, 'insertOne').mockResolvedValue({ acknowledged: false })
  const replace = jest.spyOn(records, 'replaceOne')
  await expect(savePublication(db, snapshot())).rejects.toThrow('not acknowledged')
  expect(replace).not.toHaveBeenCalled()
})

test('pointer failure is explicit after the complete immutable snapshot is written', async () => {
  const db = await testDatabase()
  const records = db.collection('records')
  jest.spyOn(db, 'collection').mockReturnValue(records)
  const insert = jest.spyOn(records, 'insertOne').mockResolvedValue({ acknowledged: true })
  jest.spyOn(records, 'replaceOne').mockRejectedValue(new Error('Pointer unavailable'))
  await expect(savePublication(db, snapshot())).rejects.toThrow('Pointer unavailable')
  expect(insert).toHaveBeenCalledWith({ _id: snapshot().revision, snapshot: snapshot() })
})

test('publication reads reject missing and mismatched immutable revisions', async () => {
  const db = await testDatabase()
  const records = db.collection('records')
  jest.spyOn(db, 'collection').mockReturnValue(records)
  jest.spyOn(records, 'findOne').mockRejectedValueOnce(missingDocumentError()).mockResolvedValueOnce({ snapshot: snapshot() })
  await expect(readPublication(db, 'missing')).rejects.toThrow('not found')
  await expect(readPublication(db, 'other-revision')).rejects.toThrow('does not match')
})

test('optional reads use one direct lookup and preserve real database errors', async () => {
  const db = await testDatabase()
  const records = db.collection('records')
  const find = jest.spyOn(records, 'findOne')
    .mockRejectedValueOnce(missingDocumentError()).mockRejectedValueOnce(new Error('Read permission denied'))
  await expect(findDocument(records, { _id: 'missing' })).resolves.toBeNull()
  await expect(findDocument(records, { _id: 'missing' })).rejects.toThrow('Read permission denied')
  expect(find).toHaveBeenCalledWith({ _id: 'missing' })
  expect(find).toHaveBeenCalledTimes(2)
})
test.each([
  Object.assign(new Error('Request test failed: Document not found'), { name: 'DbError', httpStatusCode: 404 }),
  Object.assign(new Error('Request test failed: Collection not found'), { name: 'DbError', httpStatusCode: 200 }),
  Object.assign(new Error('Request test failed: Read permission denied'), { name: 'DbError', httpStatusCode: 200 }),
  Object.assign(new Error('Request test failed: Document not found'), { name: 'Error', httpStatusCode: 200 })
])('optional reads never suppress unrelated SDK failures: %s', async error => {
  const db = await testDatabase()
  const records = db.collection('records')
  jest.spyOn(records, 'findOne').mockRejectedValue(error)
  await expect(findDocument(records, { _id: 'missing' })).rejects.toBe(error)
})
