import { cartSkus } from '../engine/evaluators'
import { loadProductFacts } from '../runtime/webhook'
import type { DbClient } from '@adobe/aio-lib-db'
import { AppError } from '../errors'
import type { CompiledSnapshot } from '../cache/compile-snapshot'
import type { CouponEntitlement, CouponRemoval, CouponReservation } from '../types/redemption'
import { ManagementError } from '../runtime/management-error'
import { CouponLedger, couponLeaseDeadline } from './ledger'
import { couponAuthorizationState, promotionFingerprint, withCouponAuthorization } from './authorization'
import { decryptAppliedCodes, encryptAppliedCodes } from './keys'
import { evaluateCouponEligibility, evaluateTrustedCouponCart } from './eligibility'
import type { TrustedShopperCart } from './shopper'
import { configuredCartCouponMaximum } from './policy'
import { CouponError } from './errors'
import { resolveCouponInventory } from './inventory'

function removed(coupon: CouponEntitlement, reasonCode: string): CouponRemoval {
  return { codeId: coupon.codeId, promotionId: coupon.promotionId, reasonCode, messageKey: `coupons.${reasonCode.toLowerCase()}` }
}
function requestId(value: unknown) {
  const hash = promotionFingerprint(value)
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

/**
 * Trusted Commerce cart only. Definitive ineligibility is removable; unavailable
 * storage, unknown customer identity and order fences never release capacity.
 */
export async function reconcileTrustedCartCoupons(
  cart: TrustedShopperCart, db: DbClient, snapshot: CompiledSnapshot, secret: unknown, now = Date.now(),
  options: { maxCoupons?: number; checkBudget?: () => void; expectedVersion?: number } = {}
): Promise<{ reservation: CouponReservation | null; removals: CouponRemoval[]; changed: boolean }> {
  const started = performance.now()
  const clock = () => now + Math.floor(performance.now() - started)
  const check = options.checkBudget ?? (() => {})
  const ledger = new CouponLedger(db, clock, check)
  const maximum = configuredCartCouponMaximum(options.maxCoupons)
  const products = await loadProductFacts(snapshot, cartSkus(cart.pricing))
  if (cart.quoteId !== String(cart.pricing.quote.entity_id) || cart.pricing.quote.store_id !== snapshot.data.store_id) {
    throw new ManagementError(409, 'Cart store context does not match the coupon service.')
  }
  check()
  if (clock() < Date.parse(snapshot.data.published_at) || clock() >= Date.parse(snapshot.data.expires_at)) {
    throw new CouponError(503, 'COUPON_PUBLICATION_UNAVAILABLE', 'A current pricing publication is required to reconcile coupons.')
  }
  let current = await ledger.read(snapshot.data.store_id, cart.quoteId)
  if (options.expectedVersion !== undefined && (current?.version ?? 0) !== options.expectedVersion) {
    throw new CouponError(409, 'COUPON_STATE_CONFLICT', 'Coupon state changed before reconciliation. Reload the cart.')
  }
  let changed = false
  for (let pass = 0; pass < 2; pass++) {
    if (!current) return { reservation: null, removals: [], changed }
    if (current.reconciliation && current.phase === 'FAILED') {
      current = await ledger.release(current.storeId, current.quoteId, current.owner,
        current.reconciliation.sourceVersion, current.requestId, current.reconciliation)
      return { reservation: current, removals: current.reconciliation!.removed, changed: true }
    }
    if (current.reconciliation && current.phase === 'PREPARING') {
      current = await ledger.apply({
        storeId: current.storeId, quoteId: current.quoteId, owner: current.owner,
        version: current.reconciliation.sourceVersion, requestId: current.requestId,
        revision: current.revision, cartHash: current.cartHash, coupons: current.coupons,
        maxCoupons: current.reconciliation.maximum, reconciliation: current.reconciliation,
        ...(current.leaseExpiresAt ? { leaseExpiresAt: current.leaseExpiresAt } : {}),
        ...(current.customerKey ? { customerKey: current.customerKey } : {}),
        ...(current.encryptedCodes ? { encryptedCodes: current.encryptedCodes } : {})
      })
      changed = true
      continue
    }
    if (current.phase !== 'RESERVED') {
      return { reservation: current, removals: current.reconciliation?.removed ?? [], changed }
    }
    if (current.customerKey && current.owner === cart.owner && !cart.customerKey) {
      throw new CouponError(503, 'COUPON_CUSTOMER_UNVERIFIED', 'Verify the native customer identity before reconciling coupon usage.')
    }
    const held = current
    const removals: CouponRemoval[] = []
    const leaseExpiresAt = couponLeaseDeadline(held)
    const identityChanged = held.owner !== cart.owner || !!held.customerKey && held.customerKey !== cart.customerKey
    const disabled = !snapshot.data.config.general.enabled || snapshot.data.config.general.execution_mode !== 'ACTIVE_ENFORCEMENT'
    const candidates = (await Promise.all(held.coupons.map(async coupon => {
      check()
      const reason = identityChanged ? 'COUPON_CUSTOMER_CHANGED'
        : leaseExpiresAt <= clock() || coupon.expiresAt <= clock() ? 'COUPON_EXPIRED'
          : disabled ? 'COUPON_ENFORCEMENT_DISABLED' : undefined
      if (reason) { removals.push(removed(coupon, reason)); return null }
      let fresh: CouponEntitlement
      try {
        const found = (await resolveCouponInventory(db, snapshot, [coupon], clock()))[0]
        if (!found) throw new AppError('COUPON_INVENTORY_NOT_ACKNOWLEDGED')
        fresh = found
      }
      catch (error) {
        if (!(error instanceof ManagementError) || error.status !== 409) throw error
        removals.push(removed(coupon, 'COUPON_NO_LONGER_AVAILABLE'))
        return null
      }
      check()
      if (promotionFingerprint(fresh.benefit) !== promotionFingerprint(coupon.benefit)) {
        removals.push(removed(coupon, 'COUPON_PROMOTION_CHANGED')); return null
      }
      if (fresh.capacity !== coupon.capacity
        || promotionFingerprint(fresh.usagePolicy ?? null) !== promotionFingerprint(coupon.usagePolicy ?? null)) {
        removals.push(removed(coupon, 'COUPON_POLICY_CHANGED')); return null
      }
      return { ...coupon, expiresAt: Math.min(coupon.expiresAt, fresh.expiresAt) }
    }))).filter((coupon): coupon is CouponEntitlement => !!coupon)
    let remaining = candidates
    for (let round = 0; round < held.coupons.length && remaining.length; round++) {
      check()
      const preview = { ...held, revision: snapshot.data.revision, coupons: remaining,
        expiresAt: Math.min(leaseExpiresAt, ...remaining.map(coupon => coupon.expiresAt)) }
      if (couponAuthorizationState({ snapshot, time: clock() }, preview, cart.owner) !== 'VALID') {
        throw new CouponError(409, 'COUPON_STATE_CONFLICT', 'Coupon state changed during reconciliation. Retry.')
      }
      const context = withCouponAuthorization({ snapshot, time: clock(), checkBudget: check, ...products ? { products } : {} }, preview, cart.owner)
      const evaluation = evaluateTrustedCouponCart(cart.pricing, context, cart.segmentIds)
      const eligible = remaining.filter(coupon => {
        if (evaluateCouponEligibility(cart.pricing, context, [coupon], evaluation)) return true
        removals.push(removed(coupon, 'COUPON_NO_LONGER_ELIGIBLE')); return false
      })
      if (eligible.length === remaining.length) break
      remaining = eligible
    }
    check()
    if (!removals.length && held.revision === snapshot.data.revision
      && remaining.every(coupon => coupon.expiresAt === held.coupons.find(value => value.codeId === coupon.codeId)?.expiresAt)) {
      return { reservation: held, removals: held.reconciliation?.removed ?? [], changed }
    }
    removals.sort((a, b) => a.codeId.localeCompare(b.codeId))
    const reconciliation = { sourceVersion: held.version, maximum: Math.max(maximum, held.coupons.length), removed: removals }
    const operationId = requestId({ operation: 'reconcile-coupons', attemptId: held.attemptId,
      revision: snapshot.data.revision, cartHash: promotionFingerprint(cart.pricing), reconciliation, coupons: remaining })
    if (!remaining.length) {
      current = await ledger.release(held.storeId, held.quoteId, held.owner, held.version, operationId, reconciliation)
    } else {
      const codes = decryptAppliedCodes(held.encryptedCodes, held.storeId, held.quoteId, held.owner, secret)
      const keptCodes = Object.fromEntries(remaining.flatMap(coupon => codes[coupon.codeId] ? [[coupon.codeId, codes[coupon.codeId]!]] : []))
      current = await ledger.apply({
        storeId: held.storeId, quoteId: held.quoteId, owner: held.owner, version: held.version,
        requestId: operationId, revision: snapshot.data.revision, cartHash: promotionFingerprint(cart.pricing), coupons: remaining,
        maxCoupons: reconciliation.maximum, leaseExpiresAt, reconciliation,
        ...(held.customerKey ? { customerKey: held.customerKey } : {}),
        encryptedCodes: encryptAppliedCodes(keptCodes, held.storeId, held.quoteId, held.owner, secret)
      })
    }
    return { reservation: current, removals, changed: true }
  }
  throw new CouponError(503, 'COUPON_RECONCILIATION_PENDING', 'Coupon reconciliation is pending. Retry the cart request.')
}
