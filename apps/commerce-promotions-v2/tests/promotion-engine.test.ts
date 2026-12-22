import { evaluatePromotions, productPromotionIds } from '../src/promotion-engine/engine'
import { promotionProfileSchema, enginePromotionSchema, type PromotionEngineInput, type PromotionProfile, type EnginePromotion } from '../src/promotion-engine/types'
import { pricingOfferSchema } from '../src/types/offers'
import { rule } from './fixtures'

const time = Date.parse('2026-07-15T12:00:00Z')
const promotion = (overrides: Partial<EnginePromotion> = {}): EnginePromotion => enginePromotionSchema.parse({
  id: 'a', description: 'Engine promotion', status: 'ACTIVE', requires_redemption: false,
  valid_from: null, valid_to: null, priority: 10, scope: 'CART', benefit: { type: 'PERCENT', value: 10 }, ...overrides
})
const profile = (promotions: EnginePromotion[], overrides: Partial<PromotionProfile> = {}): PromotionProfile => promotionProfileSchema.parse({
  schemaVersion: 2, enabled: true, websiteId: 'us',
  websites: [
    { id: 'us', currency: 'USD', timeZone: 'America/Los_Angeles', storeIds: [1] },
    { id: 'jp', currency: 'JPY', timeZone: 'Asia/Tokyo', storeIds: [2] }
  ], promotions, ...overrides
})
const input = (overrides: Partial<PromotionEngineInput> = {}): PromotionEngineInput => ({
  websiteId: 'us', currency: 'USD', time,
  items: [{ id: '1', sku: 'A', quantity: 1, unitPrice: 10000 }], ...overrides
})
const run = (promotions: EnginePromotion[], overrides: Partial<PromotionEngineInput> = {}) => evaluatePromotions(profile(promotions), input(overrides))
const catalog = (overrides: Partial<EnginePromotion> = {}) => promotion({ scope: 'CATALOG', ...overrides })

describe('Promotion Engine pricing basis, dates and websites', () => {
  test('target prices use the remaining price even when percentage basis is original', () => {
    const result = run([
      promotion({ id: 'percent', priority: 1 }),
      promotion({ id: 'target', priority: 2, benefit: { type: 'TARGET_PRICE', value: 80 }, percentageBasis: 'ORIGINAL' })
    ])
    expect(result.total).toBe(8000)
    expect(result.cartDiscount).toBe(2000)
  })

  test('zero-value authorized tags remain eligible', () => {
    const result = run([promotion({ requires_redemption: true, status: 'DRAFT', benefit: { type: 'PERCENT', value: 0 } })], {
      authorizedPromotionIds: new Set(['a'])
    })
    expect(result.applied).toEqual([expect.objectContaining({ id: 'a', discount: 0 })])
    expect(result.total).toBe(10000)
  })

  test('invalid timestamp calendars and inverted mixed-format windows reject', () => {
    expect(() => promotion({ valid_from: '2026-02-31T12:00:00Z' })).toThrow()
    expect(() => profile([promotion({ valid_from: '2027-01-01', valid_to: '2026-01-01T00:00:00Z' })])).toThrow('End must follow')
    expect(() => profile([promotion({ valid_from: '2026-07-15', valid_to: '2026-07-15T08:00:00Z' })], {
      websites: [{ id: 'us', currency: 'USD', timeZone: 'America/Los_Angeles', storeIds: [1] }]
    })).not.toThrow()
  })

  test('stored catalog-scope definitions are ignored: Commerce prices already include catalog rules', () => {
    const result = run([
      catalog({ id: 'percent', benefit: { type: 'PERCENT', value: 20 } }),
      promotion({ id: 'cart', priority: 40 })
    ], { items: [{ id: '1', sku: 'A', quantity: 2, unitPrice: 8000 }] })
    expect(result).toMatchObject({ subtotal: 16000, cartDiscount: 1600, discount: 1600, total: 14400 })
    expect(result.lines.get('1')).toEqual({ id: '1', sku: 'A', quantity: 2, unitPrice: 8000, cartDiscount: 1600, subtotal: 16000, total: 14400 })
    expect(result.applied.map(p => p.id)).toEqual(['cart'])
    expect(result.decisions.map(p => p.id)).toEqual(['cart'])
    expect(productPromotionIds(profile([catalog(), promotion({ id: 'cart' })]), input(), input().items[0]!)).toEqual(['cart'])
  })

  test('local end dates are inclusive in the website time zone; timestamp end is exclusive', () => {
    const p = promotion({ valid_from: '2026-07-15', valid_to: '2026-07-15' })
    expect(run([p], { time: '2026-07-16T06:59:59Z' }).discount).toBe(1000)
    expect(run([p], { time: '2026-07-16T07:00:00Z' }).discount).toBe(0)
    expect(run([p], { websiteId: 'jp', currency: 'JPY', time: '2026-07-15T15:00:00Z' }).discount).toBe(0)
    expect(run([promotion({ valid_to: '2026-07-15T12:00:00Z' })]).discount).toBe(0)
  })

  test('website restrictions and currency validation do not convert currencies', () => {
    expect(run([promotion({ websiteIds: ['jp'] })]).discount).toBe(0)
    expect(() => run([], { currency: 'EUR' })).toThrow('currency mismatch')
    expect(() => run([], { websiteId: 'missing' })).toThrow('Unknown Promotion Engine website')
  })
})

describe('Promotion Engine cart scenarios', () => {
  test('fixed per-unit discount observes each line quantity cap independently', () => {
    const result = run([promotion({ benefit: { type: 'FIXED', value: 3, per: 'UNIT', maxQuantityPerLine: 2 } })], {
      items: [{ id: 'a', sku: 'A', quantity: 5, unitPrice: 1000 }, { id: 'b', sku: 'B', quantity: 1, unitPrice: 1000 }]
    })
    expect(result.cartAllocations).toEqual(new Map([['a', 600], ['b', 300]]))
  })

  test('same-SKU BOGO counts complete buy-plus-free groups across split lines', () => {
    const result = run([promotion({ benefit: { type: 'BOGO', buy: 2, free: 1 } })], {
      items: [
        { id: 'a', sku: 'A', quantity: 2, unitPrice: 1000 },
        { id: 'b', sku: 'A', quantity: 5, unitPrice: 1000 },
        { id: 'c', sku: 'B', quantity: 2, unitPrice: 2000 }
      ]
    })
    expect(result.cartDiscount).toBe(2000)
    expect(result.cartAllocations.get('c')).toBe(0)
    expect(() => promotion({ benefit: { type: 'BOGO', buy: 1, free: 2 } })).toThrow('free must not exceed buy')
  })

  test('X qualifiers and Y beneficiaries use explicit repeating ratios and benefit unit selection', () => {
    const p = promotion({
      target: { skus: ['Y', 'Z'] }, benefit: {
        type: 'BUY_X_GET_Y', qualifier: { skus: ['X'] }, buy: 2, get: 3,
        discount: { type: 'PERCENT', value: 50 }, repeat: true, overlap: 'DISALLOW', selection: 'MOST_EXPENSIVE'
      }
    })
    const result = run([p], { items: [
      { id: 'x', sku: 'X', quantity: 4, unitPrice: 1000 },
      { id: 'y', sku: 'Y', quantity: 5, unitPrice: 2000 },
      { id: 'z', sku: 'Z', quantity: 4, unitPrice: 3000 }
    ] })
    expect(result.cartAllocations).toEqual(new Map([['x', 0], ['y', 2000], ['z', 6000]]))
    expect(result.cartDiscount).toBe(8000)
  })

  test('cross-SKU ratios do not award an incomplete beneficiary set and repeat=false awards only once', () => {
    const benefit = {
      type: 'BUY_X_GET_Y' as const, qualifier: { skus: ['X'] }, buy: 1, get: 2,
      discount: { type: 'PERCENT' as const, value: 100 }, repeat: false, overlap: 'DISALLOW' as const, selection: 'CHEAPEST' as const
    }
    const p = promotion({ target: { skus: ['Y'] }, benefit })
    expect(run([p], { items: [
      { id: 'x', sku: 'X', quantity: 3, unitPrice: 1000 }, { id: 'y', sku: 'Y', quantity: 5, unitPrice: 2000 }
    ] }).cartDiscount).toBe(4000)
    expect(run([p], { items: [
      { id: 'x', sku: 'X', quantity: 3, unitPrice: 1000 }, { id: 'y', sku: 'Y', quantity: 1, unitPrice: 2000 }
    ] }).cartDiscount).toBe(0)
  })

  test('overlap must be explicitly permitted and never reuses qualifier units', () => {
    const benefit = {
      type: 'BUY_X_GET_Y' as const, qualifier: {}, buy: 2, get: 1,
      discount: { type: 'PERCENT' as const, value: 100 }, repeat: true, overlap: 'SEPARATE_UNITS' as const, selection: 'CHEAPEST' as const
    }
    const items = [{ id: 'a', sku: 'A', quantity: 4, unitPrice: 1000 }]
    expect(run([promotion({ benefit })], { items }).cartDiscount).toBe(1000)
    expect(() => run([promotion({ benefit: { ...benefit, overlap: 'DISALLOW' } })], { items })).toThrow('Overlapping qualifier')
    // Qualifier-only units must be reserved before units that can receive Y.
    expect(run([promotion({ target: { skus: ['A'] }, benefit })], { items: [
      { id: 'a', sku: 'A', quantity: 1, unitPrice: 1000 },
      { id: 'b', sku: 'B', quantity: 2, unitPrice: 1000 }
    ] }).cartDiscount).toBe(1000)
  })

  test('most-expensive N selects units, not N lines', () => {
    const result = run([promotion({ mostExpensiveUnits: 3, benefit: { type: 'PERCENT', value: 100 } })], {
      items: [
        { id: 'a', sku: 'A', quantity: 2, unitPrice: 3000 },
        { id: 'b', sku: 'B', quantity: 4, unitPrice: 2000 },
        { id: 'c', sku: 'C', quantity: 1, unitPrice: 1000 }
      ]
    })
    expect(result.cartDiscount).toBe(8000)
    expect(result.cartAllocations).toEqual(new Map([['a', 6000], ['b', 2000], ['c', 0]]))
  })

  test('all-of product set is granted once, on exactly one unit of each SKU', () => {
    const p = promotion({ benefit: { type: 'PRODUCT_SET', skus: ['A', 'B'], discount: { type: 'FIXED', value: 5 } } })
    const items = [{ id: 'a', sku: 'A', quantity: 5, unitPrice: 1000 }, { id: 'b', sku: 'B', quantity: 5, unitPrice: 2000 }]
    expect(run([p], { items }).cartDiscount).toBe(1000)
    expect(run([p], { items: items.slice(0, 1) }).cartDiscount).toBe(0)
  })

  test('quantity tiers have explicit all-units semantics and can aggregate target or line quantity', () => {
    const benefit = {
      type: 'TIERS' as const, metric: 'QUANTITY' as const, aggregation: 'TARGET' as const, mode: 'ALL_UNITS' as const,
      tiers: [
        { minimum: 3, discount: { type: 'PERCENT' as const, value: 10 } },
        { minimum: 6, discount: { type: 'PERCENT' as const, value: 25 } }
      ]
    }
    const items = [{ id: 'a', sku: 'A', quantity: 3, unitPrice: 1000 }, { id: 'b', sku: 'B', quantity: 3, unitPrice: 1000 }]
    expect(run([promotion({ benefit })], { items }).cartDiscount).toBe(1500)
    expect(run([promotion({ benefit: { ...benefit, aggregation: 'LINE' } })], { items }).cartDiscount).toBe(600)
    expect(run([promotion({ benefit })], { items: [{ ...items[0]!, quantity: 2 }] }).cartDiscount).toBe(0)
  })

  test('value tiers use authoring currency units; highest eligible threshold is explicit, not best discount', () => {
    const p = promotion({ benefit: {
      type: 'TIERS', metric: 'VALUE', aggregation: 'TARGET', mode: 'ALL_UNITS',
      tiers: [
        { minimum: 100, discount: { type: 'PERCENT', value: 10 } },
        { minimum: 200, discount: { type: 'PERCENT', value: 5 } }
      ]
    } })
    expect(run([p], { items: [{ id: 'a', sku: 'A', quantity: 2, unitPrice: 10000 }] }).cartDiscount).toBe(1000)
  })

  test('target-aggregated percentage tiers round once across lines, and target-price tiers never raise prices', () => {
    const p = promotion({ benefit: {
      type: 'TIERS', metric: 'QUANTITY', aggregation: 'TARGET', mode: 'ALL_UNITS',
      tiers: [{ minimum: 2, discount: { type: 'PERCENT', value: 50 } }]
    } })
    const items = [{ id: 'a', sku: 'A', quantity: 1, unitPrice: 1 }, { id: 'b', sku: 'B', quantity: 1, unitPrice: 1 }]
    expect(run([p], { items }).cartDiscount).toBe(1)
    const target = promotion({ benefit: {
      type: 'TIERS', metric: 'QUANTITY', aggregation: 'LINE', mode: 'ALL_UNITS',
      tiers: [{ minimum: 1, discount: { type: 'TARGET_PRICE', value: 101 } }]
    } })
    expect(run([target]).cartDiscount).toBe(0)
  })

  test('promotion-wide percentage cap is allocated once and conserves cents', () => {
    const result = run([promotion({ maximumDiscount: 5.01, benefit: { type: 'PERCENT', value: 50 } })], {
      items: [
        { id: 'a', sku: 'A', quantity: 1, unitPrice: 1000 },
        { id: 'b', sku: 'B', quantity: 1, unitPrice: 2000 }
      ]
    })
    expect(result.cartDiscount).toBe(501)
    expect([...result.cartAllocations.values()].reduce((a, b) => a + b, 0)).toBe(501)
    expect(result.cartAllocations).toEqual(new Map([['a', 167], ['b', 334]]))
  })

  test('compound percentages reduce the remaining subtotal; ORIGINAL is explicit', () => {
    expect(run([promotion(), promotion({ id: 'b', priority: 20 })]).cartDiscount).toBe(1900)
    expect(run([promotion(), promotion({ id: 'b', priority: 20, percentageBasis: 'ORIGINAL' })]).cartDiscount).toBe(2000)
  })

  test('cart same-priority noncombination is item local; Stop does not stop unrelated items or shipping', () => {
    const result = run([
      promotion({ id: 'a', target: { skus: ['A'] }, stop: true }),
      promotion({ id: 'b' }),
      promotion({ id: 'c', priority: 20 }),
      promotion({ id: 'shipping', scope: 'SHIPPING', benefit: { type: 'SHIPPING_FREE', includeSlower: false } })
    ], {
      items: [{ id: 'a', sku: 'A', quantity: 1, unitPrice: 10000 }, { id: 'b', sku: 'B', quantity: 1, unitPrice: 10000 }],
      shippingMethods: [{ code: 'ground', amount: 1000, rank: 1 }]
    })
    expect(result.cartAllocations).toEqual(new Map([['a', 1000], ['b', 1900]]))
    expect(result.shippingMethods.get('ground')?.discount).toBe(1000)
  })

  test('zero-value eligible coupon tags retain APPLIED decisions but no savings', () => {
    const p = promotion({ requires_redemption: true, status: 'DRAFT', benefit: { type: 'PERCENT', value: 0 } })
    const result = run([p], { authorizedPromotionIds: new Set(['a']) })
    expect(result.cartDiscount).toBe(0)
    expect(result.applied).toHaveLength(1)
    expect(result.decisions).toEqual([expect.objectContaining({ id: 'a', outcome: 'APPLIED', discount: 0 })])
  })
})

describe('Promotion Engine targeting, authorization and shipping', () => {
  test('customer group, trusted segments and product attributes are required, not inferred', () => {
    const p = promotion({
      customer: { groupIds: ['vip'], segmentIds: ['loyal'] },
      target: { categoryIds: ['cameras'], attributes: { refurbished: false, megapixels: 24 } },
      exclude: { skus: ['NO'] }
    })
    const items = [
      { id: 'a', sku: 'A', quantity: 1, unitPrice: 10000, categoryIds: ['cameras'], attributes: { refurbished: false, megapixels: 24 } },
      { id: 'b', sku: 'NO', quantity: 1, unitPrice: 10000, categoryIds: ['cameras'], attributes: { refurbished: false, megapixels: 24 } },
      { id: 'c', sku: 'C', quantity: 1, unitPrice: 10000, categoryIds: ['cameras'] }
    ]
    expect(run([p], { items, customerGroup: 'vip' }).discount).toBe(0)
    expect(run([p], { items, segmentIds: ['loyal'] }).discount).toBe(0)
    expect(run([p], { items, customerGroup: 'vip', segmentIds: ['loyal'] }).cartAllocations).toEqual(new Map([['a', 1000], ['b', 0], ['c', 0]]))
  })

  test('only authorized coupon-required DRAFT executes; automatic DRAFT and archived never execute', () => {
    const draft = promotion({ status: 'DRAFT', requires_redemption: true })
    expect(run([draft]).discount).toBe(0)
    expect(run([draft], { authorizedPromotionIds: new Set(['a']) }).discount).toBe(1000)
    expect(run([promotion({ status: 'DRAFT' })], { authorizedPromotionIds: new Set(['a']) }).discount).toBe(0)
    expect(run([{ ...draft, status: 'ARCHIVED' }], { authorizedPromotionIds: new Set(['a']) }).discount).toBe(0)
  })

  test('ranked free shipping includes slower methods, honors website thresholds, and never discounts merchandise', () => {
    const p = promotion({
      scope: 'SHIPPING', // JPY has no minor unit: the 10000-unit cart is ¥10,000, below the ¥20,000 threshold.
      conditions: { minimumSubtotalByWebsite: { us: 100, jp: 20000 } },
      benefit: { type: 'SHIPPING_FREE', referenceMethodCode: 'standard', includeSlower: true }
    })
    const shippingMethods = [
      { code: 'express', amount: 2000, rank: 1 },
      { code: 'standard', amount: 1000, rank: 2 },
      { code: 'economy', amount: 500, rank: 3 }
    ]
    const result = run([p], { shippingMethods })
    expect(result.cartDiscount).toBe(0)
    expect(result.total).toBe(10000)
    expect([...result.shippingMethods.values()].map(m => m.total)).toEqual([2000, 0, 0])
    expect(result.applied[0]?.shippingAllocations).toEqual(new Map([['standard', 1000], ['economy', 500]]))
    expect(run([p], { shippingMethods, websiteId: 'jp', currency: 'JPY' }).applied).toHaveLength(0)
    expect(() => run([p], { shippingMethods: shippingMethods.slice(0, 1) })).toThrow('Missing reference shipping method')
  })

  test('product discovery ignores cart gates, rejects coupons, never labels catalog scope and labels X rather than Y', () => {
    const x = { id: 'x', sku: 'X', quantity: 1, unitPrice: 1000 }
    const y = { id: 'y', sku: 'Y', quantity: 1, unitPrice: 1000 }
    const cross = promotion({
      conditions: { minimumSubtotal: 1000, minimumQuantity: 10 }, target: { skus: ['Y'] },
      benefit: {
        type: 'BUY_X_GET_Y', qualifier: { skus: ['X'] }, buy: 2, get: 1,
        discount: { type: 'PERCENT', value: 100 }, repeat: true, overlap: 'DISALLOW', selection: 'CHEAPEST'
      }
    })
    const p = profile([cross, catalog({ id: 'catalog' }), promotion({ id: 'coupon', requires_redemption: true })])
    expect(productPromotionIds(p, input(), x)).toEqual(['a'])
    expect(productPromotionIds(p, input(), y)).toEqual([])
    expect(evaluatePromotions(p, input({ items: [x, y] })).cartDiscount).toBe(0)
  })

  test('disabled profiles are inert and do not execute legacy input', () => {
    const result = evaluatePromotions(profile([catalog(), promotion({ id: 'cart' })], { enabled: false }), input())
    expect(result.discount).toBe(0)
    expect(result.applied).toHaveLength(0)
  })
})

describe('Promotion Engine legacy sequence and explicit failures', () => {
  const legacyWindow = { valid_from: '2026-01-01T00:00:00Z', valid_to: '2027-01-01T00:00:00Z' }
  test('ordinary v1 cart rules and BOGO offers share the Promotion Engine priority sequence', () => {
    const legacy = rule({ id: 'legacy', ...legacyWindow, priority: 20, value: 10 })
    const offer = pricingOfferSchema.parse({
      id: 'bogo', description: 'Legacy BOGO', status: 'ACTIVE', ...legacyWindow, priority: 30,
      type: 'BOGO', skus: ['A'], buy: 2, free: 1
    })
    const result = run([promotion()], {
      items: [{ id: 'a', sku: 'A', quantity: 3, unitPrice: 10000 }],
      legacyRules: [legacy], legacyOffers: [offer]
    })
    expect(result.applied.map(p => p.id)).toEqual(['a', 'legacy', 'bogo'])
    // 10% and 10% compound (3000 + 2700), then the free unit at the reduced unit price (8100).
    expect(result.cartDiscount).toBe(13800)
    expect(result.total).toBe(16200)
  })

  test('cross-product BOGO offers run as buy-X-get-Y on the cheapest reward units', () => {
    const offer = pricingOfferSchema.parse({
      id: 'cross', description: 'Shirts earn a tie', status: 'ACTIVE', ...legacyWindow, priority: 30,
      type: 'BOGO', skus: ['SHIRT'], reward_skus: ['TIE'], buy: 2, free: 1, reward_percent: 50
    })
    const result = run([], {
      items: [
        { id: 's', sku: 'SHIRT', quantity: 4, unitPrice: 4000 },
        { id: 't', sku: 'TIE', quantity: 3, unitPrice: 3000 }
      ],
      legacyOffers: [offer]
    })
    expect(result.applied.map(p => p.id)).toEqual(['cross'])
    expect(result.cartDiscount).toBe(3000)
  })

  test('legacy targets retain SKU/category and customer OR semantics', () => {
    const legacy = rule({
      ...legacyWindow, skus: ['A'], category_ids: ['c'], customer_groups: ['vip'], customer_ids: ['42']
    })
    const items = [
      { id: 'a', sku: 'A', quantity: 1, unitPrice: 1000 },
      { id: 'b', sku: 'B', quantity: 1, unitPrice: 1000, categoryIds: ['c'] },
      { id: 'd', sku: 'D', quantity: 1, unitPrice: 1000 }
    ]
    expect(run([], { items, legacyRules: [legacy], customerId: '42' }).cartDiscount).toBe(200)
    expect(run([], { items, legacyRules: [{ ...legacy, skus: ['missing'], category_ids: [] }], customerId: '42' }).cartDiscount).toBe(0)
  })

  test('product discovery retains supported legacy rule and BOGO X-side labels without a populated quote', () => {
    const legacy = rule({
      id: 'legacy', ...legacyWindow, priority: 5, minimum_subtotal: 1000,
      skus: ['X'], category_ids: ['cameras'], customer_groups: ['vip'], customer_ids: ['42']
    })
    const bogo = pricingOfferSchema.parse({
      id: 'bogo', description: 'Legacy buy X get X', status: 'ACTIVE', ...legacyWindow, priority: 20,
      type: 'BOGO', skus: ['X'], buy: 2, free: 1
    })
    const cross = promotion({
      id: 'cross', target: { skus: ['Y'] }, benefit: {
        type: 'BUY_X_GET_Y', qualifier: { skus: ['X'] }, buy: 2, get: 1,
        discount: { type: 'PERCENT', value: 100 }, repeat: true, overlap: 'DISALLOW', selection: 'CHEAPEST'
      }
    })
    const p = profile([cross])
    const i = input({ items: [], customerId: '42', legacyRules: [legacy], legacyOffers: [bogo] })
    const x = { id: 'x', sku: 'X', quantity: 1, unitPrice: 1000 }
    expect(productPromotionIds(p, i, x)).toEqual(['legacy', 'cross', 'bogo'])
    expect(productPromotionIds(p, i, { ...x, sku: 'Y' })).toEqual([])
    expect(productPromotionIds(p, i, { ...x, sku: 'Z', categoryIds: ['cameras'] })).toEqual(['legacy'])
    expect(productPromotionIds(p, { ...i, customerId: undefined }, x)).toEqual(['cross', 'bogo'])
    const coupon = { ...bogo, id: 'coupon', status: 'DRAFT' as const, requires_redemption: true }
    expect(productPromotionIds(p, {
      ...i, legacyOffers: [coupon], authorizedPromotionIds: new Set(['coupon'])
    }, x)).toEqual(['legacy', 'cross'])
  })

  test('unsupported executable legacy mixtures fail rather than disappearing; inactive unsupported offers stay inert', () => {
    const offer = pricingOfferSchema.parse({
      id: 'fee', description: 'Fee', type: 'HAZARDOUS_FEE', status: 'ACTIVE', ...legacyWindow,
      priority: 10, skus: ['A'], amount: 5
    })
    expect(() => run([], { legacyOffers: [offer] })).toThrow('Unsupported executable legacy offer')
    expect(run([], { legacyOffers: [{ ...offer, status: 'DRAFT' }] }).discount).toBe(0)
    expect(() => run([], { legacyRules: [rule({ ...legacyWindow, stacking_mode: 'BEST_VALUE' })] })).toThrow('Unsupported executable legacy rule')
    expect(() => run([promotion()], { legacyRules: [rule(legacyWindow)] })).toThrow('Duplicate Promotion Engine/legacy promotion IDs')
  })

  test('schemas reject unsupported catalog coupons, implicit tiers and invalid topology/dates', () => {
    expect(() => catalog({ requires_redemption: true })).toThrow('Catalog coupon')
    expect(() => catalog({ conditions: { minimumSubtotal: 100 } })).toThrow('cart conditions')
    expect(() => promotion({ benefit: { type: 'TIERS', metric: 'QUANTITY', aggregation: 'LINE', tiers: [] } as never })).toThrow()
    expect(() => promotion({ valid_from: '2026-02-30' })).toThrow('valid local')
    expect(() => profile([], { websiteId: 'missing' })).toThrow('Current website')
    expect(() => profile([promotion(), promotion()])).toThrow('Duplicate promotion IDs')
    expect(() => run([promotion({ conditions: { minimumSubtotalByWebsite: { jp: 100 } } })])).toThrow('Missing website subtotal threshold')
    expect(() => promotion({ valid_from: '2026-07-15T12:00:00+09:00', valid_to: '2026-07-15T11:00:00Z' })).not.toThrow()
    expect(() => promotion({ valid_from: '2026-07-15T12:00:00Z', valid_to: '2026-07-15T12:00:00+09:00' })).toThrow('End timestamp')
  })

  test('integer cents, unique identities, bounded arithmetic and caller budgets are enforced', () => {
    expect(() => run([], { items: [{ id: 'a', sku: 'A', quantity: 1.5, unitPrice: 1000 }] })).toThrow('quantity')
    expect(() => run([], { items: [{ id: 'a', sku: 'A', quantity: 1, unitPrice: 1.5 }] })).toThrow('unit price')
    expect(() => run([], { items: [
      { id: 'a', sku: 'A', quantity: 1, unitPrice: 1000 }, { id: 'a', sku: 'B', quantity: 1, unitPrice: 1000 }
    ] })).toThrow('duplicate')
    expect(() => run([], { items: [{ id: 'a', sku: 'A', quantity: 2, unitPrice: Number.MAX_SAFE_INTEGER }] })).toThrow('overflow')
    expect(() => run([promotion()], { checkBudget: () => { throw new Error('budget exhausted') } })).toThrow('budget exhausted')
  })

  test('allocation of tiny percentage totals rounds once and leaves inputs immutable', () => {
    const items = [{ id: 'a', sku: 'A', quantity: 1, unitPrice: 1 }, { id: 'b', sku: 'B', quantity: 1, unitPrice: 1 }]
    const p = profile([promotion({ benefit: { type: 'PERCENT', value: 50 } })])
    const i = input({ items })
    const before = JSON.stringify({ p, i })
    const result = evaluatePromotions(p, i)
    expect(result.cartDiscount).toBe(1)
    expect([...result.cartAllocations.values()]).toEqual([1, 0])
    expect(JSON.stringify({ p, i })).toBe(before)
  })
})
