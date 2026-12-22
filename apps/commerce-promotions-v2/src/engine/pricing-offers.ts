import type { PricingOffer } from '../types/offers'
import type { EvaluationContext } from '../runtime/webhook'
import { isRuleActive } from './staging-evaluator'

/** Pricing offers live for a SKU at evaluation time, in priority order. */
export function applicableOffers(sku: string, context: EvaluationContext): PricingOffer[] {
  return (context.snapshot.offersBySku.get(sku) ?? []).filter(offer => {
    context.checkBudget()
    return (!offer.requires_redemption || context.authorizedPromotionIds?.has(offer.id)) && isRuleActive(offer, context.time)
  })
}

/** Free units for a buy-X-get-Y offer on one line. */
export function bogoFreeUnits(quantity: number, buy: number, free: number): number {
  return Math.floor(quantity / (buy + free)) * free
}

type CrossOffer = Extract<PricingOffer, { type: 'BOGO' }> & { reward_skus: string[] }

/** Active cross-product buy-X-get-Y offers whose qualifying products are in the cart, in priority order. */
export function crossOffers(items: readonly { sku: string }[], context: EvaluationContext): CrossOffer[] {
  const offers = new Map<string, CrossOffer>()
  for (const item of items) {
    for (const offer of applicableOffers(item.sku, context)) {
      if (offer.type === 'BOGO' && offer.reward_skus) offers.set(offer.id, offer as CrossOffer)
    }
  }
  return [...offers.values()].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
}
