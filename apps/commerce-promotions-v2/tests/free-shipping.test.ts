import { pricingOfferSchema, type PricingOffer } from '../src/types/offers'
import { evaluateTotals } from '../src/engine/evaluators'
import { cart, context } from './fixtures'

const get = jest.fn()
const post = jest.fn()
const put = jest.fn()
const del = jest.fn()
jest.mock('../src/runtime/commerce-data', () => ({
  commerceDataClient: jest.fn(async () => ({
    client: { get, post, put, delete: del },
    connection: { storeCode: 'default', currency: 'USD' }
  }))
}))
const { syncFreeShipping }: typeof import('../src/runtime/free-shipping') = require('../src/runtime/free-shipping')

const now = Date.parse('2030-06-15T12:00:00Z')
const params = { COMMERCE_STORE_ID: '1' }
const shipping = (extra: Record<string, unknown> = {}): PricingOffer => pricingOfferSchema.parse({
  id: 'ship', description: 'Ship free over $75', status: 'ACTIVE', priority: 10, type: 'FREE_SHIPPING',
  minimum_subtotal: 75, valid_from: '2030-06-01T00:00:00Z', valid_to: '2030-07-01T00:00:00Z', ...extra
})
const managed = (rule_id: number, offerId: string, website_ids = [4]) =>
  ({ rule_id, website_ids, description: `Free shipping managed by Commerce Promotions. [commerce-promotions:${offerId}]` })
let live: object[]
const ok = { json: async () => ({}) }

beforeEach(() => {
  jest.clearAllMocks()
  live = []
  get.mockImplementation((path: string) => ({ json: async () => {
    if (path === 'store/storeViews') return [{ id: 1, code: 'default', website_id: 4 }]
    if (path === 'customerGroups/search') return { items: [{ id: 3 }, { id: 0 }, { id: 1 }] }
    if (path === 'salesRules/search') return { items: live, total_count: live.length }
    throw new Error(`Unexpected test GET ${path}`)
  } }))
  post.mockReturnValue(ok); put.mockReturnValue(ok); del.mockReturnValue(ok)
})

test('a new free-shipping offer becomes a Commerce rule for every customer group, applied to every item', async () => {
  await syncFreeShipping(params, [shipping()], now)
  expect(post).toHaveBeenCalledWith('salesRules', expect.objectContaining({ json: { rule: expect.objectContaining({
    name: 'Ship free over $75', is_active: true, website_ids: [4], customer_group_ids: [0, 1, 3], coupon_type: 'NO_COUPON',
    simple_free_shipping: '1', discount_amount: 0, from_date: '2030-06-01', to_date: '2030-06-30',
    description: expect.stringContaining('[commerce-promotions:ship]'),
    condition: expect.objectContaining({ conditions: [expect.objectContaining({ attribute_name: 'base_subtotal_with_discount', operator: '>=', value: '75' })] })
  }) } }))
  expect(get.mock.calls.find(([path]) => path === 'salesRules/search')?.[1].searchParams.get('searchCriteria[filterGroups][0][filters][0][value]'))
    .toBe('%[commerce-promotions:%')
})

test.each([
  ['a draft', { status: 'DRAFT' }, false],
  ['an ended offer', { status: 'EXPIRED' }, false],
  ['a scheduled offer', { status: 'SCHEDULED', valid_from: '2030-06-20T00:00:00Z' }, true],
  ['an offer past its end date', { valid_from: '2030-05-01T00:00:00Z', valid_to: '2030-06-01T00:00:00Z' }, false]
])('%s updates its existing rule with the matching activation', async (_label, extra, active) => {
  live = [managed(7, 'ship')]
  await syncFreeShipping(params, [shipping(extra)], now)
  expect(put).toHaveBeenCalledWith('salesRules/7', expect.objectContaining({ json: { rule: expect.objectContaining({ is_active: active }) } }))
  expect(post).not.toHaveBeenCalled()
  expect(del).not.toHaveBeenCalled()
})

test('archived or removed offers lose their rule; duplicates and other websites are handled safely', async () => {
  live = [managed(7, 'ship'), managed(8, 'gone'), managed(9, 'kept'), managed(10, 'kept'), managed(11, 'other-site', [99])]
  await syncFreeShipping(params, [shipping({ status: 'ARCHIVED' }), shipping({ id: 'kept' })], now)
  expect(del.mock.calls.map(([path]) => path)).toEqual(['salesRules/7', 'salesRules/8', 'salesRules/10'])
  expect(put.mock.calls.map(([path]) => path)).toEqual(['salesRules/9'])
  expect(post).not.toHaveBeenCalled()
})

test('free shipping is whole-cart only and never reaches cart pricing', () => {
  expect(() => shipping({ skus: ['A'] })).toThrow('whole cart')
  expect(() => shipping({ minimum_subtotal: 0 })).toThrow()
  expect(evaluateTotals(cart(), context({ rules: [], offers: [shipping({ valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z' })] })))
    .toEqual([{ op: 'success' }])
})
