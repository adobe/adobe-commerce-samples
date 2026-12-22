import { randomUUID } from 'node:crypto'
import { testDatabase } from './database-fixture'
import { rule, now } from './fixtures'
import { ManagementError } from '../src/runtime/management-error'
import type { RuntimeParams } from '../src/types/webhooks'
import { couponRequest } from '../web-src/src/management'
import { REDEMPTION_CONTRACT } from '../src/coupons/readiness'
import { redemptionDatabase } from './redemption-fixture'

jest.mock('../src/runtime/management-auth', () => ({
  ...jest.requireActual('../src/runtime/management-auth'), authorizeManager: jest.fn()
}))
jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
jest.mock('../src/runtime/commerce-instance', () => ({ commerceInstance: jest.fn() }))
jest.mock('../src/runtime/commerce-data', () => ({
  commerceDataClient: jest.fn(), searchCommerce: jest.fn(), commerceWebhooks: jest.fn(),
  refreshCommerceCatalog: jest.fn(), workspaceAvailable: jest.fn()
}))
jest.mock('../src/db/repositories/management', () => ({
  ...jest.requireActual('../src/db/repositories/management'), workspace: jest.fn()
}))
jest.mock('../src/db/repositories/coupons', () => ({ manageCoupons: jest.fn() }))
const authentication = jest.mocked(require('../src/runtime/management-auth') as typeof import('../src/runtime/management-auth'))
const connection = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const workspace = jest.mocked(require('../src/db/repositories/management') as typeof import('../src/db/repositories/management'))
const coupons = jest.mocked(require('../src/db/repositories/coupons') as typeof import('../src/db/repositories/coupons'))
const { main }: typeof import('../actions/promotions-admin') = require('../actions/promotions-admin')
const params = (body: object): RuntimeParams => ({
  __ow_method: 'post', __ow_body: Buffer.from(JSON.stringify(body)).toString('base64'),
  COMMERCE_STORE_ID: '7', COUPON_SECRET_KEY: 'test-secret-not-to-log',
  MANAGEMENT_UI_ORIGIN: 'https://merchant.invalid',
  __ow_headers: { origin: 'https://merchant.invalid', authorization: 'Bearer test-admin-token' }
})
beforeEach(async () => {
  authentication.authorizeManager.mockResolvedValue({ id: 'verified-admin' })
  connection.connectDatabase.mockResolvedValue(await testDatabase())
  workspace.workspace.mockResolvedValue({
    _id: 'store:7', version: 1, rules: [rule({ status: 'DRAFT', requires_redemption: true })],
    updatedAt: new Date(now).toISOString(), updatedBy: 'test'
  })
  coupons.manageCoupons.mockResolvedValue({ redemptionEnabled: false, pools: [], next: null })
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { jest.restoreAllMocks() })
test('coupon management reuses verified Commerce admin access and trusted deployment store', async () => {
  const result = await main(params({ operation: 'couponPools' }))
  expect(result.statusCode).toBe(200)
  expect(result.headers).toMatchObject({ 'Cache-Control': 'no-store' })
  expect(authentication.authorizeManager).toHaveBeenCalledTimes(1)
  expect(coupons.manageCoupons).toHaveBeenCalledWith(
    expect.anything(), 7, 'verified-admin', expect.objectContaining({ _id: 'store:7' }),
    { operation: 'couponPools' }, 'test-secret-not-to-log', expect.any(Number), false, []
  )
})
test('functional sandbox readiness permits merchant activation without reporting production certification', async () => {
  const { db } = await redemptionDatabase()
  await db.collection('coupon_readiness').insertOne({
    _id: 'store:7', contract: REDEMPTION_CONTRACT, expiresAt: Date.now() + 100000,
    nativeHooksVerified: true, mode: 'SANDBOX', namespace: 'test-sandbox', functionalVerified: true
  })
  connection.connectDatabase.mockResolvedValue(db)
  coupons.manageCoupons.mockResolvedValue({ redemptionEnabled: true, pools: [], next: null })
  const result = await main({
    ...params({ operation: 'couponPools' }), COUPON_REDEMPTION_ENABLED: 'true',
    COUPON_CHECKOUT_MODE: 'SANDBOX', AIO_RUNTIME_NAMESPACE: 'test-sandbox'
  })
  expect(result).toMatchObject({
    statusCode: 200, body: { redemptionEnabled: true, checkout: { state: 'SANDBOX_READY' } }
  })
  expect(coupons.manageCoupons).toHaveBeenCalledWith(
    db, 7, 'verified-admin', expect.anything(), { operation: 'couponPools' },
    'test-secret-not-to-log', expect.any(Number), true, []
  )
})
test('unauthorized calls and disallowed browser origins cannot reach coupon storage', async () => {
  authentication.authorizeManager.mockRejectedValueOnce(new ManagementError(403, 'Not a Commerce administrator'))
  expect((await main(params({ operation: 'couponPools' }))).statusCode).toBe(403)
  expect(connection.connectDatabase).not.toHaveBeenCalled()
  expect(coupons.manageCoupons).not.toHaveBeenCalled()
  const input = params({ operation: 'couponPools' })
  input.__ow_headers = { ...input.__ow_headers, origin: 'https://attacker.invalid' }
  expect((await main(input)).statusCode).toBe(403)
  expect(coupons.manageCoupons).not.toHaveBeenCalled()
})
test('forged activation, external tenancy, checkout commits and excessive batches are rejected', async () => {
  for (const body of [
    { operation: 'couponPools', tenant_id: 'another' },
    { operation: 'couponCreatePool', id: randomUUID(), promotionId: 'a', name: 'Unsafe', type: 'SHARED', expiresAt: '2099-01-01T00:00:00Z', status: 'ACTIVE' },
    { operation: 'couponIssue', poolId: randomUUID(), version: 1, requestId: randomUUID(), count: 1001, prefix: '' },
    { operation: 'couponCommit', orderId: 'fake' }
  ]) expect((await main(params(body))).statusCode).toBe(400)
  expect(coupons.manageCoupons).not.toHaveBeenCalled()
})
test('pending rollouts block inventory mutations, not inventory inspection', async () => {
  const source = await workspace.workspace(await testDatabase(), 7)
  workspace.workspace.mockResolvedValue({ ...source, rollout: {
    id: 'r', revision: 'r', status: 'RUNNING', requestedAt: new Date(now).toISOString(), requestedBy: 'test'
  } })
  expect((await main(params({ operation: 'couponSuspendPool', poolId: randomUUID(), version: 1 }))).statusCode).toBe(409)
  expect((await main(params({ operation: 'couponResumeBatch', poolId: randomUUID(), requestId: randomUUID(), version: 1 }))).statusCode).toBe(409)
  expect(coupons.manageCoupons).not.toHaveBeenCalled()
  expect((await main(params({ operation: 'couponInspect', code: 'SAVE20' }))).statusCode).toBe(200)
  expect((await main(params({ operation: 'couponBatches', poolId: randomUUID() }))).statusCode).toBe(200)
  expect((await main(params({ operation: 'couponViewBatch', poolId: randomUUID(), requestId: randomUUID() }))).statusCode).toBe(200)
})
test('coupon failures remain explicit and logs do not include code or encryption secrets', async () => {
  coupons.manageCoupons.mockRejectedValueOnce(new Error('Internal secret failure'))
  const result = await main(params({ operation: 'couponInspect', code: 'PRIVATE20' }))
  expect(result.statusCode).toBe(503)
  expect(result.body).toEqual({ error: 'Management request failed. Check action logs before retrying.' })
  const logs = JSON.stringify(jest.mocked(console.error).mock.calls)
  expect(logs).not.toContain('PRIVATE20')
  expect(logs).not.toContain('test-secret-not-to-log')
  expect(logs).not.toContain('Internal secret failure')
})
test('frontend validates coupon responses and displays backend failures rather than success-shaped defaults', async () => {
  const settings = { endpoint: 'https://merchant.invalid/admin', token: 'test', apiKey: 'test', orgId: 'test' }
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ redemptionEnabled: false, pools: [], next: null }))
  await expect(couponRequest(settings, { operation: 'couponPools' })).resolves.toEqual({ redemptionEnabled: false, pools: [], next: null })
  fetch.mockResolvedValueOnce(Response.json({ redemptionEnabled: 'true', pools: [], next: null }))
  await expect(couponRequest(settings, { operation: 'couponPools' })).rejects.toThrow()
  fetch.mockResolvedValueOnce(Response.json({ error: 'Encryption key missing' }, { status: 503 }))
  await expect(couponRequest(settings, { operation: 'couponPools' })).rejects.toThrow('Encryption key missing')
})
