import type { TotalsExecutePayload } from '../types/webhooks'
import type { EvaluationContext } from '../runtime/webhook'
import { productFactsFor } from '../engine/product-facts'
import type { CouponEntitlement } from '../types/redemption'
import { evaluateTotalsDetailed } from '../engine/evaluators'
import { matchesCustomer, matchesLine, ruleSelectors } from '../engine/rule-selectors'
import { promotionEngineInput } from '../engine/promotion-engine-adapter'
import { evaluatePromotions } from '../promotion-engine/engine'
import { CouponError } from './errors'

export function evaluateTrustedCouponCart(
  payload: TotalsExecutePayload, context: EvaluationContext, segmentIds?: readonly string[]
): { applied: readonly { id: string }[] } {
  const profile = context.snapshot.data.promotion_profile
  if (profile?.enabled) {
    if (segmentIds === undefined && profile.promotions.some(promotion =>
      context.authorizedPromotionIds?.has(promotion.id) && promotion.customer?.segmentIds?.length)) {
      throw new CouponError(503, 'COUPON_SEGMENTS_UNVERIFIED', 'Verify the native customer segments before reconciling these coupons.')
    }
    if (segmentIds !== undefined) {
      return evaluatePromotions(profile, { ...promotionEngineInput(payload, context), segmentIds })
    }
  }
  return evaluateTotalsDetailed(payload, context)
}

/** Zero-value tagging is eligibility, not permission to fabricate savings. */
export function evaluateCouponEligibility(
  payload: TotalsExecutePayload, context: EvaluationContext, coupons: readonly CouponEntitlement[],
  evaluated: { applied: readonly { id: string }[] } = evaluateTotalsDetailed(payload, context)
) {
  return coupons.every(coupon => {
    if (evaluated.applied.some(item => item.id === coupon.promotionId)) return true
    const rule = context.snapshot.data.rules.find(item => item.id === coupon.promotionId)
    const selectors = rule && ruleSelectors(rule)
    if (!rule || !selectors || !rule.requires_redemption || !context.authorizedPromotionIds?.has(rule.id)
      || rule.kind === 'MILESTONE' || rule.kind === 'STEP' || rule.value !== 0 || rule.scope === 'SHIPPING'
      || rule.status !== 'ACTIVE' || Date.parse(rule.valid_from) > context.time || Date.parse(rule.valid_to) <= context.time
      || context.snapshot.money.toMinor(payload.total.base_subtotal) < context.snapshot.money.toMinor(rule.minimum_subtotal)
      || !matchesCustomer(selectors, String(payload.quote.customer_group_id ?? ''), String(payload.quote.customer_id ?? ''))) return false
    return payload.shippingAssignment.items.some(item =>
      matchesLine(selectors, item.sku, productFactsFor(context, item).categoryIds))
  })
}
