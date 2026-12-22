import { allocateCents } from '../engine/allocator'
import { AppError } from '../errors'
import { moneyFor } from '../engine/money'
import { matchesCustomer, ruleSelectors } from '../engine/rule-selectors'
import { applyCartBenefit, benefitContext } from './benefits'
import { matches, multiply, selectUnits, sum, type Reduction, type WorkLine } from './internals'
import { gwpGiftSkus } from '../types/offers'
import { promotionProfileSchema, type PromotionEngineInput, type PromotionEngineItem, type PromotionProfile, type EnginePromotion, type PromotionEngineResult } from './types'

const targeted = (item: PromotionEngineItem, promotion: EnginePromotion): boolean =>
  matches(item, promotion.target) && !(promotion.exclude && matches(item, promotion.exclude))
const order = (a: EnginePromotion, b: EnginePromotion): number => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const dateFormatters = new Map<string, Intl.DateTimeFormat>()
function dateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dateFormatters.set(timeZone, formatter)
  }
  return formatter
}

// Published profiles are frozen and already validated; re-parsing them per cart is wasted work.
const parsedProfiles = new WeakMap<PromotionProfile, PromotionProfile>()
function parseProfile(profile: PromotionProfile): PromotionProfile {
  const cached = parsedProfiles.get(profile)
  if (cached) return cached
  const parsed = promotionProfileSchema.parse(profile)
  if (Object.isFrozen(profile)) parsedProfiles.set(profile, parsed)
  return parsed
}

function context(profile: PromotionProfile, input: PromotionEngineInput) {
  const website = profile.websites.find(value => value.id === input.websiteId)
  if (!website) throw new AppError('PROMOTION_ENGINE_UNKNOWN_WEBSITE', `Unknown Promotion Engine website: ${input.websiteId}`, { details: { websiteId: input.websiteId } })
  if (website.currency !== input.currency) throw new AppError('PROMOTION_ENGINE_CURRENCY_MISMATCH', 'Promotion Engine website currency mismatch')
  const money = moneyFor(input.currency)
  const time = typeof input.time === 'number' ? input.time : Date.parse(input.time)
  if (!Number.isFinite(time)) throw new AppError('PROMOTION_ENGINE_INVALID_TIME', 'Invalid Promotion Engine evaluation time')
  const parts = dateFormatter(website.timeZone).formatToParts(time)
  const part = (type: string) => parts.find(value => value.type === type)?.value
  const localDate = `${part('year')}-${part('month')}-${part('day')}`
  function active(p: EnginePromotion): boolean {
    input.checkBudget?.()
    if (p.status === 'ARCHIVED' || p.status === 'EXPIRED') return false
    if (p.status === 'DRAFT' && !(p.requires_redemption && input.authorizedPromotionIds?.has(p.id))) return false
    if (p.requires_redemption && !input.authorizedPromotionIds?.has(p.id)) return false
    if (p.websiteIds && !p.websiteIds.includes(input.websiteId)) return false
    if (p.valid_from && (p.valid_from.length === 10 ? localDate < p.valid_from : time < Date.parse(p.valid_from))) return false
    if (p.valid_to && (p.valid_to.length === 10 ? localDate > p.valid_to : time >= Date.parse(p.valid_to))) return false
    const customer = p.customer
    if (customer?.groupIds?.length && (!input.customerGroup || !customer.groupIds.includes(input.customerGroup))) return false
    if (customer?.customerIds?.length && (!input.customerId || !customer.customerIds.includes(input.customerId))) return false
    if (customer?.segmentIds?.length && !input.segmentIds?.some(id => customer.segmentIds!.includes(id))) return false
    return true
  }
  return { active, money }
}

function validateInput(input: PromotionEngineInput): void {
  const check = (value: number, name: string) => {
    if (!Number.isSafeInteger(value) || value < 0) throw new AppError('PROMOTION_ENGINE_INVALID_AMOUNT', `Invalid Promotion Engine ${name}`, { details: { field: name } })
  }
  const ids = new Set<string>()
  for (const item of input.items) {
    input.checkBudget?.()
    if (!item.id || !item.sku || ids.has(item.id)) throw new AppError('PROMOTION_ENGINE_INVALID_ITEM', 'Missing or duplicate Promotion Engine item identity')
    ids.add(item.id)
    check(item.quantity, 'quantity')
    if (!item.quantity) throw new AppError('PROMOTION_ENGINE_INVALID_QUANTITY', 'Promotion Engine quantity must be positive')
    check(item.unitPrice, 'unit price')
    multiply(item.unitPrice, item.quantity)
  }
  const codes = new Set<string>()
  for (const method of input.shippingMethods ?? []) {
    if (!method.code || codes.has(method.code)) throw new AppError('PROMOTION_ENGINE_INVALID_SHIPPING_METHOD', 'Missing or duplicate shipping method code')
    codes.add(method.code)
    check(method.amount, 'shipping amount')
    if (!Number.isFinite(method.rank)) throw new AppError('PROMOTION_ENGINE_INVALID_SHIPPING_METHOD', 'Invalid shipping method rank')
  }
}

function initial(input: PromotionEngineInput): PromotionEngineResult {
  const lines: PromotionEngineResult['lines'] = new Map()
  for (const item of input.items) {
    const subtotal = multiply(item.unitPrice, item.quantity)
    lines.set(item.id, {
      id: item.id, sku: item.sku, quantity: item.quantity, unitPrice: item.unitPrice, cartDiscount: 0, subtotal, total: subtotal
    })
  }
  const subtotal = sum([...lines.values()].map(line => line.subtotal))
  return {
    subtotal, cartDiscount: 0, discount: 0, total: subtotal, lines,
    cartAllocations: new Map(input.items.map(item => [item.id, 0])),
    allocations: new Map(input.items.map(item => [item.id, 0])),
    shippingMethods: new Map((input.shippingMethods ?? []).map(method => [method.code, { ...method, discount: 0, total: method.amount }])),
    applied: [], decisions: []
  }
}

function record(result: PromotionEngineResult, promotion: EnginePromotion, allocations: Map<string, number>, shippingAllocations = new Map<string, number>(), allowZero = false): void {
  const discount = sum([...allocations.values(), ...shippingAllocations.values()])
  if (!discount && !allowZero) return
  let entry = result.applied.find(value => value.id === promotion.id && value.scope === promotion.scope)
  if (!entry) {
    entry = {
      id: promotion.id, description: promotion.description, scope: promotion.scope,
      placement: promotion.scope === 'SHIPPING' ? 'SHIPPING' : promotion.target ? 'ITEM' : 'CART',
      discount: 0, allocations: new Map(), shippingAllocations: new Map()
    }
    result.applied.push(entry)
  }
  entry.discount = sum([entry.discount, discount])
  for (const [id, value] of allocations) entry.allocations.set(id, sum([entry.allocations.get(id) ?? 0, value]))
  for (const [id, value] of shippingAllocations) entry.shippingAllocations.set(id, sum([entry.shippingAllocations.get(id) ?? 0, value]))
}

function decisions(result: PromotionEngineResult, promotions: readonly EnginePromotion[]): void {
  for (const p of promotions) {
    const applied = result.applied.find(value => value.id === p.id)
    result.decisions.push({
      id: p.id, description: p.description, scope: p.scope, outcome: applied ? 'APPLIED' : 'SKIPPED',
      reason: applied ? 'Eligible benefit allocated' : 'Inactive, ineligible, replaced, blocked, or no remaining benefit',
      discount: applied?.discount ?? 0
    })
  }
}

/**
 * Matches products to the promotions that could apply to them, for product listings. Commerce catalog
 * price rules own catalog pricing, so this never computes prices.
 */
export function createProductPromotionMatcher(profile: PromotionProfile) {
  const parsed = parseProfile(profile)
  return {
    promotionIds: (input: PromotionEngineInput, item: PromotionEngineItem) => validatedProductPromotionIds(parsed, input, item)
  }
}
/**
 * Discovery, not a cart eligibility promise. Cross-product labels belong on X
 * qualifiers; cart subtotal/quantity gates intentionally remain unevaluated.
 * Supported legacy rules/offers participate too. Their selectors are resolved
 * against this product, not input.items (which may be an empty quote).
 */
export function productPromotionIds(profile: PromotionProfile, input: PromotionEngineInput, item: PromotionEngineItem): string[] {
  return createProductPromotionMatcher(profile).promotionIds(input, item)
}

function validatedProductPromotionIds(profile: PromotionProfile, input: PromotionEngineInput, item: PromotionEngineItem): string[] {
  const { active } = context(profile, input)
  if (!profile.enabled) return []
  const legacy = legacyPromotions({ ...input, items: [item] }, active)
  const promotions = [...profile.promotions, ...legacy.promotions]
  if (new Set(promotions.map(p => p.id)).size !== promotions.length) throw new AppError('PROMOTION_ENGINE_DUPLICATE_PROMOTION_IDS', 'Duplicate Promotion Engine/legacy promotion IDs')
  const eligible = promotions.filter(p => !p.requires_redemption && p.scope === 'CART' && active(p))
  return eligible.filter(p => {
    if (p.benefit.type === 'BUY_X_GET_Y') return matches(item, p.benefit.qualifier)
      && !(p.exclude && matches(item, p.exclude))
    if (p.benefit.type === 'PRODUCT_SET' && !p.benefit.skus.includes(item.sku)) return false
    return targeted(item, p)
  }).sort(order).map(p => p.id)
}

interface LegacyRuleMeta {
  scope: 'ITEM' | 'CART' | 'SHIPPING'
  stackingMode?: 'ADDITIVE' | 'COMPOUND' | 'EXCLUSIVE_GLOBAL' | 'BEST_VALUE'
  exclusiveGroup?: string
  stopScopeProcessing: boolean
  isOffer?: boolean
}

function legacyPromotions(input: PromotionEngineInput, active: (promotion: EnginePromotion) => boolean): {
  promotions: EnginePromotion[]
  milestones: Map<string, NonNullable<PromotionEngineInput['legacyRules']>[number]>
  meta: Map<string, LegacyRuleMeta>
} {
  const promotions: EnginePromotion[] = []
  const milestones = new Map<string, NonNullable<PromotionEngineInput['legacyRules']>[number]>()
  const meta = new Map<string, LegacyRuleMeta>()
  for (const rule of input.legacyRules ?? []) {
    const setItems = rule.kind === 'PRODUCT_SET' ? (rule.set_items ?? []) : undefined
    const setSkus = setItems?.map(item => item.sku)
    const p: EnginePromotion = {
      id: rule.id, description: rule.description, status: rule.status, requires_redemption: rule.requires_redemption,
      valid_from: rule.valid_from, valid_to: rule.valid_to, priority: rule.priority,
      scope: rule.scope === 'SHIPPING' ? 'SHIPPING' : 'CART',
      target: setSkus ? { skus: setSkus } : rule.skus.length || rule.category_ids.length ? {} : undefined,
      conditions: { minimumSubtotal: rule.minimum_subtotal },
      benefit: rule.scope === 'SHIPPING' ? { type: 'SHIPPING_FREE', includeSlower: false }
        : rule.kind === 'PERCENT' ? { type: 'PERCENT', value: rule.value }
          : rule.kind === 'QUANTITY_TIERS' ? {
            type: 'TIERS', metric: 'QUANTITY', aggregation: rule.tier_aggregation ?? 'TARGET', mode: 'ALL_UNITS',
            tiers: (rule.quantity_tiers ?? []).map(tier => ({
              minimum: tier.minimum,
              discount: { type: tier.discount_type === 'AMOUNT_OFF' ? 'FIXED' : 'PERCENT', value: tier.value }
            }))
          }
          : rule.kind === 'PRODUCT_SET' ? {
            type: 'PRODUCT_SET', skus: setSkus ?? [],
            quantities: Object.fromEntries((setItems ?? []).map(item => [item.sku, item.quantity])),
            repeat: true,
            ...(rule.set_limit !== undefined ? { maxSets: rule.set_limit } : {}),
            ...(rule.set_discount_type === 'SET_PRICE'
              ? { setPrice: rule.value, discount: { type: 'FIXED', value: 0 } }
              : { discount: { type: 'PERCENT', value: rule.value } })
          }
          : rule.kind === 'GROUP_PRICE' ? {
            type: 'GROUP_PRICE', groupSize: rule.group_size ?? 2, groupPrice: rule.value,
            selection: rule.group_selection ?? 'MOST_EXPENSIVE',
            ...(rule.group_limit !== undefined ? { maxGroups: rule.group_limit } : {})
          }
          : { type: 'FIXED', value: rule.value, per: 'CART' },
      stop: rule.stop_further_processing, percentageBasis: rule.stacking_mode === 'ADDITIVE' ? 'ORIGINAL' : 'COMPOUND',
      ...rule.maximum_discount === undefined ? {} : { maximumDiscount: rule.maximum_discount }
    }
    // Legacy customer and SKU/category selectors use OR, unlike Promotion Engine's
    // explicit intersection selectors. Preserve that union in a prefilter.
    const selectors = ruleSelectors(rule)
    const customerMatch = matchesCustomer(selectors, input.customerGroup, input.customerId)
    if (!customerMatch || !active(p)) continue
    if (!input.allowLegacyStacking && (rule.scope === 'SHIPPING' || rule.stop_scope_processing || rule.exclusive_group
      || ['EXCLUSIVE_GLOBAL', 'BEST_VALUE'].includes(rule.stacking_mode ?? ''))) {
      throw new AppError('PROMOTION_ENGINE_UNSUPPORTED_LEGACY_RULE', `Unsupported executable legacy rule in Promotion Engine: ${rule.id}`, { details: { ruleId: rule.id } })
    }
    if (!setSkus && p.target) p.target.skus = input.items.filter(item => selectors.skus.has(item.sku)
      || item.categoryIds?.some(id => selectors.categories.has(id))).map(item => item.sku)
    // An empty legacy target must not turn into Promotion Engine's match-all selector.
    if (p.target && !p.target.skus?.length) continue
    if (rule.kind === 'MILESTONE' || rule.kind === 'STEP') milestones.set(rule.id, rule)
    if (input.allowLegacyStacking) {
      meta.set(rule.id, {
        scope: rule.scope,
        stackingMode: rule.stacking_mode,
        exclusiveGroup: rule.exclusive_group,
        stopScopeProcessing: rule.stop_scope_processing
      })
    }
    promotions.push(p)
  }
  const money = moneyFor(input.currency)
  const claimedBogoSkus = new Set<string>()
  const sortedOffers = [...input.legacyOffers ?? []].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const offer of sortedOffers) {
    // Commerce applies free shipping natively; it never reaches cart pricing.
    if (offer.type === 'FREE_SHIPPING') continue
    if (offer.type === 'NEXT_ORDER') {
      if (!input.authorizedPromotionIds?.has(offer.id)) continue
      const reward: EnginePromotion = {
        id: offer.id, description: offer.description, status: offer.status, requires_redemption: true,
        valid_from: offer.valid_from, valid_to: offer.valid_to, priority: offer.priority, scope: 'CART',
        conditions: { minimumSubtotal: offer.redeem_minimum_subtotal },
        benefit: offer.reward_type === 'PERCENT'
          ? { type: 'PERCENT', value: offer.reward_value }
          : { type: 'FIXED', value: offer.reward_value, per: 'CART' },
        stop: false, percentageBasis: 'COMPOUND'
      }
      if (active(reward)) {
        if (input.allowLegacyStacking) meta.set(offer.id, { scope: 'CART', stopScopeProcessing: false, isOffer: true })
        promotions.push(reward)
      }
      continue
    }
    const common: EnginePromotion = {
      id: offer.id, description: offer.description, status: offer.status, requires_redemption: offer.requires_redemption,
      valid_from: offer.valid_from, valid_to: offer.valid_to, priority: offer.priority, scope: 'CART',
      target: offer.skus.length ? { skus: offer.skus } : undefined,
      benefit: { type: 'FIXED', value: 0, per: 'CART' }, stop: false, percentageBasis: 'COMPOUND'
    }
    if (!active(common)) continue
    if (offer.type === 'GWP') {
      const giftSkus = new Set(gwpGiftSkus(offer))
      const qualifyingSet = offer.skus.length ? new Set(offer.skus) : undefined
      const nonGiftItems = input.items.filter(item => !giftSkus.has(item.sku) && (!qualifyingSet || qualifyingSet.has(item.sku)))
      const nonGiftQty = sum(nonGiftItems.map(item => item.quantity))
      const nonGiftSubtotal = sum(nonGiftItems.map(item => multiply(item.unitPrice, item.quantity)))
      const minMinor = money.toMinor(offer.minimum_subtotal)
      if (!nonGiftItems.length || nonGiftQty < offer.buy_quantity || nonGiftSubtotal < minMinor) continue
      const qualifierSkus = [...new Set(nonGiftItems.map(item => item.sku))]
      common.target = { skus: [...giftSkus] }
      common.benefit = {
        type: 'BUY_X_GET_Y',
        qualifier: { skus: qualifierSkus },
        buy: 1,
        get: Math.floor(offer.gift_quantity),
        discount: { type: 'PERCENT', value: 100 },
        repeat: false,
        overlap: 'DISALLOW',
        selection: 'CHEAPEST',
        maxUnits: Math.floor(offer.gift_quantity)
      }
      if (input.allowLegacyStacking) {
        meta.set(offer.id, { scope: 'ITEM', stopScopeProcessing: false, isOffer: true })
      }
      promotions.push(common)
      continue
    }
    if (offer.type === 'BOGO') {
      const discount: Reduction = offer.reward_type === 'AMOUNT_OFF' ? { type: 'FIXED', value: offer.reward_amount ?? 0 }
        : offer.reward_type === 'FIXED_PRICE' ? { type: 'TARGET_PRICE', value: offer.reward_amount ?? 0 }
          : { type: 'PERCENT', value: offer.reward_percent ?? 100 }
      const limit = offer.maximum_rewards === undefined ? {} : { maxUnits: offer.maximum_rewards }
      if (offer.maximum_discount !== undefined) common.maximumDiscount = offer.maximum_discount
      if (offer.reward_skus) {
        common.target = { skus: offer.reward_skus }
        common.benefit = {
          type: 'BUY_X_GET_Y', qualifier: { skus: offer.skus }, buy: offer.buy, get: offer.free,
          discount, repeat: true, overlap: 'DISALLOW', selection: 'CHEAPEST', ...limit
        }
      } else if (offer.pool_across_products) {
        const remainingSkus = input.allowLegacyStacking ? offer.skus.filter(sku => !claimedBogoSkus.has(sku)) : offer.skus
        if (!remainingSkus.length) continue
        if (input.allowLegacyStacking) remainingSkus.forEach(sku => claimedBogoSkus.add(sku))
        common.target = { skus: remainingSkus }
        common.benefit = {
          type: 'BUY_X_GET_Y', qualifier: { skus: remainingSkus }, buy: offer.buy, get: offer.free,
          discount, repeat: true, overlap: 'SEPARATE_UNITS', selection: offer.selection ?? 'CHEAPEST', ...limit
        }
      } else {
        if (offer.free > offer.buy) throw new AppError('PROMOTION_ENGINE_INVALID_LEGACY_BOGO', `Legacy BOGO free exceeds buy: ${offer.id}`, { details: { offerId: offer.id } })
        if (input.allowLegacyStacking) {
          const remainingSkus = offer.skus.filter(sku => !claimedBogoSkus.has(sku))
          if (!remainingSkus.length) continue
          remainingSkus.forEach(sku => claimedBogoSkus.add(sku))
          common.target = { skus: remainingSkus }
        }
        common.benefit = { type: 'BOGO', buy: offer.buy, free: offer.free, ...offer.reward_type || offer.reward_percent !== undefined ? { discount } : {}, ...limit }
      }
    } else throw new AppError('PROMOTION_ENGINE_UNSUPPORTED_LEGACY_OFFER', `Unsupported executable legacy offer in Promotion Engine: ${offer.id} (${offer.type})`, { details: { offerId: offer.id, offerType: offer.type } })
    if (input.allowLegacyStacking) {
      meta.set(offer.id, { scope: 'ITEM', stopScopeProcessing: false, isOffer: true })
    }
    promotions.push(common)
  }
  return { promotions, milestones, meta }
}

interface EngineState {
  result: PromotionEngineResult
  work: WorkLine[]
  stop: Map<string, number>
  usedPriority: Map<string, Set<number>>
  shippingStop: Map<string, number>
  shippingPriority: Map<string, Set<number>>
  haltedScopes: Set<'ITEM' | 'CART' | 'SHIPPING'>
  reservedGroups: Set<string>
}

function cloneState(state: EngineState): EngineState {
  const lines = new Map([...state.result.lines].map(([id, line]) => [id, { ...line }]))
  const shippingMethods = new Map([...state.result.shippingMethods].map(([code, method]) => [code, { ...method }]))
  const applied = state.result.applied.map(entry => ({
    ...entry,
    allocations: new Map(entry.allocations),
    shippingAllocations: new Map(entry.shippingAllocations)
  }))
  return {
    result: {
      ...state.result,
      lines,
      cartAllocations: new Map(state.result.cartAllocations),
      allocations: new Map(state.result.allocations),
      shippingMethods,
      applied,
      decisions: [...state.result.decisions]
    },
    work: state.work.map(line => ({ ...line })),
    stop: new Map(state.stop),
    usedPriority: new Map([...state.usedPriority].map(([id, set]) => [id, new Set(set)])),
    shippingStop: new Map(state.shippingStop),
    shippingPriority: new Map([...state.shippingPriority].map(([code, set]) => [code, new Set(set)])),
    haltedScopes: new Set(state.haltedScopes),
    reservedGroups: new Set(state.reservedGroups)
  }
}

function freshState(input: PromotionEngineInput): EngineState {
  const result = initial(input)
  return {
    result,
    work: input.items.map(item => {
      const line = result.lines.get(item.id)!
      return { item, unit: line.unitPrice, remaining: line.total, capacity: line.total }
    }),
    stop: new Map(),
    usedPriority: new Map(),
    shippingStop: new Map(),
    shippingPriority: new Map(),
    haltedScopes: new Set(),
    reservedGroups: new Set()
  }
}

/**
 * Item/cart discounts and independently priced shipping alternatives (lower rank is faster). Unit prices are
 * Commerce's, which already include native catalog price rules. CATALOG-scope definitions in older stored
 * profiles are ignored: Commerce catalog price rules own catalog pricing.
 */
export function evaluatePromotions(profile: PromotionProfile, input: PromotionEngineInput): PromotionEngineResult {
  const parsed = parseProfile(profile)
  validateInput(input)
  const { active, money } = context(parsed, input)
  if (!parsed.enabled) return initial(input)
  const legacy = legacyPromotions(input, active)
  const promotions = [...parsed.promotions.filter(p => p.scope !== 'CATALOG'), ...legacy.promotions].sort((a, b) => {
    if (input.allowLegacyStacking) {
      const aOffer = legacy.meta.get(a.id)?.isOffer ? 0 : 1
      const bOffer = legacy.meta.get(b.id)?.isOffer ? 0 : 1
      if (aOffer !== bOffer) return aOffer - bOffer
    }
    return order(a, b)
  })
  const allIds = [...parsed.promotions.map(p => p.id), ...legacy.promotions.map(p => p.id)]
  if (!input.allowLegacyStacking && new Set(allIds).size !== allIds.length) {
    throw new AppError('PROMOTION_ENGINE_DUPLICATE_PROMOTION_IDS', 'Duplicate Promotion Engine/legacy promotion IDs')
  }
  let state = freshState(input)
  const bases = new Map<string, number>()
  const subtotal = sum(state.work.map(line => line.remaining))
  const quantity = sum(state.work.map(line => line.item.quantity))

  const applyOne = (p: EnginePromotion, targetState: EngineState): { applied: boolean; totalDiscount: number } => {
    input.checkBudget?.()
    if (!active(p)) return { applied: false, totalDiscount: 0 }
    const meta = legacy.meta.get(p.id)
    if (meta) {
      if (targetState.haltedScopes.has(meta.scope)) return { applied: false, totalDiscount: 0 }
      if (meta.exclusiveGroup && targetState.reservedGroups.has(meta.exclusiveGroup)) return { applied: false, totalDiscount: 0 }
    }
    const conditions = p.conditions
    if (conditions?.minimumSubtotalByWebsite && conditions.minimumSubtotalByWebsite[input.websiteId] === undefined) {
      throw new AppError('PROMOTION_ENGINE_WEBSITE_THRESHOLD_MISSING', `Missing website subtotal threshold: ${p.id}/${input.websiteId}`, { details: { promotionId: p.id, websiteId: input.websiteId } })
    }
    const threshold = conditions?.minimumSubtotalByWebsite?.[input.websiteId] ?? conditions?.minimumSubtotal ?? 0
    if (subtotal < money.toMinor(threshold) || (conditions?.maximumSubtotal !== undefined && subtotal > money.toMinor(conditions.maximumSubtotal))
      || (conditions?.minimumQuantity !== undefined && quantity < conditions.minimumQuantity)
      || (conditions?.maximumQuantity !== undefined && quantity > conditions.maximumQuantity)) return { applied: false, totalDiscount: 0 }
    const targetLines = targetState.work.filter(line => targeted(line.item, p))
    if (p.scope === 'SHIPPING') {
      if ((p.target || p.exclude) && !targetLines.length) return { applied: false, totalDiscount: 0 }
      const b = p.benefit
      if (b.type !== 'SHIPPING_FREE') throw new AppError('PROMOTION_ENGINE_UNSUPPORTED_SHIPPING_BENEFIT', 'Unsupported Promotion Engine shipping benefit')
      const reference = b.referenceMethodCode ? targetState.result.shippingMethods.get(b.referenceMethodCode) : undefined
      if (b.referenceMethodCode && !reference) throw new AppError('PROMOTION_ENGINE_SHIPPING_METHOD_MISSING', `Missing reference shipping method: ${b.referenceMethodCode}`, { details: { methodCode: b.referenceMethodCode } })
      const allocations = new Map<string, number>()
      // Shipping alternatives are not summed into a payable cart total: the
      // caller selects one method. A cap applies independently to each quote.
      for (const method of targetState.result.shippingMethods.values()) {
        if (b.methodCodes && !b.methodCodes.includes(method.code)) continue
        if (reference && (b.includeSlower ? method.rank < reference.rank : method.code !== reference.code)) continue
        if (targetState.shippingStop.has(method.code) || targetState.shippingPriority.get(method.code)?.has(p.priority)) continue
        const discount = Math.min(method.total, p.maximumDiscount === undefined ? method.total : money.toMinor(p.maximumDiscount))
        if (!discount) continue
        method.discount += discount
        method.total -= discount
        allocations.set(method.code, discount)
        if (p.stop) targetState.shippingStop.set(method.code, p.priority)
        if (!targetState.shippingPriority.has(method.code)) targetState.shippingPriority.set(method.code, new Set())
        targetState.shippingPriority.get(method.code)!.add(p.priority)
      }
      const shippingTotal = sum(allocations.values())
      record(targetState.result, p, new Map(), allocations)
      return { applied: shippingTotal > 0, totalDiscount: shippingTotal }
    }
    const benefit = p.benefit
    const tagging = (benefit.type === 'PERCENT' || benefit.type === 'FIXED') && benefit.value === 0
    const eligible = targetLines.filter(line => !targetState.stop.has(line.item.id)
      && (input.allowLegacyStacking || !targetState.usedPriority.get(line.item.id)?.has(p.priority))
      && (tagging || line.remaining > 0 && line.capacity > 0))
    if (!eligible.length) return { applied: false, totalDiscount: 0 }
    const selected = p.mostExpensiveUnits === undefined ? new Map(eligible.map(line => [line.item.id, line.item.quantity]))
      : selectUnits(eligible, p.mostExpensiveUnits, 'MOST_EXPENSIVE')
    bases.set(p.id, p.percentageBasis === 'ORIGINAL'
      ? sum(eligible.map(line => multiply(line.unit, selected.get(line.item.id) ?? 0)))
      : sum(eligible.map(line => Number(BigInt(line.remaining) * BigInt(selected.get(line.item.id) ?? 0) / BigInt(line.item.quantity)))))
    const { context: benefitInput, requests } = benefitContext({
      promotion: p, money, work: targetState.work, targetLines, eligible, selected, subtotal,
      legacyMilestone: legacy.milestones.get(p.id), checkBudget: input.checkBudget
    })
    applyCartBenefit(benefit, benefitInput)
    const requested = sum(requests.values())
    const cap = p.maximumDiscount === undefined ? requested : money.toMinor(p.maximumDiscount)
    const allocations = allocateCents(Math.min(requested, cap), [...requests].map(([id, weight]) => ({ id, weight })))
    for (const line of eligible) {
      const discount = allocations.get(line.item.id) ?? 0
      if (!discount) continue
      line.remaining -= discount
      line.capacity -= discount
      const output = targetState.result.lines.get(line.item.id)!
      output.cartDiscount += discount
      output.total -= discount
      targetState.result.cartAllocations.set(line.item.id, output.cartDiscount)
      targetState.result.allocations.set(line.item.id, output.cartDiscount)
      if (p.stop) targetState.stop.set(line.item.id, p.priority)
      if (!input.allowLegacyStacking) {
        if (!targetState.usedPriority.has(line.item.id)) targetState.usedPriority.set(line.item.id, new Set())
        targetState.usedPriority.get(line.item.id)!.add(p.priority)
      }
    }
    const cartTotal = sum(allocations.values())
    record(targetState.result, p, allocations, new Map(), tagging)
    return { applied: tagging || cartTotal > 0, totalDiscount: cartTotal }
  }

  const commitFlags = (p: EnginePromotion, targetState: EngineState) => {
    const meta = legacy.meta.get(p.id)
    if (!meta) return
    if (meta.exclusiveGroup) targetState.reservedGroups.add(meta.exclusiveGroup)
    if (meta.stopScopeProcessing) {
      targetState.haltedScopes.add(meta.scope)
      if (meta.scope === 'ITEM' && !input.allowShippingOverride) targetState.haltedScopes.add('SHIPPING')
    }
  }

  for (let index = 0; index < promotions.length; index++) {
    let p = promotions[index]!
    const meta = legacy.meta.get(p.id)
    if (input.allowLegacyStacking && meta?.stackingMode === 'EXCLUSIVE_GLOBAL') {
      const exclusiveState = freshState(input)
      const outcome = applyOne(p, exclusiveState)
      if (outcome.applied) {
        state = exclusiveState
        commitFlags(p, state)
        break
      }
      continue
    }
    if (input.allowLegacyStacking && meta?.stackingMode === 'BEST_VALUE') {
      let bestState: EngineState | undefined
      let bestDiscount = -1
      let winner: EnginePromotion | undefined
      const evaluateCandidate = (candidate: EnginePromotion) => {
        const candidateState = cloneState(state)
        const outcome = applyOne(candidate, candidateState)
        if (outcome.applied && outcome.totalDiscount > bestDiscount) {
          bestDiscount = outcome.totalDiscount
          bestState = candidateState
          winner = candidate
        }
      }
      evaluateCandidate(p)
      while (index + 1 < promotions.length) {
        const next = promotions[index + 1]!
        if (legacy.meta.get(next.id)?.stackingMode !== 'BEST_VALUE') break
        index++
        evaluateCandidate(next)
      }
      if (bestState && winner) {
        state = bestState
        commitFlags(winner, state)
        if (winner.stop) break
      }
      continue
    }
    const candidateState = cloneState(state)
    const outcome = applyOne(p, candidateState)
    if (!outcome.applied) continue
    state = candidateState
    commitFlags(p, state)
    if (input.allowLegacyStacking && p.stop) break
  }

  state.result.cartDiscount = sum(state.result.cartAllocations.values())
  state.result.discount = state.result.cartDiscount
  state.result.total = state.result.subtotal - state.result.discount
  state.result.bases = bases
  decisions(state.result, promotions)
  return state.result
}
