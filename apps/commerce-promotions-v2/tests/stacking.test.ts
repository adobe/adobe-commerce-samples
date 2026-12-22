import { evaluatePromotions } from '../src/promotion-engine/engine'
import { promotionProfileSchema, type PromotionEngineInput } from '../src/promotion-engine/types'
import { defaultConfig } from '../src/types/config'
import { now, rule } from './fixtures'
import type { Rule } from '../src/types/rules'

const defaultProfile = promotionProfileSchema.parse({
  schemaVersion: 2, enabled: true, websiteId: 'default',
  websites: [{ id: 'default', currency: 'USD', timeZone: 'UTC', storeIds: [1] }],
  promotions: []
})

const run = (
  rules: Rule[],
  extra: {
    lines?: { id: string; sku: string; subtotal: number }[]
    shipping?: number
    config?: typeof defaultConfig
    checkBudget?: () => void
    bases?: Map<string, number>
  } = {}
) => {
  const cfg = extra.config ?? defaultConfig
  const items: PromotionEngineInput['items'] = (extra.lines ?? [{ id: '1', sku: 'A', subtotal: 10000 }]).map(line => ({
    id: line.id, sku: line.sku, quantity: 1, unitPrice: line.subtotal
  }))
  const shipping = extra.shipping ?? 1000
  const result = evaluatePromotions(defaultProfile, {
    websiteId: 'default', currency: 'USD', time: now, items,
    shippingMethods: shipping > 0 ? [{ code: 'flatrate', amount: shipping, rank: 1 }] : [],
    legacyRules: rules.map(r => ({ ...r, stacking_mode: r.stacking_mode ?? cfg.stacking_behavior.default_stacking_mode })),
    allowLegacyStacking: true,
    allowShippingOverride: cfg.stacking_behavior.allow_shipping_discount_override,
    checkBudget: extra.checkBudget
  })
  if (extra.bases && result.bases) {
    for (const [k, v] of result.bases) extra.bases.set(k, v)
  }
  return result
}

test('ADDITIVE uses original subtotal', () => {
  expect(run([rule({ stacking_mode: 'ADDITIVE' }), rule({ id: 'b', stacking_mode: 'ADDITIVE' })]).discount).toBe(2000)
})
test('COMPOUND uses reduced subtotal', () => {
  expect(run([rule(), rule({ id: 'b' })]).discount).toBe(1900)
})
test('priority ascending and ID ties are deterministic', () => {
  const result = run([rule({ id: 'b' }), rule({ id: 'c', priority: 5 }), rule()])
  expect(result.applied.map(r => r.id)).toEqual(['c', 'a', 'b'])
})
test('EXCLUSIVE_GLOBAL wipes all earlier merchandise and shipping discounts and stops', () => {
  const result = run([
    rule({ id: 'ship', scope: 'SHIPPING', priority: 1 }),
    rule(), rule({ id: 'exclusive', priority: 20, value: 5, stacking_mode: 'EXCLUSIVE_GLOBAL' }),
    rule({ id: 'last', priority: 30 })
  ])
  expect(result.discount).toBe(500)
  expect(result.shippingMethods.get('flatrate')?.discount ?? 0).toBe(0)
  expect(result.applied.map(r => r.id)).toEqual(['exclusive'])
})
test('global stop prevents all subsequent scopes', () => {
  expect(run([rule({ stop_further_processing: true }), rule({ id: 'b', priority: 20, scope: 'SHIPPING' })]).applied).toHaveLength(1)
})
test('scoped stop allows cart and shipping rules', () => {
  const result = run([
    rule({ scope: 'ITEM', stop_scope_processing: true }),
    rule({ id: 'b', priority: 20, scope: 'ITEM' }),
    rule({ id: 'c', priority: 30 }),
    rule({ id: 'd', priority: 40, scope: 'SHIPPING' })
  ])
  expect(result.applied.map(r => r.id)).toEqual(['a', 'c', 'd'])
})
test('shipping override switch is honored after item stop', () => {
  const config = { ...defaultConfig, stacking_behavior: { ...defaultConfig.stacking_behavior, allow_shipping_discount_override: false } }
  expect(run([rule({ scope: 'ITEM', stop_scope_processing: true }), rule({ id: 'b', scope: 'SHIPPING', priority: 20 })], { config }).applied).toHaveLength(1)
})
test('exclusive groups reserve only when a rule applies', () => {
  expect(run([
    rule({ exclusive_group: 'vip', minimum_subtotal: 200 }),
    rule({ id: 'b', exclusive_group: 'vip', priority: 20 }),
    rule({ id: 'c', exclusive_group: 'vip', priority: 30 })
  ]).applied.map(r => r.id)).toEqual(['b'])
})
test('BEST_VALUE selects one maximum and only its flags apply', () => {
  const result = run([
    rule({ stacking_mode: 'BEST_VALUE', exclusive_group: 'vip', stop_further_processing: true }),
    rule({ id: 'b', priority: 20, stacking_mode: 'BEST_VALUE', exclusive_group: 'vip', value: 25 }),
    rule({ id: 'c', priority: 30, value: 10 })
  ])
  expect(result.applied.map(r => r.id)).toEqual(['b', 'c'])
  expect(result.discount).toBe(3250)
})
test('BEST_VALUE never erases a subsequent unrelated rule', () => {
  expect(run([
    rule({ stacking_mode: 'BEST_VALUE', value: 10 }),
    rule({ id: 'b', priority: 20, value: 10 }),
    rule({ id: 'c', priority: 30, stacking_mode: 'BEST_VALUE', value: 20 })
  ]).discount).toBe(3520)
})
test('winning BEST_VALUE stop flags apply after selection', () => {
  expect(run([
    rule({ stacking_mode: 'BEST_VALUE' }),
    rule({ id: 'b', stacking_mode: 'BEST_VALUE', priority: 20, value: 30, stop_further_processing: true }),
    rule({ id: 'c', priority: 30 })
  ]).applied.map(r => r.id)).toEqual(['b'])
})
test('SKU eligibility never allocates to ineligible items', () => {
  const result = run([rule({ skus: ['B'] })], { lines: [
    { id: '1', sku: 'A', subtotal: 10000 }, { id: '2', sku: 'B', subtotal: 5000 }
  ] })
  expect(result.discount).toBe(500)
  expect(result.allocations.get('1') ?? 0).toBe(0)
  expect(result.allocations.get('2')).toBe(500)
})
test('caps prevent negative totals', () => {
  expect(run([rule({ kind: 'FIXED', value: 500 })]).discount).toBe(10000)
})
test('highest qualifying milestone wins even when steps are unsorted', () => {
  expect(run([rule({ kind: 'MILESTONE', milestones: [{ threshold: 150, discount: 25 }, { threshold: 75, discount: 10 }] })]).discount).toBe(1000)
})
test('redemption-required rules are never granted without a distributed reservation', () => {
  expect(run([rule({ requires_redemption: true })]).discount).toBe(0)
})
test('budget is checked during rule traversal', () => {
  expect(() => run([rule()], { checkBudget: () => { throw new Error('timeout') } })).toThrow('timeout')
})

describe('maximum discount and every-$X promotions', () => {
  const lines = [{ id: '1', sku: 'A', subtotal: 10001 }, { id: '2', sku: 'B', subtotal: 5000 }]
  test('a cap bounds a percent promotion exactly and splits it across lines', () => {
    const result = run([rule({ value: 20, maximum_discount: 25 })], { lines })
    expect(result.discount).toBe(2500)
    expect([...result.applied[0]!.allocations.values()].reduce((sum, value) => sum + value, 0)).toBe(2500)
    expect(run([rule({ value: 20, maximum_discount: 100 })], { lines }).discount).toBe(3000)
  })
  test('every-$X takes the step discount once per whole step of eligible spend', () => {
    const step = (subtotal: number, extra: Partial<Rule> = {}) => run([rule({ kind: 'STEP', value: 10, step_amount: 100, ...extra })],
      { lines: [{ id: '1', sku: 'A', subtotal }] }).discount
    expect(step(9999)).toBe(0)
    expect(step(10000)).toBe(1000)
    expect(step(29999)).toBe(2000)
    expect(step(50000, { maximum_discount: 25 })).toBe(2500)
  })
  test('every-$X measures only targeted lines, after earlier promotions, and reports its basis', () => {
    const bases = new Map<string, number>()
    const result = run([rule({ id: 'first', value: 10, priority: 1 }), rule({ kind: 'STEP', value: 10, step_amount: 50, skus: ['A'] })], { lines, bases })
    // 10% of 150.01 is 15.00; A's share is 10.01 (the residual cent goes to the larger line), leaving 90.00 → one step.
    expect(result.applied.find(value => value.id === 'a')).toMatchObject({ discount: 1000 })
    expect(bases.get('a')).toBe(9000)
  })
  test('the schema keeps steps and caps on the kinds that use them', () => {
    expect(() => rule({ kind: 'STEP' })).toThrow('spend step')
    expect(() => rule({ step_amount: 100 })).toThrow('spend step')
    expect(() => rule({ kind: 'FIXED', maximum_discount: 5 })).toThrow('maximum discount')
  })
})
