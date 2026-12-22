import { pricingOfferSchema, pricingOffersSchema, integrationRequired, removedOfferType, type PricingOffer } from '../src/types/offers'
import { snapshotSchema } from '../src/types/rules'
import { publicationSchema } from '../src/types/publication'
import { evaluateTotals, evaluateTotalsDetailed } from '../src/engine/evaluators'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { runWebhook } from '../src/runtime/webhook'
import { totalsSchema } from '../src/types/webhooks'
import { commerceOrderSchema, assertEarnedGifts } from '../src/coupons/orders'
import { testDatabase } from './database-fixture'
import { savePublication } from '../src/db/repositories/publications'
import { cart, context, rule, snapshot, now, webhookRequest } from './fixtures'

const offer = (extra: Record<string, unknown>): PricingOffer => pricingOfferSchema.parse({
  id: 'offer', description: 'Pricing offer', status: 'ACTIVE', priority: 10,
  valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', skus: ['A'], ...extra
})
const quantityCart = (quantity: number) => {
  const payload = cart()
  const line = payload.shippingAssignment.items[0]!
  line.qty = quantity; line.base_row_total = line.row_total = 100 * quantity
  payload.total.base_subtotal = payload.total.subtotal = line.base_row_total
  return payload
}
const discount = (payload: ReturnType<typeof cart>, offers: PricingOffer[]) => evaluateTotals(payload, context({ offers, rules: [] }))

test('scheduled BOGO records a totals discount at the Commerce price', () => {
  expect(discount(quantityCart(3), [offer({ type: 'BOGO', buy: 2, free: 1, status: 'SCHEDULED' })])[0])
    .toMatchObject({ value: { base_discount: 100 } })
})
test.each(['DRAFT', 'ARCHIVED', 'EXPIRED'])('%s BOGO offers never apply', status => {
  expect(discount(quantityCart(3), [offer({ type: 'BOGO', buy: 2, free: 1, status })])).toEqual([{ op: 'success' }])
})
test('removed offer types are ignored by compiled publications and rejected when published as enabled', () => {
  const removed = [
    offer({ id: 'uom', type: 'UOM_TIER', tiers: [{ minimum_units: 1, unit_price: 5 }] }),
    offer({ id: 'fee', type: 'HAZARDOUS_FEE', amount: 3 }),
    offer({ id: 'moq', type: 'MOQ', minimum_quantity: 2 }),
    offer({ id: 'map', type: 'MAP', minimum_price: 90 })
  ]
  expect(removed.every(value => removedOfferType(value.type))).toBe(true)
  const compiled = compileSnapshot(snapshot({ offers: removed, rules: [] }))
  expect(compiled.data.offers).toEqual([])
  expect(evaluateTotals(quantityCart(3), { ...context(), snapshot: compiled })).toEqual([{ op: 'success' }])
  const { revision: _revision, published_at: _published, ...source } = snapshot({ offers: removed })
  expect(() => publicationSchema.parse({ ...source, use_app_management_config: false })).toThrow('Archive these campaigns')
  expect(publicationSchema.parse({
    ...source, use_app_management_config: false, offers: removed.map(value => ({ ...value, status: 'ARCHIVED' }))
  }).offers).toHaveLength(4)
})
test('pricing offer windows are start-inclusive and end-exclusive', () => {
  const offers = [offer({ type: 'BOGO', buy: 2, free: 1, valid_from: new Date(now).toISOString(), valid_to: new Date(now + 1000).toISOString() })]
  const ctx = context({ offers, rules: [] })
  expect(evaluateTotals(quantityCart(3), { ...ctx, time: now - 1 })).toEqual([{ op: 'success' }])
  expect(evaluateTotals(quantityCart(3), ctx)[0]).toMatchObject({ value: { base_discount: 100 } })
  expect(evaluateTotals(quantityCart(3), { ...ctx, time: now + 1000 })).toEqual([{ op: 'success' }])
})
test('the first eligible priority/ID offer wins within a pricing type', () => {
  expect(evaluateTotals(quantityCart(3), context({ rules: [], offers: [
    offer({ type: 'BOGO', id: 'second', priority: 20, buy: 1, free: 1 }),
    offer({ type: 'BOGO', id: 'first', priority: 10, buy: 2, free: 1 })
  ] }))[0]).toMatchObject({ value: { base_discount: 100, discount_rule_id_array: ['first'] } })
})
describe('cross-product buy X get Y', () => {
  const line = (item_id: string, sku: string, qty: number, price: number) =>
    ({ item_id, sku, qty, price, base_price: price, row_total: price * qty, base_row_total: price * qty })
  const crossCart = (...items: ReturnType<typeof line>[]) => {
    const subtotal = items.reduce((total, item) => total + item.base_row_total, 0)
    return totalsSchema.parse({ ...cart(), total: { subtotal, base_subtotal: subtotal }, shippingAssignment: { items } })
  }
  const cross = (extra: Record<string, unknown> = {}) =>
    offer({ type: 'BOGO', skus: ['SHIRT'], reward_skus: ['TIE', 'SOCKS'], buy: 2, free: 1, ...extra })
  const itemDiscounts = (patches: ReturnType<typeof evaluateTotals>) => Object.fromEntries(patches
    .filter(patch => 'path' in patch && patch.path.endsWith('/base_discount_amount'))
    .map(patch => [(patch as { path: string }).path.split('/')[2], (patch as { value: number }).value]))

  test('buying the qualifying products discounts the cheapest reward units, once per completed set', () => {
    const patches = discount(crossCart(line('1', 'SHIRT', 5, 40), line('2', 'TIE', 1, 30), line('3', 'SOCKS', 2, 10)), [cross()])
    expect(patches[0]).toMatchObject({ value: { base_discount: 20, discount_rule_id_array: ['offer'], discount_item_id_array: ['3'] } })
    expect(itemDiscounts(patches)).toEqual({ 2: 20 })
  })
  test('a partial reward discount applies to as many reward units as the purchase earns', () => {
    const patches = discount(crossCart(line('1', 'SHIRT', 4, 40), line('2', 'TIE', 3, 30)), [cross({ reward_percent: 50 })])
    expect(patches[0]).toMatchObject({ value: { base_discount: 30 } })
  })
  test.each([
    ['not enough qualifying units', crossCart(line('1', 'SHIRT', 1, 40), line('2', 'TIE', 1, 30))],
    ['no reward product in the cart', crossCart(line('1', 'SHIRT', 4, 40))]
  ])('nothing is discounted with %s', (_label, payload) => {
    expect(discount(payload, [cross()])).toEqual([{ op: 'success' }])
  })
  test('a unit already free under a same-product offer is never discounted again', () => {
    const sameProduct = offer({ id: 'ties', type: 'BOGO', skus: ['TIE'], buy: 1, free: 1, priority: 5 })
    const patches = discount(crossCart(line('1', 'SHIRT', 4, 40), line('2', 'TIE', 2, 30)), [sameProduct, cross({ reward_skus: ['TIE'] })])
    expect(patches[0]).toMatchObject({ value: { base_discount: 60, discount_rule_id_array: ['ties', 'offer'] } })
  })
  test('reward products must differ from the qualifying products, and amount rewards need exactly an amount', () => {
    expect(() => cross({ reward_skus: ['SHIRT'] })).toThrow('must differ')
    expect(() => cross({ reward_type: 'AMOUNT_OFF' })).toThrow('needs, and only it takes, a reward amount')
    expect(() => cross({ reward_amount: 5 })).toThrow('needs, and only it takes, a reward amount')
    expect(() => cross({ reward_type: 'FIXED_PRICE', reward_amount: 5, reward_percent: 50 })).toThrow('only to percent-off')
  })
  test.each([
    ['amount off each unit', { reward_type: 'AMOUNT_OFF', reward_amount: 12 }, 24],
    ['an amount above the unit price never goes below zero', { reward_type: 'AMOUNT_OFF', reward_amount: 50 }, 60],
    ['a fixed unit price', { reward_type: 'FIXED_PRICE', reward_amount: 9.99 }, 40.02],
    ['a fixed price above the unit price gives nothing', { reward_type: 'FIXED_PRICE', reward_amount: 45 }, 0]
  ])('cross-product rewards can take %s', (_label, extra, expected) => {
    const patches = discount(crossCart(line('1', 'SHIRT', 4, 40), line('2', 'TIE', 3, 30)), [cross(extra)])
    if (!expected) expect(patches).toEqual([{ op: 'success' }])
    else expect(patches[0]).toMatchObject({ value: { base_discount: expected } })
  })
  test('the per-order limit caps reward units across lines, cheapest first', () => {
    const patches = discount(crossCart(line('1', 'SHIRT', 10, 40), line('2', 'TIE', 3, 30), line('3', 'SOCKS', 3, 10)),
      [cross({ buy: 1, maximum_rewards: 4 })])
    expect(itemDiscounts(patches)).toEqual({ 1: 30, 2: 30 })
  })
  test('the maximum discount caps the order total and line amounts still add up', () => {
    const patches = discount(crossCart(line('1', 'SHIRT', 10, 40), line('2', 'TIE', 3, 30), line('3', 'SOCKS', 3, 10)),
      [cross({ buy: 1, maximum_discount: 50 })])
    // Uncapped 120 (3 ties at 30 + 3 socks at 10) scales down to 50, split by each line's share.
    expect(patches[0]).toMatchObject({ value: { base_discount: 50 } })
    expect(itemDiscounts(patches)).toEqual({ 1: 37.5, 2: 12.5 })
  })
})
describe('same-product buy X get Y reward options', () => {
  test('a same-product reward can be a percent, an amount off or a fixed price', () => {
    expect(discount(quantityCart(3), [offer({ type: 'BOGO', buy: 2, free: 1, reward_percent: 50 })])[0]).toMatchObject({ value: { base_discount: 50 } })
    expect(discount(quantityCart(3), [offer({ type: 'BOGO', buy: 2, free: 1, reward_type: 'AMOUNT_OFF', reward_amount: 15 })])[0]).toMatchObject({ value: { base_discount: 15 } })
    expect(discount(quantityCart(3), [offer({ type: 'BOGO', buy: 2, free: 1, reward_type: 'FIXED_PRICE', reward_amount: 70 })])[0]).toMatchObject({ value: { base_discount: 30 } })
  })
  test('limit and cap bound the free units of a large cart', () => {
    expect(discount(quantityCart(9), [offer({ type: 'BOGO', buy: 2, free: 1, maximum_rewards: 2 })])[0]).toMatchObject({ value: { base_discount: 200 } })
    expect(discount(quantityCart(9), [offer({ type: 'BOGO', buy: 2, free: 1, maximum_discount: 150 })])[0]).toMatchObject({ value: { base_discount: 150 } })
  })
})
const blockedInputs = [
  { type: 'FREIGHT_CREDIT', eligibility_definition: 'Pending authoritative freight contract', density_unit: 'KG_PER_M3', amount: 5, maximum_credit: 10 },
  { type: 'SHIPPING', percent: 100, minimum_subtotal: 100 },
  { type: 'SINGLE_USE_COUPON', coupon_code: 'TEST', promotion_id: 'a', reservation_seconds: 300 },
  { type: 'FREQUENCY_CAP', promotion_id: 'a', maximum_uses: 1, window_days: 30 }
]
test.each(blockedInputs)('$type supports draft authoring but rejects activation at every schema boundary', input => {
  const draft = offer({ ...input, status: 'DRAFT' })
  expect(integrationRequired(draft.type)).toBe(true)
  expect(() => offer(input)).toThrow('cannot activate')
  expect(() => pricingOffersSchema.parse([{ ...draft, status: 'SCHEDULED' }])).toThrow('cannot activate')
  expect(() => snapshotSchema.parse({ ...snapshot(), offers: [{ ...draft, status: 'ACTIVE' }] })).toThrow()
  const { revision: _revision, published_at: _published, ...source } = snapshot({ offers: [draft] })
  expect(publicationSchema.parse({ ...source, use_app_management_config: false }).offers).toEqual([draft])
  expect(evaluateTotals(cart(), context({ offers: [draft], rules: [] }))).toEqual([{ op: 'success' }])
})
test('deployment validates cross-type IDs and duplicate targets rather than silently ignoring them', () => {
  expect(() => snapshot({ offers: [offer({ id: 'a', type: 'BOGO', buy: 2, free: 1 })] })).toThrow('unique across')
  expect(() => offer({ type: 'BOGO', buy: 2, free: 1, skus: ['A', 'A'] })).toThrow('only once')
})
test('publication persists complete immutable data before switching the current pointer without MongoDB sessions', async () => {
  const db = await testDatabase()
  const records = db.collection('records')
  const data = snapshot({ offers: [offer({ type: 'BOGO', buy: 2, free: 1 })] })
  const collection = jest.spyOn(db, 'collection').mockReturnValue(records)
  const insert = jest.spyOn(records, 'insertOne').mockResolvedValue({ acknowledged: true, insertedId: data.revision })
  const replace = jest.spyOn(records, 'replaceOne').mockResolvedValue({
    acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: null
  })
  try {
    await savePublication(db, data)
    expect(collection).toHaveBeenCalledWith('snapshots')
    expect(insert).toHaveBeenCalledWith({ _id: data.revision, snapshot: data })
    expect(records.replaceOne).toHaveBeenCalledWith({ _id: 'current:1' }, { _id: 'current:1', snapshot: data }, { upsert: true })
    expect(insert.mock.invocationCallOrder[0]).toBeLessThan(replace.mock.invocationCallOrder[0]!)
  } finally { jest.restoreAllMocks() }
})
test('compiled offer metadata is immutable and pricing performs no network reads', () => {
  const compiled = compileSnapshot(snapshot({ offers: [offer({ type: 'BOGO', buy: 2, free: 1 })] }))
  expect(Object.isFrozen(compiled.data.offers[0])).toBe(true)
  const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network forbidden'))
  try {
    const result = runWebhook(webhookRequest(quantityCart(3)), totalsSchema, evaluateTotals, { getSnapshot: () => compiled })
    expect(result.statusCode).toBe(200)
    expect(result.body).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'result' })]))
    expect(fetch).not.toHaveBeenCalled()
  } finally { fetch.mockRestore() }
})

test('P4: pooled BOGO across selected products discounts cheapest or most expensive deterministically and never double-discounts', () => {
  const cheapest = offer({ id: 'pool-cheap', type: 'BOGO', buy: 2, free: 1, skus: ['A', 'B', 'C'], pool_across_products: true, selection: 'CHEAPEST' })
  const items = [
    { item_id: '1', sku: 'A', qty: 1, price: 30, base_price: 30, row_total: 30, base_row_total: 30 },
    { item_id: '2', sku: 'B', qty: 1, price: 20, base_price: 20, row_total: 20, base_row_total: 20 },
    { item_id: '3', sku: 'C', qty: 1, price: 10, base_price: 10, row_total: 10, base_row_total: 10 }
  ]
  const total60 = { subtotal: 60, base_subtotal: 60, base_discount_amount: 0, base_shipping_amount: 0, base_shipping_discount_amount: 0 }
  const resCheap = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total60 }), context({ rules: [], offers: [cheapest] }))
  expect(resCheap.result?.base_discount).toBe(10)
  expect(resCheap.applied[0]?.allocations).toEqual(new Map([['3', 1000]]))

  const expensive = offer({ id: 'pool-exp', type: 'BOGO', buy: 2, free: 1, skus: ['A', 'B', 'C'], pool_across_products: true, selection: 'MOST_EXPENSIVE' })
  const resExp = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total60 }), context({ rules: [], offers: [expensive] }))
  expect(resExp.result?.base_discount).toBe(30)
  expect(resExp.applied[0]?.allocations).toEqual(new Map([['1', 3000]]))

  // Overlapping BOGO on same SKU never double-discounts
  const second = offer({ id: 'pool-2', priority: 20, type: 'BOGO', buy: 2, free: 1, skus: ['A', 'B', 'C'], pool_across_products: true })
  const resOverlap = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total60 }), context({ rules: [], offers: [cheapest, second] }))
  expect(resOverlap.result?.base_discount).toBe(10)

  // Deterministic tie-breaking by line ID when prices are equal
  const tiedItems = [
    { item_id: '2', sku: 'B', qty: 1, price: 20, base_price: 20, row_total: 20, base_row_total: 20 },
    { item_id: '1', sku: 'A', qty: 1, price: 20, base_price: 20, row_total: 20, base_row_total: 20 },
    { item_id: '3', sku: 'C', qty: 1, price: 20, base_price: 20, row_total: 20, base_row_total: 20 }
  ]
  const resTie = evaluateTotalsDetailed(cart({ shippingAssignment: { items: tiedItems }, total: total60 }), context({ rules: [], offers: [cheapest] }))
  expect(resTie.applied[0]?.allocations).toEqual(new Map([['3', 2000]]))
})

test('P5: quantity tiers apply highest reached tier to all eligible units (pooled vs per-product)', () => {
  const pooled = rule({
    id: 'qt-pool', kind: 'QUANTITY_TIERS', value: 0, skus: ['A', 'B'], tier_aggregation: 'TARGET',
    quantity_tiers: [{ minimum: 2, discount_type: 'PERCENT', value: 10 }, { minimum: 3, discount_type: 'PERCENT', value: 15 }]
  })
  const items = [
    { item_id: '1', sku: 'A', qty: 2, price: 50, base_price: 50, row_total: 100, base_row_total: 100 },
    { item_id: '2', sku: 'B', qty: 1, price: 100, base_price: 100, row_total: 100, base_row_total: 100 }
  ]
  const total200 = { subtotal: 200, base_subtotal: 200, base_discount_amount: 0, base_shipping_amount: 0, base_shipping_discount_amount: 0 }
  const resPooled = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total200 }), context({ rules: [pooled], offers: [] }))
  expect(resPooled.result?.base_discount).toBe(30) // 15% of 200

  const perLine = rule({
    id: 'qt-line', kind: 'QUANTITY_TIERS', value: 0, skus: ['A', 'B'], tier_aggregation: 'LINE',
    quantity_tiers: [{ minimum: 2, discount_type: 'PERCENT', value: 10 }, { minimum: 3, discount_type: 'PERCENT', value: 15 }]
  })
  const resLine = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total200 }), context({ rules: [perLine], offers: [] }))
  expect(resLine.result?.base_discount).toBe(10) // Only A reaches 2 (10% of 100); B has 1 (no tier)
})

test('P6: product set repeats per complete set, respects limit, and ignores set price above sum', () => {
  const setRule = rule({
    id: 'set-price', kind: 'PRODUCT_SET', value: 99, set_discount_type: 'SET_PRICE',
    set_items: [{ sku: 'PHONE', quantity: 1 }, { sku: 'CASE', quantity: 1 }]
  })
  const items = [
    { item_id: '1', sku: 'PHONE', qty: 2, price: 100, base_price: 100, row_total: 200, base_row_total: 200 },
    { item_id: '2', sku: 'CASE', qty: 3, price: 20, base_price: 20, row_total: 60, base_row_total: 60 }
  ]
  const total260 = { subtotal: 260, base_subtotal: 260, base_discount_amount: 0, base_shipping_amount: 0, base_shipping_discount_amount: 0 }
  // 2 complete sets: 2 * (100 + 20) = 240, target = 2 * 99 = 198 -> discount = 42
  const res = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total260 }), context({ rules: [setRule], offers: [] }))
  expect(res.result?.base_discount).toBe(42)

  const expensiveSet = rule({
    id: 'set-high', kind: 'PRODUCT_SET', value: 200, set_discount_type: 'SET_PRICE',
    set_items: [{ sku: 'PHONE', quantity: 1 }, { sku: 'CASE', quantity: 1 }]
  })
  const resHigh = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total260 }), context({ rules: [expensiveSet], offers: [] }))
  expect(resHigh.result?.base_discount ?? 0).toBe(0)

  // Percent off set with set_limit = 1: only 1 set (100 + 20 = 120) gets 20% off = 24
  const pctSet = rule({
    id: 'set-pct', kind: 'PRODUCT_SET', value: 20, set_discount_type: 'PERCENT', set_limit: 1,
    set_items: [{ sku: 'PHONE', quantity: 1 }, { sku: 'CASE', quantity: 1 }]
  })
  const resPct = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total260 }), context({ rules: [pctSet], offers: [] }))
  expect(resHigh.result?.base_discount ?? 0).toBe(0)
  expect(resPct.result?.base_discount).toBe(24)
})

test('C3: GWP discounts earned gift or bonus-product choice once, prevents recursion, and blocks unearned gifts at order placement', () => {
  const gwp = offer({
    id: 'gwp-1', type: 'GWP', skus: [], minimum_subtotal: 100, buy_quantity: 1, gift_quantity: 1,
    gift_sku: 'SAMPLE-A', gift_skus: ['SAMPLE-A', 'SAMPLE-B']
  })
  const items = [
    { item_id: '1', sku: 'CREAM', qty: 1, price: 120, base_price: 120, row_total: 120, base_row_total: 120 },
    { item_id: '2', sku: 'SAMPLE-B', qty: 2, price: 25, base_price: 25, row_total: 50, base_row_total: 50 }
  ]
  const total170 = { subtotal: 170, base_subtotal: 170, base_discount_amount: 0, base_shipping_amount: 0, base_shipping_discount_amount: 0 }
  // Only 1 unit of SAMPLE-B is discounted ($25), capped at gift_quantity=1
  const res = evaluateTotalsDetailed(cart({ shippingAssignment: { items }, total: total170 }), context({ rules: [], offers: [gwp] }))
  expect(res.result?.base_discount).toBe(25)

  // Gift alone cannot bootstrap its own minimum_subtotal (no recursion)
  const giftOnly = [{ item_id: '2', sku: 'SAMPLE-B', qty: 5, price: 25, base_price: 25, row_total: 125, base_row_total: 125 }]
  const resGiftOnly = evaluateTotalsDetailed(
    cart({ shippingAssignment: { items: giftOnly }, total: { subtotal: 125, base_subtotal: 125, base_discount_amount: 0, base_shipping_amount: 0, base_shipping_discount_amount: 0 } }),
    context({ rules: [], offers: [gwp] })
  )
  expect(resGiftOnly.result?.base_discount ?? 0).toBe(0)

  // Order guard blocks unearned gift
  const compiled = compileSnapshot(snapshot({ rules: [], offers: [gwp] }))
  const unearnedOrder = commerceOrderSchema.parse({
    entity_id: '600', quote_id: '600', store_id: '1', increment_id: '000000600',
    customer_group_id: 1, base_currency_code: 'USD', base_subtotal: 50, base_discount_amount: -25, base_shipping_amount: 0,
    items: [
      { quote_item_id: '1', sku: 'CREAM', qty_ordered: 1, base_price: 25, base_row_total: 25, base_discount_amount: 0 },
      { quote_item_id: '2', sku: 'SAMPLE-B', qty_ordered: 1, base_price: 25, base_row_total: 25, base_discount_amount: 25 }
    ]
  })
  expect(() => assertEarnedGifts(unearnedOrder, compiled, now)).toThrow('unearned gift')
})
