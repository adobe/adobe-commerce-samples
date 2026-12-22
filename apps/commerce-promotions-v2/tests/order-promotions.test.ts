import type { DbClient, DbCollection } from '@adobe/aio-lib-db'
import { testDatabase } from './database-fixture'
import { promotionProfileSchema } from '../src/promotion-engine/types'
import { snapshot, context } from './fixtures'
import { emptyPresentation } from '../src/types/presentation'
import { defaultConfig } from '../src/types/config'

const commerceDataClient = jest.fn()
jest.mock('../src/runtime/commerce-data', () => ({ commerceDataClient }))
jest.mock('../src/db/documents', () => ({
  ...jest.requireActual('../src/db/documents'), findDocument: jest.fn()
}))
const { recordOrderPromotions, readOrderPromotions }:
  typeof import('../src/runtime/order-promotions') = require('../src/runtime/order-promotions')
const find = jest.mocked(require('../src/db/documents') as typeof import('../src/db/documents')).findDocument
const profile = promotionProfileSchema.parse({
  schemaVersion: 2, enabled: true, websiteId: 'main',
  websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }],
  promotions: [{
    id: 'engine', description: 'Original offer', status: 'ACTIVE', valid_from: null, valid_to: null,
    priority: 1, requires_redemption: false, scope: 'CART', benefit: { type: 'PERCENT', value: 10 }
  }]
})
const order = (discount = 10) => ({
  quote_id: '1', store_id: 1, increment_id: 'ORDER-1', customer_id: null, customer_group_id: 1,
  base_currency_code: 'USD', base_subtotal: 100, base_shipping_amount: 0, base_discount_amount: -discount,
  items: [{
    quote_item_id: '1', sku: 'A', qty_ordered: 1, base_price: 100, base_row_total: 100,
    base_discount_amount: discount, parent_item_id: null, parent_item: { quote_item_id: null }
  }]
})
const revision = '6a48ebe4-ce9d-4c64-bec7-270318bd55db'
const metadata = {
  ...emptyPresentation(1), version: 1, revision, updatedAt: '2026-01-01T00:00:00Z',
  settings: { timeZone: 'UTC', storeViews: {} },
  promotions: [{ promotionId: 'engine', default: { label: 'Original label' }, storeViews: {}, canBeDisplayed: true }]
}
let db: DbClient
let captured: Record<string, unknown> | null
let liveMetadata = metadata
const written = jest.fn()
beforeEach(async () => {
  jest.clearAllMocks()
  db = await testDatabase()
  captured = null
  liveMetadata = metadata
  const original = db.collection.bind(db)
  jest.spyOn(db, 'collection').mockImplementation(<T extends object>(name: string): DbCollection<T> => {
    const collection = original<T>(name)
    jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(async (_filter, update) => {
      written(name, update)
      captured ??= update.$setOnInsert ? { ...structuredClone(update.$setOnInsert) } : null
      if (captured) Object.assign(captured, structuredClone(update.$set ?? {}))
      return structuredClone(captured) as T | null
    })
    return collection
  })
  find.mockImplementation(async (_collection, filter) => {
    if ('_id' in filter && filter._id === 'store:1') return { presentation: liveMetadata }
    if ('_id' in filter && filter._id === `1:${revision}`) return { presentation: metadata }
    if ('_id' in filter && filter._id === 'test-revision') return { snapshot: snapshot({ rules: [], promotion_profile: profile }) }
    return captured
  })
})
afterEach(async () => { await db.close(); jest.restoreAllMocks() })

test('automatic Promotion Engine orders require exact financial reconciliation before immutable attribution is captured', async () => {
  const ctx = context({ rules: [], promotion_profile: profile })
  await expect(recordOrderPromotions(db, order(11), ctx)).rejects.toThrow('TOTALS_MISMATCH')
  expect(written).not.toHaveBeenCalled()
  await recordOrderPromotions(db, order(), ctx)
  expect(captured).toMatchObject({
    pricingRevision: 'test-revision', presentationRevision: revision,
    promotions: [{ id: 'engine', discount: 1000, allocations: [{ itemId: '1', discount: 1000 }] }]
  })
  const first = structuredClone(captured)
  liveMetadata = { ...metadata, promotions: metadata.promotions.map(value => ({ ...value, default: { label: 'New label' } })) }
  await recordOrderPromotions(db, order(), ctx)
  expect(captured).toEqual(first)
})

test.each(['disabled', 'BYPASS', 'SHADOW_SIMULATION'] as const)('Commerce native pricing survives %s app enforcement', async mode => {
  const ctx = context({ rules: [], promotion_profile: profile, config: { ...defaultConfig, general: {
    ...defaultConfig.general,
    ...(mode === 'disabled' ? { enabled: false } : { execution_mode: mode })
  } } })
  const native = { ...order(0), base_subtotal: 90,
    items: order(0).items.map(item => ({ ...item, base_price: 90, base_row_total: 90 })) }
  await expect(recordOrderPromotions(db, native, ctx)).resolves.toBeUndefined()
  await expect(recordOrderPromotions(db, { ...native, base_discount_amount: -1 }, ctx)).rejects.toThrow('TOTALS_MISMATCH')
})

test('switching Promotion Engine off cannot bypass place-order validation of stale discounts', async () => {
  const disabled = context({ rules: [], promotion_profile: { ...profile, enabled: false } })
  await expect(recordOrderPromotions(db, order(), disabled)).rejects.toThrow('TOTALS_MISMATCH')
  expect(written).not.toHaveBeenCalled()
  await recordOrderPromotions(db, order(0), disabled)
  expect(captured).toMatchObject({ promotions: [] })
})

test('published catalog definitions are not attributed; cart discounts apply to the Commerce price', async () => {
  const catalogProfile = promotionProfileSchema.parse({
    ...profile,
    promotions: [
      { ...profile.promotions[0], id: 'catalog', scope: 'CATALOG' },
      ...profile.promotions
    ]
  })

  const native = {
    ...order(9), base_subtotal: 90,
    items: order(9).items.map(item => ({ ...item, base_price: 90, base_row_total: 90 }))
  }
  await recordOrderPromotions(db, native, context({ rules: [], promotion_profile: catalogProfile }))
  expect(captured).toMatchObject({ promotions: [{ id: 'engine', scope: 'CART', discount: 900 }] })
  expect((captured?.promotions as unknown[]).length).toBe(1)
})

test('historical reads verify native order proof and use captured definitions, never current rules or labels', async () => {
  await recordOrderPromotions(db, order(), context({ rules: [], promotion_profile: profile }))
  liveMetadata = {
    ...metadata, version: 2,
    promotions: metadata.promotions.map(value => ({ ...value, default: { label: 'Changed label' } }))
  }
  const get = jest.fn().mockReturnValue({ json: async () => ({
    ...order(), entity_id: 123, items: order().items.map(item => ({ ...item, item_id: 501 }))
  }) })
  commerceDataClient.mockResolvedValue({ client: { get }, connection: { storeCode: 'default' } })
  const history = await readOrderPromotions(db, { COMMERCE_STORE_ID: '1' }, '123', commerceDataClient)
  expect(history).toMatchObject({
    orderId: '123', pricingRevision: 'test-revision',
    promotions: [{ id: 'engine', discount: 1000, presentation: { label: 'Original label' },
      allocations: [{ itemId: '1', orderItemId: '501', discount: 1000 }] }]
  })
  expect(get).toHaveBeenCalledWith('orders/123', { timeout: 5000 })
  commerceDataClient.mockResolvedValue({ client: { get: () => ({ json: async () => ({ ...order(), store_id: 2, entity_id: 123 }) }) },
    connection: { storeCode: 'other' } })
  await expect(readOrderPromotions(db, { COMMERCE_STORE_ID: '1' }, '123', commerceDataClient)).rejects.toThrow('PROOF_MISMATCH')
})
