import { cartSkus } from '../engine/evaluators'
import { loadProductFacts } from '../runtime/webhook'
import type { DbClient } from '@adobe/aio-lib-db'
import type { CompiledSnapshot } from '../cache/compile-snapshot'
import type { TotalsExecutePayload } from '../types/webhooks'
import { MAX_CART_COUPONS, MAX_CONFIGURED_CART_COUPONS, shopperCouponRequestSchema } from '../types/redemption'
import { CouponLedger } from './ledger'
import { couponIds, resolveCouponInventory } from './inventory'
import { withCouponAuthorization, promotionFingerprint, couponAuthorizationState } from './authorization'
import { ManagementError } from '../runtime/management-error'
import { decryptAppliedCodes, encryptAppliedCodes } from './keys'
import { CouponError } from './errors'
import { evaluateCouponEligibility, evaluateTrustedCouponCart } from './eligibility'
import { reconcileTrustedCartCoupons } from './reconcile-cart'
import { listCustomerNextOrderRewards, releaseNextOrderRewardReservation, reserveNextOrderRewardForCart } from './next-order-rewards'
export { reconcileTrustedCartCoupons } from './reconcile-cart'

export interface TrustedShopperCart {
  quoteId: string
  owner: string
  pricing: TotalsExecutePayload
  customerKey?: string
  segmentIds?: readonly string[]
}
export async function handleShopperRewards(
  json: unknown, cart: Pick<TrustedShopperCart, 'pricing' | 'customerKey'>, db: DbClient, secret: unknown, now = Date.now()
) {
  const request = shopperCouponRequestSchema.parse(json)
  if (request.operation !== 'rewards') throw new ManagementError(400, 'Invalid rewards request.')
  if (!cart.customerKey) return { rewards: [] }
  return {
    rewards: await listCustomerNextOrderRewards(db, cart.pricing.quote.store_id, cart.customerKey, secret, now, request.orderId)
  }
}

export async function handleShopperCoupons(
  json: unknown, cart: TrustedShopperCart, db: DbClient, snapshot: CompiledSnapshot | undefined, secret: unknown,
  now = Date.now(), allowedPoolIds?: readonly string[], options: { maxCoupons?: number } = {}
) {
  const request = shopperCouponRequestSchema.parse(json)
  if (request.operation === 'rewards') return handleShopperRewards(request, cart, db, secret, now) as never
  const started = performance.now()
  const clock = () => now + Math.floor(performance.now() - started)
  const ledger = new CouponLedger(db, clock)
  const maximum = options.maxCoupons ?? MAX_CART_COUPONS
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > MAX_CONFIGURED_CART_COUPONS) {
    throw new CouponError(503, 'COUPON_POLICY_INVALID', 'The cart coupon limit is not configured correctly.')
  }
  if (request.operation === 'apply' && request.codes.length > maximum) {
    throw new CouponError(400, 'COUPON_LIMIT_EXCEEDED', `At most ${maximum} coupons can be applied to a cart.`)
  }
  if (cart.quoteId !== String(cart.pricing.quote.entity_id)) throw new ManagementError(409, 'Cart identity mismatch.')
  let current = await ledger.read(cart.pricing.quote.store_id, cart.quoteId)
  const identityChanged = !!current && (current.owner !== cart.owner || !!current.customerKey && current.customerKey !== cart.customerKey)
  if (request.operation === 'remove') {
    if (request.code) {
      if (!current || identityChanged) throw new CouponError(409, 'COUPON_CUSTOMER_CHANGED', 'The cart customer session changed. Remove all old coupons before retrying.')
      const codeId = couponIds(cart.pricing.quote.store_id, [request.code], secret)[0]!
      await ledger.validateCodeRemoval(current.storeId, current.quoteId, cart.owner, request.version, request.requestId, codeId)
      const remaining = current.coupons.filter(coupon => coupon.codeId !== codeId)
      if (remaining.length === current.coupons.length) {
        if (current.requestId === request.requestId && current.phase === 'RESERVED') return removalOutput(current)
        if (current.requestId !== request.requestId || current.phase !== 'PREPARING') {
          throw new CouponError(409, 'COUPON_NOT_APPLIED', 'This coupon is not applied to the cart.')
        }
      }
      if (remaining.length) {
        const codes = decryptAppliedCodes(current.encryptedCodes, current.storeId, current.quoteId, cart.owner, secret)
        delete codes[codeId]
        const replaced = await ledger.apply({
          storeId: current.storeId, quoteId: current.quoteId, owner: cart.owner, revision: current.revision,
          cartHash: current.cartHash, requestId: request.requestId, version: request.version, coupons: remaining,
          maxCoupons: maximum, ...(current.customerKey ? { customerKey: current.customerKey } : {}),
          encryptedCodes: encryptAppliedCodes(codes, current.storeId, current.quoteId, cart.owner, secret)
        })
        return removalOutput(replaced)
      }
    }
    const released = await ledger.release(cart.pricing.quote.store_id, cart.quoteId, current?.owner ?? cart.owner, request.version, request.requestId)
    await releaseNextOrderRewardReservation(db, cart.pricing.quote.store_id, cart.quoteId)
    return {
      version: released.version, phase: released.phase,
      expiresAt: new Date(released.expiresAt).toISOString(), canRemove: false, promotions: [],
      codes: [], reasonCode: 'COUPON_REMOVED', messageKey: 'coupons.coupon_removed'
    }
  }
  function removalOutput(reservation: NonNullable<typeof current>) {
    const codes = decryptAppliedCodes(reservation.encryptedCodes, reservation.storeId, reservation.quoteId, cart.owner, secret)
    return {
      version: reservation.version, phase: reservation.phase, expiresAt: new Date(reservation.expiresAt).toISOString(),
      canRemove: reservation.phase === 'RESERVED',
      promotions: reservation.coupons.map(coupon => ({ id: coupon.promotionId, description: coupon.benefit?.description ?? coupon.promotionId })),
      codes: reservation.coupons.flatMap(coupon => codes[coupon.codeId] ? [codes[coupon.codeId]!] : []),
      reasonCode: 'COUPON_REMOVED', messageKey: 'coupons.coupon_removed'
    }
  }
  if (!snapshot) throw new ManagementError(503, 'Published promotions are required to inspect or apply coupons.')
  if (cart.pricing.quote.store_id !== snapshot.data.store_id || cart.quoteId !== String(cart.pricing.quote.entity_id)) {
    throw new ManagementError(409, 'Cart store context does not match the coupon service.')
  }
  const resumedReconciliation = request.operation === 'apply' && await ledger.validateApplyRequest({
    storeId: cart.pricing.quote.store_id, quoteId: cart.quoteId, owner: cart.owner,
    version: request.version, requestId: request.requestId, codes: request.codes
  }, current)
  const products = await loadProductFacts(snapshot, cartSkus(cart.pricing))
  const reconciliation = await reconcileTrustedCartCoupons(cart, db, snapshot, secret, clock(), {
    maxCoupons: maximum, expectedVersion: current?.version ?? 0
  })
  current = reconciliation.reservation
  const mutationVersion = request.operation === 'apply'
    ? reconciliation.changed || resumedReconciliation ? current?.version ?? request.version : request.version : 0
  const eligible = (reservation: Parameters<typeof withCouponAuthorization>[1]) => {
    const context = withCouponAuthorization({ snapshot, time: clock(), checkBudget: () => {}, ...products ? { products } : {} }, reservation, cart.owner)
    return evaluateCouponEligibility(cart.pricing, context, reservation.coupons,
      evaluateTrustedCouponCart(cart.pricing, context, cart.segmentIds))
  }
  const output = (reservation: Awaited<ReturnType<CouponLedger['read']>>) => ({
    version: reservation?.version ?? 0, phase: reservation
      ? (() => {
        const status = reservation.customerKey && reservation.customerKey !== cart.customerKey
          ? 'CUSTOMER_CHANGED' : couponAuthorizationState({ snapshot, time: clock() }, reservation, cart.owner)
        return status === 'VALID' ? reservation.phase : status
      })() : 'NONE',
    expiresAt: reservation ? new Date(reservation.expiresAt).toISOString() : null,
    canRemove: !!reservation && ['PREPARING', 'RESERVED', 'FAILED', 'EXPIRED'].includes(reservation.phase),
    codes: reservation && reservation.owner === cart.owner && (!reservation.customerKey || reservation.customerKey === cart.customerKey)
      && !['RELEASED', 'CANCELLED', 'CANCELLING'].includes(reservation.phase)
      ? (() => {
        const codes = decryptAppliedCodes(reservation.encryptedCodes, reservation.storeId, reservation.quoteId, cart.owner, secret)
        return reservation.coupons.flatMap(coupon => codes[coupon.codeId] ? [codes[coupon.codeId]!] : [])
      })() : [],
    promotions: reservation && reservation.phase !== 'RELEASED'
      ? reservation.coupons.map(coupon => ({ id: coupon.promotionId, description: coupon.benefit?.description ?? coupon.promotionId })) : [],
    ...(reservation?.removals?.length ? { removals: reservation.removals }
      : reservation?.reconciliation?.removed.length ? { removals: reservation.reconciliation.removed } : {})
  })
  if (request.operation === 'status') {
    return output(current)
  }
  if (current && current.phase !== 'RELEASED' && identityChanged) throw new ManagementError(409, 'The cart customer session changed. Remove its old coupons before applying new ones.')
  if (!snapshot.data.config.general.enabled || snapshot.data.config.general.execution_mode !== 'ACTIVE_ENFORCEMENT') {
    throw new ManagementError(409, 'Promotion enforcement is not active. Coupons cannot be applied.')
  }
  const existing = current && ['RESERVED', 'PREPARING'].includes(current.phase) ? current.coupons.map(coupon => coupon.codeId) : []
  const ids = [...new Set([...existing, ...couponIds(snapshot.data.store_id, request.codes, secret)])]
  if (ids.length > maximum) throw new CouponError(400, 'COUPON_LIMIT_EXCEEDED', maximum === 5
    ? 'At most five coupons can be applied to a cart.' : `At most ${maximum} coupons can be applied to a cart.`)
  const rewardByCodeId = new Map<string, Awaited<ReturnType<typeof reserveNextOrderRewardForCart>>>()
  for (const code of request.codes) {
    const reward = await reserveNextOrderRewardForCart(db, snapshot.data.store_id, code, cart.quoteId, cart.customerKey, secret, clock(), snapshot)
    if (reward) rewardByCodeId.set(reward.entitlement.codeId, reward)
  }
  const inventoryIds = ids.filter(id => !rewardByCodeId.has(id))
  const inventoryCoupons = inventoryIds.length ? await resolveCouponInventory(db, snapshot, inventoryIds, clock()) : []
  const coupons = [
    ...inventoryCoupons,
    ...[...rewardByCodeId.values()].flatMap(entry => entry ? [entry.entitlement] : [])
  ]
  if (coupons.some(coupon => coupon.benefit && 'benefit' in coupon.benefit && coupon.benefit.customer?.segmentIds?.length)) {
    throw new CouponError(503, 'COUPON_SEGMENTS_UNVERIFIED', 'Segment-qualified coupons require a verified native checkout segment binding before they can be applied.')
  }
  if (allowedPoolIds && coupons.some(coupon => !allowedPoolIds.includes(coupon.poolId))) {
    throw new ManagementError(403, 'This coupon is not part of the private sandbox checkout test.')
  }
  const provisional = {
    _id: 'preview', version: 0, storeId: snapshot.data.store_id, quoteId: cart.quoteId, owner: cart.owner,
    attemptId: 'preview', requestId: request.requestId, revision: snapshot.data.revision,
    cartHash: '', phase: 'RESERVED' as const, coupons, previous: null,
    expiresAt: Math.min(...coupons.map(coupon => coupon.expiresAt)), updatedAt: now
  }
  if (!eligible(provisional)) {
    throw new ManagementError(409, 'One or more coupons do not apply to this cart or cannot combine with the other promotions.')
  }
  const codes = current && current.owner === cart.owner && ['RESERVED', 'PREPARING'].includes(current.phase)
    ? decryptAppliedCodes(current.encryptedCodes, current.storeId, current.quoteId, cart.owner, secret) : {}
  const requestedIds = couponIds(snapshot.data.store_id, request.codes, secret)
  request.codes.forEach((code, index) => { codes[requestedIds[index]!] = code })
  const applied = await ledger.apply({
    storeId: snapshot.data.store_id, quoteId: cart.quoteId, owner: cart.owner, revision: snapshot.data.revision,
    cartHash: promotionFingerprint(cart.pricing), requestId: request.requestId, version: mutationVersion, requestVersion: request.version, coupons,
    maxCoupons: maximum, ...(cart.customerKey ? { customerKey: cart.customerKey } : {}),
    ...(reconciliation.removals.length ? { removals: reconciliation.removals } : {}),
    encryptedCodes: encryptAppliedCodes(codes, snapshot.data.store_id, cart.quoteId, cart.owner, secret)
  })
  return { ...output(applied), ...(reconciliation.removals.length ? { removals: reconciliation.removals } : {}) }
}

/** Ingress must authorize the target cart/store, enforce readiness and load identity/prices from Commerce. */
export function applyTrustedCoupons(
  input: { codes: string[]; version: number; requestId: string }, cart: TrustedShopperCart,
  db: DbClient, snapshot: CompiledSnapshot, secret: unknown, now = Date.now(),
  options: { maxCoupons?: number; allowedPoolIds?: readonly string[] } = {}
) {
  return handleShopperCoupons({
    operation: 'apply', cartId: promotionFingerprint({ storeId: snapshot.data.store_id, quoteId: cart.quoteId }), ...input
  }, cart, db, snapshot, secret, now, options.allowedPoolIds, options)
}
