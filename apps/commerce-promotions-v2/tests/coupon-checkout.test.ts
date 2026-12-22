import { randomUUID } from 'node:crypto'
import { handleShopperCoupons } from '../src/coupons/shopper'
import { couponCartOwner, couponLookupId } from '../src/coupons/keys'
import { promotionFingerprint, withCouponAuthorization } from '../src/coupons/authorization'
import { CouponLedger } from '../src/coupons/ledger'
import { guardCouponOrder, enqueueOrderSignal, confirmCouponOrder, commerceOrderSchema, orderFingerprint, orderPricing, type OrderSignal } from '../src/coupons/orders'
import { couponCheckoutStatus, requireRedemptionReady, REDEMPTION_CONTRACT } from '../src/coupons/readiness'
import { evaluateTotalsDetailed } from '../src/engine/evaluators'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import type { CompiledSnapshot } from '../src/cache/compile-snapshot'
import type { Rule } from '../src/types/rules'
import type { PricingOffer } from '../src/types/offers'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'
import { cart, now, rule, snapshot } from './fixtures'
import { RESERVATION_MS } from '../src/types/redemption'
import { findDocument } from '../src/db/documents'

const secret = 'ab'.repeat(32)
const cartId = 'a'.repeat(32)
const owner = couponCartOwner(1, '1', undefined, secret)
const percent = rule({ id: 'percent', status: 'DRAFT', requires_redemption: true, value: 10 })
const fixed = rule({ id: 'fixed', status: 'DRAFT', requires_redemption: true, kind: 'FIXED', value: 5, priority: 20 })
let fixture: RedemptionDatabase
let published: CompiledSnapshot
beforeEach(async () => {
  fixture = await redemptionDatabase()
  published = compileSnapshot(snapshot({ rules: [percent, fixed] }))
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })
async function seed(code: string, benefit: Rule | PricingOffer, capacity = 1) {
  const id = couponLookupId(1, code, Buffer.from(secret, 'hex'))
  await fixture.db.collection('coupon_codes').insertOne({ _id: id, storeId: 1, poolId: code })
  await fixture.db.collection('coupon_pools').insertOne({
    _id: `1:${code}`, storeId: 1, pool: {
      id: code, promotionId: benefit.id, status: 'ACTIVE', maximumUses: capacity,
      type: capacity === 1 ? 'UNIQUE' : 'SHARED',
      expiresAt: '2099-01-01T00:00:00Z', promotionHash: promotionFingerprint(benefit)
    }
  })
}
const shopper = (body: object, versionCart = cart(), source = published) => handleShopperCoupons(body,
  { quoteId: '1', owner, pricing: versionCart }, fixture.db, source, secret, now)
const apply = (codes: string[], version = 0, requestId = randomUUID()) => shopper({ operation: 'apply', cartId, codes, version, requestId })
const order = (discount = 15) => ({
  quote_id: '1', store_id: 1, increment_id: 'TEST-100',
  customer_id: null, customer_group_id: 1, base_currency_code: 'USD',
  base_subtotal: 100, base_shipping_amount: 0, base_discount_amount: -discount,
  items: [{ quote_item_id: '1', sku: 'A', qty_ordered: 1, base_price: 100, base_row_total: 100, base_discount_amount: discount }]
})

test('failed native verification rolls back its unfinished fence and allows a corrected order', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  await expect(guardCouponOrder(order(11), fixture.db, published, secret, now)).rejects.toMatchObject({ status: 409 })
  const restored = (await new CouponLedger(fixture.db).read(1, '1'))!
  expect(restored.phase).toBe('RESERVED')
  expect(restored.orderKey).toBeUndefined()
  expect(restored.nextCheckAt).toBeUndefined()
  expect((await guardCouponOrder(order(10), fixture.db, published, secret, now))!.phase).toBe('FENCED')
})
test('a spent authorization deadline leaves the reservation untouched before its final atomic fence', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  const checkBudget = (stage?: string) => {
    if (stage === 'final-fence') {
      throw new Error('COUPON_WEBHOOK_BUDGET_EXCEEDED')
    }
  }
  await expect(guardCouponOrder(order(10), fixture.db, published, secret, now, checkBudget))
    .rejects.toThrow('COUPON_WEBHOOK_BUDGET_EXCEEDED')
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
  expect((await guardCouponOrder(order(10), fixture.db, published, secret, now))!.phase).toBe('FENCED')
})
test('parallel inventory validation rejects a code moved away from its reserved pool', async () => {
  await seed('TENOFF', percent); await seed('OTHER', percent); await apply(['TENOFF'])
  const codeId = couponLookupId(1, 'TENOFF', Buffer.from(secret, 'hex'))
  fixture.tables.get('coupon_codes')!.get(codeId)!.poolId = 'OTHER'
  await expect(guardCouponOrder(order(10), fixture.db, published, secret, now))
    .rejects.toMatchObject({ status: 409 })
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
})
test('a newly verified customer automatically releases guest claims without inheriting their authorization', async () => {
  await seed('TENOFF', percent)
  const first = await apply(['TENOFF'])
  const pricing = cart()
  pricing.quote.customer_id = '99'
  const trusted = { quoteId: '1', owner: couponCartOwner(1, '1', '99', secret), pricing }
  const call = (body: object) => handleShopperCoupons(body, trusted, fixture.db, published, secret, now)
  const removed = await call({ operation: 'status', cartId })
  expect(removed).toMatchObject({
    phase: 'RELEASED', canRemove: false, promotions: [],
    removals: [expect.objectContaining({ reasonCode: 'COUPON_CUSTOMER_CHANGED' })]
  })
  await expect(call({ operation: 'apply', cartId, codes: ['TENOFF'], version: first.version, requestId: randomUUID() }))
    .rejects.toMatchObject({ status: 409 })
  const applied = await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: removed.version, requestId: randomUUID() })
  expect(applied.phase).toBe('RESERVED')
  expect((await guardCouponOrder({ ...order(10), customer_id: '99' }, fixture.db, published, secret, now))!.phase).toBe('FENCED')
})
test('status atomically releases codes that no longer qualify for the native customer group', async () => {
  const targeted = { ...percent, customer_groups: ['1'] }
  published = compileSnapshot(snapshot({ rules: [targeted] }))
  await seed('TENOFF', targeted)
  await apply(['TENOFF'])
  const changed = cart()
  changed.quote.customer_group_id = '99'
  expect(await shopper({ operation: 'status', cartId }, changed))
    .toMatchObject({ phase: 'RELEASED', canRemove: false,
      removals: [expect.objectContaining({ reasonCode: 'COUPON_NO_LONGER_ELIGIBLE' })] })
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RELEASED')
})
test('coupon application advances its clock across asynchronous inventory and claim writes', async () => {
  let elapsed = 0
  jest.spyOn(performance, 'now').mockImplementation(() => elapsed)
  const expiring = { ...percent, valid_to: new Date(now + 1000).toISOString() }
  published = compileSnapshot(snapshot({ rules: [expiring] }))
  await seed('SHORT', expiring)
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_usage' && operation === 'insert') elapsed = 2000
  })
  await expect(apply(['SHORT'])).rejects.toThrow()
  expect((await new CouponLedger(fixture.db).read(1, '1'))?.phase).not.toBe('RESERVED')
})
test('publication load failure leaves the reservation available for a corrected order', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  await expect(guardCouponOrder(order(10), fixture.db, {
    storeId: 1, load: async () => { throw new Error('PUBLICATION_UNAVAILABLE') }
  }, secret, now)).rejects.toThrow('PUBLICATION_UNAVAILABLE')
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
  expect((await guardCouponOrder(order(10), fixture.db, { storeId: 1, load: async () => published }, secret, now))!.phase).toBe('FENCED')
})
test('an exact fenced retry drains without reauthorizing against an unavailable publication', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  await guardCouponOrder(order(10), fixture.db, published, secret, now)
  const load = jest.fn(async () => { throw new Error('PUBLICATION_UNAVAILABLE') })
  expect((await guardCouponOrder(order(10), fixture.db, { storeId: 1, load }, secret, now))!.phase).toBe('FENCED')
  await expect(guardCouponOrder({ ...order(10), increment_id: 'ANOTHER-ORDER' },
    fixture.db, { storeId: 1, load }, secret, now)).rejects.toMatchObject({ status: 409 })
  expect(load).not.toHaveBeenCalled()
})
test('before/after native order identity remains stable when persistence assigns parent and child entity IDs', () => {
  const parent = order(10).items[0]!
  const child = { ...parent, quote_item_id: '2', sku: 'A-CHILD', base_row_total: 0, base_discount_amount: 0 }
  const before = commerceOrderSchema.parse({ ...order(10), entity_id: null, items: [
    { ...parent, item_id: null }, { ...child, parent_item: { quote_item_id: '1' } }
  ] })
  const after = commerceOrderSchema.parse({ ...order(10), entity_id: 123, items: [
    { ...parent, item_id: 501 }, { ...child, item_id: 502, parent_item_id: 501 }
  ] })
  expect(orderFingerprint(before)).toBe(orderFingerprint(after))
  expect(orderPricing(before)).toEqual(orderPricing(after))
  expect(orderPricing(before).shippingAssignment.items).toHaveLength(1)
  after.items[1]!.parent_item_id = '999'
  expect(() => orderFingerprint(after)).toThrow('parent/child')
})
test('native null parent fields on simple lines can fence and match saved-order proof', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  const native = {
    ...order(10), entity_id: null,
    items: [{ ...order(10).items[0], item_id: null, parent_item_id: null, parent_item: { quote_item_id: null } }]
  }
  const fenced = (await guardCouponOrder(native, fixture.db, published, secret, now))!
  expect(fenced.phase).toBe('FENCED')
  const proof = { ...order(10), entity_id: 123 }
  expect(fenced.cartHash).toBe(orderFingerprint(commerceOrderSchema.parse(proof)))
  await enqueueOrderSignal(proof, fixture.db, 1, now)
  const signal = (await findDocument(fixture.db.collection<OrderSignal>('coupon_order_signals'), { _id: '1:123' }))!
  expect((await confirmCouponOrder(signal, proof, fixture.db)).phase).toBe('COMMITTED')
  const unresolvedChild = commerceOrderSchema.parse({
    ...native, items: [{ ...native.items[0], parent_item_id: 999 }]
  })
  expect(() => orderFingerprint(unresolvedChild)).toThrow('parent/child')
})
test('native saved net row totals preserve the exact gross fence and commit usage once', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  const before = order(10)
  const fenced = (await guardCouponOrder(before, fixture.db, published, secret, now))!
  const proof = { ...before, entity_id: 123, items: [{ ...before.items[0]!, base_row_total: 90 }] }
  expect(orderFingerprint(commerceOrderSchema.parse(proof))).toBe(fenced.cartHash)
  await enqueueOrderSignal(proof, fixture.db, 1, now)
  const signal = (await findDocument(fixture.db.collection<OrderSignal>('coupon_order_signals'), { _id: '1:123' }))!
  expect((await confirmCouponOrder(signal, proof, fixture.db)).phase).toBe('COMMITTED')
  expect((await confirmCouponOrder(signal, proof, fixture.db)).phase).toBe('COMMITTED')
  const resource = await findDocument(fixture.db.collection('coupon_usage'), { _id: fenced.coupons[0]!.codeId })
  expect(resource).toMatchObject({ committed: 1, available: 0 })
})
test('native row normalization requires saved identity and the exact per-line price, quantity and discount', () => {
  const before = commerceOrderSchema.parse({
    ...order(354.8), base_subtotal: 1573.98,
    items: [{ ...order(354.8).items[0]!, qty_ordered: 2, base_price: 786.99, base_row_total: 1573.98 }]
  })
  const saved = { ...before, entity_id: '123', items: [{ ...before.items[0]!, base_row_total: 1219.18 }] }
  expect(orderFingerprint(saved)).toBe(orderFingerprint(before))
  const altered = [
    { ...saved, entity_id: undefined },
    { ...saved, base_subtotal: 1573.97 },
    ...[
      { base_row_total: 1219.17 }, { base_row_total: 1219.184 },
      { base_discount_amount: 354.79 }, { qty_ordered: 3 }, { base_price: 786.98 },
      { sku: 'OTHER' }, { quote_item_id: '2' }
    ].map(change => ({ ...saved, items: [{ ...saved.items[0]!, ...change }] }))
  ]
  for (const changed of altered) expect(orderFingerprint(changed)).not.toBe(orderFingerprint(before))
})
test('missing before-order parent relationships cannot silently match a saved child relationship', () => {
  const parent = order(10).items[0]!
  const child = { ...parent, quote_item_id: '2', sku: 'A-CHILD', base_row_total: 0, base_discount_amount: 0 }
  const before = commerceOrderSchema.parse({ ...order(10), items: [parent, child] })
  const after = commerceOrderSchema.parse({ ...order(10), items: [
    { ...parent, item_id: 501 }, { ...child, item_id: 502, parent_item_id: 501 }
  ] })
  expect(orderFingerprint(before)).not.toBe(orderFingerprint(after))
})
test('shopper apply → native totals → before-order fence → durable confirmation → verified commit', async () => {
  await seed('TENOFF', percent); await seed('FIVEOFF', fixed)
  const result = await apply(['tenoff', 'FIVEOFF'])
  expect(result.phase).toBe('RESERVED')
  const ledger = new CouponLedger(fixture.db, () => now)
  const held = (await ledger.read(1, '1'))!
  const context = withCouponAuthorization({ snapshot: published, time: now, checkBudget: () => {} }, held, owner)
  expect(evaluateTotalsDetailed(cart(), context).result?.base_discount).toBe(15)
  expect(evaluateTotalsDetailed(cart(), { ...context, authorizedPromotionIds: undefined }).applied).toEqual([])
  const fenced = (await guardCouponOrder(order(), fixture.db, published, secret, now))!
  expect(fenced.phase).toBe('FENCED')
  const proof = { ...order(), entity_id: 123 }
  await enqueueOrderSignal(proof, fixture.db, 1, now)
  await enqueueOrderSignal(proof, fixture.db, 1, now)
  const signal = (await findDocument(fixture.db.collection<OrderSignal>('coupon_order_signals'), { _id: '1:123' }))!
  await expect(confirmCouponOrder(signal, { ...proof, increment_id: 'ANOTHER' }, fixture.db)).rejects.toMatchObject({ status: 409 })
  expect((await confirmCouponOrder(signal, proof, fixture.db)).phase).toBe('COMMITTED')
  expect((await confirmCouponOrder(signal, proof, fixture.db)).phase).toBe('COMMITTED')
  expect((await guardCouponOrder(order(), fixture.db, published, secret, now + RESERVATION_MS * 10))!.phase).toBe('COMMITTED')
})

test('coupon application appends across requests, renews without duplicate usage, and supports remove/retry', async () => {
  await seed('TENOFF', percent); await seed('FIVEOFF', fixed)
  const first = await apply(['TENOFF'])
  const requestId = randomUUID()
  const second = await apply(['FIVEOFF'], first.version, requestId)
  expect(second.promotions).toHaveLength(2)
  expect(await apply(['FIVEOFF'], first.version, requestId)).toEqual(second)
  const remove = { operation: 'remove', cartId, version: second.version, requestId: randomUUID() }
  expect((await shopper(remove)).phase).toBe('RELEASED')
  expect((await shopper(remove)).phase).toBe('RELEASED')
  expect((await shopper({ operation: 'status', cartId })).phase).toBe('RELEASED')
})
test('unknown, suspended, expired and changed coupon promotions are rejected before reserving inventory', async () => {
  await expect(apply(['UNKNOWN'])).rejects.toMatchObject({ status: 409 })
  await seed('TENOFF', percent)
  const pool = fixture.tables.get('coupon_pools')!.get('1:TENOFF')!.pool as Record<string, unknown>
  pool.status = 'SUSPENDED'
  await expect(apply(['TENOFF'])).rejects.toMatchObject({ status: 409 })
  pool.status = 'ACTIVE'; pool.expiresAt = '2020-01-01T00:00:00Z'
  await expect(apply(['TENOFF'])).rejects.toMatchObject({ status: 409 })
  pool.expiresAt = '2099-01-01T00:00:00Z'
  const changed = compileSnapshot(snapshot({ rules: [{ ...percent, value: 20 }] }))
  await expect(shopper({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() }, cart(), changed)).rejects.toMatchObject({ status: 409 })
  expect(fixture.tables.get('coupon_reservations')?.size ?? 0).toBe(0)
})
test('ineligible or exclusive combinations do not create an authorized reservation', async () => {
  const exclusive = { ...percent, stacking_mode: 'EXCLUSIVE_GLOBAL' as const }
  published = compileSnapshot(snapshot({ rules: [exclusive, fixed] }))
  await seed('TENOFF', exclusive); await seed('FIVEOFF', fixed)
  await expect(apply(['TENOFF', 'FIVEOFF'])).rejects.toMatchObject({ status: 409 })
  expect(fixture.tables.get('coupon_reservations')?.size ?? 0).toBe(0)
})
test('native order guard rejects tampered totals, customer, store, stale publications and suspended inventory', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  await expect(guardCouponOrder(order(11), fixture.db, published, secret, now)).rejects.toMatchObject({ status: 409 })
  await expect(guardCouponOrder({ ...order(10), customer_id: '99' }, fixture.db, published, secret, now)).rejects.toMatchObject({ status: 409 })
  await expect(guardCouponOrder({ ...order(10), store_id: 2 }, fixture.db, published, secret, now)).rejects.toMatchObject({ status: 409 })
  await expect(guardCouponOrder(order(10), fixture.db,
    compileSnapshot({ ...published.data, revision: 'new-revision' }), secret, now)).rejects.toMatchObject({ status: 409 })
  const pool = fixture.tables.get('coupon_pools')!.get('1:TENOFF')!.pool as Record<string, unknown>
  pool.status = 'SUSPENDED'
  await expect(guardCouponOrder(order(10), fixture.db, published, secret, now)).rejects.toMatchObject({ status: 409 })
})
test('a stale native coupon discount without a reservation never passes the order guard', async () => {
  await expect(guardCouponOrder(order(10), fixture.db, published, secret, now)).rejects.toMatchObject({ status: 409 })
  expect(await guardCouponOrder(order(0), fixture.db, published, secret, now)).toBeNull()
})
test('authorizations expire, cannot transfer to another customer and never modify the shared snapshot', async () => {
  await seed('TENOFF', percent); await apply(['TENOFF'])
  const held = (await new CouponLedger(fixture.db).read(1, '1'))!
  const context = { snapshot: published, time: now, checkBudget: () => {} }
  expect(() => withCouponAuthorization(context, held, 'another-customer')).toThrow('changed')
  expect(() => withCouponAuthorization({ ...context, time: held.expiresAt }, held, owner)).toThrow('expired')
  expect(published.data.rules[0]!.status).toBe('DRAFT')
  expect(published.data.rules[0]!.requires_redemption).toBe(true)
})
test('BOGO coupons apply only with authorization and compose with percentage discounts at line level', async () => {
  const bogo: PricingOffer = {
    id: 'bogo', description: 'Coupon BOGO', status: 'DRAFT', requires_redemption: true,
    type: 'BOGO', buy: 2, free: 1, skus: ['A'], priority: 1,
    valid_from: percent.valid_from, valid_to: percent.valid_to
  }
  published = compileSnapshot(snapshot({ rules: [percent], offers: [bogo] }))
  await seed('BOGOXX', bogo); await seed('TENOFF', percent)
  const pricing = cart({
    total: { subtotal: 300, base_subtotal: 300, base_shipping_amount: 0, base_discount_amount: 0, base_shipping_discount_amount: 0 },
    shippingAssignment: { items: [{ item_id: '1', sku: 'A', qty: 3, price: 100, base_price: 100, row_total: 300, base_row_total: 300 }] }
  })
  await shopper({ operation: 'apply', cartId, codes: ['BOGOXX', 'TENOFF'], version: 0, requestId: randomUUID() }, pricing)
  const held = (await new CouponLedger(fixture.db).read(1, '1'))!
  const result = evaluateTotalsDetailed(pricing, withCouponAuthorization({ snapshot: published, time: now, checkBudget: () => {} }, held, owner))
  expect(result.result?.base_discount).toBe(120)
  expect(result.applied.map(item => [item.id, item.discount])).toEqual([['bogo', 10000], ['percent', 2000]])
})
test('readiness requires a nonexpired verified receipt with sufficient samples and an actual ≤100ms p95', async () => {
  const params = { COUPON_REDEMPTION_ENABLED: 'true', COMMERCE_STORE_ID: '1' }
  await expect(requireRedemptionReady(fixture.db, params)).rejects.toMatchObject({ status: 503 })
  await fixture.db.collection('coupon_readiness').insertOne({
    _id: 'store:1', contract: REDEMPTION_CONTRACT, expiresAt: Date.now() + 100000,
    nativeHooksVerified: true, samples: 1000, addedWarmP95Ms: 99
  })
  await expect(requireRedemptionReady(fixture.db, params)).resolves.toBeUndefined()
  await expect(requireRedemptionReady(fixture.db, { ...params, COUPON_REDEMPTION_ENABLED: 'false' })).rejects.toMatchObject({ status: 503 })
  fixture.tables.get('coupon_readiness')!.get('store:1')!.addedWarmP95Ms = 100.01
  await expect(requireRedemptionReady(fixture.db, params)).rejects.toMatchObject({ status: 503 })
})
test('functional-only sandbox acceptance is namespace-bound and cannot enable production checkout', async () => {
    const params = {
      COUPON_REDEMPTION_ENABLED: 'true', COUPON_CHECKOUT_MODE: 'SANDBOX',
      COMMERCE_STORE_ID: '1', AIO_RUNTIME_NAMESPACE: 'accepted-sandbox'
    }
    await fixture.db.collection('coupon_readiness').insertOne({
      _id: 'store:1', contract: REDEMPTION_CONTRACT, expiresAt: Date.now() + 100000,
      nativeHooksVerified: true, mode: 'SANDBOX', namespace: 'accepted-sandbox', functionalVerified: true
    })
    await expect(requireRedemptionReady(fixture.db, params)).resolves.toBeUndefined()
    expect(await couponCheckoutStatus(fixture.db, params)).toMatchObject({
      state: 'SANDBOX_READY', message: expect.stringContaining('not production readiness')
    })
    for (const overrides of [
      { COUPON_REDEMPTION_ENABLED: 'false' }, { AIO_RUNTIME_NAMESPACE: 'other-namespace' },
      { COUPON_CHECKOUT_MODE: 'PRODUCTION' }, { COUPON_CHECKOUT_MODE: undefined },
      { COUPON_CHECKOUT_MODE: 'unknown' }
    ]) {
      await expect(requireRedemptionReady(fixture.db, { ...params, ...overrides })).rejects.toMatchObject({ status: 503 })
    }
    const record = fixture.tables.get('coupon_readiness')!.get('store:1')!
    record.functionalVerified = false
    await expect(requireRedemptionReady(fixture.db, params)).rejects.toMatchObject({ status: 503 })
    record.functionalVerified = true
    delete record.expiresAt
    await expect(requireRedemptionReady(fixture.db, params)).rejects.toMatchObject({ status: 503 })
})
