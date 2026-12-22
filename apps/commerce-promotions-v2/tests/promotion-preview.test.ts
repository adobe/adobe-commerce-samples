import { previewPromotions, type PreviewProducts } from '../web-src/src/promotion-preview'
import { managerStateSchema } from '../src/types/management'
import { snapshot, rule, now, storeMap } from './fixtures'

function state(overrides: Parameters<typeof snapshot>[0] = {}) {
  const source = snapshot(overrides)
  return managerStateSchema.parse({
    version: 1, rules: source.rules, offers: source.offers,
    config: source.config, storeId: source.store_id, currency: source.base_currency_code,
    baselineRevision: null, liveRevision: source.revision, liveExpiresAt: source.expires_at,
    deployedRules: source.rules, deployedOffers: source.offers, setupFingerprint: 'fixture',
    rollout: null, rolloutConfigured: false, updatedAt: null
  })
}
const live = (overrides: Partial<PreviewProducts['products'][number]> = {}, missing: string[] = []): PreviewProducts => ({
  products: [{ sku: 'A', name: 'Product A', price: 100, currency: 'USD', categoryIds: [], attributes: {}, ...overrides }], missing
})
const run = (source = state(), time = new Date(now).toISOString(), products = live()) =>
  previewPromotions(source, time, [{ sku: 'A', quantity: 2 }], '0', '', products)

test('real preview respects exact scheduled start/end windows and never activates drafts', () => {
  const scheduled = state({ rules: [rule({
    status: 'SCHEDULED', valid_from: new Date(now).toISOString(), valid_to: new Date(now + 60000).toISOString()
  })] })
  expect(run(scheduled, new Date(now - 1).toISOString()).discount).toBe(0)
  expect(run(scheduled).discount).toBe(20)
  expect(run(scheduled, new Date(now + 60000).toISOString()).discount).toBe(0)
  expect(run(state({ rules: [rule({ status: 'DRAFT' })] })).discount).toBe(0)
})

test('preview prices the cart at the live Commerce price and targets live categories', () => {
  expect(run(state(), undefined, live({ price: 80 }))).toMatchObject({ subtotal: 160, discount: 16, total: 144 })
  const category = state({ rules: [rule({ category_ids: ['10'] })] })
  expect(run(category, undefined, live({ categoryIds: ['10'] })).discount).toBe(20)
  expect(run(category, undefined, live({ categoryIds: ['11'] })).discount).toBe(0)
})

test('preview never grants coupon authorization and does not alter the saved workspace', () => {
  const source = state({ rules: [rule({ status: 'DRAFT', requires_redemption: true })] })
  const before = JSON.stringify(source)
  expect(run(source)).toMatchObject({ discount: 0, total: 200, promotions: [] })
  expect(JSON.stringify(source)).toBe(before)
})

test('a scheduled promotion awaiting approval does not apply until it is approved', () => {
  const scheduled = rule({ status: 'SCHEDULED', valid_from: new Date(now - 60000).toISOString() })
  const approval = { approvers: ['reviewer@example.com'], fingerprint: 'a'.repeat(64), approved: false, canApprove: false }
  const pending = { ...state({ rules: [scheduled] }), approvals: { [scheduled.id]: approval } }
  expect(run(pending)).toMatchObject({ discount: 0, total: 200 })
  expect(run(pending).explanations[0]?.reason).toMatch(/^Awaiting approval/)
  const approved = { ...pending, approvals: { [scheduled.id]: {
    ...approval, approved: true, approvedBy: 'First Reviewer', approvedAt: new Date(now).toISOString()
  } } }
  expect(run(approved).discount).toBe(20)
})

test('invalid preview inputs and products Commerce cannot price fail explicitly', () => {
  for (const lines of [[], [{ sku: 'A', quantity: 0 }], [{ sku: 'A', quantity: 1 }, { sku: 'A', quantity: 2 }]]) {
    expect(() => previewPromotions(state(), new Date(now).toISOString(), lines, '0', '', live())).toThrow()
  }
  expect(() => run(state(), undefined, live({}, ['A']))).toThrow('single products')
  expect(() => run(state(), undefined, live({ currency: 'EUR' }))).toThrow('currency')
  expect(() => run(state(), 'invalid')).toThrow('valid preview date')
  expect(() => previewPromotions(state(), new Date(now).toISOString(), [{ sku: 'A', quantity: 1 }], 'guest', '', live())).toThrow('numeric')
})

test('every promotion explains why it did or did not change the preview cart', () => {
  const reasons = (source: ReturnType<typeof state>, time?: string, products = live()) =>
    Object.fromEntries(run(source, time, products).explanations.map(item => [item.id, item.reason]))
  const source = state({ rules: [
    rule({ id: 'applied', value: 10 }),
    rule({ id: 'future', status: 'SCHEDULED', valid_from: new Date(now + 86400000).toISOString() }),
    rule({ id: 'category', category_ids: ['9'] }),
    rule({ id: 'minimum', minimum_subtotal: 250 }),
    rule({ id: 'group', customer_groups: ['2'] }),
    rule({ id: 'draft', status: 'DRAFT' }),
    rule({ id: 'coupon', status: 'DRAFT', requires_redemption: true })
  ] })
  const explained = reasons(source)
  expect(explained.applied).toMatch(/^Applied: .*20\.00 off$/)
  expect(explained.future).toMatch(/^Not started: starts .*Change the preview date/)
  expect(explained.category).toBe('No product in the cart is in its categories')
  expect(explained.minimum).toMatch(/^Cart is .*50\.00 below the .*250\.00 minimum$/)
  expect(explained.group).toBe('Not for this customer group or customer')
  expect(explained.draft).toBe('Draft: not live')
  expect(explained.coupon).toMatch(/^Needs a coupon/)
  expect(reasons(source, new Date(now + 2 * 86400000).toISOString()).future).toMatch(/^Applied/)
  expect(run(source).explanations.filter(item => item.applied).map(item => item.id)).toEqual(['applied'])
})

test('free shipping qualifies on the subtotal after every other discount', () => {
  const offer = { id: 'ship', description: 'Ship free', status: 'ACTIVE', priority: 10, type: 'FREE_SHIPPING', minimum_subtotal: 190,
    skus: [], requires_redemption: false, valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z' }
  const reason = (rules: ReturnType<typeof rule>[]) => run(state({ rules, offers: [offer as never] })).explanations.find(item => item.id === 'ship')!.reason
  expect(reason([])).toMatch(/^Qualifies after discounts/)
  expect(reason([rule({ value: 10 })])).toMatch(/^Cart is .*10\.00 below the .*190\.00 free-shipping minimum after discounts$/)
})

test('capped and every-$X promotions explain the cap and the spend to the next step', () => {
  const reasons = (rules: ReturnType<typeof rule>[]) =>
    Object.fromEntries(run(state({ rules })).explanations.map(item => [item.id, item.reason]))
  // The cart is 2 × 100.00.
  expect(reasons([rule({ id: 'capped', value: 50, maximum_discount: 30 })]).capped).toMatch(/^Applied: .*30\.00 off \(capped at .*30\.00\)$/)
  expect(reasons([rule({ id: 'step', kind: 'STEP', value: 10, step_amount: 75 })]).step)
    .toMatch(/^Applied: .*20\.00 off\. Spend .*25\.00 more on eligible products for another .*10\.00 off$/)
  expect(reasons([rule({ id: 'step', kind: 'STEP', value: 10, step_amount: 250 })]).step)
    .toMatch(/^Spend .*50\.00 more on eligible products to get .*10\.00 off$/)
  expect(reasons([rule({ id: 'step', kind: 'STEP', value: 10, step_amount: 75, maximum_discount: 20 })]).step)
    .toMatch(/^Applied: .*20\.00 off \(capped at .*20\.00\)$/)
})

test('the preview prices the cart for the chosen store view and explains promotions outside its scope', () => {
  const scoped = { ...state({ rules: [rule({ id: 'main', value: 10 }), rule({ id: 'outlet', value: 20, website_ids: ['2'] })] }), stores: storeMap }
  const preview = (storeViewId?: number) => previewPromotions(scoped, new Date(now).toISOString(), [{ sku: 'A', quantity: 2 }], '0', '', live(), storeViewId)
  expect(preview().discount).toBe(20)
  const outlet = preview(3)
  expect(outlet.discount).toBe(40)
  expect(outlet.explanations.find(item => item.id === 'main')?.reason).toBe('Not available in this store view')
  expect(outlet.notice).toMatch(/prices on this store view's website may differ/)
  expect(preview(4)).toMatchObject({ discount: 0, notice: expect.stringMatching(/another currency/) })
})

test('preview evaluates configurable variant lines with parentSku', () => {
  const source = state({ rules: [rule({ id: 'cat', category_ids: ['10'], value: 10 })] })
  const products = live({ sku: 'DroidView1-Starlight-512GB', name: 'DroidView 1', price: 500, categoryIds: ['10'] })
  const result = previewPromotions(
    source, new Date(now).toISOString(),
    [{ sku: 'DroidView1-Starlight-512GB', parentSku: 'DroidView1', quantity: 1 }],
    '0', '', products
  )
  expect(result).toMatchObject({ subtotal: 500, discount: 50, total: 450 })
})

test('preview explains P4 pooled BOGO, P5 quantity tiers, and P6 product sets', () => {
  const bogoOffer = {
    id: 'p4', description: 'Buy 2 get cheapest free', status: 'ACTIVE', priority: 10,
    type: 'BOGO', buy: 2, free: 1, skus: ['A', 'B'], pool_across_products: true, selection: 'CHEAPEST',
    requires_redemption: false, valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
  }
  const qtRule = rule({
    id: 'p5', kind: 'QUANTITY_TIERS', value: 0, skus: ['A', 'B'],
    quantity_tiers: [{ minimum: 3, discount_type: 'PERCENT', value: 15 }]
  })
  const setRule = rule({
    id: 'p6', kind: 'PRODUCT_SET', value: 99, set_discount_type: 'SET_PRICE',
    set_items: [{ sku: 'A', quantity: 1 }, { sku: 'CHARGER', quantity: 1 }]
  })
  const products: PreviewProducts = {
    products: [
      { sku: 'A', name: 'A', price: 50, currency: 'USD', categoryIds: [], attributes: {} },
      { sku: 'B', name: 'B', price: 30, currency: 'USD', categoryIds: [], attributes: {} }
    ],
    missing: []
  }
  const result = previewPromotions(
    state({ rules: [qtRule, setRule], offers: [bogoOffer as never] }),
    new Date(now).toISOString(),
    [{ sku: 'A', quantity: 1 }, { sku: 'B', quantity: 1 }],
    '0', '', products
  )
  const reasons = Object.fromEntries(result.explanations.map(item => [item.id, item.reason]))
  expect(reasons.p4).toBe('Add 1 more eligible item to get the cheapest free')
  expect(reasons.p5).toBe('Add 1 more to reach 15% off')
  expect(reasons.p6).toBe('Add CHARGER to complete the set')
})
