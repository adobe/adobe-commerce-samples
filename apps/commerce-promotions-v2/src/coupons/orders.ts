import * as z from 'zod'
import { AppError } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import type { CompiledSnapshot } from '../cache/compile-snapshot'
import { totalsSchema } from '../types/webhooks'
import { cartSkus, evaluateTotalsDetailed } from '../engine/evaluators'
import { loadProductFacts } from '../runtime/webhook'
import { moneyFor } from '../engine/money'
import { ManagementError } from '../runtime/management-error'
import { CouponLedger } from './ledger'
import { couponCartOwner, couponCustomerKey } from './keys'
import { promotionFingerprint, withCouponAuthorization } from './authorization'
import { resolveCouponInventory } from './inventory'
import { findDocument } from '../db/documents'
import type { CouponReservation } from '../types/redemption'
import { evaluateCouponEligibility } from './eligibility'
import { gwpGiftSkus } from '../types/offers'
import { isRuleActive } from '../engine/staging-evaluator'
import { confirmNextOrderRewardRedemption, revokeNextOrderRewardsForOrder } from './next-order-rewards'

const numeric = z.union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/)]).transform(Number).pipe(z.number().finite())
const id = z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]).transform(String)
export const commerceOrderSchema = z.object({
  entity_id: id.nullish(), quote_id: id, store_id: id,
  increment_id: z.string().min(1).max(100),
  customer_id: id.nullish(), customer_group_id: numeric, customer_email: z.string().email().nullish(),
  base_currency_code: z.string().regex(/^[A-Z]{3}$/),
  base_subtotal: numeric, base_discount_amount: numeric,
  base_shipping_amount: numeric,
  items: z.array(z.object({
    item_id: id.nullish(), quote_item_id: id, parent_item_id: id.nullish(),
    parent_item: z.object({ quote_item_id: id.nullish() }).nullish(), sku: z.string().min(1),
    qty_ordered: numeric, base_price: numeric, base_row_total: numeric, base_discount_amount: numeric
  })).max(1000)
})
export type CommerceOrder = z.infer<typeof commerceOrderSchema>
export interface OrderSignal {
  _id: string; storeId: number; quoteId: string; orderKey: string; orderId: string; createdAt: number
  status: 'PENDING' | 'COMMITTED' | 'REVIEW_REQUIRED'
  nextAttemptAt: number
  reviewReason?: 'INVALID_ORDER_SCHEMA' | 'ORDER_PROOF_MISMATCH'
  reviewedAt?: number
}
export class OrderProofError extends ManagementError {
  constructor(message: string) { super(409, message, 'ORDER_PROOF_MISMATCH') }
}
function parentQuoteItems(order: CommerceOrder) {
  const itemIds = new Map(order.items.filter(item => item.item_id).map(item => [item.item_id, item.quote_item_id]))
  const quoteIds = new Set(order.items.map(item => item.quote_item_id))
  const parents = new Map<string, string | null>()
  for (const item of order.items) {
    const savedParent = item.parent_item_id ? itemIds.get(item.parent_item_id) : undefined
    const parent = item.parent_item?.quote_item_id ?? savedParent ?? null
    if (item.parent_item_id && !savedParent || parent && (!quoteIds.has(parent) || parent === item.quote_item_id)
      || savedParent && savedParent !== parent) throw new OrderProofError('Native parent/child order identities could not be verified.')
    parents.set(item.quote_item_id, parent)
  }
  if (quoteIds.size !== order.items.length) throw new OrderProofError('Native order quote item identities are not unique.')
  return parents
}
export function orderPricing(order: CommerceOrder) {
  const parents = parentQuoteItems(order)
  return totalsSchema.parse({
    quote: {
      entity_id: order.quote_id, store_id: order.store_id, base_currency_code: order.base_currency_code,
      customer_id: order.customer_id, customer_group_id: order.customer_group_id
    },
    total: {
      base_subtotal: order.base_subtotal, subtotal: order.base_subtotal,
      base_shipping_amount: order.base_shipping_amount, base_discount_amount: 0
    },
    shippingAssignment: { items: order.items.filter(item => !parents.get(item.quote_item_id)).map(item => ({
      item_id: item.quote_item_id, sku: item.sku, qty: item.qty_ordered,
      base_price: item.base_price, price: item.base_price, base_row_total: item.base_row_total, row_total: item.base_row_total
    })) }
  })
}
export function orderFingerprint(order: CommerceOrder) {
  const { entity_id: _entity, customer_email: _email, ...data } = order
  const parents = parentQuoteItems(order)
  const money = moneyFor(order.base_currency_code)
  return promotionFingerprint({
    ...data, customer_id: data.customer_id ?? null,
    items: data.items.map(({ item_id: _item, parent_item_id: _parent, parent_item: _relation, ...item }) => {
      const gross = money.toMinor(item.base_price, item.qty_ordered)
      // Commerce SaaS can persist net row totals while retaining the original unit price.
      const persistedNet = order.entity_id && item.base_discount_amount > 0
        && item.base_discount_amount === money.fromMinor(money.toMinor(item.base_discount_amount))
        && gross >= money.toMinor(item.base_discount_amount)
        && item.base_row_total === money.fromMinor(gross - money.toMinor(item.base_discount_amount))
      return {
        ...item, base_row_total: persistedNet ? money.fromMinor(gross) : item.base_row_total,
        parent_quote_item_id: parents.get(item.quote_item_id)
      }
    })
      .sort((a, b) => a.quote_item_id.localeCompare(b.quote_item_id))
  })
}
export function assertEarnedGifts(order: CommerceOrder, snapshot: CompiledSnapshot, now = Date.now()) {
  const parents = parentQuoteItems(order)
  const topItems = order.items.filter(item => !parents.get(item.quote_item_id))
  for (const offer of snapshot.data.offers) {
    if (offer.type !== 'GWP' || !isRuleActive(offer, now)) continue
    const gifts = new Set(gwpGiftSkus(offer))
    const giftLines = topItems.filter(item => gifts.has(item.sku))
    if (!giftLines.length) continue
    const discountedGift = giftLines.some(item => item.base_discount_amount > 0 || item.base_price === 0)
    if (!discountedGift) continue
    const qualifyingSet = offer.skus.length ? new Set(offer.skus) : undefined
    const nonGift = topItems.filter(item => !gifts.has(item.sku) && (!qualifyingSet || qualifyingSet.has(item.sku)))
    const nonGiftQty = nonGift.reduce((sum, item) => sum + item.qty_ordered, 0)
    const nonGiftSubtotal = nonGift.reduce((sum, item) => sum + item.base_row_total, 0)
    if (nonGiftQty < offer.buy_quantity || nonGiftSubtotal < offer.minimum_subtotal) {
      throw new ManagementError(409, 'Order contains an unearned gift with purchase.')
    }
  }
}

export function discountsMatch(order: CommerceOrder, applied: ReturnType<typeof evaluateTotalsDetailed>['applied']) {
  const parents = parentQuoteItems(order)
  const money = moneyFor(order.base_currency_code)
  return money.toMinor(-order.base_discount_amount) === applied.reduce((sum, item) => sum + item.discount, 0)
    && order.items.filter(item => !parents.get(item.quote_item_id)).every(item =>
      money.toMinor(item.base_discount_amount) === applied.reduce((sum, promotion) => sum + (promotion.allocations.get(item.quote_item_id) ?? 0), 0))
}
export async function guardCouponOrder(
  json: unknown, db: DbClient, publication: CompiledSnapshot | {
    storeId: number; load: () => Promise<CompiledSnapshot>; reservation?: CouponReservation
  },
  secret: unknown, now = Date.now(), checkBudget: (stage?: string) => void = () => {}
) {
  const order = commerceOrderSchema.parse(json)
  const storeId = 'data' in publication ? publication.data.store_id : publication.storeId
  if (Number(order.store_id) !== storeId) throw new ManagementError(409, 'Order store mismatch.')
  const started = performance.now()
  const ledger = new CouponLedger(db, () => now + Math.floor(performance.now() - started), checkBudget)
  const owner = couponCartOwner(storeId, order.quote_id, order.customer_id ?? undefined, secret)
  const reservation = ('data' in publication ? undefined : publication.reservation)
    ?? await ledger.read(storeId, order.quote_id)
  if (reservation && reservation.phase !== 'RELEASED' && reservation.customerKey && reservation.customerKey !== couponCustomerKey(
    storeId, order.customer_id ?? undefined, order.customer_email ?? undefined, secret
  )) throw new ManagementError(409, 'Order customer identity does not match the coupon usage reservation.')
  if (reservation && ['FENCED', 'COMMITTED'].includes(reservation.phase)) {
    if (reservation.owner !== owner || reservation.orderKey !== order.increment_id
      || reservation.cartHash !== orderFingerprint(order)) throw new ManagementError(409, 'Order does not match the existing coupon fence.')
    return reservation
  }
  checkBudget('publication-and-inventory')
  const snapshotPending = 'data' in publication ? Promise.resolve(publication) : publication.load()
  const [loaded, checkedInventory] = await Promise.allSettled([
    snapshotPending,
    reservation?.phase === 'RESERVED'
      ? resolveCouponInventory(db, { storeId, snapshot: snapshotPending }, reservation.coupons, now)
      : Promise.resolve([])
  ])
  if (loaded.status === 'rejected') throw loaded.reason
  if (checkedInventory.status === 'rejected') throw checkedInventory.reason
  checkBudget()
  const snapshot = loaded.value
  if (snapshot.data.store_id !== storeId) throw new ManagementError(409, 'Publication store mismatch.')
  const pricingInput = orderPricing(order)
  const enforcing = snapshot.data.config.general.enabled && snapshot.data.config.general.execution_mode === 'ACTIVE_ENFORCEMENT'
  const products = enforcing ? await loadProductFacts(snapshot, cartSkus(pricingInput)) : undefined
  if (!reservation || reservation.phase === 'RELEASED') {
    const automatic = enforcing
      ? evaluateTotalsDetailed(pricingInput, { snapshot, time: now, checkBudget, ...products ? { products } : {} }) : { applied: [] }
    if (!discountsMatch(order, automatic.applied)) {
      throw new ManagementError(409, 'Order discounts are not backed by a current coupon reservation. Refresh the cart.')
    }
    return null
  }
  if (reservation.phase !== 'RESERVED') throw new ManagementError(409, 'Coupons are not ready for order placement.')
  if (!snapshot.data.config.general.enabled || snapshot.data.config.general.execution_mode !== 'ACTIVE_ENFORCEMENT') {
    throw new ManagementError(409, 'Coupon promotion enforcement is disabled.')
  }
  if (now < Date.parse(snapshot.data.published_at) || now >= Date.parse(snapshot.data.expires_at)) {
    throw new ManagementError(503, 'The coupon pricing publication is not currently valid.')
  }
  if (checkedInventory.value.some(coupon => !reservation.coupons.some(held => held.codeId === coupon.codeId
    && held.capacity === coupon.capacity && promotionFingerprint(held.benefit) === promotionFingerprint(coupon.benefit)
    && promotionFingerprint(held.usagePolicy ?? null) === promotionFingerprint(coupon.usagePolicy ?? null)))) {
    throw new ManagementError(409, 'Coupon inventory changed before order placement.')
  }
  checkBudget('evaluation')
  const evaluationStarted = performance.now()
  const context = withCouponAuthorization({
    snapshot, time: now, ...products ? { products } : {},
    checkBudget: () => {
      checkBudget()
      if (performance.now() - evaluationStarted > 40) throw new ManagementError(503, 'Coupon evaluation exceeded its budget.')
    }
  }, reservation, owner)
  const result = evaluateTotalsDetailed(pricingInput, context)
  if (!evaluateCouponEligibility(pricingInput, context, reservation.coupons, result)
    || !discountsMatch(order, result.applied)) {
    throw new ManagementError(409, 'Order discounts do not match the authorized coupons. Refresh the cart.')
  }

  assertEarnedGifts(order, snapshot, now)
  checkBudget('final-fence')
  return ledger.fence(reservation, order.increment_id, orderFingerprint(order))
}

export const commerceCancellationOrderSchema = commerceOrderSchema.extend({
  entity_id: id,
  state: z.literal('canceled'),
  items: z.array(commerceOrderSchema.shape.items.element.extend({
    qty_canceled: numeric.pipe(z.number().nonnegative()),
    qty_invoiced: numeric.pipe(z.number().nonnegative()),
    qty_shipped: numeric.pipe(z.number().nonnegative()),
    qty_refunded: numeric.pipe(z.number().nonnegative())
  })).min(1).max(1000)
})
export type CommerceCancellationOrder = z.infer<typeof commerceCancellationOrderSchema>
/** Call only with a fresh server-authenticated Commerce order, never browser/event fields. */
export async function confirmCouponCancellation(proof: unknown, db: DbClient, storeId: number) {
  const order = commerceCancellationOrderSchema.parse(proof)
  if (Number(order.store_id) !== storeId
    || order.items.some(item => item.qty_ordered <= 0 || item.qty_canceled !== item.qty_ordered
      || item.qty_invoiced !== 0 || item.qty_shipped !== 0 || item.qty_refunded !== 0)) {
    throw new OrderProofError('Only a fully cancelled, uninvoiced and unrefunded order can release coupon usage.')
  }
  const ledger = new CouponLedger(db)
  await revokeNextOrderRewardsForOrder(db, storeId, order.entity_id)
  const reservation = await ledger.read(storeId, order.quote_id)
  if (!reservation) return null
  if (!['COMMITTED', 'CANCELLING', 'CANCELLED'].includes(reservation.phase)
    || reservation.orderId !== order.entity_id || reservation.orderKey !== order.increment_id
    || reservation.cartHash !== orderFingerprint(commerceOrderSchema.parse(proof))) {
    throw new OrderProofError('Cancellation proof does not match the committed coupon order.')
  }
  return ledger.cancelCommitted(reservation, order.increment_id, order.entity_id)
}

export async function enqueueOrderSignal(json: unknown, db: DbClient, storeId: number, now = Date.now()) {
  const order = commerceOrderSchema.parse(json)
  if (Number(order.store_id) !== storeId || !order.entity_id) throw new ManagementError(409, 'A saved Commerce order is required.')
  const ledger = new CouponLedger(db)
  const reservation = await ledger.read(storeId, order.quote_id)
  if (!reservation || reservation.phase === 'RELEASED') return
  if (!['FENCED', 'COMMITTED', 'CANCELLING', 'CANCELLED'].includes(reservation.phase) || reservation.orderKey !== order.increment_id
    || ['CANCELLING', 'CANCELLED'].includes(reservation.phase) && reservation.orderId !== order.entity_id
    || reservation.cartHash !== orderFingerprint(order)) throw new ManagementError(409, 'Order confirmation does not match the fenced coupons.')
  const signal: OrderSignal = {
    _id: `${storeId}:${order.entity_id}`, storeId, quoteId: order.quote_id,
    orderId: order.entity_id, orderKey: order.increment_id, createdAt: now, status: 'PENDING', nextAttemptAt: now
  }
  const collection = db.collection<OrderSignal>('coupon_order_signals')
  try {
    const result = await collection.insertOne(signal)
    if (result.acknowledged !== true) throw new AppError('COUPON_ORDER_SIGNAL_NOT_ACKNOWLEDGED')
  } catch (error) {
    const saved = await findDocument(collection, { _id: signal._id })
    if (!saved) throw error
    if (saved.quoteId !== signal.quoteId || saved.orderKey !== signal.orderKey) throw new ManagementError(409, 'Order confirmation conflicts with an existing signal.')
  }
}
export async function confirmCouponOrder(
  signal: OrderSignal, proof: unknown, db: DbClient
) {
  if (signal.status === 'REVIEW_REQUIRED' || await findDocument(db.collection<OrderSignal>('coupon_order_signals'), {
    storeId: signal.storeId, quoteId: signal.quoteId, orderKey: signal.orderKey, status: 'REVIEW_REQUIRED'
  })) throw new OrderProofError('Order confirmation requires manual review.')
  const order = commerceOrderSchema.parse(proof)
  if (order.entity_id !== signal.orderId || order.quote_id !== signal.quoteId
    || order.increment_id !== signal.orderKey || Number(order.store_id) !== signal.storeId) {
    throw new OrderProofError('Native order verification did not match the queued coupon confirmation.')
  }
  const ledger = new CouponLedger(db)
  const reservation = await ledger.read(signal.storeId, signal.quoteId)
  if (!reservation || reservation.cartHash !== orderFingerprint(order)) throw new OrderProofError('Native order contents do not match the coupon fence.')
  const cancelled = ['CANCELLING', 'CANCELLED'].includes(reservation.phase)
  if (cancelled && (reservation.orderId !== signal.orderId || reservation.orderKey !== signal.orderKey)) {
    throw new OrderProofError('Order confirmation does not match the cancelled coupon order.')
  }
  const committed = cancelled ? reservation : await ledger.commit(reservation, order.increment_id, signal.orderId)
  if (!cancelled) await confirmNextOrderRewardRedemption(db, signal.storeId, order.quote_id, signal.orderId)
  const result = await db.collection<OrderSignal>('coupon_order_signals').updateOne(
    { _id: signal._id }, { $set: { status: 'COMMITTED' } }
  )
  if (result.acknowledged !== true || result.matchedCount !== 1) throw new AppError('COUPON_ORDER_SIGNAL_UPDATE_NOT_ACKNOWLEDGED')
  return ledger.reconcile(committed)
}
