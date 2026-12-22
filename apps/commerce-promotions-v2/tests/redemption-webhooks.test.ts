import { randomUUID } from 'node:crypto'
import { CouponLedger } from '../src/coupons/ledger'
import { couponCartOwner } from '../src/coupons/keys'
import { withinCouponBudget } from '../src/coupons/budget'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'
import { snapshot, cart, signed, webhookRequest, rule, now } from './fixtures'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { REDEMPTION_CONTRACT } from '../src/coupons/readiness'
import { promotionFingerprint } from '../src/coupons/authorization'
import { commerceOrderSchema, orderFingerprint } from '../src/coupons/orders'
import { promotionProfileSchema } from '../src/promotion-engine/types'

jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
jest.mock('../src/cache/published-cache', () => ({ getPublishedSnapshot: jest.fn() }))
jest.mock('../src/coupons/publication', () => ({ getOrderPublication: jest.fn() }))
const connection = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const publication = jest.mocked(require('../src/cache/published-cache') as typeof import('../src/cache/published-cache'))
const orderPublication = jest.mocked(require('../src/coupons/publication') as typeof import('../src/coupons/publication'))
const { runCouponTotals, runCouponOrderWebhook }: typeof import('../src/runtime/coupon-webhooks') = require('../src/runtime/coupon-webhooks')
const guardAction: typeof import('../actions/coupon-order-guard') = require('../actions/coupon-order-guard')
const signalAction: typeof import('../actions/coupon-order-confirm') = require('../actions/coupon-order-confirm')
const totalsAction: typeof import('../actions/calculate-totals') = require('../actions/calculate-totals')
let fixture: RedemptionDatabase
const secret = 'ab'.repeat(32)
const benefit = rule({ status: 'DRAFT', requires_redemption: true })
beforeEach(async () => {
  fixture = await redemptionDatabase()
  connection.connectDatabase.mockResolvedValue(fixture.db)
  publication.getPublishedSnapshot.mockResolvedValue(compileSnapshot(snapshot({ rules: [benefit] })))
  orderPublication.getOrderPublication.mockResolvedValue(compileSnapshot(snapshot({ rules: [benefit] })))
  jest.spyOn(Date, 'now').mockReturnValue(now)
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
  await fixture.db.collection('coupon_readiness').insertOne({
    _id: 'store:1', contract: REDEMPTION_CONTRACT, expiresAt: now + 100000,
    nativeHooksVerified: true, samples: 1000, addedWarmP95Ms: 99
  })
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })
const params = () => ({
  ...webhookRequest(cart()), COUPON_SECRET_KEY: secret, COUPON_REDEMPTION_ENABLED: 'true'
})
async function held(poolId = 'pool') {
  await fixture.db.collection('coupon_codes').insertOne({ _id: '1:code', storeId: 1, poolId })
  await fixture.db.collection('coupon_pools').insertOne({
    _id: `1:${poolId}`, storeId: 1, pool: {
      id: poolId, status: 'ACTIVE', promotionId: benefit.id, promotionHash: promotionFingerprint(benefit),
      maximumUses: 1, type: 'UNIQUE', expiresAt: '2099-01-01T00:00:00Z'
    }
  })
  return new CouponLedger(fixture.db).apply({
    storeId: 1, quoteId: '1', owner: couponCartOwner(1, '1', undefined, secret), revision: 'test-revision',
    requestId: randomUUID(), version: 0, cartHash: '', coupons: [{
      codeId: '1:code', poolId, promotionId: benefit.id, capacity: 1, benefit, expiresAt: now + 100000
    }]
  })
}
test('OAuth totals authorize without a public key, reject unauthenticated inputs, and do not cache authorization', async () => {
  const reservation = await held()
  expect((await runCouponTotals(params())).body).toEqual(expect.arrayContaining([
    expect.objectContaining({ op: 'replace', path: 'result', value: expect.objectContaining({ base_discount: 10 }) })
  ]))
  const unauthenticated = { ...params(), __ow_headers: {} }
  expect((await runCouponTotals(unauthenticated)).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await runCouponTotals({ ...params(), ...signed(cart()) })).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  await new CouponLedger(fixture.db).release(1, '1', reservation.owner, reservation.version, randomUUID())
  expect((await runCouponTotals(params())).body).toEqual([{ op: 'success' }])
})
test('read failures and invalid/expired readiness fail closed instead of returning pricing success', async () => {
  await held()
  connection.connectDatabase.mockRejectedValueOnce(new Error('DATABASE_UNAVAILABLE'))
  expect((await runCouponTotals(params())).body).toEqual([expect.objectContaining({ op: 'exception' })])
  fixture.tables.get('coupon_readiness')!.get('store:1')!.expiresAt = now - 1
  expect((await runCouponTotals(params())).body).toEqual([expect.objectContaining({ op: 'exception' })])
})
test('feature-off totals preserve automatic pricing after checking for outstanding coupon obligations', async () => {
  publication.getPublishedSnapshot.mockResolvedValue(compileSnapshot(snapshot()))
  connection.connectDatabase.mockClear()
  const response = await runCouponTotals(webhookRequest(cart()))
  expect(response.body).toEqual(expect.arrayContaining([expect.objectContaining({ value: expect.objectContaining({ base_discount: 10 }) })]))
  expect(connection.connectDatabase).toHaveBeenCalled()
})
test('new unreserved item saves retain automatic fail-open behavior while reserved malformed totals fail closed', async () => {
  const pendingItem = { ...params(), ...webhookRequest({
    ...cart(), shippingAssignment: { items: [{ ...cart().shippingAssignment.items[0], item_id: null }] }
  }) }
  expect((await runCouponTotals(pendingItem)).body).toEqual([{ op: 'success' }])
  await held()
  expect((await runCouponTotals(pendingItem)).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
})
test.each([null, undefined])('unsaved native quotes with entity_id=%s cannot have a coupon obligation', async entity_id => {
  connection.connectDatabase.mockClear()
  expect((await runCouponTotals({
    ...params(), ...webhookRequest({ ...cart(), quote: { ...cart().quote, entity_id } })
  })).body).toEqual([{ op: 'success' }])
  expect(connection.connectDatabase).not.toHaveBeenCalled()
  // Another store view never reaches the coupon ledger; it gets only the promotions scoped to it (none here).
  connection.connectDatabase.mockClear()
  expect((await runCouponTotals({
    ...params(), ...webhookRequest({ ...cart(), quote: { ...cart().quote, entity_id, store_id: 2 } })
  })).body).toEqual([{ op: 'success' }])
})
test('unauthenticated order guard cannot fence and confirmation failures are explicit 503s, not checkout exceptions', async () => {
  const reservation = await held()
  const request = { ...webhookRequest({ order: {} }), __ow_headers: {}, COUPON_REDEMPTION_ENABLED: 'true' }
  expect((await runCouponOrderWebhook(request, 'guard')).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe(reservation.phase)
  expect((await runCouponOrderWebhook(request, 'signal')).statusCode).toBe(503)
})
test('time budget stops waiting for slow storage and prevents continuation after a deadline', async () => {
  let release: (() => void) | undefined
  let continued = false
  const pending = new Promise<void>(resolve => { release = resolve })
  await expect(withinCouponBudget(async check => {
    await pending; check(); continued = true
  }, 5)).rejects.toThrow('BUDGET')
  release!()
  await Promise.resolve()
  expect(continued).toBe(false)
})
const order = (discount = 10) => ({
  quote_id: '1', store_id: 1, increment_id: 'ORDER-1', customer_id: null, customer_group_id: 1,
  base_currency_code: 'USD', base_subtotal: 100, base_shipping_amount: 0, base_discount_amount: -discount,
  items: [{ quote_item_id: '1', sku: 'A', qty_ordered: 1, base_price: 100, base_row_total: 100, base_discount_amount: discount }]
})
const orderParams = (value: object) => ({ ...params(), ...webhookRequest({ order: value }) })
test('OAuth native guard fences exact totals, replays safely, and optional confirmation persists a durable signal', async () => {
  await held()
  expect((await runCouponOrderWebhook(orderParams(order(11)), 'guard')).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
  expect((await guardAction.main(orderParams(order()))).body).toEqual([{ op: 'success' }])
  expect((await runCouponOrderWebhook(orderParams(order()), 'guard')).body).toEqual([{ op: 'success' }])
  expect(orderPublication.getOrderPublication).toHaveBeenCalled()
  const proof = { ...order(), entity_id: 123 }
  expect((await signalAction.main(orderParams(proof))).body).toEqual([{ op: 'success' }])
  expect((await runCouponOrderWebhook(orderParams(proof), 'signal')).body).toEqual([{ op: 'success' }])
  expect(fixture.tables.get('coupon_order_signals')?.size).toBe(1)
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('FENCED')
})
test('native totals remove a newly suspended pool instead of retaining its held entitlement', async () => {
  await held()
  expect((await runCouponTotals(params())).body).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'replace' })]))
  const pool = fixture.tables.get('coupon_pools')!.get('1:pool')!
  const stored = pool.pool as { status: string }
  stored.status = 'SUSPENDED'
  expect((await runCouponTotals(params())).body).toEqual([{ op: 'success' }])
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RELEASED')
})
test('native group changes remove only the ineligible coupon and recalculate with the survivor', async () => {
  const first = await held()
  const targeted = rule({ id: 'targeted', customer_groups: ['1'], status: 'DRAFT', requires_redemption: true, priority: 20 })
  await fixture.db.collection('coupon_codes').insertOne({ _id: '1:targeted', storeId: 1, poolId: 'targeted' })
  await fixture.db.collection('coupon_pools').insertOne({
    _id: '1:targeted', storeId: 1, pool: {
      id: 'targeted', status: 'ACTIVE', promotionId: targeted.id, promotionHash: promotionFingerprint(targeted),
      maximumUses: 1, type: 'UNIQUE', expiresAt: '2099-01-01T00:00:00Z'
    }
  })
  await new CouponLedger(fixture.db).apply({
    storeId: 1, quoteId: '1', owner: first.owner, revision: first.revision, requestId: randomUUID(),
    version: first.version, cartHash: '', coupons: [...first.coupons, {
      codeId: '1:targeted', poolId: 'targeted', promotionId: targeted.id, capacity: 1, benefit: targeted, expiresAt: now + 100000
    }]
  })
  orderPublication.getOrderPublication.mockResolvedValue(compileSnapshot(snapshot({ rules: [benefit, targeted] })))
  const changed = cart()
  changed.quote.customer_group_id = '2'
  expect((await runCouponTotals({ ...params(), ...webhookRequest(changed) })).body)
    .toEqual(expect.arrayContaining([
      expect.objectContaining({ op: 'replace', path: 'result', value: expect.objectContaining({ base_discount: 10 }) })
    ]))
  const reconciled = await new CouponLedger(fixture.db).read(1, '1')
  expect(reconciled).toMatchObject({ phase: 'RESERVED', expiresAt: first.expiresAt })
  expect(reconciled!.coupons.map(coupon => coupon.promotionId)).toEqual([benefit.id])
})
test('coupon totals re-read the authoritative publication instead of the automatic-pricing refresh cache', async () => {
  await held()
  expect((await runCouponTotals(params())).body).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'replace' })]))
  orderPublication.getOrderPublication.mockRejectedValueOnce(new Error('COUPON_MANAGED_PUBLICATION_REQUIRED'))
  expect((await runCouponTotals(params())).body).toEqual([expect.objectContaining({ op: 'exception' })])
})
test('feature-off native hooks check outstanding obligations; malformed OAuth orders fail closed', async () => {
  connection.connectDatabase.mockClear()
  expect((await runCouponOrderWebhook({ ...orderParams(order()), COUPON_REDEMPTION_ENABLED: 'false' }, 'guard')).body)
    .toEqual([{ op: 'success' }])
  expect(connection.connectDatabase).toHaveBeenCalled()
  expect((await runCouponOrderWebhook({ ...params(), ...webhookRequest({}) }, 'guard')).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
})

const sandboxPool = 'e06b9956-bfd5-49e1-9e19-3c6149a045ea'
const sandbox = (overrides = {}) => ({
  ...params(), COUPON_REDEMPTION_ENABLED: 'false', AIO_RUNTIME_NAMESPACE: 'test',
  COUPON_ACCEPTANCE_SCOPE: JSON.stringify({
    namespace: 'test', storeId: 1, quoteIds: ['1'], poolIds: [sandboxPool],
    issuedAt: now - 1000, expiresAt: now + 100000, ...overrides
  })
})
test('private sandbox authorizes only the designated quote and pool without general readiness', async () => {
  await held(sandboxPool)
  expect((await runCouponTotals(sandbox())).body).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'replace' })]))
  expect((await runCouponOrderWebhook({ ...sandbox(), ...webhookRequest({ order: order() }) }, 'guard')).body)
    .toEqual([{ op: 'success' }])
})
test('only designated private callbacks have time to finish a read beyond the normal failure deadline', async () => {
  await held(sandboxPool)
  const delayedConnection = () => {
    const pending = new Promise<typeof fixture.db>(resolve => setTimeout(() => resolve(fixture.db), 120))
    connection.connectDatabase.mockReturnValueOnce(pending)
    return pending
  }
  const pendingTotals = delayedConnection()
  expect((await runCouponTotals(sandbox())).body).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'replace' })]))
  await pendingTotals
  const pendingGuard = delayedConnection()
  expect((await runCouponOrderWebhook({ ...sandbox(), ...webhookRequest({ order: order() }) }, 'guard')).body)
    .toEqual([{ op: 'success' }])
  await pendingGuard
  for (const request of [params(), { ...sandbox(), ...webhookRequest({
    ...cart(), quote: { ...cart().quote, entity_id: '2' }
  }) }]) {
    const pending = delayedConnection()
    expect((await runCouponTotals(request)).body).toEqual([expect.objectContaining({ op: 'exception' })])
    await pending
  }
})
test('store-wide sandbox checkout allows bounded slower I/O without relaxing authorization or production deadlines', async () => {
  await held()
  fixture.tables.get('coupon_readiness')!.set('store:1', {
    _id: 'store:1', contract: REDEMPTION_CONTRACT, expiresAt: now + 100000,
    nativeHooksVerified: true, mode: 'SANDBOX', namespace: 'test', functionalVerified: true
  })
  const request = { ...params(), COUPON_CHECKOUT_MODE: 'SANDBOX', AIO_RUNTIME_NAMESPACE: 'test' }
  connection.connectDatabase.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 120))
    return fixture.db
  })
  expect((await runCouponTotals(request)).body).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'replace' })]))
  expect((await runCouponOrderWebhook({ ...request, ...webhookRequest({ order: order(11) }) }, 'guard')).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
  expect((await runCouponOrderWebhook({ ...request, ...webhookRequest({ order: order() }) }, 'guard')).body)
    .toEqual([{ op: 'success' }])
})
test('malformed native identities cannot bypass outstanding obligation checks inside or outside private scope', async () => {
  connection.connectDatabase.mockClear()
  expect((await runCouponTotals({
    ...sandbox(), ...webhookRequest({ quote: { entity_id: '2' } })
  })).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect(connection.connectDatabase).not.toHaveBeenCalled()
  expect((await runCouponTotals({
    ...sandbox(), ...webhookRequest({ quote: { entity_id: '1' } })
  })).body).toEqual([expect.objectContaining({ op: 'exception' })])
})
test('a durable fence preserves coupon totals after lease expiry but cannot authorize another order', async () => {
  const reservation = await held(sandboxPool)
  const request = { ...sandbox(), ...webhookRequest({ order: order() }) }
  expect((await runCouponOrderWebhook(request, 'guard')).body).toEqual([{ op: 'success' }])
  jest.mocked(Date.now).mockReturnValue(reservation.expiresAt + 1)
  const extendedScope = sandbox({ expiresAt: reservation.expiresAt + 100000 })
  expect((await runCouponTotals(extendedScope)).body)
    .toEqual(expect.arrayContaining([expect.objectContaining({ value: expect.objectContaining({ base_discount: 10 }) })]))
  expect((await runCouponOrderWebhook({ ...extendedScope, ...webhookRequest({ order: order() }) }, 'guard')).body)
    .toEqual([{ op: 'success' }])
  expect((await runCouponOrderWebhook({
    ...extendedScope, ...webhookRequest({ order: { ...order(), increment_id: 'ANOTHER-ORDER' } })
  }, 'guard')).body).toEqual([expect.objectContaining({ op: 'exception' })])
})
test('the installed totals action checks obligations after admission and private scope are removed', async () => {
  await held(sandboxPool)
  expect((await runCouponTotals(sandbox())).body).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'replace' })]))
  connection.connectDatabase.mockClear()
  expect((await runCouponTotals(sandbox({ quoteIds: ['2'] }))).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await totalsAction.main({ ...params(), COUPON_REDEMPTION_ENABLED: 'false' })).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  expect(connection.connectDatabase).toHaveBeenCalled()
  expect((await runCouponOrderWebhook({
    ...params(), ...webhookRequest({ order: order() }), COUPON_REDEMPTION_ENABLED: 'false'
  }, 'guard')).body).toEqual([expect.objectContaining({ op: 'exception' })])
})
test('private order fault injection rejects before fencing and cannot alter generally enabled checkout', async () => {
  await held(sandboxPool)
  const request = { ...sandbox(), ...webhookRequest({ order: order() }) }
  request.__ow_headers!['x-coupon-acceptance-reject'] = 'true'
  expect((await runCouponOrderWebhook(request, 'guard')).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
  expect(fixture.tables.get('coupon_acceptance_diagnostics')?.get('1:1:guard'))
    .toMatchObject({ code: 'COUPON_ACCEPTANCE_EXPECTED_REJECTION' })
  expect(console.error).toHaveBeenLastCalledWith(expect.stringContaining('"code":"COUPON_ACCEPTANCE_EXPECTED_REJECTION"'))
  expect((await runCouponOrderWebhook({ ...request, COUPON_REDEMPTION_ENABLED: 'true' }, 'guard')).body)
    .toEqual([{ op: 'success' }])
})
test('private native-contract failures record only schema paths, never order data or coupon secrets', async () => {
  await held(sandboxPool)
  const invalid = order()
  const request = {
    ...sandbox(),
    ...webhookRequest({ order: { ...invalid, items: [{ ...invalid.items[0], parent_item: { quote_item_id: false } }] } })
  }
  expect((await runCouponOrderWebhook(request, 'guard')).body).toEqual([expect.objectContaining({ op: 'exception' })])
  const diagnostic = fixture.tables.get('coupon_acceptance_diagnostics')?.get('1:1:guard')
  expect(diagnostic).toMatchObject({
    reason: 'ZodError', issues: [{ path: 'items.0.parent_item.quote_item_id', code: 'invalid_union' }]
  })
  expect(JSON.stringify(diagnostic)).not.toContain('ORDER-1')
  expect(JSON.stringify(diagnostic)).not.toContain(secret)
  expect(JSON.stringify(diagnostic)).not.toContain('1:code')
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
})
test.each([
  { quoteIds: ['2'] },
  { poolIds: ['07482ae1-a425-4a05-bb7e-39be9adf353b'] },
  { expiresAt: now - 1 }
])('revoked, rescaled or expired sandbox access cannot bypass outstanding reservation checks: %j', async overrides => {
  await held(sandboxPool)
  expect((await runCouponTotals(sandbox(overrides))).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await runCouponOrderWebhook({ ...sandbox(overrides), ...webhookRequest({ order: order() }) }, 'guard')).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await new CouponLedger(fixture.db).read(1, '1'))!.phase).toBe('RESERVED')
})
test('disabled redemption blocks new fences but preserves exact fenced retries and durable confirmation', async () => {
  await held()
  const disabled = { ...params(), COUPON_REDEMPTION_ENABLED: 'false' }
  expect((await runCouponTotals(disabled)).body).toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await runCouponOrderWebhook({ ...disabled, ...webhookRequest({ order: order() }) }, 'guard')).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await runCouponOrderWebhook(orderParams(order()), 'guard')).body).toEqual([{ op: 'success' }])
  expect((await runCouponOrderWebhook({ ...disabled, ...webhookRequest({ order: order() }) }, 'guard')).body)
    .toEqual([{ op: 'success' }])
  expect((await runCouponOrderWebhook({ ...disabled, ...webhookRequest({ order: order(11) }) }, 'guard')).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  expect((await runCouponOrderWebhook({ ...disabled, ...webhookRequest({ order: { ...order(), entity_id: 123 } }) }, 'signal')).body)
    .toEqual([{ op: 'success' }])
  expect(fixture.tables.get('coupon_order_signals')?.size).toBe(1)
})

test('native order webhook retries a fenced decision without loading live pricing', async () => {
  const reservation = await held()
  await new CouponLedger(fixture.db).fence(reservation, 'ORDER-1', orderFingerprint(commerceOrderSchema.parse(order())))
  orderPublication.getOrderPublication.mockClear()
  orderPublication.getOrderPublication.mockRejectedValue(new Error('PUBLICATION_UNAVAILABLE'))
  expect((await runCouponOrderWebhook(orderParams(order()), 'guard')).body).toEqual([{ op: 'success' }])
  expect(orderPublication.getOrderPublication).not.toHaveBeenCalled()
})

test('orders placed after coupon removal still capture their automatic Promotion Engine decision', async () => {
  const reservation = await held()
  await new CouponLedger(fixture.db).release(1, '1', reservation.owner, reservation.version, randomUUID())
  const engineProfile = promotionProfileSchema.parse({
    schemaVersion: 2, enabled: true, websiteId: 'main',
    websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }],
    promotions: [{
      id: 'automatic', description: 'Automatic ten', status: 'ACTIVE', valid_from: null, valid_to: null,
      priority: 1, requires_redemption: false, scope: 'CART', benefit: { type: 'PERCENT', value: 10 }
    }]
  })
  orderPublication.getOrderPublication.mockResolvedValue(compileSnapshot(snapshot({ rules: [], promotion_profile: engineProfile })))
  expect((await runCouponOrderWebhook(orderParams(order()), 'guard')).body).toEqual([{ op: 'success' }])
  const records = [...fixture.tables.get('order_promotion_records')!.values()]
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ promotions: [{ id: 'automatic', discount: 1000, couponReferences: [] }] })
})
