import { evaluatePromotions } from '../promotion-engine/engine'
import type { PromotionEngineInput } from '../promotion-engine/types'
import type { TotalsPricingInput } from './evaluators'
import type { EvaluationContext } from '../runtime/webhook'
import { productFactsFor } from './product-facts'

/**
 * Builds engine input from the checkout payload. Unit prices are Commerce's own item prices, which already
 * include native catalog price rules; categories and attributes come from the live product lookup.
 */
export function promotionEngineInput(payload: TotalsPricingInput, context: EvaluationContext): PromotionEngineInput {
  const { snapshot, time, checkBudget, authorizedPromotionIds } = context
  const profile = snapshot.effectiveProfile
  return {
    websiteId: profile.websiteId, currency: snapshot.data.base_currency_code, time, checkBudget,
    customerGroup: payload.quote.customer_group_id === undefined ? undefined : String(payload.quote.customer_group_id),
    customerId: payload.quote.customer_id == null || String(payload.quote.customer_id) === '0'
      ? undefined : String(payload.quote.customer_id),
    authorizedPromotionIds,
    legacyRules: snapshot.compiledLegacyRules,
    legacyOffers: snapshot.data.offers,
    allowLegacyStacking: snapshot.legacyStacking,
    allowShippingOverride: snapshot.data.config.stacking_behavior.allow_shipping_discount_override,
    items: payload.shippingAssignment.items.map(item => {
      checkBudget()
      const id = String(item.item_id)
      const facts = productFactsFor(context, item)
      const subscription = context.subscriptions?.get(id)
      return {
        id, sku: item.sku, quantity: item.qty,
        unitPrice: snapshot.money.toMinor(item.base_price),
        categoryIds: [...facts.categoryIds], attributes: { ...facts.attributes },
        ...(subscription ? { subscription } : {})
      }
    })
  }
}

export function promotionEngineTotals(payload: TotalsPricingInput, context: EvaluationContext) {
  return evaluatePromotions(context.snapshot.effectiveProfile, promotionEngineInput(payload, context))
}
