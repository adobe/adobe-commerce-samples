import { redemptionDatabase } from './redemption-fixture'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { pricingOfferSchema } from '../src/types/offers'
import { snapshot, cart, context, now } from './fixtures'
import { commerceOrderSchema } from '../src/coupons/orders'
import { couponCustomerKey } from '../src/coupons/keys'
import {
  confirmNextOrderRewardRedemption,
  issueNextOrderRewardsForOrder,
  listCustomerNextOrderRewards,
  reserveNextOrderRewardForCart,
  revokeNextOrderRewardsForOrder
} from '../src/coupons/next-order-rewards'
import { handleShopperCoupons, handleShopperRewards } from '../src/coupons/shopper'
import { withCouponAuthorization } from '../src/coupons/authorization'
import { evaluateTotalsDetailed } from '../src/engine/evaluators'
import { totalsSchema } from '../src/types/webhooks'
import { previewPromotions, type PreviewProducts } from '../web-src/src/promotion-preview'
import { managerStateSchema } from '../src/types/management'
import { readDashboard } from '../src/runtime/dashboard'

const SECRET = '0123456789abcdef'.repeat(4)

const nextOrderOffer = (extra: Record<string, unknown> = {}) => pricingOfferSchema.parse({
  id: 'nr-1',
  description: '10% off next order',
  type: 'NEXT_ORDER',
  status: 'ACTIVE',
  priority: 10,
  valid_from: '2020-01-01T00:00:00Z',
  valid_to: '2099-01-01T00:00:00Z',
  skus: [],
  reward_type: 'PERCENT',
  reward_value: 10,
  validity_days: 30,
  minimum_subtotal: 100,
  redeem_minimum_subtotal: 50,
  ...extra
})

const verifiedOrder = (overrides: Record<string, unknown> = {}) => commerceOrderSchema.parse({
  entity_id: '501',
  quote_id: '9001',
  store_id: '1',
  increment_id: '000000501',
  customer_id: '42',
  customer_group_id: 1,
  customer_email: 'shopper@example.com',
  base_currency_code: 'USD',
  base_subtotal: 120,
  base_discount_amount: 0,
  base_shipping_amount: 0,
  items: [{
    item_id: '1',
    quote_item_id: '11',
    sku: 'A',
    qty_ordered: 1,
    base_price: 120,
    base_row_total: 120,
    base_discount_amount: 0
  }],
  ...overrides
})

const liveProducts: PreviewProducts = {
  products: [{ sku: 'A', name: 'Product A', price: 80, currency: 'USD', categoryIds: [], attributes: {} }],
  missing: []
}

test('NR: idempotent issuance, per-customer delivery, binding, same-order guard, expiry, and redemption', async () => {
  const { db } = await redemptionDatabase()
  const compiled = compileSnapshot(snapshot({ rules: [], offers: [nextOrderOffer()] }))
  const order = verifiedOrder()

  // First issuance + replay produce the exact same single voucher
  const first = await issueNextOrderRewardsForOrder(db, 1, order, compiled, SECRET, now)
  const replay = await issueNextOrderRewardsForOrder(db, 1, order, compiled, SECRET, now + 5000)
  expect(first).toHaveLength(1)
  expect(replay).toHaveLength(1)
  expect(replay[0]?.codeId).toBe(first[0]?.codeId)

  const customerKey = couponCustomerKey(1, '42', 'shopper@example.com', SECRET)!
  const otherKey = couponCustomerKey(1, '99', 'other@example.com', SECRET)!

  // Customer-scoped delivery (My Rewards + Order Confirmation)
  const listed = await listCustomerNextOrderRewards(db, 1, customerKey, SECRET, now, '501')
  expect(listed).toHaveLength(1)
  const code = listed[0]!.code
  expect(code).toMatch(/^NR-[A-F0-9]{10}$/)

  const shopperCart = {
    quoteId: '9002',
    owner: 'owner-42',
    customerKey,
    pricing: totalsSchema.parse({
      quote: { entity_id: 9002, store_id: 1, base_currency_code: 'USD', customer_group_id: '1', customer_id: '42' },
      total: { subtotal: 100, base_subtotal: 100, base_shipping_amount: 0 },
      shippingAssignment: { items: [{ item_id: '1', sku: 'A', qty: 1, price: 100, base_price: 100, row_total: 100, base_row_total: 100 }] }
    })
  }
  const rewardsResponse = await handleShopperRewards({ operation: 'rewards', cartId: 'a'.repeat(20), orderId: '501' }, shopperCart, db, SECRET, now)
  expect(rewardsResponse.rewards.map(r => r.code)).toEqual([code])

  // Rejected for another customer
  await expect(reserveNextOrderRewardForCart(db, 1, code, '9002', otherKey, SECRET, now, compiled))
    .rejects.toMatchObject({ code: 'COUPON_CUSTOMER_MISMATCH' })

  // Rejected on the earning order itself
  await expect(reserveNextOrderRewardForCart(db, 1, code, '9001', customerKey, SECRET, now, compiled))
    .rejects.toMatchObject({ code: 'COUPON_SAME_ORDER_FORBIDDEN' })

  // Rejected after expiry
  await expect(reserveNextOrderRewardForCart(db, 1, code, '9002', customerKey, SECRET, now + 31 * 86_400_000, compiled))
    .rejects.toMatchObject({ code: 'COUPON_EXPIRED' })

  // Valid on a later order by the same customer within validity window
  const { db: db2 } = await redemptionDatabase()
  await issueNextOrderRewardsForOrder(db2, 1, order, compiled, SECRET, now)
  const listed2 = await listCustomerNextOrderRewards(db2, 1, customerKey, SECRET, now)
  const validCode = listed2[0]!.code

  const applied = await handleShopperCoupons({
    operation: 'apply',
    cartId: 'b'.repeat(20),
    requestId: '550e8400-e29b-41d4-a716-446655440000',
    version: 0,
    codes: [validCode]
  }, shopperCart, db2, compiled, SECRET, now)
  expect(applied.phase).toBe('RESERVED')
  expect(applied.promotions).toEqual([{ id: 'nr-1', description: '10% off next order' }])

  // Checkout prices the authorized next-order reward
  const reservation = await db2.collection('coupon_reservations').findOne({ _id: '1:9002' })
  const evalCtx = withCouponAuthorization(context({ rules: [], offers: compiled.data.offers }), reservation as never, 'owner-42')
  const priced = evaluateTotalsDetailed(cart(), evalCtx)
  expect(priced.result?.base_discount).toBe(10) // 10% of 100

  // Confirm redemption; cannot be reused
  await confirmNextOrderRewardRedemption(db2, 1, '9002', '502', now + 1000)
  await expect(reserveNextOrderRewardForCart(db2, 1, validCode, '9003', customerKey, SECRET, now + 2000, compiled))
    .rejects.toMatchObject({ code: 'COUPON_REDEEMED' })
})

test('NR: full cancellation revokes unused reward', async () => {
  const { db } = await redemptionDatabase()
  const compiled = compileSnapshot(snapshot({ rules: [], offers: [nextOrderOffer({ reward_type: 'AMOUNT_OFF', reward_value: 25 })] }))
  const order = verifiedOrder()
  await issueNextOrderRewardsForOrder(db, 1, order, compiled, SECRET, now)

  const customerKey = couponCustomerKey(1, '42', 'shopper@example.com', SECRET)!
  const code = (await listCustomerNextOrderRewards(db, 1, customerKey, SECRET, now))[0]!.code

  const revoked = await revokeNextOrderRewardsForOrder(db, 1, '501', now + 1000)
  expect(revoked).toBe(1)

  await expect(reserveNextOrderRewardForCart(db, 1, code, '9002', customerKey, SECRET, now + 2000, compiled))
    .rejects.toMatchObject({ code: 'COUPON_REVOKED' })
})

test('NR: preview explains earning qualification without discounting current order, and dashboard reports counts', async () => {
  const offer = nextOrderOffer()
  const state = managerStateSchema.parse({
    version: 1, rules: [], offers: [offer],
    config: snapshot().config, storeId: 1, currency: 'USD',
    baselineRevision: null, liveRevision: null, liveExpiresAt: null,
    deployedRules: [], deployedOffers: [], setupFingerprint: 'fixture',
    rollout: null, rolloutConfigured: false, updatedAt: null
  })
  const below = previewPromotions(state, new Date(now).toISOString(), [{ sku: 'A', quantity: 1 }], '0', '', liveProducts)
  expect(below.discount).toBe(0)
  expect(below.explanations[0]?.reason).toMatch(/below the .*100\.00 minimum to earn this voucher/)

  const qualifies = previewPromotions(state, new Date(now).toISOString(), [{ sku: 'A', quantity: 2 }], '0', '', liveProducts)
  expect(qualifies.discount).toBe(0)
  expect(qualifies.explanations[0]?.reason).toMatch(/Qualifies: Earn 10% off next order/)

  // Dashboard reporting includes nextOrderRewards
  const { db } = await redemptionDatabase()
  const compiled = compileSnapshot(snapshot({ rules: [], offers: [nextOrderOffer({ reward_type: 'AMOUNT_OFF', reward_value: 15 })] }))
  await issueNextOrderRewardsForOrder(db, 1, verifiedOrder(), compiled, SECRET, now)
  const dashboard = await readDashboard({
    storeId: 1, db, now,
    commerce: {
      connection: { currency: 'USD', source: 'association' },
      client: { get: () => ({ json: async () => ({ items: [], total_count: 0 }) }) } as never
    }
  })
  expect(dashboard.nextOrderRewards?.result).toEqual({
    status: 'COMPLETE',
    data: { issuedCount: 1, redeemedCount: 0, expiredCount: 0, revokedCount: 0, outstandingAmount: 15 }
  })
})
