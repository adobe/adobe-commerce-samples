import { randomUUID } from 'node:crypto'
import { nativeCartIdentitySchema, quoteForCartItem, recordCartIdentity } from '../src/coupons/cart-identity'
import { couponAcceptanceScope, requireRedemptionReady } from '../src/coupons/readiness'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'
import { now, webhookRequest } from './fixtures'
import type { RuntimeParams } from '../src/types/webhooks'

jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
const connection = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const { main }: typeof import('../actions/coupon-cart-identity') = require('../actions/coupon-cart-identity')
const poolId = randomUUID()
const scope = () => ({
  namespace: 'acceptance-namespace', storeId: 1, quoteIds: ['14', '15'], poolIds: [poolId],
  issuedAt: now - 1000, expiresAt: now + 60000
})
const params = (): RuntimeParams => ({
  ...webhookRequest({ quote: { store_id: 1, items: [{ item_id: 37, quote_id: '14' }] } }),
  AIO_RUNTIME_NAMESPACE: 'acceptance-namespace', COUPON_REDEMPTION_ENABLED: 'false',
  COUPON_ACCEPTANCE_SCOPE: JSON.stringify(scope())
})
let fixture: RedemptionDatabase
beforeEach(async () => {
  fixture = await redemptionDatabase()
  connection.connectDatabase.mockResolvedValue(fixture.db)
  jest.spyOn(Date, 'now').mockReturnValue(now)
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })

test('OAuth native quote identity is recorded idempotently without a signing key or general acceptance receipt', async () => {
  expect(await main(params())).toMatchObject({ statusCode: 200 })
  expect(await main(params())).toMatchObject({ statusCode: 200 })
  expect(await quoteForCartItem(fixture.db, 1, '37')).toBe('14')
  expect(fixture.tables.get('coupon_cart_items')?.size).toBe(1)
  expect(fixture.tables.get('coupon_readiness')?.size ?? 0).toBe(0)
})
test('post-persistence item saves link a newly added item before another cart mutation is needed', async () => {
  const request = { ...params(), ...webhookRequest({ item: { store_id: '1', item_id: '38', quote_id: '14' } }) }
  expect(await main(request)).toMatchObject({ statusCode: 200 })
  expect(await main(request)).toMatchObject({ statusCode: 200 })
  expect(await quoteForCartItem(fixture.db, 1, '38')).toBe('14')
  expect(fixture.tables.get('coupon_cart_items')?.size).toBe(1)
  expect(await main({ ...request, __ow_headers: {} })).toMatchObject({ statusCode: 503 })
})
test.each([
  { store_id: 1, item_id: null, quote_id: '14' },
  { store_id: 2, item_id: '38', quote_id: '14' },
  { store_id: 1, item_id: '38', quote_id: '16' }
])('invalid or out-of-scope item saves cannot create a mapping: %j', async item => {
  expect(await main({ ...params(), ...webhookRequest({ item }) })).toMatchObject({ statusCode: 503 })
  expect(fixture.tables.get('coupon_cart_items')?.size ?? 0).toBe(0)
})
test('only designated quotes and pools can use a private, unexpired deployment-bound scope', async () => {
  await expect(requireRedemptionReady(fixture.db, params(), { quoteId: '14', poolIds: [poolId] })).resolves.toBeUndefined()
  await expect(requireRedemptionReady(fixture.db, params(), { quoteId: '16', poolIds: [poolId] })).rejects.toMatchObject({ status: 503 })
  await expect(requireRedemptionReady(fixture.db, params(), { quoteId: '14', poolIds: [randomUUID()] })).rejects.toMatchObject({ status: 503 })
  await expect(requireRedemptionReady(fixture.db, params())).rejects.toMatchObject({ status: 503 })
})
test.each([
  { namespace: 'other-namespace' }, { storeId: 2 }, { issuedAt: now + 1 },
  { expiresAt: now + 86400000 }, { quoteIds: ['masked-id'] }, { poolIds: [] }
])('invalid private deployment scope cannot authorize checkout: %j', async changes => {
  await expect(requireRedemptionReady(fixture.db, {
    ...params(), COUPON_ACCEPTANCE_SCOPE: JSON.stringify({ ...scope(), ...changes })
  }, { quoteId: '14' })).rejects.toMatchObject({ status: 503 })
})
test('expired or revoked sandbox grants cannot authorize a quote', async () => {
  const expired = { ...params(), COUPON_ACCEPTANCE_SCOPE: JSON.stringify({ ...scope(), expiresAt: now }) }
  expect(couponAcceptanceScope(expired)).toBeNull()
  await expect(requireRedemptionReady(fixture.db, expired, { quoteId: '14' })).rejects.toMatchObject({ status: 503 })
  await expect(requireRedemptionReady(fixture.db, { ...params(), COUPON_ACCEPTANCE_SCOPE: '' }, { quoteId: '14' })).rejects.toMatchObject({ status: 503 })
})
test('unauthenticated or malformed native input cannot open storage', async () => {
  expect(await main({ ...params(), __ow_headers: {} })).toMatchObject({ statusCode: 503 })
  expect(await main({ ...params(), ...webhookRequest({ quote: { items: [] } }) })).toMatchObject({ statusCode: 503 })
  expect(connection.connectDatabase).not.toHaveBeenCalled()
})
test('disabled mapping hook is a no-op without storage', async () => {
  expect(await main({ COUPON_REDEMPTION_ENABLED: 'false' })).toMatchObject({ statusCode: 200 })
  expect(connection.connectDatabase).not.toHaveBeenCalled()
})
test.each([{}, { items: null }, { items: [] }])('empty native quotes need no item mapping: %j', async items => {
  expect(await main({
    ...params(), ...webhookRequest({ quote: { store_id: 1, ...items } })
  })).toMatchObject({ statusCode: 200, body: [{ op: 'success' }] })
  expect(connection.connectDatabase).not.toHaveBeenCalled()
})
test('unlisted quotes, other stores and mixed-quote item sets cannot create mappings', async () => {
  for (const quote of [
    { store_id: 1, items: [{ item_id: 37, quote_id: '16' }] },
    { store_id: 2, items: [{ item_id: 37, quote_id: '14' }] },
    { store_id: 1, items: [{ item_id: 37, quote_id: '14' }, { item_id: 38, quote_id: '15' }] }
  ]) expect(await main({ ...params(), ...webhookRequest({ quote }) })).toMatchObject({ statusCode: 503 })
  expect(fixture.tables.get('coupon_cart_items')?.size ?? 0).toBe(0)
})
test('verified native cart moves update identity; another store cannot read the mapping', async () => {
  await main(params())
  const quote = nativeCartIdentitySchema.parse({ quote: { store_id: 1, items: [{ item_id: 37, quote_id: '15' }] } }).quote
  await recordCartIdentity(fixture.db, 1, quote)
  expect(await quoteForCartItem(fixture.db, 1, '37')).toBe('15')
  await expect(quoteForCartItem(fixture.db, 2, '37')).rejects.toMatchObject({ status: 409 })
})
test('unacknowledged writes fail explicitly and drain all in-flight mapping writes', async () => {
  let completed = 0
  fixture.setHook(async (collection, operation, row) => {
    if (collection !== 'coupon_cart_items') return
    if (operation === 'update' && row._id === '1:37') throw new Error('MAPPING_UNAVAILABLE')
    if (operation === 'updated') completed++
  })
  const quote = nativeCartIdentitySchema.parse({
    quote: { store_id: 1, items: [{ item_id: 37, quote_id: '14' }, { item_id: 38, quote_id: '14' }] }
  }).quote
  await expect(recordCartIdentity(fixture.db, 1, quote)).rejects.toThrow('MAPPING_UNAVAILABLE')
  expect(completed).toBe(1)
})
