import * as z from 'zod'
import { snapshotSchema } from '../../src/types/rules'
import type { ManagerState } from '../../src/types/management'
import { totalsSchema } from '../../src/types/webhooks'
import { compileSnapshot, snapshotForStoreView } from '../../src/cache/compile-snapshot'
import { evaluateTotalsDetailed } from '../../src/engine/evaluators'
import { moneyFor } from '../../src/engine/money'
import { isRuleActive } from '../../src/engine/staging-evaluator'
import { matchesCustomer, matchesLine, ruleSelectors } from '../../src/engine/rule-selectors'
import { activeStorefrontPromotions, type StorefrontPromotion } from '../../src/storefront/active-promotions'
import { approachingPromotions, type ApproachingPromotion } from '../../src/storefront/approaching-promotions'
import type { Rule } from '../../src/types/rules'
import { bogoSummary, gwpGiftSkus, nextOrderSummary, type PricingOffer } from '../../src/types/offers'
import { requestManagement, type ConnectionSettings } from './management'
import { valueFor } from '../../src/utils'

const scalar = z.union([z.string(), z.number(), z.boolean()])
const previewProductsSchema = z.object({
  products: z.array(z.object({
    sku: z.string(), name: z.string(), price: z.number().finite().nonnegative(), currency: z.string(),
    categoryIds: z.array(z.string()), attributes: z.record(z.string(), scalar)
  })),
  missing: z.array(z.string())
})
export type PreviewProducts = z.infer<typeof previewProductsSchema>

export interface PreviewLineInput {
  sku: string
  parentSku?: string
  quantity: number
}

/** Commerce's live price, categories and attributes for the chosen SKUs. Nothing is stored. */
export async function loadPreviewProducts(
  settings: ConnectionSettings, items: readonly (string | { sku: string; parentSku?: string })[], customerGroup: string
): Promise<PreviewProducts> {
  const normalized = items.map(item => typeof item === 'string' ? { sku: item } : { sku: item.sku, ...(item.parentSku ? { parentSku: item.parentSku } : {}) })
  const payload = normalized.some(item => item.parentSku)
    ? { operation: 'previewProducts', items: normalized, customerGroup }
    : { operation: 'previewProducts', skus: normalized.map(item => item.sku), customerGroup }
  return previewProductsSchema.parse(await requestManagement(settings, payload))
}

/** Validates preview inputs before any Commerce lookup. */
export function previewLines(lines: PreviewLineInput[], customerGroup: string, customerId: string) {
  if (!lines.length || lines.length > 50) throw new Error('Choose between 1 and 50 products.')
  if (lines.some(line => !line.sku)) throw new Error('Choose a product (and variant for configurable products) for every line.')
  if (new Set(lines.map(line => line.sku)).size !== lines.length) throw new Error('Combine quantities for duplicate products.')
  if (lines.some(line => !Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 1000000)) throw new Error('Enter a valid positive quantity.')
  if (!/^(?:0|[1-9]\d*)$/.test(customerGroup) || customerId && !/^[1-9]\d*$/.test(customerId)) {
    throw new Error('Use numeric Commerce customer identifiers.')
  }
}

/**
 * Evaluates the saved workspace against a cart built from Commerce's live prices, exactly as the checkout
 * webhook would receive it. Commerce's catalog price rules are already in those prices.
 */
export function previewPromotions(
  state: ManagerState, time: string, lines: PreviewLineInput[],
  customerGroup: string, customerId: string, live: PreviewProducts, storeViewId = state.storeId
) {
  const timestamp = Date.parse(time)
  if (!Number.isFinite(timestamp)) throw new Error('Choose a valid preview date and time.')
  previewLines(lines, customerGroup, customerId)
  if (live.missing.length) {
    throw new Error(`Commerce cannot price these as single products: ${live.missing.slice(0, 5).join(', ')}. Choose a simple product SKU or select its configurable parent product.`)
  }
  const products = new Map(live.products.map(product => [product.sku, product]))
  if (live.products.some(product => product.currency !== state.currency)) throw new Error('Commerce returned prices in another currency.')
  const money = moneyFor(state.currency)
  const items = lines.map((line, index) => {
    const product = products.get(line.sku)!
    const row = money.fromMinor(money.toMinor(product.price, line.quantity))
    return {
      item_id: String(index + 1), sku: line.sku, ...(line.parentSku ? { parent_sku: line.parentSku } : {}), qty: line.quantity,
      price: product.price, base_price: product.price, row_total: row, base_row_total: row
    }
  })
  const subtotal = money.fromMinor(items.reduce((sum, item) => sum + money.toMinor(item.base_row_total), 0))
  const stores = state.stores.some(view => view.id === state.storeId && view.currency === state.currency) ? state.stores : undefined
  // Checkout holds back promotions awaiting approval, so the preview must too.
  const awaitingApproval = new Set(state.rules.filter(rule => {
    const approval = valueFor(state.approvals, rule.id)
    return !!approval && !approval.approved
  }).map(rule => rule.id))
  const compiled = compileSnapshot(snapshotSchema.parse({
    revision: `preview:${state.version}`, store_id: state.storeId, base_currency_code: state.currency,
    published_at: new Date(timestamp - 1).toISOString(), expires_at: new Date(timestamp + 86400000).toISOString(),
    rules: state.rules.filter(rule => !awaitingApproval.has(rule.id)), offers: state.offers, config: state.config, ...stores ? { stores } : {}
  }))
  const snapshot = snapshotForStoreView(compiled, storeViewId)
  if (!snapshot) {
    return { subtotal, discount: 0, total: subtotal, promotions: [], explanations: [],
      notice: 'This store view uses another currency, so none of these promotions apply there.' }
  }
  const scopedIds = new Set([...snapshot.data.rules, ...snapshot.data.offers].map(promotion => promotion.id))
  const input = totalsSchema.parse({
    quote: { entity_id: 1, store_id: storeViewId, base_currency_code: state.currency,
      customer_group_id: customerGroup, ...(customerId ? { customer_id: customerId } : {}) },
    total: { subtotal, base_subtotal: subtotal, base_shipping_amount: 0 },
    shippingAssignment: { items }
  })
  if (!state.config.general.enabled || state.config.general.execution_mode !== 'ACTIVE_ENFORCEMENT') {
    return { subtotal, discount: 0, total: subtotal, promotions: [], explanations: [], notice: 'Pricing enforcement is disabled in this workspace.' }
  }
  const started = performance.now()
  const evaluated = evaluateTotalsDetailed(input, {
    snapshot, time: timestamp,
    products: new Map(live.products.map(product => [product.sku, { categoryIds: product.categoryIds, attributes: product.attributes }])),
    checkBudget: () => {
      if (performance.now() - started > 100) throw new Error('This preview exceeded its evaluation budget. Use fewer products.')
    }
  })
  const discount = money.fromMinor(evaluated.applied.reduce((sum, promotion) => sum + promotion.discount, 0))
  const appliedAmounts = new Map<string, number>()
  const lineDiscounts = new Map<string, number>()
  for (const promotion of evaluated.applied) {
    appliedAmounts.set(promotion.id, (appliedAmounts.get(promotion.id) ?? 0) + money.fromMinor(promotion.discount))
    for (const [itemId, amount] of promotion.allocations) {
      lineDiscounts.set(itemId, (lineDiscounts.get(itemId) ?? 0) + amount)
    }
  }
  const cart = { subtotal, afterDiscount: money.fromMinor(money.toMinor(subtotal) - money.toMinor(discount)), customerGroup, customerId, lines: lines.map(line => ({ ...line, categoryIds: products.get(line.sku)!.categoryIds })) }
  const active = activeStorefrontPromotions(snapshot.data, timestamp, { customerGroupId: customerGroup })
  const productsBySku = new Map(live.products.map(product => [product.sku, { categoryIds: product.categoryIds, attributes: product.attributes }]))
  const approaching: ApproachingPromotion[] = approachingPromotions(
    snapshot,
    lines.map((line, index) => ({ sku: line.sku, quantity: line.quantity, price: items[index]!.price })),
    { time: timestamp, customerGroupId: customerGroup, products: productsBySku }
  )
  const storefrontLines = items.map(item => {
    const product = products.get(item.sku)!
    const lineDisc = money.fromMinor(lineDiscounts.get(item.item_id) ?? 0)
    const netTotal = money.fromMinor(Math.max(0, money.toMinor(item.base_row_total) - money.toMinor(lineDisc)))
    const badges = active.filter(promo =>
      promo.scope === 'CART' && (promo.appliesToAllProducts || promo.skus.includes(item.sku)
        || promo.rewardSkus.includes(item.sku) || promo.categoryIds.some(id => product.categoryIds.includes(id)))
    )
    return {
      itemId: item.item_id, sku: item.sku, name: product.name, quantity: item.qty,
      unitPrice: item.price, rowTotal: item.base_row_total, discount: lineDisc, netTotal, badges
    }
  })
  const earnedNextOrder = snapshot.data.offers
    .filter((offer): offer is Extract<PricingOffer, { type: 'NEXT_ORDER' }> =>
      offer.type === 'NEXT_ORDER' && isRuleActive(offer, timestamp)
      && subtotal >= offer.minimum_subtotal
      && (!offer.skus.length || lines.some(line => offer.skus.includes(line.sku))))
    .map(offer => ({
      id: offer.id,
      description: offer.description,
      summary: nextOrderSummary(offer, value => new Intl.NumberFormat(undefined, { style: 'currency', currency: state.currency }).format(value))
    }))
  return {
    subtotal, discount, total: money.fromMinor(money.toMinor(subtotal) - money.toMinor(discount)),
    promotions: evaluated.applied.map(promotion => ({ id: promotion.id, description: promotion.description, amount: money.fromMinor(promotion.discount) })),
    explanations: [...state.rules, ...state.offers].map(promotion => ({
      id: promotion.id, description: promotion.description, applied: appliedAmounts.has(promotion.id),
      reason: awaitingApproval.has(promotion.id) ? 'Awaiting approval: not live while approval is pending'
        : !scopedIds.has(promotion.id) ? 'Not available in this store view'
        : explain(promotion, timestamp, cart, appliedAmounts.get(promotion.id), state.currency,
          evaluated.bases?.has(promotion.id) ? money.fromMinor(evaluated.bases.get(promotion.id)!) : undefined)
    })),
    storefront: { lines: storefrontLines, active, approaching, earnedNextOrder },
    notice: `Uses Commerce prices for this customer group${storeViewId === state.storeId ? '' : ' from the app\'s own store view; prices on this store view\'s website may differ'}. Automatic promotions only; coupons require a real authorized reservation. Taxes and shipping are excluded.`
  }
}

interface PreviewCart {
  subtotal: number; afterDiscount: number; customerGroup: string; customerId: string
  lines: { sku: string; quantity: number; categoryIds: readonly string[] }[]
}

/**
 * Why a promotion did or did not change this preview cart, checked in the order checkout applies them. Uses the
 * engine's own matching so the explanation cannot disagree with the price.
 */
export function explain(
  promotion: Rule | PricingOffer, time: number, cart: PreviewCart, applied: number | undefined, currency: string, basis?: number
): string {
  const format = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value)
  const day = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const cap = 'maximum_discount' in promotion ? promotion.maximum_discount : undefined
  const capped = applied !== undefined && cap !== undefined && Math.abs(applied - cap) < 0.005
  const stepRule = 'kind' in promotion && promotion.kind === 'STEP' ? promotion : undefined
  const step = stepRule && basis !== undefined ? nextStep(stepRule, basis, currency) : undefined
  if (applied !== undefined) {
    return `Applied: ${format(applied)} off${capped ? ` (capped at ${format(cap)})` : ''}`
      + (stepRule && step !== undefined && !capped ? `. Spend ${format(step)} more on eligible products for another ${format(stepRule.value)} off` : '')
  }
  if (promotion.status === 'DRAFT') return promotion.requires_redemption ? 'Needs a coupon; the preview covers automatic promotions only' : 'Draft: not live'
  if (promotion.status === 'ARCHIVED') return 'Archived'
  if (promotion.status === 'EXPIRED') return 'Ended'
  if (!isRuleActive(promotion, time)) {
    return time < Date.parse(promotion.valid_from) ? `Not started: starts ${day(promotion.valid_from)}. Change the preview date to test it.`
      : `Ended ${day(promotion.valid_to)}`
  }
  if ('type' in promotion) {
    if (promotion.type === 'FREE_SHIPPING') {
      return cart.afterDiscount >= promotion.minimum_subtotal
        ? 'Qualifies after discounts: Commerce removes shipping at checkout (shipping is not part of this preview)'
        : `Cart is ${format(promotion.minimum_subtotal - cart.afterDiscount)} below the ${format(promotion.minimum_subtotal)} free-shipping minimum after discounts`
    }
    if (promotion.type === 'NEXT_ORDER') {
      if (promotion.skus.length && !cart.lines.some(line => promotion.skus.includes(line.sku))) {
        return 'No qualifying product in the cart to earn this voucher'
      }
      if (cart.subtotal < promotion.minimum_subtotal) {
        return `Cart is ${format(promotion.minimum_subtotal - cart.subtotal)} below the ${format(promotion.minimum_subtotal)} minimum to earn this voucher`
      }
      return `Qualifies: ${nextOrderSummary(promotion, format)} (no discount on this order)`
    }
    if (promotion.type === 'GWP') {
      const gifts = gwpGiftSkus(promotion)
      const giftSet = new Set(gifts)
      const qualifyingSet = promotion.skus.length ? new Set(promotion.skus) : undefined
      const nonGift = cart.lines.filter(line => !giftSet.has(line.sku) && (!qualifyingSet || qualifyingSet.has(line.sku)))
      if (promotion.skus.length && !nonGift.length) return 'No qualifying product in the cart'
      const nonGiftQty = nonGift.reduce((sum, line) => sum + line.quantity, 0)
      if (nonGiftQty < promotion.buy_quantity) {
        return `Needs ${promotion.buy_quantity} qualifying units; the cart has ${nonGiftQty}`
      }
      if (cart.subtotal < promotion.minimum_subtotal) {
        return `Cart is ${format(promotion.minimum_subtotal - cart.subtotal)} below the ${format(promotion.minimum_subtotal)} minimum`
      }
      if (!cart.lines.some(line => giftSet.has(line.sku))) {
        return gifts.length > 1
          ? `Qualifies: add one of the bonus gifts (${gifts.join(', ')}) to the cart`
          : `Qualifies: add the free gift (${gifts[0]}) to the cart`
      }
    }
    if (promotion.type === 'BOGO') {
      const qualifying = new Set(promotion.skus)
      const bought = cart.lines.filter(line => qualifying.has(line.sku)).reduce((sum, line) => sum + line.quantity, 0)
      if (!bought) return 'No qualifying product in the cart'
      if (promotion.reward_skus) {
        if (bought < promotion.buy) return `Needs ${promotion.buy} qualifying units; the cart has ${bought}`
        const rewards = new Set(promotion.reward_skus)
        if (!cart.lines.some(line => rewards.has(line.sku))) return 'Qualifies, but no reward product is in the cart'
      } else if (promotion.pool_across_products) {
        const setSize = promotion.buy + promotion.free
        if (bought < setSize) {
          const needed = setSize - bought
          const which = promotion.selection === 'MOST_EXPENSIVE' ? 'most expensive' : 'cheapest'
          const reward = bogoSummary({ ...promotion, maximum_rewards: undefined, maximum_discount: undefined, pool_across_products: undefined }, format)
            .replace(/^Buy \d+, get \d+ /, '')
          return `Add ${needed} more eligible item${needed === 1 ? '' : 's'} to get the ${which} ${reward}`
        }
      } else if (bought < promotion.buy + promotion.free) return `Needs ${promotion.buy + promotion.free} units to earn a free one; the cart has ${bought}`
    }
    return 'Conditions met, but no discount resulted; check its priority and stacking in Settings'
  }
  if (promotion.requires_redemption) return 'Needs a coupon; the preview covers automatic promotions only'
  const selectors = ruleSelectors(promotion)
  if (!matchesCustomer(selectors, cart.customerGroup, cart.customerId || undefined)) return 'Not for this customer group or customer'
  if (promotion.kind === 'PRODUCT_SET') {
    const inCart = new Map<string, number>()
    for (const line of cart.lines) inCart.set(line.sku, (inCart.get(line.sku) ?? 0) + line.quantity)
    const missing = (promotion.set_items ?? [])
      .map(item => ({ sku: item.sku, needed: Math.ceil(item.quantity - (inCart.get(item.sku) ?? 0)) }))
      .filter(item => item.needed > 0)
    if (missing.length) {
      const first = missing[0]!
      return `Add ${first.needed > 1 ? `${first.needed} × ` : ''}${first.sku} to complete the set`
    }
    if (cart.subtotal < promotion.minimum_subtotal) {
      return `Cart is ${format(promotion.minimum_subtotal - cart.subtotal)} below the ${format(promotion.minimum_subtotal)} minimum`
    }
    if (promotion.set_discount_type === 'SET_PRICE') {
      return 'Set price is not below the items\' Commerce total, or a higher-priority promotion stopped it'
    }
    return 'Conditions met, but no discount resulted; a higher-priority or exclusive promotion may have stopped it'
  }
  if (!cart.lines.some(line => matchesLine(selectors, line.sku, line.categoryIds))) {
    return promotion.category_ids.length && !promotion.skus.length ? 'No product in the cart is in its categories'
      : promotion.skus.length && !promotion.category_ids.length ? 'None of its products is in the cart'
        : 'No product in the cart matches its products or categories'
  }
  if (cart.subtotal < promotion.minimum_subtotal) {
    return `Cart is ${format(promotion.minimum_subtotal - cart.subtotal)} below the ${format(promotion.minimum_subtotal)} minimum`
  }
  if (promotion.kind === 'QUANTITY_TIERS') {
    const eligibleLines = cart.lines.filter(line => matchesLine(selectors, line.sku, line.categoryIds))
    const current = (promotion.tier_aggregation ?? 'TARGET') === 'LINE'
      ? Math.max(0, ...eligibleLines.map(line => line.quantity))
      : eligibleLines.reduce((sum, line) => sum + line.quantity, 0)
    const next = [...promotion.quantity_tiers ?? []].sort((a, b) => a.minimum - b.minimum).find(tier => tier.minimum > current)
    if (next) {
      const needed = Math.ceil(next.minimum - current)
      const reward = next.discount_type === 'PERCENT' ? `${next.value}% off` : `${format(next.value)} off each`
      return `Add ${needed} more to reach ${reward}`
    }
  }
  if (promotion.kind === 'GROUP_PRICE') {
    const size = promotion.group_size ?? 2
    const eligibleQty = cart.lines.filter(line => matchesLine(selectors, line.sku, line.categoryIds))
      .reduce((sum, line) => sum + line.quantity, 0)
    if (eligibleQty < size) {
      const needed = Math.ceil(size - eligibleQty)
      return `Add ${needed} more eligible item${needed === 1 ? '' : 's'} to get any ${size} for ${format(promotion.value)}`
    }
    return 'Group price is not below the items\' Commerce total, or a higher-priority promotion stopped it'
  }
  if (promotion.kind === 'MILESTONE') return 'The cart has not reached its first spend milestone'
  if (step !== undefined) return `Spend ${format(step)} more on eligible products to get ${format(promotion.value)} off`
  return 'Conditions met, but no discount resulted; a higher-priority or exclusive promotion may have stopped it'
}

/** Spend still needed for the next every-$X step, from the amount checkout measured (major units). */
export function nextStep(promotion: Pick<Rule, 'step_amount'>, basis: number, currency: string): number | undefined {
  if (!promotion.step_amount) return undefined
  const money = moneyFor(currency)
  const step = money.toMinor(promotion.step_amount)
  return money.fromMinor(step - money.toMinor(basis) % step)
}
