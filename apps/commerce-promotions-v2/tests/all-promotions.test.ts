import { evaluateTotalsDetailed } from '../src/engine/evaluators'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { pricingOfferSchema } from '../src/types/offers'
import { activeStorefrontPromotions } from '../src/storefront/active-promotions'
import { approachingPromotions } from '../src/storefront/approaching-promotions'
import { previewPromotions, type PreviewProducts } from '../web-src/src/promotion-preview'
import { managerStateSchema } from '../src/types/management'
import { totalsSchema } from '../src/types/webhooks'
import { rule, snapshot, now } from './fixtures'

const offer = (extra: Record<string, unknown>) => pricingOfferSchema.parse({
  id: 'offer', description: 'Offer', status: 'ACTIVE', priority: 10,
  valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', skus: [], ...extra
})

function stateFor(rules: ReturnType<typeof rule>[], offers: ReturnType<typeof offer>[]) {
  const source = snapshot({ rules, offers })
  return managerStateSchema.parse({
    version: 1, rules: source.rules, offers: source.offers,
    config: source.config, storeId: source.store_id, currency: source.base_currency_code,
    baselineRevision: null, liveRevision: source.revision, liveExpiresAt: source.expires_at,
    deployedRules: source.rules, deployedOffers: source.offers, setupFingerprint: 'fixture',
    rollout: null, rolloutConfigured: false, updatedAt: null
  })
}

function checkout(rules: ReturnType<typeof rule>[], offers: ReturnType<typeof offer>[], lines: { sku: string; parentSku?: string; qty: number; price: number }[], categoryIds = new Map<string, string[]>()) {
  const compiled = compileSnapshot(snapshot({ rules, offers }))
  const items = lines.map((l, i) => ({
    item_id: String(i + 1), sku: l.sku, ...(l.parentSku ? { parent_sku: l.parentSku } : {}),
    qty: l.qty, price: l.price, base_price: l.price, row_total: l.price * l.qty, base_row_total: l.price * l.qty
  }))
  const subtotal = items.reduce((s, i) => s + i.base_row_total, 0)
  const products = new Map<string, { categoryIds: string[]; attributes: Record<string, string> }>()
  for (const l of lines) {
    products.set(l.sku, { categoryIds: categoryIds.get(l.sku) ?? [], attributes: {} })
    if (l.parentSku) products.set(l.parentSku, { categoryIds: categoryIds.get(l.parentSku) ?? [], attributes: {} })
  }
  const evaluated = evaluateTotalsDetailed(
    totalsSchema.parse({
      quote: { entity_id: 1, store_id: 1, base_currency_code: 'USD', customer_group_id: '0' },
      total: { subtotal, base_subtotal: subtotal, base_shipping_amount: 0 },
      shippingAssignment: { items }
    }),
    { snapshot: compiled, time: now, products, checkBudget: () => {} }
  )
  return {
    discount: evaluated.applied.reduce((s, a) => s + a.discount, 0) / 100,
    compiled
  }
}

describe('P7: Group price (Any N for $X)', () => {
  test('groups most-expensive units first, ignores leftover units, respects group_limit, and ignores group price above total', () => {
    const groupRule = rule({
      id: 'any-3-for-50', description: 'Any 3 for $50', kind: 'GROUP_PRICE', value: 50,
      group_size: 3, group_selection: 'MOST_EXPENSIVE', skus: ['A', 'B']
    })
    // Cart: 2x $25 + 2x $15 = $80. Most expensive 3: $25 + $25 + $15 = $65 -> $50 ($15 off), leftover $15 at full price.
    const res = checkout([groupRule], [], [{ sku: 'A', qty: 2, price: 25 }, { sku: 'B', qty: 2, price: 15 }])
    expect(res.discount).toBe(15)

    // With group_limit=1 on 6 items ($25 each = $150): only 1 group of 3 ($75 -> $50 = $25 off)
    const limited = rule({
      id: 'any-3-limit-1', kind: 'GROUP_PRICE', value: 50, group_size: 3, group_limit: 1, skus: ['A']
    })
    expect(checkout([limited], [], [{ sku: 'A', qty: 6, price: 25 }]).discount).toBe(25)

    // Group price above sum gives 0 discount
    const highPrice = rule({ id: 'high', kind: 'GROUP_PRICE', value: 100, group_size: 3, skus: ['A'] })
    expect(checkout([highPrice], [], [{ sku: 'A', qty: 3, price: 25 }]).discount).toBe(0)
  })

  test('preview and storefront approaching explain group price shortfall', () => {
    const groupRule = rule({ id: 'any-3', description: 'Any 3 for $50', kind: 'GROUP_PRICE', value: 50, group_size: 3, skus: ['A', 'B'] })
    const live: PreviewProducts = {
      products: [
        { sku: 'A', name: 'Shirt A', price: 25, currency: 'USD', categoryIds: [], attributes: {} },
        { sku: 'B', name: 'Shirt B', price: 20, currency: 'USD', categoryIds: [], attributes: {} }
      ],
      missing: []
    }
    const preview = previewPromotions(stateFor([groupRule], []), new Date(now).toISOString(), [{ sku: 'A', quantity: 1 }, { sku: 'B', quantity: 1 }], '0', '', live)
    expect(preview.discount).toBe(0)
    expect(preview.explanations[0]?.reason).toBe('Add 1 more eligible item to get any 3 for $50.00')
    expect(preview.storefront!.approaching[0]?.message).toBe('Add 1 more eligible item to get any 3 for $50.00')
    expect(preview.storefront!.active[0]?.summary).toBe('Any 3 for $50.00')
  })
})

describe('All promotion types: checkout, preview, and storefront parity matrix', () => {
  const cases: Array<{
    name: string
    rules?: ReturnType<typeof rule>[]
    offers?: ReturnType<typeof offer>[]
    lines: { sku: string; parentSku?: string; qty: number; price: number }[]
    categoryIds?: Map<string, string[]>
    expectedDiscount: number
    expectApproaching?: RegExp
  }> = [
    {
      name: 'PERCENT with maximum_discount cap (P1)',
      rules: [rule({ id: 'pct', value: 20, maximum_discount: 30 })],
      lines: [{ sku: 'A', qty: 2, price: 100 }],
      expectedDiscount: 30
    },
    {
      name: 'FIXED cart discount',
      rules: [rule({ id: 'fix', kind: 'FIXED', value: 15 })],
      lines: [{ sku: 'A', qty: 1, price: 50 }],
      expectedDiscount: 15
    },
    {
      name: 'MILESTONE spend tiers',
      rules: [rule({ id: 'ms', kind: 'MILESTONE', value: 0, milestones: [{ threshold: 100, discount: 10 }, { threshold: 200, discount: 25 }] })],
      lines: [{ sku: 'A', qty: 1, price: 150 }],
      expectedDiscount: 10,
      expectApproaching: /Spend \$50\.00 more to save \$25\.00/
    },
    {
      name: 'STEP every-$X spent (P2)',
      rules: [rule({ id: 'step', kind: 'STEP', value: 10, step_amount: 50 })],
      lines: [{ sku: 'A', qty: 1, price: 120 }],
      expectedDiscount: 20,
      expectApproaching: /Spend \$30\.00 more.*another \$10\.00 off/
    },
    {
      name: 'QUANTITY_TIERS pooled across selection (P5)',
      rules: [rule({ id: 'qt', kind: 'QUANTITY_TIERS', value: 0, skus: ['A', 'B'], quantity_tiers: [{ minimum: 2, discount_type: 'PERCENT', value: 10 }, { minimum: 4, discount_type: 'PERCENT', value: 20 }] })],
      lines: [{ sku: 'A', qty: 2, price: 50 }, { sku: 'B', qty: 1, price: 50 }],
      expectedDiscount: 15,
      expectApproaching: /Add 1 more to reach 20% off/
    },
    {
      name: 'PRODUCT_SET fixed set price (P6)',
      rules: [rule({ id: 'set', kind: 'PRODUCT_SET', value: 99, set_discount_type: 'SET_PRICE', set_items: [{ sku: 'PHONE', quantity: 1 }, { sku: 'CASE', quantity: 1 }] })],
      lines: [{ sku: 'PHONE', qty: 1, price: 100 }, { sku: 'CASE', qty: 1, price: 20 }],
      expectedDiscount: 21
    },
    {
      name: 'GROUP_PRICE any N for $X (P7)',
      rules: [rule({ id: 'grp', kind: 'GROUP_PRICE', value: 50, group_size: 3, skus: ['A'] })],
      lines: [{ sku: 'A', qty: 3, price: 25 }],
      expectedDiscount: 25
    },
    {
      name: 'BOGO same-product + configurable parent_sku category rule',
      rules: [rule({ id: 'cat', category_ids: ['10'], value: 10, priority: 20 })],
      offers: [offer({ id: 'bogo', type: 'BOGO', skus: ['CHILD-1'], buy: 2, free: 1, priority: 10 })],
      lines: [{ sku: 'CHILD-1', parentSku: 'PARENT-1', qty: 3, price: 100 }],
      categoryIds: new Map([['PARENT-1', ['10']]]),
      expectedDiscount: 120
    },
    {
      name: 'BOGO pooled cheapest across selected products (P4)',
      offers: [offer({ id: 'pool', type: 'BOGO', skus: ['A', 'B'], buy: 2, free: 1, pool_across_products: true, selection: 'CHEAPEST' })],
      lines: [{ sku: 'A', qty: 2, price: 40 }, { sku: 'B', qty: 1, price: 15 }],
      expectedDiscount: 15
    },
    {
      name: 'BOGO cross-product fixed price (P3)',
      offers: [offer({ id: 'cross', type: 'BOGO', skus: ['SHIRT'], reward_skus: ['TIE'], buy: 2, free: 1, reward_type: 'FIXED_PRICE', reward_amount: 10 })],
      lines: [{ sku: 'SHIRT', qty: 2, price: 50 }, { sku: 'TIE', qty: 1, price: 30 }],
      expectedDiscount: 20
    },
    {
      name: 'GWP bonus product choice (C3)',
      offers: [offer({ id: 'gwp', type: 'GWP', minimum_subtotal: 100, buy_quantity: 1, gift_quantity: 1, gift_sku: 'G1', gift_skus: ['G1', 'G2'] })],
      lines: [{ sku: 'CREAM', qty: 1, price: 120 }, { sku: 'G2', qty: 1, price: 25 }],
      expectedDiscount: 25
    },
    {
      name: 'NEXT_ORDER earns voucher with $0 current discount (NR)',
      offers: [offer({ id: 'nr', type: 'NEXT_ORDER', reward_type: 'PERCENT', reward_value: 15, validity_days: 30, minimum_subtotal: 100 })],
      lines: [{ sku: 'A', qty: 1, price: 120 }],
      expectedDiscount: 0
    },
    {
      name: 'FREE_SHIPPING threshold measured after discounts',
      rules: [rule({ id: 'pct', value: 10 })],
      offers: [offer({ id: 'ship', type: 'FREE_SHIPPING', minimum_subtotal: 95 })],
      lines: [{ sku: 'A', qty: 1, price: 100 }],
      expectedDiscount: 10,
      expectApproaching: /Spend \$5\.00 more for free shipping/
    }
  ]

  test.each(cases)('$name matches between checkout, preview, and storefront', ({ rules = [], offers = [], lines, categoryIds = new Map(), expectedDiscount, expectApproaching }) => {
    const { discount, compiled } = checkout(rules, offers, lines, categoryIds)
    expect(discount).toBe(expectedDiscount)

    const live: PreviewProducts = {
      products: lines.map(l => ({
        sku: l.sku, name: l.sku, price: l.price, currency: 'USD',
        categoryIds: [...new Set([...(categoryIds.get(l.sku) ?? []), ...(l.parentSku ? categoryIds.get(l.parentSku) ?? [] : [])])],
        attributes: {}
      })),
      missing: []
    }
    const preview = previewPromotions(
      stateFor(rules, offers),
      new Date(now).toISOString(),
      lines.map(l => ({ sku: l.sku, ...(l.parentSku ? { parentSku: l.parentSku } : {}), quantity: l.qty })),
      '0', '', live
    )
    expect(preview.discount).toBe(expectedDiscount)
    expect(preview.storefront!.lines).toHaveLength(lines.length)
    expect(activeStorefrontPromotions(compiled.data, now).length).toBeGreaterThan(0)
    if (expectApproaching) {
      const msgs = approachingPromotions(compiled, lines.map(l => ({ sku: l.sku, quantity: l.qty, price: l.price })), { time: now })
      expect(msgs.some(m => expectApproaching.test(m.message))).toBe(true)
      expect(preview.storefront!.approaching.some(m => expectApproaching.test(m.message))).toBe(true)
    }
  })
})
