import type { EvaluationContext } from '../runtime/webhook'
import type { CouponReservation } from '../types/redemption'
import type { PricingOffer } from '../types/offers'
import { ManagementError } from '../runtime/management-error'
import { supportedCouponParent } from './parents'
import { stableHash as promotionFingerprint } from '../hash'

export { promotionFingerprint }

export function couponAuthorizationState(context: Pick<EvaluationContext, 'snapshot' | 'time'>, reservation: CouponReservation, owner: string) {
  if (['RELEASED', 'FAILED', 'EXPIRED', 'CANCELLING', 'CANCELLED'].includes(reservation.phase)) return reservation.phase
  if (reservation.owner !== owner) return 'CUSTOMER_CHANGED'
  if (!['RESERVED', 'FENCING', 'FENCED'].includes(reservation.phase)) return reservation.phase
  if (reservation.phase !== 'FENCED' && reservation.expiresAt <= context.time) return 'EXPIRED'
  if (reservation.storeId !== context.snapshot.data.store_id || reservation.revision !== context.snapshot.data.revision) return 'STALE'
  if (reservation.coupons.some(coupon => {
    const source = [...context.snapshot.data.rules, ...context.snapshot.data.offers, ...context.snapshot.data.promotion_profile?.promotions ?? []].find(item => item.id === coupon.promotionId)
    if (source && 'type' in source && source.type === 'NEXT_ORDER') {
      return !coupon.benefit || promotionFingerprint(source) !== promotionFingerprint(coupon.benefit)
    }
    return !source || !supportedCouponParent(source) || !source.requires_redemption || source.status !== 'DRAFT' || !coupon.benefit
      || promotionFingerprint(source) !== promotionFingerprint(coupon.benefit)
  })) return 'STALE'
  return 'VALID'
}

export function withCouponAuthorization(
  context: EvaluationContext, reservation: CouponReservation, owner: string
): EvaluationContext {
  if (couponAuthorizationState(context, reservation, owner) !== 'VALID') {
    throw new ManagementError(409, 'Coupons expired or the cart configuration changed. Apply the coupons again.')
  }
  const benefits = reservation.coupons.map(coupon => {
    const source = [...context.snapshot.data.rules, ...context.snapshot.data.offers, ...context.snapshot.data.promotion_profile?.promotions ?? []].find(item => item.id === coupon.promotionId)
    if (source && 'type' in source && source.type === 'NEXT_ORDER') {
      if (!coupon.benefit || promotionFingerprint(source) !== promotionFingerprint(coupon.benefit)) {
        throw new ManagementError(409, 'A coupon promotion changed. Apply the coupons again.')
      }
      return source
    }
    if (!source || !supportedCouponParent(source) || !source.requires_redemption || source.status !== 'DRAFT' || !coupon.benefit
      || promotionFingerprint(source) !== promotionFingerprint(coupon.benefit)) {
      throw new ManagementError(409, 'A coupon promotion changed. Apply the coupons again.')
    }
    return source
  })
  const authorizedPromotionIds = new Set(benefits.map(benefit => benefit.id))
  const rules = context.snapshot.data.rules.map(rule => authorizedPromotionIds.has(rule.id) ? { ...rule, status: 'ACTIVE' as const } : rule)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
  const offers = context.snapshot.data.offers.map(offer => authorizedPromotionIds.has(offer.id) ? { ...offer, status: 'ACTIVE' as const } : offer)
  const offersBySku = new Map<string, readonly PricingOffer[]>(context.snapshot.offersBySku)
  for (const benefit of benefits) {
    if ('kind' in benefit || 'benefit' in benefit) continue
    if (benefit.type !== 'BOGO' && benefit.type !== 'NEXT_ORDER') throw new ManagementError(409, 'This coupon benefit is not supported.')
    for (const sku of benefit.skus) offersBySku.set(sku, (offersBySku.get(sku) ?? [])
      .map(offer => offer.id === benefit.id ? { ...offer, status: 'ACTIVE' } : offer))
  }
  return {
    ...context, authorizedPromotionIds,
    snapshot: { ...context.snapshot, data: { ...context.snapshot.data, rules, offers }, offersBySku }
  }
}
