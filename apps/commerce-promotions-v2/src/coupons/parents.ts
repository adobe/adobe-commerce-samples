import type { PromotionProfile, EnginePromotion } from '../promotion-engine/types'
import type { Rule } from '../types/rules'
import type { PricingOffer } from '../types/offers'

type CouponParent = Rule | PricingOffer | EnginePromotion

export function supportedCouponParent(parent: CouponParent) {
  return !('benefit' in parent) || parent.scope === 'CART'
}

function localDate(time: number, profile?: PromotionProfile) {
  const timeZone = profile?.websites.find(website => website.id === profile.websiteId)?.timeZone ?? 'UTC'
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(time)
  const part = (type: string) => parts.find(value => value.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function couponParentTiming(parent: CouponParent, time: number, profile?: PromotionProfile) {
  const from = parent.valid_from
  const to = parent.valid_to
  const canonical = 'benefit' in parent
  const scheduled = !!from && (canonical && from.length === 10
    ? localDate(time, profile) < from : time < Date.parse(from))
  const expired = !!to && (canonical && to.length === 10
    ? localDate(time, profile) > to : time >= Date.parse(to))
  return { scheduled, expired, expiresAt: to && to.length !== 10 ? Date.parse(to) : Infinity }
}

export function couponPoolOutlivesParent(expiresAt: string, parent: CouponParent, profile?: PromotionProfile) {
  if (!parent.valid_to) return false
  // Promotion Engine local end dates include the entire final website-local day.
  return 'benefit' in parent && parent.valid_to.length === 10
    ? localDate(Date.parse(expiresAt) - 1, profile) > parent.valid_to
    : Date.parse(expiresAt) > Date.parse(parent.valid_to)
}
