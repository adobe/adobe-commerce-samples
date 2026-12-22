import { randomUUID } from 'node:crypto'
import { couponCartOwner, couponLookupId } from '../src/coupons/keys'
import { promotionFingerprint } from '../src/coupons/authorization'
import { REDEMPTION_CONTRACT } from '../src/coupons/readiness'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'
import { cart, now, rule, snapshot } from './fixtures'
import type { RuntimeParams } from '../src/types/webhooks'
import { CouponLedger } from '../src/coupons/ledger'

jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
jest.mock('../src/cache/published-cache', () => ({ getPublishedSnapshot: jest.fn() }))
jest.mock('../src/coupons/commerce-cart', () => ({
  ...jest.requireActual('../src/coupons/commerce-cart'), loadShopperCart: jest.fn(), loadInactiveCouponStatus: jest.fn()
}))
jest.mock('../src/runtime/commerce-data', () => ({ commerceDataClient: jest.fn() }))
const database = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const publication = jest.mocked(require('../src/cache/published-cache') as typeof import('../src/cache/published-cache'))
const gateway = jest.mocked(require('../src/coupons/commerce-cart') as typeof import('../src/coupons/commerce-cart'))
const { main }: typeof import('../actions/shopper-coupons') = require('../actions/shopper-coupons')
const { couponDisplayAuthorization }: typeof import('../src/coupons/display') = require('../src/coupons/display')
const cartId = 'a'.repeat(32)
const secret = 'ab'.repeat(32)
const benefit = rule({ id: 'coupon-percent', status: 'DRAFT', requires_redemption: true, value: 10 })
let fixture: RedemptionDatabase
const params = (body: object): RuntimeParams => ({
  COMMERCE_STORE_ID: '1', COUPON_SECRET_KEY: secret, COUPON_REDEMPTION_ENABLED: 'true',
  STOREFRONT_REPOSITORY: 'owner/shop', __ow_method: 'post',
  __ow_headers: { origin: 'https://main--shop--owner.aem.page' },
  __ow_body: Buffer.from(JSON.stringify(body)).toString('base64')
})
beforeEach(async () => {
  fixture = await redemptionDatabase()
  jest.spyOn(Date, 'now').mockReturnValue(now)
  jest.spyOn(console, 'error').mockImplementation(() => {})
  database.connectDatabase.mockResolvedValue(fixture.db)
  gateway.loadInactiveCouponStatus.mockReset().mockResolvedValue(undefined)
  gateway.loadShopperCart.mockResolvedValue({
    quoteId: '1', owner: couponCartOwner(1, '1', undefined, secret), pricing: cart()
  })
  publication.getPublishedSnapshot.mockResolvedValue(compileSnapshot(snapshot({ rules: [benefit] })))
  await fixture.db.collection('coupon_readiness').insertOne({
    _id: 'store:1', contract: REDEMPTION_CONTRACT, expiresAt: now + 100000,
    nativeHooksVerified: true, samples: 1000, addedWarmP95Ms: 99
  })
  await fixture.db.collection('coupon_codes').insertOne({
    _id: couponLookupId(1, 'TENOFF', Buffer.from(secret, 'hex')), storeId: 1, poolId: 'test-pool'
  })
  await fixture.db.collection('coupon_pools').insertOne({
    _id: '1:test-pool', storeId: 1, pool: {
      id: 'test-pool', promotionId: benefit.id, status: 'ACTIVE', maximumUses: 1, type: 'UNIQUE',
      expiresAt: '2099-01-01T00:00:00Z', promotionHash: promotionFingerprint(benefit)
    }
  })
  database.connectDatabase.mockClear()
  gateway.loadShopperCart.mockClear()
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })
const apply = () => ({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() })

test('verified inactive status avoids loading priced cart and publication without changing apply validation', async () => {
  gateway.loadInactiveCouponStatus.mockResolvedValue({
    version: 0, phase: 'NONE', expiresAt: null, canRemove: false, codes: [], promotions: []
  })
  publication.getPublishedSnapshot.mockClear()
  expect(await main(params({ operation: 'status', cartId })))
    .toMatchObject({ statusCode: 200, body: { phase: 'NONE', codes: [] } })
  expect(gateway.loadShopperCart).not.toHaveBeenCalled()
  expect(publication.getPublishedSnapshot).not.toHaveBeenCalled()
  expect(await main(params(apply()))).toMatchObject({ statusCode: 200, body: { phase: 'RESERVED' } })
})

test.each([undefined, '', '   '])('unset or empty maximum %j preserves the legacy five-code limit', async maximum => {
  expect(await main({
    ...params({ ...apply(), codes: Array(6).fill('TENOFF') }), COUPON_MAX_CART_COUPONS: maximum
  })).toMatchObject({ statusCode: 400 })
  expect(database.connectDatabase).not.toHaveBeenCalled()
  expect(await main({ ...params(apply()), COUPON_MAX_CART_COUPONS: maximum }))
    .toMatchObject({ statusCode: 200, body: { phase: 'RESERVED' } })
})
test.each(['invalid', '0', '1e1'])('nonempty malformed maximum %s fails explicitly before I/O', async maximum => {
  expect(await main({ ...params(apply()), COUPON_MAX_CART_COUPONS: maximum }))
    .toMatchObject({ statusCode: 503, body: { reasonCode: 'COUPON_POLICY_INVALID' } })
  expect(database.connectDatabase).not.toHaveBeenCalled()
})

test('authorized shopper API recovers applied codes without exposing owner keys', async () => {
  const request = apply()
  const first = await main(params(request))
  expect(first).toMatchObject({ statusCode: 200, body: { phase: 'RESERVED' } })
  expect(await main(params(request))).toEqual(first)
  expect(await main(params({ operation: 'status', cartId }))).toEqual(first)
  expect(first.body).toMatchObject({ codes: ['TENOFF'] })
  expect(JSON.stringify(first)).not.toContain('attemptId')
  const body = first.body
  if (!body || typeof body !== 'object' || !('version' in body)) throw new Error('EXPECTED_RESERVATION_RESPONSE')
  expect(await main(params({ operation: 'remove', cartId, version: body.version, requestId: randomUUID() })))
    .toMatchObject({ statusCode: 200, body: { phase: 'RELEASED' } })
  expect(gateway.loadShopperCart).toHaveBeenCalledWith(expect.objectContaining({ COMMERCE_STORE_ID: '1' }), cartId, fixture.db, { allowEmpty: true })
})
test.each([
  { customer_id: '99' }, { quoteId: '99' }, { prices: { subtotal: 1 } }, { owner: 'forged' }, { storeId: 2 },
  { codes: [] }, { codes: Array(6).fill('TENOFF') }, { version: -1 }, { requestId: 'not-a-uuid' }
])('forged identities, prices and invalid mutation fields are rejected before I/O: %j', async changes => {
  expect(await main(params({ ...apply(), ...changes }))).toMatchObject({ statusCode: 400 })
  expect(database.connectDatabase).not.toHaveBeenCalled()
  expect(gateway.loadShopperCart).not.toHaveBeenCalled()
})
test('origin and method rules are enforced before opening a database connection', async () => {
  const request = params(apply())
  expect(await main({ ...request, __ow_headers: { origin: 'https://evil.example' } })).toMatchObject({ statusCode: 403 })
  expect(await main({ ...request, __ow_method: 'get' })).toMatchObject({ statusCode: 405 })
  expect(await main({ ...request, __ow_method: 'options' })).toMatchObject({ statusCode: 200 })
  expect(database.connectDatabase).not.toHaveBeenCalled()
})
test('oversized and invalid JSON requests are rejected before I/O', async () => {
  for (const body of ['', 'x'.repeat(20000), Buffer.from('{').toString('base64')]) {
    expect(await main({ ...params(apply()), __ow_body: body })).toMatchObject({ statusCode: 400 })
  }
  expect(database.connectDatabase).not.toHaveBeenCalled()
})
test('configured batch limits return the stable coupon-limit reason before I/O', async () => {
  expect(await main(params({ ...apply(), codes: Array(6).fill('TENOFF') })))
    .toMatchObject({ statusCode: 400, body: { reasonCode: 'COUPON_LIMIT_EXCEEDED' } })
  expect(database.connectDatabase).not.toHaveBeenCalled()
})
test('one hundred maximum-length coupon codes pass ingress validation with the configured limit', async () => {
  gateway.loadShopperCart.mockRejectedValueOnce(new Error('STOP_AFTER_INGRESS'))
  const codes = Array.from({ length: 100 }, (_, index) => `${index}`.padEnd(64, 'A'))
  expect(await main({ ...params({ ...apply(), codes }), COUPON_MAX_CART_COUPONS: '100' }))
    .toMatchObject({ statusCode: 503 })
  expect(gateway.loadShopperCart).toHaveBeenCalled()
})
test('disabled and unaccepted deployments do not fetch a shopper cart or reserve capacity', async () => {
  expect(await main({ ...params(apply()), COUPON_REDEMPTION_ENABLED: 'false' })).toMatchObject({ statusCode: 503 })
  fixture.tables.get('coupon_readiness')!.clear()
  expect(await main(params(apply()))).toMatchObject({ statusCode: 503 })
  expect(gateway.loadShopperCart).not.toHaveBeenCalled()
  expect(fixture.tables.get('coupon_usage')?.size ?? 0).toBe(0)
})
test.each([
  { COUPON_REDEMPTION_ENABLED: 'false' },
  { COUPON_REDEMPTION_ENABLED: 'false', COUPON_ACCEPTANCE_SCOPE: 'invalid-or-revoked' }
])('verified shoppers can inspect and remove existing coupons after admission is disabled: %j', async changes => {
  expect(await main(params(apply()))).toMatchObject({ statusCode: 200, body: { phase: 'RESERVED' } })
  expect(await main({ ...params({ operation: 'status', cartId }), ...changes }))
    .toMatchObject({ statusCode: 200, body: { phase: 'RESERVED', canRemove: true } })
  const held = await new CouponLedger(fixture.db).read(1, '1')
  expect(await main({
    ...params({ operation: 'remove', cartId, version: held!.version, requestId: randomUUID() }), ...changes
  })).toMatchObject({ statusCode: 200, body: { phase: 'RELEASED' } })
  expect(await main({ ...params(apply()), ...changes })).toMatchObject({ statusCode: 503 })
})
test('native cart and unexpected server failures do not leak response contents or return success', async () => {
  gateway.loadShopperCart.mockRejectedValueOnce(new Error('DO_NOT_DISCLOSE_CUSTOMER_OR_CODE'))
  const result = await main(params(apply()))
  expect(result.statusCode).toBe(503)
  expect(JSON.stringify(result)).not.toContain('DO_NOT_DISCLOSE')
  expect(JSON.stringify(jest.mocked(console.error).mock.calls)).not.toContain('DO_NOT_DISCLOSE')
  expect(fixture.tables.get('coupon_usage')?.size ?? 0).toBe(0)
})
test('structured display revalidates active inventory and stops authorizing released coupons', async () => {
  expect(await couponDisplayAuthorization(params({}), cartId)).toBeUndefined()
  await main(params(apply()))
  expect(await couponDisplayAuthorization(params({}), cartId)).toMatchObject({ reservation: { phase: 'RESERVED' } })
  const document = fixture.tables.get('coupon_pools')!.get('1:test-pool')!
  const pool = document.pool as { status: string }
  pool.status = 'SUSPENDED'
  await expect(couponDisplayAuthorization(params({}), cartId)).rejects.toMatchObject({ status: 409 })
  const ledger = new CouponLedger(fixture.db)
  const held = (await ledger.read(1, '1'))!
  await ledger.release(1, '1', held.owner, held.version, randomUUID())
  expect(await couponDisplayAuthorization(params({}), cartId)).toBeUndefined()
})
test('ordinary carts do not depend on coupon admission readiness for structured display', async () => {
  fixture.tables.get('coupon_readiness')!.clear()
  expect(await couponDisplayAuthorization(params({}), cartId)).toBeUndefined()
})

test('server-verified unlinked carts display automatic savings without native coupon cart lookup', async () => {
  const verified = {
    native: {
      customerGroup: { uid: 'MQ==' },
      cart: {
        id: cartId, prices: { subtotal_excluding_tax: { value: 100, currency: 'USD' } },
        itemsV2: { items: [{
          uid: 'MQ==', quantity: 5, product: { sku: 'connect-plan' },
          prices: { price: { value: 20, currency: 'USD' }, row_total: { value: 100, currency: 'USD' } }
        }] }
      }
    },
    connection: { baseUrl: 'https://commerce.example.test', storeCode: 'default' }
  }
  expect(await couponDisplayAuthorization(params({}), cartId, verified)).toBeUndefined()
  expect(gateway.loadShopperCart).not.toHaveBeenCalled()
  await fixture.db.collection('coupon_cart_items').insertOne({ _id: '1:1', storeId: 1, quoteId: '1' })
  expect(await couponDisplayAuthorization(params({}), cartId, verified)).toBeUndefined()
  expect(gateway.loadShopperCart).not.toHaveBeenCalled()
  await main(params(apply()))
  gateway.loadShopperCart.mockClear()
  expect(await couponDisplayAuthorization(params({}), cartId, verified)).toMatchObject({ reservation: { phase: 'RESERVED' } })
  expect(gateway.loadShopperCart).toHaveBeenCalledWith(expect.anything(), cartId, fixture.db, { verified })
  gateway.loadShopperCart.mockRejectedValueOnce(new Error('OWNERSHIP_CHECK_FAILED'))
  await expect(couponDisplayAuthorization(params({}), cartId, verified)).rejects.toThrow('OWNERSHIP_CHECK_FAILED')
})
test('removal remains available when the publication is unavailable and the verified cart is empty', async () => {
  await main(params(apply()))
  const held = (await new CouponLedger(fixture.db).read(1, '1'))!
  const pricing = cart()
  pricing.shippingAssignment.items = []
  gateway.loadShopperCart.mockResolvedValue({
    quoteId: '1', owner: held.owner, pricing
  })
  publication.getPublishedSnapshot.mockClear().mockRejectedValue(new Error('PUBLICATION_EXPIRED'))
  expect(await main(params({ operation: 'remove', cartId, version: held.version, requestId: randomUUID() })))
    .toMatchObject({ statusCode: 200, body: { phase: 'RELEASED', canRemove: false } })
  expect(publication.getPublishedSnapshot).not.toHaveBeenCalled()
})
test('status removes suspended inventory but never mistakes storage failures for ineligibility', async () => {
  await main(params(apply()))
  const pool = fixture.tables.get('coupon_pools')!.get('1:test-pool')!.pool as { status: string }
  pool.status = 'SUSPENDED'
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_pools' && operation === 'read') throw new Error('STORAGE_UNAVAILABLE')
  })
  expect(await main(params({ operation: 'status', cartId }))).toMatchObject({ statusCode: 503 })
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
  fixture.setHook(undefined)
  expect(await main(params({ operation: 'status', cartId })))
    .toMatchObject({ statusCode: 200, body: { phase: 'RELEASED', canRemove: false, promotions: [],
      removals: [expect.objectContaining({ reasonCode: 'COUPON_NO_LONGER_AVAILABLE' })] } })
})
test.each(['FENCING', 'FENCED', 'COMMITTED'] as const)('effective expiry/customer changes do not allow removing %s claims', async phase => {
  await main(params(apply()))
  const stored = [...fixture.tables.get('coupon_reservations')!.values()][0]!
  Object.assign(stored, { phase, expiresAt: now - 1 })
  expect(await main(params({ operation: 'status', cartId }))).toMatchObject({ statusCode: 200, body: { canRemove: false } })
  Object.assign(stored, { owner: 'different-customer' })
  expect(await main(params({ operation: 'status', cartId }))).toMatchObject({ statusCode: 200, body: { canRemove: false } })
})
