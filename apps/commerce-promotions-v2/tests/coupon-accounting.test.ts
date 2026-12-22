import { randomUUID } from 'node:crypto'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { promotionFingerprint } from '../src/coupons/authorization'
import { couponCartOwner, couponCustomerKey, couponLookupId, recoverReservationCodes, encryptAppliedCodes } from '../src/coupons/keys'
import { CouponLedger } from '../src/coupons/ledger'
import { commerceOrderSchema, confirmCouponCancellation, confirmCouponOrder, enqueueOrderSignal, guardCouponOrder, orderFingerprint, type OrderSignal } from '../src/coupons/orders'
import { configurePromotionCouponPolicy } from '../src/coupons/policy'
import { handleShopperCoupons, reconcileTrustedCartCoupons } from '../src/coupons/shopper'
import type { CouponEntitlement } from '../src/types/redemption'
import type { PromotionUsagePolicy } from '../src/types/coupons'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'
import { cart, now, rule, snapshot } from './fixtures'
import { promotionProfileSchema } from '../src/promotion-engine/types'
import { resolveCouponInventory } from '../src/coupons/inventory'

const secret = 'ab'.repeat(32)
const cartId = 'a'.repeat(32)
const owner = couponCartOwner(1, '1', undefined, secret)
const percent = rule({ id: 'percent', status: 'DRAFT', requires_redemption: true, value: 10 })
const fixed = rule({ id: 'fixed', status: 'DRAFT', requires_redemption: true, kind: 'FIXED', value: 5 })
let fixture: RedemptionDatabase
beforeEach(async () => { fixture = await redemptionDatabase() })
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })
async function seed(code: string, benefit: NonNullable<CouponEntitlement['benefit']> = percent) {
  const codeId = couponLookupId(1, code, Buffer.from(secret, 'hex'))
  await fixture.db.collection('coupon_codes').insertOne({ _id: codeId, storeId: 1, poolId: code })
  await fixture.db.collection('coupon_pools').insertOne({
    _id: `1:${code}`, storeId: 1, pool: {
      id: code, promotionId: benefit.id, status: 'ACTIVE', maximumUses: 100, type: 'SHARED',
      expiresAt: '2099-01-01T00:00:00Z', promotionHash: promotionFingerprint(benefit)
    }
  })
  return codeId
}
const nativeOrder = (discount = 10) => ({
  quote_id: '1', store_id: 1, increment_id: 'ORDER-1', entity_id: 123,
  customer_id: null, customer_group_id: 1, base_currency_code: 'USD',
  base_subtotal: 100, base_shipping_amount: 0, base_discount_amount: -discount,
  items: [{
    quote_item_id: '1', sku: 'A', qty_ordered: 1, base_price: 100, base_row_total: 100, base_discount_amount: discount,
    qty_canceled: 1, qty_invoiced: 0, qty_shipped: 0, qty_refunded: 0
  }]
})
const cancellation = (discount = 10) => ({ ...nativeOrder(discount), state: 'canceled' })
function call(body: object, benefits = [percent, fixed], trustedOwner = owner) {
  return handleShopperCoupons(body, { quoteId: '1', owner: trustedOwner, pricing: cart() },
    fixture.db, compileSnapshot(snapshot({ rules: benefits })), secret, now)
}

test('per-code removal transfers surviving claims and retries without releasing another code', async () => {
  const ten = await seed('TENOFF')
  const five = await seed('FIVEOFF', fixed)
  const applied = await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() })
  const request = { operation: 'remove', cartId, code: 'TENOFF', version: applied.version, requestId: randomUUID() }
  const removed = await call(request)
  expect(removed).toMatchObject({ phase: 'RESERVED', codes: ['FIVEOFF'], reasonCode: 'COUPON_REMOVED' })
  expect(await call(request)).toEqual(removed)
  expect(fixture.tables.get('coupon_usage')!.get(ten)).toMatchObject({ available: 100 })
  expect(fixture.tables.get('coupon_usage')!.get(five)).toMatchObject({ available: 99 })
  await expect(call({ ...request, code: 'NOTHERE' })).rejects.toMatchObject({ status: 409 })
  await expect(call({ ...request, requestId: randomUUID() })).rejects.toMatchObject({ reasonCode: 'COUPON_NOT_APPLIED' })
})

test('a partially persisted per-code removal resumes using its original request and coordinator', async () => {
  await seed('TENOFF'); await seed('FIVEOFF', fixed)
  const first = await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() })
  const request = { operation: 'remove', cartId, code: 'TENOFF', version: first.version, requestId: randomUUID() }
  let failed = false
  fixture.setHook(async (collection, operation) => {
    if (!failed && collection === 'coupon_usage' && operation === 'updated') {
      failed = true
      throw new Error('REMOVAL_WRITE_RESULT_LOST')
    }
  })
  await expect(call(request)).rejects.toThrow('REMOVAL_WRITE_RESULT_LOST')
  fixture.setHook(undefined)
  expect(await call(request)).toMatchObject({ phase: 'RESERVED', codes: ['FIVEOFF'] })
})

test('authorized status durably recovers only applied code text and fails loudly on corrupt ciphertext', async () => {
  await seed('TENOFF'); await seed('NEVERAPPLIED')
  await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() })
  expect(await call({ operation: 'status', cartId })).toMatchObject({ codes: ['TENOFF'] })
  const reservation = (await new CouponLedger(fixture.db).read(1, '1'))!
  expect(recoverReservationCodes(reservation, secret)).toEqual({ [reservation.coupons[0]!.codeId]: 'TENOFF' })
  expect(recoverReservationCodes({ ...reservation, encryptedCodes: undefined }, secret)).toEqual({})
  expect(() => recoverReservationCodes({ ...reservation, quoteId: 'another-order' }, secret)).toThrow()
  expect(fixture.tables.get('coupon_reservations')!.get('1:1')!.encryptedCodes).not.toContain('TENOFF')
  expect(JSON.stringify([...fixture.tables.get('coupon_operations')!.values()])).not.toContain('TENOFF')
  fixture.tables.get('coupon_reservations')!.get('1:1')!.encryptedCodes = 'corrupt'
  await expect(call({ operation: 'status', cartId })).rejects.toThrow()
  fixture.tables.get('coupon_reservations')!.get('1:1')!.encryptedCodes = reservation.encryptedCodes
  expect(await call({ operation: 'status', cartId }, [percent, fixed], 'different-owner')).toMatchObject({ codes: [], phase: 'RELEASED' })
})

test('legacy duplicate entries still normalize to one applied entitlement', async () => {
  await seed('TENOFF')
  expect(await call({ operation: 'apply', cartId, codes: ['TENOFF', 'tenoff'], version: 0, requestId: randomUUID() }))
    .toMatchObject({ phase: 'RESERVED', codes: ['TENOFF'] })
})

test('legacy maximum remains five while an explicit policy permits six coupons', async () => {
  const benefits = Array.from({ length: 6 }, (_, index) => rule({
    ...percent, id: `rule-${index}`, priority: index, value: 1
  }))
  const codes = benefits.map((_, index) => `CODE${index}`)
  await Promise.all(codes.map((code, index) => seed(code, benefits[index]!)))
  const request = { operation: 'apply', cartId, codes, version: 0, requestId: randomUUID() }
  await expect(call(request, benefits)).rejects.toMatchObject({ reasonCode: 'COUPON_LIMIT_EXCEEDED' })
  expect(await handleShopperCoupons(request, { quoteId: '1', owner, pricing: cart() }, fixture.db,
    compileSnapshot(snapshot({ rules: benefits })), secret, now, undefined, { maxCoupons: 6 }))
    .toMatchObject({ phase: 'RESERVED', codes: expect.arrayContaining(codes) })
})

test('an eligible zero-value tag fences and commits without inventing a financial discount', async () => {
  const tag = rule({ ...percent, value: 0, skus: ['A'] })
  await seed('TRACKME', tag)
  const published = compileSnapshot(snapshot({ rules: [tag] }))
  expect(await call({ operation: 'apply', cartId, codes: ['TRACKME'], version: 0, requestId: randomUUID() }, [tag]))
    .toMatchObject({ phase: 'RESERVED', codes: ['TRACKME'] })
  const fenced = (await guardCouponOrder(nativeOrder(0), fixture.db, published, secret, now))!
  const committed = await new CouponLedger(fixture.db, () => now).commit(fenced, 'ORDER-1', '123')
  expect(committed.phase).toBe('COMMITTED')
  expect(committed.encryptedCodes).toBeTruthy()
  await expect(call({ operation: 'status', cartId }, [rule({ ...tag, skus: ['B'] })])).resolves.toMatchObject({ phase: 'COMMITTED' })
})

test('a zero-value tag still requires target/customer/subtotal eligibility', async () => {
  const tag = rule({ ...percent, value: 0, skus: ['B'] })
  await seed('TRACKME', tag)
  await expect(call({ operation: 'apply', cartId, codes: ['TRACKME'], version: 0, requestId: randomUUID() }, [tag]))
    .rejects.toMatchObject({ status: 409 })
})

const entitlement = (codeId: string, usagePolicy: PromotionUsagePolicy = { maximumUses: 1, maximumUsesPerCustomer: 1 }): CouponEntitlement => ({
  codeId, poolId: `pool-${codeId}`, promotionId: 'promotion', capacity: 10, expiresAt: now + 600000, usagePolicy
})
const applyLedger = (ledger: CouponLedger, quoteId: string, coupon: CouponEntitlement, customerKey?: string) =>
  ledger.apply({
    storeId: 1, quoteId, owner: `owner-${quoteId}`, revision: 'r1', cartHash: 'cart',
    requestId: randomUUID(), version: 0, coupons: [coupon], ...(customerKey ? { customerKey } : {})
  })
test('promotion and customer budgets contend atomically across different codes and pools', async () => {
  const ledger = new CouponLedger(fixture.db, () => now)
  const customerKey = couponCustomerKey(1, '42', undefined, secret)!
  const outcomes = await Promise.allSettled([
    applyLedger(ledger, '1', entitlement('FIRST'), customerKey),
    applyLedger(ledger, '2', entitlement('SECOND'), customerKey)
  ])
  expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
  expect(fixture.tables.get('coupon_usage')!.get('promotion:1:promotion')).toMatchObject({ available: 0, committed: 0 })
  expect(fixture.tables.get('coupon_usage')!.get(`promotion:1:promotion:customer:${customerKey}`)).toMatchObject({ available: 0 })
  for (const result of outcomes) {
    if (result.status === 'fulfilled') continue
    const preparing = await ledger.read(1, outcomes.indexOf(result) === 0 ? '1' : '2')
    if (preparing) await ledger.release(1, preparing.quoteId, preparing.owner, preparing.version, randomUUID())
  }
})

test('per-customer policy is not accidentally per code and guest identity uses scoped HMAC', async () => {
  const ledger = new CouponLedger(fixture.db, () => now)
  const customerKey = couponCustomerKey(1, undefined, ' Person@Example.com ', secret)!
  expect(customerKey).toBe(couponCustomerKey(1, undefined, 'person@example.com', secret))
  expect(customerKey).not.toBe(couponCustomerKey(2, undefined, 'person@example.com', secret))
  const first = await applyLedger(ledger, '1', entitlement('FIRST', { maximumUses: 10, maximumUsesPerCustomer: 1 }), customerKey)
  await ledger.commit(await ledger.fence(first, 'ONE'), 'ONE', '11')
  await expect(applyLedger(ledger, '2', entitlement('SECOND', { maximumUses: 10, maximumUsesPerCustomer: 1 }), customerKey))
    .rejects.toMatchObject({ status: 409 })
  await expect(applyLedger(ledger, '3', entitlement('THIRD'), undefined)).rejects.toMatchObject({ status: 409 })
  expect((await applyLedger(ledger, '4', entitlement('OTHER', { maximumUses: 10, maximumUsesPerCustomer: 1 }),
    couponCustomerKey(1, undefined, 'different@example.com', secret))).phase).toBe('RESERVED')
  expect(JSON.stringify([...fixture.tables.get('coupon_usage')!.values()])).not.toContain('example.com')
})

test('a promotion-wide budget limits different codes independently of customer identity', async () => {
  const ledger = new CouponLedger(fixture.db, () => now)
  const first = await applyLedger(ledger, '1', entitlement('FIRST', { maximumUses: 1 }))
  await ledger.commit(await ledger.fence(first, 'ONE'), 'ONE', '11')
  await expect(applyLedger(ledger, '2', entitlement('SECOND', { maximumUses: 1 })))
    .rejects.toMatchObject({ status: 409 })
  expect(fixture.tables.get('coupon_usage')!.get('promotion:1:promotion')).toMatchObject({ committed: 1, available: 0 })
})

test('canonical promotion policy applies to other pools without their own policy override', async () => {
  const code = await seed('TENOFF')
  await configurePromotionCouponPolicy(fixture.db, 1, percent.id, { maximumUses: 1 })
  await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() })
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.coupons[0]).toMatchObject({ codeId: code, usagePolicy: { maximumUses: 1 } })
  await expect(configurePromotionCouponPolicy(fixture.db, 1, percent.id, { maximumUses: 2 })).rejects.toMatchObject({ status: 409 })
})

test('a newly configured budget invalidates older unbudgeted reservations before fencing', async () => {
  await seed('TENOFF')
  await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() })
  await configurePromotionCouponPolicy(fixture.db, 1, percent.id, { maximumUses: 1 })
  expect(await call({ operation: 'status', cartId })).toMatchObject({ phase: 'RELEASED',
    removals: [expect.objectContaining({ reasonCode: 'COUPON_POLICY_CHANGED' })] })
  await expect(guardCouponOrder(nativeOrder(), fixture.db, compileSnapshot(snapshot({ rules: [percent, fixed] })), secret, now))
    .rejects.toMatchObject({ status: 409 })
})

test('trusted reconciliation removes only a newly ineligible code and transfers surviving claims without renewing their lease', async () => {
  const targeted = rule({ ...percent, customer_groups: ['1'] })
  const ten = await seed('TENOFF', targeted)
  const five = await seed('FIVEOFF', fixed)
  await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() }, [targeted, fixed])
  const before = (await new CouponLedger(fixture.db).read(1, '1'))!
  const pricing = cart()
  pricing.quote.customer_group_id = '99'
  const result = await reconcileTrustedCartCoupons({ quoteId: '1', owner, pricing }, fixture.db,
    compileSnapshot(snapshot({ rules: [targeted, fixed] })), secret, now + 1000)
  expect(result).toMatchObject({ changed: true, reservation: { phase: 'RESERVED', leaseExpiresAt: before.leaseExpiresAt },
    removals: [{ codeId: ten, reasonCode: 'COUPON_NO_LONGER_ELIGIBLE', messageKey: 'coupons.coupon_no_longer_eligible' }] })
  expect(result.reservation!.coupons.map(coupon => coupon.codeId)).toEqual([five])
  expect(recoverReservationCodes(result.reservation!, secret)).toEqual({ [five]: 'FIVEOFF' })
  expect(fixture.tables.get('coupon_usage')!.get(ten)).toMatchObject({ available: 100, claims: {} })
  expect(fixture.tables.get('coupon_usage')!.get(five)).toMatchObject({ available: 99 })
})

test('cart value changes remove only a now-unqualified threshold code', async () => {
  const threshold = rule({ ...percent, minimum_subtotal: 75 })
  await seed('TENOFF', threshold); await seed('FIVEOFF', fixed)
  await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() }, [threshold, fixed])
  const pricing = cart()
  pricing.total.subtotal = pricing.total.base_subtotal = 50
  Object.assign(pricing.shippingAssignment.items[0]!, { price: 50, base_price: 50, row_total: 50, base_row_total: 50 })
  const result = await reconcileTrustedCartCoupons({ quoteId: '1', owner, pricing }, fixture.db,
    compileSnapshot(snapshot({ rules: [threshold, fixed] })), secret, now)
  expect(result).toMatchObject({ reservation: { phase: 'RESERVED' },
    removals: [expect.objectContaining({ reasonCode: 'COUPON_NO_LONGER_ELIGIBLE' })] })
  expect(Object.values(recoverReservationCodes(result.reservation!, secret))).toEqual(['FIVEOFF'])
})

test('verified segment loss removes its code, while missing segment evidence fails closed', async () => {
  const engineProfile = promotionProfileSchema.parse({
    schemaVersion: 2, enabled: true, websiteId: 'main',
    websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }],
    promotions: [{
      id: 'segment-coupon', description: 'Segment coupon', status: 'DRAFT', requires_redemption: true,
      valid_from: null, valid_to: null, priority: 1, scope: 'CART',
      customer: { segmentIds: ['vip'] }, benefit: { type: 'PERCENT', value: 10 }
    }]
  })
  await seed('TENOFF', engineProfile.promotions[0]!); await seed('FIVEOFF', fixed)
  const source = compileSnapshot(snapshot({ rules: [fixed], promotion_profile: engineProfile }))
  const trusted = { quoteId: '1', owner, pricing: cart() }
  await expect(handleShopperCoupons({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() },
    { ...trusted, segmentIds: ['vip'] }, fixture.db, source, secret, now))
    .rejects.toMatchObject({ reasonCode: 'COUPON_SEGMENTS_UNVERIFIED' })
  expect(fixture.tables.get('coupon_usage')?.size ?? 0).toBe(0)
  const coupons = await resolveCouponInventory(fixture.db, source, ['TENOFF', 'FIVEOFF'].map(code => couponLookupId(1, code, Buffer.from(secret, 'hex'))), now)
  await new CouponLedger(fixture.db, () => now).apply({
    storeId: 1, quoteId: '1', owner, revision: source.data.revision, cartHash: '', version: 0, requestId: randomUUID(), coupons,
    encryptedCodes: encryptAppliedCodes(Object.fromEntries(['TENOFF', 'FIVEOFF'].map(code => [couponLookupId(1, code, Buffer.from(secret, 'hex')), code])), 1, '1', owner, secret)
  })
  await expect(reconcileTrustedCartCoupons(trusted, fixture.db, source, secret, now))
    .rejects.toMatchObject({ reasonCode: 'COUPON_SEGMENTS_UNVERIFIED' })
  expect((await reconcileTrustedCartCoupons({ ...trusted, segmentIds: ['vip'] }, fixture.db, source, secret, now)).changed).toBe(false)
  const result = await reconcileTrustedCartCoupons({ ...trusted, segmentIds: [] }, fixture.db, source, secret, now)
  expect(result).toMatchObject({ reservation: { phase: 'RESERVED' },
    removals: [expect.objectContaining({ promotionId: 'segment-coupon', reasonCode: 'COUPON_NO_LONGER_ELIGIBLE' })] })
  expect(Object.values(recoverReservationCodes(result.reservation!, secret))).toEqual(['FIVEOFF'])
})

test('one coupon expiry removes only that code rather than expiring the remaining valid reservation', async () => {
  const expiring = rule({ ...percent, valid_to: new Date(now + 1000).toISOString() })
  const ten = await seed('TENOFF', expiring)
  const five = await seed('FIVEOFF', fixed)
  await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() }, [expiring, fixed])
  const result = await reconcileTrustedCartCoupons({ quoteId: '1', owner, pricing: cart() }, fixture.db,
    compileSnapshot(snapshot({ rules: [expiring, fixed] })), secret, now + 2000)
  expect(result.removals).toEqual([expect.objectContaining({ codeId: ten, reasonCode: 'COUPON_EXPIRED' })])
  expect(result.reservation).toMatchObject({ phase: 'RESERVED', coupons: [expect.objectContaining({ codeId: five })] })
})

test('background expiry also transfers valid survivors rather than dropping the whole coupon set', async () => {
  const expiring = rule({ ...percent, valid_to: new Date(now + 1000).toISOString() })
  const ten = await seed('TENOFF', expiring)
  const five = await seed('FIVEOFF', fixed)
  await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() }, [expiring, fixed])
  const before = (await new CouponLedger(fixture.db).read(1, '1'))!
  const after = await new CouponLedger(fixture.db, () => now + 2000).expire(before)
  expect(after).toMatchObject({ phase: 'RESERVED', leaseExpiresAt: before.leaseExpiresAt,
    reconciliation: { removed: [expect.objectContaining({ codeId: ten, reasonCode: 'COUPON_EXPIRED' })] } })
  expect(after.coupons.map(coupon => coupon.codeId)).toEqual([five])
  expect(recoverReservationCodes(after, secret)).toEqual({ [five]: 'FIVEOFF' })
  expect(fixture.tables.get('coupon_usage')!.get(ten)).toMatchObject({ available: 100, claims: {} })
})

test('reconciliation removes a budget-policy change but never mistakes its own exhausted capacity for invalidity', async () => {
  const ten = await seed('TENOFF')
  const five = await seed('FIVEOFF', fixed)
  await configurePromotionCouponPolicy(fixture.db, 1, fixed.id, { maximumUses: 1 })
  await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() })
  expect((await call({ operation: 'status', cartId })).phase).toBe('RESERVED')
  await configurePromotionCouponPolicy(fixture.db, 1, percent.id, { maximumUses: 1 })
  const result = await call({ operation: 'status', cartId })
  expect(result).toMatchObject({ phase: 'RESERVED', codes: ['FIVEOFF'],
    removals: [expect.objectContaining({ codeId: ten, reasonCode: 'COUPON_POLICY_CHANGED' })] })
  expect(fixture.tables.get('coupon_usage')!.get(five)).toMatchObject({ available: 99 })
  expect(fixture.tables.get('coupon_usage')!.get('promotion:1:fixed')).toMatchObject({ available: 0, committed: 0 })
})

test.each([false, true])('interrupted automatic reconciliation resumes its original coordinator once (removeAll=%s)', async removeAll => {
  const targeted = rule({ ...percent, customer_groups: ['1'] })
  const ten = await seed('TENOFF', targeted)
  const five = await seed('FIVEOFF', fixed)
  await call({ operation: 'apply', cartId, codes: removeAll ? ['TENOFF'] : ['TENOFF', 'FIVEOFF'],
    version: 0, requestId: randomUUID() }, [targeted, fixed])
  const pricing = cart()
  pricing.quote.customer_group_id = '99'
  const source = compileSnapshot(snapshot({ rules: [targeted, fixed] }))
  const reconcile = () => reconcileTrustedCartCoupons({ quoteId: '1', owner, pricing }, fixture.db, source, secret, now)
  let failed = false
  fixture.setHook(async (collection, operation) => {
    if (!failed && collection === 'coupon_usage' && operation === 'updated') {
      failed = true
      throw new Error('RECONCILIATION_WRITE_RESULT_LOST')
    }
  })
  await expect(reconcile()).rejects.toThrow('RECONCILIATION_WRITE_RESULT_LOST')
  fixture.setHook(undefined)
  const recovered = await reconcile()
  expect(recovered.reservation!.phase).toBe(removeAll ? 'RELEASED' : 'RESERVED')
  expect(recovered.removals).toEqual([expect.objectContaining({ codeId: ten, reasonCode: 'COUPON_NO_LONGER_ELIGIBLE' })])
  expect(fixture.tables.get('coupon_usage')!.get(ten)).toMatchObject({ available: 100, claims: {} })
  if (!removeAll) expect(fixture.tables.get('coupon_usage')!.get(five)).toMatchObject({ available: 99 })
})

test('apply reconciles the old cart set before adding a new code and preserves the original public retry receipt', async () => {
  const targeted = rule({ ...percent, customer_groups: ['1'] })
  await seed('TENOFF', targeted); await seed('FIVEOFF', fixed)
  const first = await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() }, [targeted, fixed])
  const pricing = cart()
  pricing.quote.customer_group_id = '99'
  const request = { operation: 'apply', cartId, codes: ['FIVEOFF'], version: first.version, requestId: randomUUID() }
  const applyNew = () => handleShopperCoupons(request, { quoteId: '1', owner, pricing }, fixture.db,
    compileSnapshot(snapshot({ rules: [targeted, fixed] })), secret, now)
  const result = await applyNew()
  expect(result).toMatchObject({ phase: 'RESERVED', codes: ['FIVEOFF'],
    removals: [expect.objectContaining({ reasonCode: 'COUPON_NO_LONGER_ELIGIBLE' })] })
  expect(await applyNew()).toEqual(result)
})

test('public apply retries after reconciliation succeeds but subsequent inventory lookup fails', async () => {
  const targeted = rule({ ...percent, customer_groups: ['1'] })
  await seed('TENOFF', targeted); await seed('FIVEOFF', fixed)
  const first = await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() }, [targeted, fixed])
  const pricing = cart()
  pricing.quote.customer_group_id = '99'
  const request = { operation: 'apply', cartId, codes: ['FIVEOFF'], version: first.version, requestId: randomUUID() }
  const retry = (body = request) => handleShopperCoupons(body, { quoteId: '1', owner, pricing }, fixture.db,
    compileSnapshot(snapshot({ rules: [targeted, fixed] })), secret, now)
  fixture.setHook(async (collection, operation, row) => {
    if (collection === 'coupon_pools' && operation === 'read' && row._id === '1:FIVEOFF') throw new Error('INVENTORY_UNAVAILABLE')
  })
  await expect(retry()).rejects.toThrow('INVENTORY_UNAVAILABLE')
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RELEASED')
  fixture.setHook(undefined)
  await expect(retry({ ...request, codes: ['TENOFF'] })).rejects.toMatchObject({ status: 409 })
  const result = await retry()
  expect(result).toMatchObject({ phase: 'RESERVED', codes: ['FIVEOFF'] })
  expect(await retry()).toEqual(result)
})

test('ordinary remove-all clears prior reconciliation before interrupted cleanup', async () => {
  const targeted = rule({ ...percent, customer_groups: ['1'] })
  await seed('TENOFF', targeted); await seed('FIVEOFF', fixed)
  await call({ operation: 'apply', cartId, codes: ['TENOFF', 'FIVEOFF'], version: 0, requestId: randomUUID() }, [targeted, fixed])
  const pricing = cart()
  pricing.quote.customer_group_id = '99'
  const source = compileSnapshot(snapshot({ rules: [targeted, fixed] }))
  const reconciled = await reconcileTrustedCartCoupons({ quoteId: '1', owner, pricing }, fixture.db, source, secret, now)
  const request = { operation: 'remove', cartId, version: reconciled.reservation!.version, requestId: randomUUID() }
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_usage' && operation === 'update') throw new Error('CLEANUP_UNAVAILABLE')
  })
  await expect(handleShopperCoupons(request, { quoteId: '1', owner, pricing }, fixture.db, source, secret, now)).rejects.toThrow('CLEANUP_UNAVAILABLE')
  const failed = (await new CouponLedger(fixture.db).read(1, '1'))!
  expect(failed).toMatchObject({ phase: 'FAILED', requestId: request.requestId })
  expect(failed.reconciliation).toBeUndefined()
  fixture.setHook(undefined)
  await expect(handleShopperCoupons(request, { quoteId: '1', owner, pricing }, fixture.db, source, secret, now))
    .resolves.toMatchObject({ phase: 'RELEASED' })
})

test.each([undefined, '99'])('released per-customer claims no longer constrain customer %s at checkout', async customerId => {
  const ledger = new CouponLedger(fixture.db, () => now)
  const reservation = await ledger.apply({
    storeId: 1, quoteId: '1', owner, revision: 'test-revision', cartHash: '', version: 0, requestId: randomUUID(),
    customerKey: couponCustomerKey(1, undefined, 'old@example.test', secret),
    coupons: [{ codeId: 'test', poolId: 'pool', promotionId: percent.id, capacity: 1, expiresAt: now + 100000,
      usagePolicy: { maximumUsesPerCustomer: 1 } }]
  })
  await ledger.release(1, '1', owner, reservation.version, randomUUID())
  await expect(guardCouponOrder({
    ...nativeOrder(0), customer_id: customerId, customer_email: 'new@example.test'
  }, fixture.db, compileSnapshot(snapshot({ rules: [] })), secret, now)).resolves.toBeNull()
})

test('a stale reconciliation version never silently rebases a concurrent cart mutation', async () => {
  const targeted = rule({ ...percent, customer_groups: ['1'] })
  const codeId = await seed('TENOFF', targeted)
  await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() }, [targeted])
  const pricing = cart()
  pricing.quote.customer_group_id = '99'
  await expect(reconcileTrustedCartCoupons({ quoteId: '1', owner, pricing }, fixture.db,
    compileSnapshot(snapshot({ rules: [targeted] })), secret, now, { expectedVersion: 0 }))
    .rejects.toMatchObject({ reasonCode: 'COUPON_STATE_CONFLICT' })
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
  expect(fixture.tables.get('coupon_usage')!.get(codeId)).toMatchObject({ available: 99 })
})

test('automatic reconciliation never releases an unresolved order fence or hides upstream failures', async () => {
  const codeId = await seed('TENOFF')
  await call({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() })
  const source = compileSnapshot(snapshot({ rules: [percent, fixed] }))
  const ledger = new CouponLedger(fixture.db, () => now)
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_pools' && operation === 'read') throw new Error('NATIVE_INVENTORY_UNAVAILABLE')
  })
  await expect(reconcileTrustedCartCoupons({ quoteId: '1', owner, pricing: cart() }, fixture.db, source, secret, now))
    .rejects.toThrow('NATIVE_INVENTORY_UNAVAILABLE')
  fixture.setHook(undefined)
  const held = (await ledger.read(1, '1'))!
  await ledger.fence(held, 'ORDER-1')
  const result = await reconcileTrustedCartCoupons({ quoteId: '1', owner: 'changed', pricing: cart() },
    fixture.db, source, secret, now + 3600000)
  expect(result).toMatchObject({ changed: false, reservation: { phase: 'FENCED' }, removals: [] })
  expect(fixture.tables.get('coupon_usage')!.get(codeId)).toMatchObject({ available: 99, committed: 0 })
})

test('trusted guest email is bound to the opt-in customer budget before order fencing', async () => {
  await seed('TENOFF')
  await configurePromotionCouponPolicy(fixture.db, 1, percent.id, { maximumUsesPerCustomer: 1 })
  const published = compileSnapshot(snapshot({ rules: [percent] }))
  const customerKey = couponCustomerKey(1, undefined, 'guest@example.com', secret)!
  await handleShopperCoupons({ operation: 'apply', cartId, codes: ['TENOFF'], version: 0, requestId: randomUUID() },
    { quoteId: '1', owner, pricing: cart(), customerKey }, fixture.db, published, secret, now)
  await expect(guardCouponOrder({ ...nativeOrder(), customer_email: 'other@example.com' }, fixture.db, published, secret, now))
    .rejects.toMatchObject({ status: 409 })
  await expect(guardCouponOrder(nativeOrder(), fixture.db, published, secret, now)).rejects.toMatchObject({ status: 409 })
  expect((await guardCouponOrder({ ...nativeOrder(), customer_email: 'GUEST@example.com' }, fixture.db, published, secret, now))!.phase)
    .toBe('FENCED')
})

async function committedWithBudgets(compact = true) {
  const ledger = new CouponLedger(fixture.db, () => now)
  const customerKey = couponCustomerKey(1, '42', undefined, secret)!
  const held = await applyLedger(ledger, '1', entitlement('CODE'), customerKey)
  const fenced = await ledger.fence(held, 'ORDER-1', orderFingerprint(commerceOrderSchema.parse(nativeOrder())))
  const committed = await ledger.commit(fenced, 'ORDER-1', '123')
  return compact ? ledger.reconcile(committed) : committed
}
test.each([false, true])('full cancellation releases committed code and both budgets exactly once (compacted=%s)', async compact => {
  await committedWithBudgets(compact)
  expect((await confirmCouponCancellation(cancellation(), fixture.db, 1))!.phase).toBe('CANCELLED')
  expect((await confirmCouponCancellation(cancellation(), fixture.db, 1))!.phase).toBe('CANCELLED')
  for (const row of fixture.tables.get('coupon_usage')!.values()) {
    expect(row).toMatchObject({ available: row.capacity, committed: 0, claims: {} })
  }
})

test('concurrent cancellation deliveries cannot release any resource twice', async () => {
  await committedWithBudgets()
  await Promise.allSettled([
    confirmCouponCancellation(cancellation(), fixture.db, 1),
    confirmCouponCancellation(cancellation(), fixture.db, 1)
  ])
  expect((await confirmCouponCancellation(cancellation(), fixture.db, 1))!.phase).toBe('CANCELLED')
  for (const row of fixture.tables.get('coupon_usage')!.values()) expect(row).toMatchObject({ available: row.capacity, committed: 0 })
})

test.each(['partial', 'refund', 'shipment', 'invoice', 'wrong-order', 'not-cancelled'])('rejects %s cancellation without freeing committed capacity', async change => {
  await committedWithBudgets()
  const proof = cancellation()
  if (change === 'partial') proof.items[0]!.qty_canceled = 0
  if (change === 'refund') proof.items[0]!.qty_refunded = 1
  if (change === 'shipment') proof.items[0]!.qty_shipped = 1
  if (change === 'invoice') proof.items[0]!.qty_invoiced = 1
  if (change === 'wrong-order') proof.entity_id = 456
  if (change === 'not-cancelled') proof.state = 'closed'
  await expect(confirmCouponCancellation(proof, fixture.db, 1)).rejects.toThrow()
  for (const row of fixture.tables.get('coupon_usage')!.values()) expect(row.committed).toBe(1)
})

test('a cancellation write failure resumes durably without double releasing a resource', async () => {
  await committedWithBudgets()
  let failed = false
  fixture.setHook(async (collection, operation, row) => {
    if (!failed && collection === 'coupon_usage' && operation === 'updated' && row.committed === 0) {
      failed = true
      throw new Error('WRITE_RESULT_LOST')
    }
  })
  await expect(confirmCouponCancellation(cancellation(), fixture.db, 1)).rejects.toThrow('WRITE_RESULT_LOST')
  fixture.setHook(undefined)
  const ledger = new CouponLedger(fixture.db, () => now)
  expect((await ledger.reconcile((await ledger.read(1, '1'))!)).phase).toBe('CANCELLED')
  for (const row of fixture.tables.get('coupon_usage')!.values()) expect(row).toMatchObject({ available: row.capacity, committed: 0 })
})

test('a delayed commit cannot recreate coupon or budget consumption after full cancellation', async () => {
  const ledger = new CouponLedger(fixture.db, () => now)
  const held = await applyLedger(ledger, '1', entitlement('CODE'), couponCustomerKey(1, '42', undefined, secret))
  const fenced = await ledger.fence(held, 'ORDER-1', orderFingerprint(commerceOrderSchema.parse(nativeOrder())))
  await ledger.reconcile(await ledger.commit(fenced, 'ORDER-1', '123'))
  await confirmCouponCancellation(cancellation(), fixture.db, 1)
  await expect(ledger.commit(fenced, 'ORDER-1', '123')).rejects.toMatchObject({ status: 409 })
  for (const row of fixture.tables.get('coupon_usage')!.values()) expect(row).toMatchObject({ available: row.capacity, committed: 0 })
})

test('a late native order confirmation drains without recommitting cancelled coupon usage', async () => {
  await committedWithBudgets()
  await confirmCouponCancellation(cancellation(), fixture.db, 1)
  await enqueueOrderSignal(nativeOrder(), fixture.db, 1, now)
  const signal = fixture.tables.get('coupon_order_signals')!.get('1:123') as unknown as OrderSignal
  expect((await confirmCouponOrder(signal, nativeOrder(), fixture.db)).phase).toBe('CANCELLED')
  expect(fixture.tables.get('coupon_order_signals')!.get('1:123')!.status).toBe('COMMITTED')
  for (const row of fixture.tables.get('coupon_usage')!.values()) expect(row).toMatchObject({ available: row.capacity, committed: 0 })
})

test('an unknown fully fenced outcome is never auto-released by cancellation', async () => {
  const ledger = new CouponLedger(fixture.db, () => now)
  const held = await applyLedger(ledger, '1', entitlement('CODE', { maximumUses: 1, maximumUsesPerCustomer: 1 }),
    couponCustomerKey(1, '42', undefined, secret))
  await ledger.fence(held, 'ORDER-1', orderFingerprint(commerceOrderSchema.parse(nativeOrder())))
  await expect(confirmCouponCancellation(cancellation(), fixture.db, 1)).rejects.toMatchObject({ status: 409 })
  expect((await ledger.read(1, '1'))!.phase).toBe('FENCED')
  expect(fixture.tables.get('coupon_usage')!.get('CODE')).toMatchObject({ available: 9, committed: 0 })
})
