import type { Snapshot, Rule } from '../types/rules'
import { bogoSummary, gwpGiftSkus, gwpSummary, nextOrderSummary, type PricingOffer } from '../types/offers'
import { isRuleActive } from '../engine/staging-evaluator'

/**
 * Active promotions for storefront marketing (banners, landing pages, badges). Read-only and public: only
 * automatic promotions are listed; coupon-only promotions and promotions aimed at individual customers are
 * never exposed.
 */
export type PromotionType = 'PERCENT_OFF' | 'AMOUNT_OFF' | 'SPEND_MORE_SAVE_MORE' | 'BUY_X_GET_Y' | 'FREE_SHIPPING' | 'CATALOG_PRICE'
export type PromotionScope = 'CART' | 'CATALOG' | 'SHIPPING'

export interface StorefrontPromotion {
  id: string
  name: string
  type: PromotionType
  scope: PromotionScope
  summary: string
  value: number | null
  minimumSubtotal: number | null
  /** Most the promotion takes off one order. */
  maximumDiscount: number | null
  /** Spend per step for every-$X promotions. */
  stepAmount: number | null
  currency: string
  startsAt: string | null
  endsAt: string | null
  appliesToAllProducts: boolean
  skus: string[]
  categoryIds: string[]
  rewardSkus: string[]
  customerGroupIds: string[]
  priority: number
}

/** The catalog price rule fields this feed reads. */
export interface CatalogRuleSource {
  rule_id: number; name: string; is_active: number; website_ids: number[]; customer_group_ids: number[]
  simple_action: string; discount_amount: number; sort_order: number; from_date: string; to_date: string
  condition: { aggregator?: string; match?: boolean; conditions?: { attribute_code?: string; operator?: string; value?: string; conditions?: unknown[] }[] }
}

export interface PromotionFilters {
  customerGroupId?: string
  sku?: string
  categoryId?: string
  types?: readonly PromotionType[]
}

const list = (value?: string) => (value ?? '').split(',').map(item => item.trim()).filter(Boolean)

function money(value: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value)
}

function fromRule(rule: Rule, currency: string): StorefrontPromotion | null {
  // Individual-customer targeting is personal; such promotions are listed only through their customer groups.
  if (rule.customer_ids.length && !rule.customer_groups.length) return null
  const minimum = rule.minimum_subtotal > 0 ? rule.minimum_subtotal : null
  const over = minimum ? ` on orders of ${money(minimum, currency)} or more` : ''
  const type: PromotionType = rule.kind === 'MILESTONE' || rule.kind === 'STEP' ? 'SPEND_MORE_SAVE_MORE'
    : rule.kind === 'PERCENT' || (rule.kind === 'PRODUCT_SET' && rule.set_discount_type === 'PERCENT') ? 'PERCENT_OFF'
      : 'AMOUNT_OFF'
  const cap = rule.maximum_discount === undefined ? '' : `, up to ${money(rule.maximum_discount, currency)}`
  const summary = rule.kind === 'MILESTONE'
    ? rule.milestones.map(step => `Spend ${money(step.threshold, currency)}, save ${money(step.discount, currency)}`).join('; ')
    : rule.kind === 'STEP' ? `${money(rule.value, currency)} off every ${money(rule.step_amount ?? 0, currency)} spent${cap}${over}`
      : rule.kind === 'QUANTITY_TIERS'
        ? [...rule.quantity_tiers ?? []].sort((a, b) => a.minimum - b.minimum)
          .map(tier => `Buy ${tier.minimum}+, save ${tier.discount_type === 'PERCENT' ? `${tier.value}%` : money(tier.value, currency)}`).join('; ') + over
        : rule.kind === 'PRODUCT_SET'
          ? `${(rule.set_items ?? []).map(item => `${item.quantity > 1 ? `${item.quantity} × ` : ''}${item.sku}`).join(' + ')} ${rule.set_discount_type === 'SET_PRICE' ? `for ${money(rule.value, currency)}` : `${rule.value}% off`}${over}`
          : rule.kind === 'GROUP_PRICE'
            ? `Any ${rule.group_size ?? 2} for ${money(rule.value, currency)}${over}`
            : `${rule.kind === 'PERCENT' ? `${rule.value}%` : money(rule.value, currency)} off${cap}${over}`
  const skus = rule.kind === 'PRODUCT_SET' ? (rule.set_items ?? []).map(item => item.sku) : [...rule.skus]
  return {
    id: rule.id, name: rule.description, type, scope: 'CART', summary,
    value: rule.kind === 'MILESTONE' || rule.kind === 'QUANTITY_TIERS' ? null : rule.value, minimumSubtotal: minimum, currency,
    maximumDiscount: rule.maximum_discount ?? null, stepAmount: rule.step_amount ?? null,
    startsAt: rule.valid_from, endsAt: rule.valid_to,
    appliesToAllProducts: !skus.length && !rule.category_ids.length,
    skus, categoryIds: [...rule.category_ids], rewardSkus: [],
    customerGroupIds: [...rule.customer_groups], priority: rule.priority
  }
}

function fromOffer(offer: PricingOffer, currency: string): StorefrontPromotion | null {
  const base = {
    id: offer.id, name: offer.description, currency, startsAt: offer.valid_from, endsAt: offer.valid_to,
    customerGroupIds: [], priority: offer.priority, rewardSkus: [] as string[], categoryIds: [] as string[],
    maximumDiscount: null, stepAmount: null
  }
  if (offer.type === 'FREE_SHIPPING') {
    return {
      ...base, type: 'FREE_SHIPPING', scope: 'SHIPPING', value: null, minimumSubtotal: offer.minimum_subtotal,
      summary: `Free shipping on orders of ${money(offer.minimum_subtotal, currency)} or more`,
      appliesToAllProducts: true, skus: []
    }
  }
  if (offer.type === 'BOGO') {
    return {
      ...base, type: 'BUY_X_GET_Y', scope: 'CART', value: offer.reward_amount ?? offer.reward_percent ?? 100, minimumSubtotal: null,
      maximumDiscount: offer.maximum_discount ?? null,
      summary: bogoSummary(offer, value => money(value, currency), offer.reward_skus ? `reward item${offer.free === 1 ? '' : 's'}` : undefined),
      appliesToAllProducts: false, skus: [...offer.skus], rewardSkus: [...offer.reward_skus ?? []]
    }
  }
  if (offer.type === 'NEXT_ORDER') {
    return {
      ...base, type: offer.reward_type === 'PERCENT' ? 'PERCENT_OFF' : 'AMOUNT_OFF', scope: 'CART',
      value: offer.reward_value, minimumSubtotal: offer.minimum_subtotal > 0 ? offer.minimum_subtotal : null,
      summary: nextOrderSummary(offer, value => money(value, currency)),
      appliesToAllProducts: !offer.skus.length, skus: [...offer.skus]
    }
  }
  if (offer.type === 'GWP') {
    const gifts = gwpGiftSkus(offer)
    return {
      ...base, type: 'BUY_X_GET_Y', scope: 'CART', value: 100,
      minimumSubtotal: offer.minimum_subtotal > 0 ? offer.minimum_subtotal : null,
      summary: gwpSummary(offer, value => money(value, currency)),
      appliesToAllProducts: !offer.skus.length, skus: [...offer.skus], rewardSkus: gifts
    }
  }
  return null
}

/** The storefront view of a cart or shipping promotion; null when it is personal or has no shopper-facing form. */
export const storefrontPromotion = (promotion: Rule | PricingOffer, currency: string): StorefrontPromotion | null =>
  'kind' in promotion ? fromRule(promotion, currency) : fromOffer(promotion, currency)

/** Catalog price rules are listed with their product targeting when it is a plain SKU/category list. */
function fromCatalogRule(rule: CatalogRuleSource, websiteId: number, currency: string, today: string): StorefrontPromotion | null {
  if (!rule.is_active || !rule.website_ids.includes(websiteId)) return null
  const from = rule.from_date?.slice(0, 10) ?? ''
  const to = rule.to_date?.slice(0, 10) ?? ''
  if (from && today < from || to && today > to) return null
  const conditions = rule.condition.conditions ?? []
  const simple = rule.condition.aggregator !== 'any' && rule.condition.match !== false
    && conditions.every(item => !item.conditions && (item.operator === '()' || item.operator === '==')
      && (item.attribute_code === 'sku' || item.attribute_code === 'category_ids'))
  const skus = simple ? conditions.filter(item => item.attribute_code === 'sku').flatMap(item => list(item.value)) : []
  const categoryIds = simple ? conditions.filter(item => item.attribute_code === 'category_ids').flatMap(item => list(item.value)) : []
  const amount = rule.simple_action.endsWith('percent') ? `${rule.discount_amount}%` : money(rule.discount_amount, currency)
  return {
    id: `catalog:${rule.rule_id}`, name: rule.name, type: 'CATALOG_PRICE', scope: 'CATALOG',
    summary: rule.simple_action.startsWith('to_') ? `Now ${amount}${rule.simple_action === 'to_percent' ? ' of the regular price' : ''}` : `${amount} off`,
    value: rule.discount_amount, minimumSubtotal: null, maximumDiscount: null, stepAmount: null, currency,
    startsAt: from || null, endsAt: to || null,
    appliesToAllProducts: !conditions.length,
    skus, categoryIds, rewardSkus: [],
    customerGroupIds: rule.customer_group_ids.map(String), priority: rule.sort_order
  }
}

function matches(promotion: StorefrontPromotion, filters: PromotionFilters): boolean {
  if (filters.types?.length && !filters.types.includes(promotion.type)) return false
  if (filters.customerGroupId !== undefined && promotion.customerGroupIds.length
    && !promotion.customerGroupIds.includes(filters.customerGroupId)) return false
  if (filters.sku !== undefined && !promotion.appliesToAllProducts
    && !promotion.skus.includes(filters.sku) && !promotion.rewardSkus.includes(filters.sku)) return false
  if (filters.categoryId !== undefined && !promotion.appliesToAllProducts && !promotion.categoryIds.includes(filters.categoryId)) return false
  return true
}

/** Automatic promotions live at `time`, in priority order (catalog, then cart, then shipping). */
export function activeStorefrontPromotions(
  snapshot: Pick<Snapshot, 'rules' | 'offers' | 'base_currency_code'>, time: number, filters: PromotionFilters = {},
  catalog?: { rules: readonly CatalogRuleSource[]; websiteId: number }
): StorefrontPromotion[] {
  const currency = snapshot.base_currency_code
  const live = <T extends Rule | PricingOffer>(promotion: T) => !promotion.requires_redemption && isRuleActive(promotion, time)
  const today = new Date(time).toISOString().slice(0, 10)
  const scopeOrder: Record<PromotionScope, number> = { CATALOG: 0, CART: 1, SHIPPING: 2 }
  return [
    ...(catalog?.rules ?? []).map(rule => fromCatalogRule(rule, catalog!.websiteId, currency, today)),
    ...snapshot.rules.filter(live).map(rule => fromRule(rule, currency)),
    ...snapshot.offers.filter(live).map(offer => fromOffer(offer, currency))
  ].filter((promotion): promotion is StorefrontPromotion => !!promotion && matches(promotion, filters))
    .sort((a, b) => scopeOrder[a.scope] - scopeOrder[b.scope] || a.priority - b.priority || a.id.localeCompare(b.id))
}
