import type { CompiledSnapshot } from '../cache/compile-snapshot'
import { evaluateTotalsDetailed } from '../engine/evaluators'
import { productFactsFor, type ProductFactsBySku } from '../engine/product-facts'
import { matchesCustomer, matchesLine, ruleSelectors } from '../engine/rule-selectors'
import { isRuleActive } from '../engine/staging-evaluator'
import { AppError } from '../errors'
import { bogoSummary, gwpGiftSkus, type PricingOffer } from '../types/offers'
import type { Rule } from '../types/rules'
import { totalsSchema } from '../types/webhooks'
import { storefrontPromotion, type StorefrontPromotion } from './active-promotions'

export interface ApproachingCartLine { sku: string; quantity: number; price: number }
export interface ApproachingPromotion {
  promotion: StorefrontPromotion
  /** Spend still needed, in the store currency; null for item-count promotions. */
  amountNeeded: number | null
  /** Units still to add; null for spend promotions. */
  itemsNeeded: number | null
  /** The product to add, for item-count promotions. */
  sku: string | null
  message: string
}

export const MAX_APPROACHING_LINES = 100
const BUDGET_MS = 100

/** Validates a shopper cart before any lookup. */
export function approachingCart(lines: readonly ApproachingCartLine[]): void {
  if (lines.length > MAX_APPROACHING_LINES) throw new AppError('APPROACHING_CART_TOO_LARGE', `Send at most ${MAX_APPROACHING_LINES} cart lines.`, { status: 400 })
  if (lines.some(line => !line.sku || !Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 1_000_000
    || !Number.isFinite(line.price) || line.price < 0 || line.price > 1_000_000_000)) {
    throw new AppError('APPROACHING_CART_INVALID', 'Each cart line needs a SKU, a positive quantity and a non-negative price.', { status: 400 })
  }
}

/**
 * Promotions the shopper is close to earning, closest first: spend thresholds ("Spend $23.50 more for free
 * shipping"), the next every-$X step, and item counts for buy-X-get-Y. The cart is priced by the checkout
 * engine itself, so amounts match checkout. Promotions already earned, coupon-only, individually targeted
 * or not applicable to this cart are never listed.
 */
export function approachingPromotions(
  snapshot: CompiledSnapshot, lines: readonly ApproachingCartLine[], options: {
    time: number; customerGroupId?: string; products?: ProductFactsBySku
  }
): ApproachingPromotion[] {
  approachingCart(lines)
  const config = snapshot.data.config
  if (!lines.length || !config.general.enabled || config.general.execution_mode !== 'ACTIVE_ENFORCEMENT') return []
  const { money } = snapshot
  const currency = snapshot.data.base_currency_code
  const group = options.customerGroupId ?? '0'
  const items = lines.map((line, index) => {
    const row = money.fromMinor(money.toMinor(line.price, line.quantity))
    return { item_id: String(index + 1), sku: line.sku, qty: line.quantity, price: line.price, base_price: line.price, row_total: row, base_row_total: row }
  })
  const subtotalMinor = items.reduce((sum, item) => sum + money.toMinor(item.base_row_total), 0)
  const subtotal = money.fromMinor(subtotalMinor)
  const started = performance.now()
  const context = {
    snapshot, time: options.time, ...options.products ? { products: options.products } : {},
    checkBudget: () => { if (performance.now() - started > BUDGET_MS) throw new AppError('APPROACHING_BUDGET_EXCEEDED', 'The cart is too complex to evaluate.', { status: 400 }) }
  }
  const evaluated = evaluateTotalsDetailed(totalsSchema.parse({
    quote: { entity_id: 1, store_id: snapshot.storeViewId ?? snapshot.data.store_id, base_currency_code: currency, customer_group_id: group },
    total: { subtotal, base_subtotal: subtotal, base_shipping_amount: 0 },
    shippingAssignment: { items }
  }), context)
  const applied = new Map<string, number>()
  for (const value of evaluated.applied) applied.set(value.id, (applied.get(value.id) ?? 0) + value.discount)
  const afterDiscountMinor = subtotalMinor - [...applied.values()].reduce((sum, value) => sum + value, 0)
  const format = (minor: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(money.fromMinor(minor))
  const capped = (promotion: { id: string; maximum_discount?: number }) =>
    promotion.maximum_discount !== undefined && (applied.get(promotion.id) ?? 0) >= money.toMinor(promotion.maximum_discount)
  const facts = items.map(item => ({ item, categoryIds: productFactsFor(context, item).categoryIds }))
  const live = (promotion: Rule | PricingOffer) => !promotion.requires_redemption && isRuleActive(promotion, options.time)
  const results: ApproachingPromotion[] = []
  const add = (source: Rule | PricingOffer, needed: Omit<ApproachingPromotion, 'promotion'>) => {
    const promotion = storefrontPromotion(source, currency)
    if (promotion) results.push({ promotion, ...needed })
  }
  const spend = (minor: number, message: string) => ({ amountNeeded: money.fromMinor(minor), itemsNeeded: null, sku: null, message })

  for (const rule of snapshot.data.rules) {
    context.checkBudget()
    if (!live(rule) || rule.scope === 'SHIPPING' || capped(rule) || (rule.kind !== 'MILESTONE' && rule.kind !== 'QUANTITY_TIERS' && rule.kind !== 'PRODUCT_SET' && rule.kind !== 'GROUP_PRICE' && !rule.value)) continue
    const selectors = ruleSelectors(rule)
    if (!matchesCustomer(selectors, group, undefined) || (rule.customer_ids.length && !rule.customer_groups.length)) continue
    if (rule.kind === 'PRODUCT_SET') {
      const setItems = rule.set_items ?? []
      const inCart = new Map<string, number>()
      for (const line of items) inCart.set(line.sku, (inCart.get(line.sku) ?? 0) + line.qty)
      if (!setItems.some(item => (inCart.get(item.sku) ?? 0) > 0)) continue
      const completeSets = Math.min(...setItems.map(item => Math.floor((inCart.get(item.sku) ?? 0) / item.quantity)))
      if (rule.set_limit !== undefined && completeSets >= rule.set_limit) continue
      const missing = setItems
        .map(item => ({ sku: item.sku, needed: Math.ceil((completeSets + 1) * item.quantity - (inCart.get(item.sku) ?? 0)) }))
        .filter(item => item.needed > 0)
      if (missing.length) {
        const first = missing[0]!
        add(rule, {
          amountNeeded: null, itemsNeeded: missing.reduce((sum, item) => sum + item.needed, 0),
          sku: first.sku, message: `Add ${first.needed > 1 ? `${first.needed} × ` : ''}${first.sku} to complete the set`
        })
      }
      continue
    }
    const eligible = facts.filter(line => matchesLine(selectors, line.item.sku, line.categoryIds))
    if (!eligible.length) continue
    const eligibleProducts = selectors.targeted ? ' on eligible products' : ''
    const benefit = rule.kind === 'PERCENT' ? `${rule.value}% off`
      : rule.kind === 'MILESTONE' ? `${format(money.toMinor(lowestTier(rule)?.discount ?? 0))} off`
        : rule.kind === 'QUANTITY_TIERS' ? `${format(money.toMinor(rule.quantity_tiers?.[0]?.value ?? 0))} off`
          : `${format(money.toMinor(rule.value))} off`
    const minimum = money.toMinor(rule.minimum_subtotal)
    if (subtotalMinor < minimum) {
      add(rule, spend(minimum - subtotalMinor, `Spend ${format(minimum - subtotalMinor)} more to get ${benefit}`))
      continue
    }
    if (rule.kind === 'QUANTITY_TIERS') {
      const sortedTiers = [...rule.quantity_tiers ?? []].sort((a, b) => a.minimum - b.minimum)
      const label = (tier: NonNullable<Rule['quantity_tiers']>[number]) =>
        tier.discount_type === 'PERCENT' ? `${tier.value}% off` : `${format(money.toMinor(tier.value))} off each`
      if ((rule.tier_aggregation ?? 'TARGET') === 'LINE') {
        const closest = eligible.map(line => {
          const next = sortedTiers.find(tier => tier.minimum > line.item.qty)
          return next ? { sku: line.item.sku, needed: Math.ceil(next.minimum - line.item.qty), next } : undefined
        }).filter((entry): entry is NonNullable<typeof entry> => !!entry)
          .sort((a, b) => a.needed - b.needed || a.sku.localeCompare(b.sku))[0]
        if (closest) {
          add(rule, { amountNeeded: null, itemsNeeded: closest.needed, sku: closest.sku, message: `Add ${closest.needed} more to reach ${label(closest.next)}` })
        }
      } else {
        const totalQty = eligible.reduce((sum, line) => sum + line.item.qty, 0)
        const next = sortedTiers.find(tier => tier.minimum > totalQty)
        if (next) {
          const needed = Math.ceil(next.minimum - totalQty)
          add(rule, { amountNeeded: null, itemsNeeded: needed, sku: eligible[0]!.item.sku, message: `Add ${needed} more to reach ${label(next)}` })
        }
      }
    } else if (rule.kind === 'GROUP_PRICE') {
      const size = rule.group_size ?? 2
      const totalQty = eligible.reduce((sum, line) => sum + line.item.qty, 0)
      const groups = Math.floor(totalQty / size)
      if (rule.group_limit !== undefined && groups >= rule.group_limit) continue
      const needed = Math.ceil(size - totalQty % size)
      add(rule, {
        amountNeeded: null, itemsNeeded: needed, sku: eligible[0]!.item.sku,
        message: `Add ${needed} more eligible item${needed === 1 ? '' : 's'} to get any ${size} for ${format(money.toMinor(rule.value))}`
      })
    } else if (rule.kind === 'MILESTONE') {
      const next = rule.milestones.filter(tier => money.toMinor(tier.threshold) > subtotalMinor).sort((a, b) => a.threshold - b.threshold)[0]
      if (next) {
        const needed = money.toMinor(next.threshold) - subtotalMinor
        add(rule, spend(needed, `Spend ${format(needed)} more to save ${format(money.toMinor(next.discount))}`))
      }
    } else if (rule.kind === 'STEP' && rule.step_amount) {
      const basis = evaluated.bases?.get(rule.id)
        ?? eligible.reduce((sum, line) => sum + money.toMinor(line.item.base_row_total), 0)
      const step = money.toMinor(rule.step_amount)
      const needed = step - basis % step
      add(rule, spend(needed, `Spend ${format(needed)} more${eligibleProducts} ${applied.has(rule.id) ? 'for another' : 'to get'} ${format(money.toMinor(rule.value))} off`))
    }
  }

  for (const offer of snapshot.data.offers) {
    context.checkBudget()
    if (!live(offer)) continue
    if (offer.type === 'FREE_SHIPPING') {
      const needed = money.toMinor(offer.minimum_subtotal) - afterDiscountMinor
      if (needed > 0) add(offer, spend(needed, `Spend ${format(needed)} more for free shipping`))
      continue
    }
    if (offer.type === 'GWP') {
      const gifts = new Set(gwpGiftSkus(offer))
      const giftList = gwpGiftSkus(offer)
      const qualifyingSet = offer.skus.length ? new Set(offer.skus) : undefined
      const nonGift = lines.filter(line => !gifts.has(line.sku) && (!qualifyingSet || qualifyingSet.has(line.sku)))
      if (offer.skus.length && !nonGift.length) continue
      const nonGiftQty = nonGift.reduce((sum, line) => sum + line.quantity, 0)
      const nonGiftMinor = nonGift.reduce((sum, line) => sum + money.toMinor(line.price, line.quantity), 0)
      const minMinor = money.toMinor(offer.minimum_subtotal)
      if (nonGiftQty < offer.buy_quantity) {
        const needed = Math.ceil(offer.buy_quantity - nonGiftQty)
        add(offer, {
          amountNeeded: null, itemsNeeded: needed, sku: nonGift[0]?.sku ?? offer.skus[0] ?? giftList[0]!,
          message: `Add ${needed} more qualifying item${needed === 1 ? '' : 's'} to get a free gift`
        })
      } else if (nonGiftMinor < minMinor) {
        const needed = minMinor - nonGiftMinor
        add(offer, spend(needed, `Spend ${format(needed)} more to get a free gift`))
      } else {
        const inCart = lines.filter(line => gifts.has(line.sku)).reduce((sum, line) => sum + line.quantity, 0)
        if (inCart < offer.gift_quantity) {
          const missing = Math.ceil(offer.gift_quantity - inCart)
          add(offer, {
            amountNeeded: null, itemsNeeded: missing, sku: giftList[0]!,
            message: giftList.length > 1
              ? 'You earned a free bonus gift — choose one for your cart'
              : `Add ${missing} free gift (${giftList[0]}) to your cart`
          })
        }
      }
      continue
    }
    if (offer.type !== 'BOGO' || capped(offer)) continue
    const reward = bogoSummary({ ...offer, maximum_rewards: undefined, maximum_discount: undefined, pool_across_products: undefined }, value => format(money.toMinor(value)))
      .replace(/^Buy \d+, get /, '')
    const qualifying = new Set(offer.skus)
    if (offer.reward_skus) {
      const rewards = new Set(offer.reward_skus)
      const bought = lines.filter(line => qualifying.has(line.sku)).reduce((sum, line) => sum + line.quantity, 0)
      if (!bought) continue
      const limit = offer.maximum_rewards ?? Infinity
      const earned = Math.min(Math.floor(bought / offer.buy) * offer.free, limit)
      const inCart = lines.filter(line => rewards.has(line.sku)).reduce((sum, line) => sum + line.quantity, 0)
      if (earned > inCart) {
        const missing = Math.ceil(earned - inCart)
        add(offer, { amountNeeded: null, itemsNeeded: missing, sku: offer.reward_skus[0]!,
          message: `Add ${missing} reward item${missing === 1 ? '' : 's'} to your cart to get ${missing === 1 ? 'it' : 'them'} ${reward.replace(/^\d+ /, '')}` })
      } else if (earned < limit) {
        const needed = Math.ceil(offer.buy - bought % offer.buy)
        add(offer, { amountNeeded: null, itemsNeeded: needed, sku: offer.skus.find(sku => lines.some(line => line.sku === sku)) ?? offer.skus[0]!,
          message: `Add ${needed} more qualifying item${needed === 1 ? '' : 's'} to get ${offer.free} reward item${offer.free === 1 ? '' : 's'} ${reward.replace(/^\d+ /, '')}` })
      }
      continue
    }
    const setSize = offer.buy + offer.free
    if (offer.pool_across_products) {
      const bought = lines.filter(line => qualifying.has(line.sku)).reduce((sum, line) => sum + line.quantity, 0)
      if (!bought) continue
      const earned = Math.floor(bought / setSize) * offer.free
      if (earned >= (offer.maximum_rewards ?? Infinity)) continue
      const needed = Math.ceil(setSize - bought % setSize)
      const which = offer.selection === 'MOST_EXPENSIVE' ? 'most expensive' : 'cheapest'
      add(offer, {
        amountNeeded: null, itemsNeeded: needed,
        sku: offer.skus.find(sku => lines.some(line => line.sku === sku)) ?? offer.skus[0]!,
        message: `Add ${needed} more eligible item${needed === 1 ? '' : 's'} to get the ${which} ${reward.replace(/^\d+ /, '')}`
      })
      continue
    }
    const free = lines.filter(line => qualifying.has(line.sku)).reduce((sum, line) => sum + Math.floor(line.quantity / setSize) * offer.free, 0)
    if (free >= (offer.maximum_rewards ?? Infinity)) continue
    const closest = lines.filter(line => qualifying.has(line.sku) && isSameProductOffer(snapshot, line.sku, offer, options.time))
      .map(line => ({ sku: line.sku, needed: Math.ceil(setSize - line.quantity % setSize) }))
      .sort((a, b) => a.needed - b.needed || a.sku.localeCompare(b.sku))[0]
    if (closest) {
      add(offer, { amountNeeded: null, itemsNeeded: closest.needed, sku: closest.sku,
        message: `Add ${closest.needed} more to get ${reward}` })
    }
  }
  return results.sort((a, b) => (a.amountNeeded === null ? 1 : 0) - (b.amountNeeded === null ? 1 : 0)
    || (a.amountNeeded ?? 0) - (b.amountNeeded ?? 0) || (a.itemsNeeded ?? 0) - (b.itemsNeeded ?? 0)
    || a.promotion.priority - b.promotion.priority || a.promotion.id.localeCompare(b.promotion.id))
}

const lowestTier = (rule: Rule) => [...rule.milestones].sort((a, b) => a.threshold - b.threshold)[0]

/** Checkout gives a line only its first same-product offer by priority; others never apply to it. */
function isSameProductOffer(snapshot: CompiledSnapshot, sku: string, offer: PricingOffer, time: number): boolean {
  const first = (snapshot.offersBySku.get(sku) ?? [])
    .find(value => value.type === 'BOGO' && !value.reward_skus && !value.requires_redemption && isRuleActive(value, time))
  return first?.id === offer.id
}
