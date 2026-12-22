import { couponCartOwner, couponCustomerKey } from '../src/coupons/keys'
import type { RuntimeParams } from '../src/types/webhooks'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'

jest.mock('../src/runtime/commerce-data', () => ({ commerceDataClient: jest.fn(), commerceClientForConnection: jest.fn() }))
jest.mock('../src/cache/published-cache', () => ({ getPublishedSnapshot: jest.fn() }))
const get = jest.fn()
const commerce: {
  commerceClientForConnection: jest.Mock
  commerceDataClient: jest.Mock<Promise<{
    client: { get: typeof get }; connection: { baseUrl: string; storeCode: string }
  }>, [RuntimeParams]>
} = require('../src/runtime/commerce-data')
const { loadShopperCart: loadNativeShopperCart, loadInactiveCouponStatus, numericCommerceUid }: typeof import('../src/coupons/commerce-cart') = require('../src/coupons/commerce-cart')
let fixture: RedemptionDatabase
const loadShopperCart = (params: RuntimeParams, cartId: string) => loadNativeShopperCart(params, cartId, fixture.db)
const cartId = 'a'.repeat(32)
const secret = 'ab'.repeat(32)
const params: RuntimeParams = { COMMERCE_STORE_ID: '1', COUPON_SECRET_KEY: secret }
const native = () => ({
  cart: {
    id: cartId, prices: { subtotal_excluding_tax: { value: 100, currency: 'USD' } },
    itemsV2: { items: [{
      uid: 'MQ==', quantity: 1, product: { sku: 'PARENT' }, configured_variant: { sku: 'CHILD' },
      prices: { price: { value: 100, currency: 'USD' }, row_total: { value: 100, currency: 'USD' } }
    }] }
  },
  customerGroup: { uid: 'MA==' }
})
const quote = () => ({
  id: 17, store_id: 1, customer: { id: null as number | null },
  items: [{ item_id: 1 }],
  currency: { base_currency_code: 'USD', quote_currency_code: 'USD' }
})
let fetch: jest.SpiedFunction<typeof globalThis.fetch>
beforeEach(async () => {
  fixture = await redemptionDatabase()
  await fixture.db.collection('coupon_cart_items').insertOne({ _id: '1:1', storeId: 1, quoteId: '17' })
  get.mockReset().mockReturnValue({ json: async () => quote() })
  commerce.commerceDataClient.mockResolvedValue({
    client: { get }, connection: { baseUrl: 'https://commerce.example.test', storeCode: 'default' }
  })
  commerce.commerceClientForConnection.mockReturnValue({ get })
  fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: native() }))
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })

test('inactive status verifies native access without reading prices, privileged quote or writing identity', async () => {
  expect(await loadInactiveCouponStatus(params, cartId, fixture.db)).toEqual({
    version: 0, phase: 'NONE', expiresAt: null, canRemove: false, codes: [], promotions: []
  })
  const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body))
  expect(body.query).not.toMatch(/prices|subtotal|customerSegments/)
  expect(body.variables).toEqual({ id: cartId })
  expect(get).not.toHaveBeenCalled()
  expect(fixture.tables.get('coupon_shopper_carts')?.size ?? 0).toBe(0)
})
test('inactive status preserves released version and removal reasons rather than claiming an active entitlement', async () => {
  const removals = [{ codeId: 'private-id', promotionId: 'test', reasonCode: 'COUPON_NO_LONGER_AVAILABLE', messageKey: 'coupons.unavailable' }]
  await fixture.db.collection('coupon_reservations').insertOne({
    _id: '1:17', storeId: 1, quoteId: '17', phase: 'RELEASED', version: 4, expiresAt: Date.now() + 60000, removals
  })
  expect(await loadInactiveCouponStatus(params, cartId, fixture.db))
    .toMatchObject({ phase: 'RELEASED', version: 4, canRemove: false, codes: [], promotions: [], removals })
  expect(get).not.toHaveBeenCalled()
})
test('known active reservations keep the full validation path without an extra native access request', async () => {
  await fixture.db.collection('coupon_shopper_carts').insertOne({ _id: `1:${cartId}`, storeId: 1, quoteId: '17' })
  await fixture.db.collection('coupon_reservations').insertOne({ _id: '1:17', storeId: 1, quoteId: '17', phase: 'RESERVED' })
  expect(await loadInactiveCouponStatus(params, cartId, fixture.db)).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})
test('an active reservation discovered after native access cannot use the inactive fast path', async () => {
  await fixture.db.collection('coupon_reservations').insertOne({ _id: '1:17', storeId: 1, quoteId: '17', phase: 'RESERVED' })
  expect(await loadInactiveCouponStatus(params, cartId, fixture.db)).toBeUndefined()
})
test('inactive status fails closed on cart-access errors, session mismatch and storage failure', async () => {
  fetch.mockResolvedValueOnce(Response.json({ errors: [{ message: 'not accessible' }] }))
  await expect(loadInactiveCouponStatus(params, cartId, fixture.db)).rejects.toMatchObject({ status: 404 })
  fetch.mockResolvedValueOnce(Response.json({ data: { ...native(), cart: { ...native().cart, id: 'another-cart' } } }))
  await expect(loadInactiveCouponStatus(params, cartId, fixture.db)).rejects.toMatchObject({ status: 404 })
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_reservations' && operation === 'read') throw new Error('STORAGE_UNAVAILABLE')
  })
  await expect(loadInactiveCouponStatus(params, cartId, fixture.db)).rejects.toThrow('STORAGE_UNAVAILABLE')
})
test('inactive status forwards native shopper authentication and rejects a logged-out response', async () => {
  const authenticated = { ...params, __ow_headers: { authorization: 'Bearer shopper-test-token' } }
  fetch.mockResolvedValueOnce(Response.json({ data: { ...native(), customer: { id: 'NDc=' } } }))
  expect(await loadInactiveCouponStatus(authenticated, cartId, fixture.db)).toMatchObject({ phase: 'NONE' })
  expect(fetch.mock.calls[0]![1]!.headers).toMatchObject({ Authorization: 'Bearer shopper-test-token' })
  expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body)).query).toContain('customer { id }')
  await expect(loadInactiveCouponStatus(authenticated, cartId, fixture.db)).rejects.toMatchObject({ status: 404 })
})
test.each([
  () => Response.json({}, { status: 503 }),
  () => new Response('invalid json'),
  () => Response.json({ data: {} })
])('inactive status treats unsupported native responses as upstream errors', async response => {
  fetch.mockResolvedValueOnce(response())
  await expect(loadInactiveCouponStatus(params, cartId, fixture.db)).rejects.toMatchObject({ status: 502 })
})
test('unlinked or empty native carts require the full gateway instead of fabricated inactive status', async () => {
  fixture.tables.get('coupon_cart_items')!.clear()
  expect(await loadInactiveCouponStatus(params, cartId, fixture.db)).toBeUndefined()
  const data = native()
  data.cart.itemsV2.items = []
  fetch.mockResolvedValueOnce(Response.json({ data }))
  expect(await loadInactiveCouponStatus(params, cartId, fixture.db)).toBeUndefined()
})

test('guest identity, group zero, quote ID and variant prices come from trusted Commerce', async () => {
  const result = await loadShopperCart(params, cartId)
  expect(result.quoteId).toBe('17')
  expect(result.owner).toBe(couponCartOwner(1, '17', undefined, secret))
  expect(result.pricing.quote.customer_group_id).toBe('0')
  expect(result.pricing.shippingAssignment.items[0]).toMatchObject({ item_id: '1', sku: 'CHILD', qty: 1, base_price: 100 })
  expect(fetch).toHaveBeenCalledWith('https://commerce.example.test/graphql', expect.objectContaining({
    redirect: 'error', headers: { 'Content-Type': 'application/json', Store: 'default' }
  }))
  expect(get).toHaveBeenCalledWith('carts/17', { timeout: 5000 })
})
test('verified unchanged cart mappings avoid writes while stale mappings are repaired after native validation', async () => {
  fetch.mockImplementation(async () => Response.json({ data: native() }))
  await loadShopperCart(params, cartId)
  let writes = 0
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_shopper_carts' && operation === 'update') writes++
  })
  expect((await loadShopperCart(params, cartId)).quoteId).toBe('17')
  expect(writes).toBe(0)
  fixture.tables.get('coupon_shopper_carts')!.get(`1:${cartId}`)!.quoteId = '999'
  expect((await loadShopperCart(params, cartId)).quoteId).toBe('17')
  expect(writes).toBe(1)
  expect(fixture.tables.get('coupon_shopper_carts')!.get(`1:${cartId}`)!.quoteId).toBe('17')
})
test('segment memberships come from the bound native cart query, never caller claims', async () => {
  fetch.mockResolvedValue(Response.json({ data: {
    ...native(), customerSegments: [{ uid: 'MQ==' }, { uid: '2' }, { uid: 'Mg==' }]
  } }))
  const result = await loadShopperCart({
    ...params, segmentIds: ['999'], customerSegments: [{ uid: '999' }]
  }, cartId)
  expect(result.segmentIds).toEqual(['1', '2'])
  const request = JSON.parse(String(fetch.mock.calls[0]![1]!.body))
  expect(request.variables).toEqual({ id: cartId })
  expect(request.query).toContain('customerSegments(cartId: $id) { uid }')
  expect(request.query).toContain('cart(cart_id: $id)')
  expect(JSON.stringify([...fixture.tables.get('coupon_shopper_carts')!.values()])).not.toContain('segmentIds')
})
test.each([
  undefined, null, {}, [{ uid: null }], [{ uid: 'invalid-uid' }], [{ uid: 'MQ==' }, { uid: '' }]
])('missing or malformed native memberships %j remain unknown despite caller claims', async customerSegments => {
  fetch.mockResolvedValue(Response.json({ data: { ...native(), customerSegments } }))
  const result = await loadShopperCart({ ...params, segmentIds: [], customerSegments: [] }, cartId)
  expect(result.segmentIds).toBeUndefined()
})
test('segment-only GraphQL errors preserve verified cart data but never trust partial memberships', async () => {
  fetch.mockResolvedValue(Response.json({
    data: { ...native(), customerSegments: [{ uid: 'MQ==' }] },
    errors: [{ message: 'Segment service unavailable', path: ['customerSegments'] }]
  }))
  const result = await loadShopperCart({ ...params, segmentIds: ['1'] }, cartId)
  expect(result.quoteId).toBe('17')
  expect(result.segmentIds).toBeUndefined()
})
test('a verified empty native membership list means no segments', async () => {
  fetch.mockResolvedValue(Response.json({ data: { ...native(), customerSegments: [] } }))
  expect((await loadShopperCart({ ...params, segmentIds: ['999'] }, cartId)).segmentIds).toEqual([])
})

test('a verified display context reuses its native cart and connection without discovery or GraphQL', async () => {
  commerce.commerceDataClient.mockClear()
  await loadNativeShopperCart(params, cartId, fixture.db, {
    verified: { native: native(), connection: { baseUrl: 'https://commerce.example.test', storeCode: 'default' } }
  })
  expect(commerce.commerceDataClient).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(get).toHaveBeenCalledWith('carts/17', { timeout: 5000 })
})
test('guest usage identity comes only from the privileged native quote email', async () => {
  get.mockReturnValue({ json: async () => ({ ...quote(), customer: { id: null, email: 'Guest@Example.com' } }) })
  const result = await loadShopperCart({ ...params, customer_email: 'forged@example.com' }, cartId)
  expect(result.customerKey).toBe(couponCustomerKey(1, undefined, 'guest@example.com', secret))
  expect(JSON.stringify(result)).not.toContain('example.com')
})
test('empty-cart status and removal reuse only a previously verified mapping and recheck native ownership', async () => {
  await loadShopperCart(params, cartId)
  const data = native()
  data.cart.itemsV2.items = []
  data.cart.prices.subtotal_excluding_tax.value = 0
  fetch.mockImplementation(async () => Response.json({ data }))
  get.mockReturnValue({ json: async () => ({ ...quote(), items: [] }) })
  const result = await loadNativeShopperCart(params, cartId, fixture.db, { allowEmpty: true })
  expect(result.quoteId).toBe('17')
  expect(result.pricing.shippingAssignment.items).toEqual([])
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 422 })
  get.mockReturnValue({ json: async () => ({ ...quote(), items: [], customer: { id: 47 } }) })
  await expect(loadNativeShopperCart(params, cartId, fixture.db, { allowEmpty: true }))
    .rejects.toMatchObject({ status: 404 })
})
test('an empty cart without verified history cannot select a privileged quote', async () => {
  const data = native()
  data.cart.itemsV2.items = []
  fetch.mockResolvedValue(Response.json({ data }))
  await expect(loadNativeShopperCart(params, cartId, fixture.db, { allowEmpty: true }))
    .rejects.toMatchObject({ status: 409 })
  expect(get).not.toHaveBeenCalled()
})
test('authenticated ownership must match both shopper GraphQL and privileged quote identity', async () => {
  fetch.mockImplementation(async () => Response.json({ data: { ...native(), customer: { id: 'NDc=' } } }))
  get.mockReturnValue({ json: async () => ({ ...quote(), customer: { id: 47 } }) })
  const request = { ...params, __ow_headers: { authorization: 'Bearer shopper-test-token' } }
  const result = await loadShopperCart(request, cartId)
  expect(result.owner).toBe(couponCartOwner(1, '17', '47', secret))
  expect(fetch.mock.calls[0]![1]!.headers).toMatchObject({ Authorization: 'Bearer shopper-test-token' })
  get.mockReturnValue({ json: async () => ({ ...quote(), customer: { id: 48 } }) })
  await expect(loadShopperCart(request, cartId)).rejects.toMatchObject({ status: 404 })
})
test('invalid shopper authorization is rejected before any Commerce request', async () => {
  await expect(loadShopperCart({ ...params, __ow_headers: { authorization: 'Basic invalid' } }, cartId))
    .rejects.toMatchObject({ status: 401 })
  expect(fetch).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
})
test.each([
  { currency: { base_currency_code: 'USD', quote_currency_code: 'EUR' } },
  { store_id: 2 },
  { customer: { id: 47 } }
])('quote currency/store/customer mismatches fail closed: %j', async changes => {
  get.mockReturnValue({ json: async () => ({ ...quote(), ...changes }) })
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: changes.currency ? 422 : 404 })
})
test('each line and cart currency must match the verified base currency', async () => {
  const data = native()
  data.cart.itemsV2.items[0]!.prices.row_total.currency = 'EUR'
  fetch.mockResolvedValue(Response.json({ data }))
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 422 })
  data.cart.itemsV2.items[0]!.prices.row_total.currency = 'USD'
  data.cart.prices.subtotal_excluding_tax.currency = 'EUR'
  fetch.mockResolvedValue(Response.json({ data }))
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 422 })
})
test('inaccessible, switched and logged-out customer carts cannot be used', async () => {
  fetch.mockResolvedValue(Response.json({ errors: [{ message: 'not accessible' }] }))
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 404 })
  fetch.mockResolvedValue(Response.json({ data: { ...native(), cart: { ...native().cart, id: 'another-cart' } } }))
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 404 })
  fetch.mockResolvedValue(Response.json({ data: native() }))
  await expect(loadShopperCart({ ...params, __ow_headers: { authorization: 'Bearer shopper-test-token' } }, cartId))
    .rejects.toMatchObject({ status: 404 })
  fetch.mockResolvedValue(Response.json({ data: { ...native(), customer: { id: '47' } } }))
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 404 })
})
test.each([
  () => Response.json({}, { status: 503 }),
  () => new Response('not json'),
  () => Response.json({ data: {} })
])('invalid native responses are upstream errors, not shopper input errors', async response => {
  fetch.mockResolvedValue(response())
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 502 })
})
test('privileged quote failures are propagated, never treated as a valid empty cart', async () => {
  get.mockReturnValue({ json: async () => { throw new Error('NATIVE_QUOTE_UNAVAILABLE') } })
  await expect(loadShopperCart(params, cartId)).rejects.toThrow('NATIVE_QUOTE_UNAVAILABLE')
})
test('missing native identity cannot fall back to an unsupported REST route or search other carts', async () => {
  fixture.tables.get('coupon_cart_items')!.clear()
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 409 })
  expect(get).not.toHaveBeenCalled()
})
test.each([{ id: 18 }, { items: [{ item_id: 2 }] }])('stale or conflicting native mappings fail closed: %j', async changes => {
  get.mockReturnValue({ json: async () => ({ ...quote(), ...changes }) })
  await expect(loadShopperCart(params, cartId)).rejects.toMatchObject({ status: 404 })
})
test.each(['', '01', '-1', 'MA==', 'MQ', 'not-base64', 'dXNlcjox'])('unsupported native identifier %s is rejected', value => {
  expect(() => numericCommerceUid(value)).toThrow('unsupported identifier')
})
test('only the customer group accepts canonical zero', () => {
  expect(numericCommerceUid('MA==', true)).toBe('0')
  expect(numericCommerceUid('MQ==')).toBe('1')
  expect(numericCommerceUid('47')).toBe('47')
})
