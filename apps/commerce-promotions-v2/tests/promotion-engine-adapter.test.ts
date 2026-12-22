import { promotionProfileSchema, enginePromotionSchema } from '../src/promotion-engine/types'
import { evaluateTotalsDetailed } from '../src/engine/evaluators'
import { cart, context, facts, rule } from './fixtures'

const promotion = (overrides = {}) => enginePromotionSchema.parse({
  id: 'engine', description: 'Promotion Engine cart saving', status: 'ACTIVE', valid_from: null, valid_to: null,
  priority: 1, requires_redemption: false, scope: 'CART', benefit: { type: 'PERCENT', value: 10 },
  ...overrides
})
const profile = (promotions: ReturnType<typeof promotion>[]) => promotionProfileSchema.parse({
  schemaVersion: 2, enabled: true, websiteId: 'main',
  websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }], promotions
})

test('Promotion Engine cart calculations use the Commerce payload price and ignore published catalog definitions', () => {
  const priced = cart({
    total: { subtotal: 80, base_subtotal: 80, base_shipping_amount: 0, base_shipping_discount_amount: 0, base_discount_amount: 0 },
    shippingAssignment: { items: [{ item_id: '1', sku: 'A', qty: 1, price: 80, base_price: 80, row_total: 80, base_row_total: 80 }] }
  })
  const ctx = context({ rules: [], promotion_profile: profile([promotion({ id: 'catalog', scope: 'CATALOG' }), promotion()]) })
  const totals = evaluateTotalsDetailed(priced, ctx)
  expect(totals.result?.base_discount).toBe(8)
  expect(totals.applied.map(value => [value.id, value.discount])).toEqual([['engine', 800]])
})
test('category targets use live product facts and require them to be loaded', () => {
  const overrides = { rules: [], promotion_profile: profile([promotion({ target: { categoryIds: ['10'] } })]) }
  expect(() => evaluateTotalsDetailed(cart(), context(overrides))).toThrow('PRODUCT_FACTS_NOT_LOADED')
  expect(evaluateTotalsDetailed(cart(), context(overrides, facts({ A: { categoryIds: ['10'] } }))).result?.base_discount).toBe(10)
  expect(evaluateTotalsDetailed(cart(), context(overrides, facts({ A: { categoryIds: ['20'] } }))).patches).toEqual([{ op: 'success' }])
})
test.each(['BEST_VALUE', 'EXCLUSIVE_GLOBAL'] as const)('Promotion Engine rejects executable draft %s coupon parents at publication', stacking_mode => {
  expect(() => context({ promotion_profile: profile([]), rules: [rule({
    status: 'DRAFT', requires_redemption: true, stacking_mode
  })] })).toThrow('cannot be combined')
})
test('authorized zero-value Promotion Engine coupons remain applied without a native discount patch', () => {
  const ctx = context({ rules: [], promotion_profile: profile([
    promotion({ status: 'DRAFT', requires_redemption: true, benefit: { type: 'PERCENT', value: 0 } })
  ]) })
  const result = evaluateTotalsDetailed(cart(), { ...ctx, authorizedPromotionIds: new Set(['engine']) })
  expect(result.patches).toEqual([{ op: 'success' }])
  expect(result.applied).toEqual([expect.objectContaining({ id: 'engine', discount: 0 })])
  expect(evaluateTotalsDetailed(cart(), ctx).applied).toEqual([])
})

describe('caps, every-$X steps and reward options price consistently in the unified engine', () => {
  const line = (item_id: string, sku: string, qty: number, price: number) =>
    ({ item_id, sku, qty, price, base_price: price, row_total: price * qty, base_row_total: price * qty })
  const twoLines = (a: ReturnType<typeof line>, b: ReturnType<typeof line>) => cart({
    total: { subtotal: a.row_total + b.row_total, base_subtotal: a.row_total + b.row_total, base_shipping_amount: 0, base_shipping_discount_amount: 0, base_discount_amount: 0 },
    shippingAssignment: { items: [a, b] }
  })
  const offerBase = { status: 'ACTIVE', priority: 10, valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', type: 'BOGO' }
  test.each([
    ['a capped percent', { rules: [rule({ value: 20, maximum_discount: 20 })] }],
    ['an every-$X step with a cap', { rules: [rule({ kind: 'STEP', value: 10, step_amount: 40, maximum_discount: 15 })] }],
    ['an every-$X step on targeted products', { rules: [rule({ kind: 'STEP', value: 5, step_amount: 30, skus: ['B'] })] }],
    ['an amount-off cross reward with a limit', { rules: [], offers: [{ ...offerBase, id: 'x', description: 'x', skus: ['A'], reward_skus: ['B'], buy: 1, free: 1, reward_type: 'AMOUNT_OFF', reward_amount: 4, maximum_rewards: 2 }] }],
    ['a fixed-price same-product reward with a cap', { rules: [], offers: [{ ...offerBase, id: 'y', description: 'y', skus: ['A', 'B'], buy: 1, free: 1, reward_type: 'FIXED_PRICE', reward_amount: 5, maximum_discount: 30 }] }]
  ])('%s', (_label, overrides) => {
    const payload = twoLines(line('1', 'A', 4, 20), line('2', 'B', 3, 12.5))
    const withoutProfile = evaluateTotalsDetailed(payload, context(overrides as never))
    const withProfile = evaluateTotalsDetailed(payload, context({ ...(overrides as Record<string, unknown>), promotion_profile: profile([]) } as never))
    expect(withoutProfile.result?.base_discount).toBeGreaterThan(0)
    expect(withProfile.result?.base_discount).toBe(withoutProfile.result?.base_discount)
  })
})
