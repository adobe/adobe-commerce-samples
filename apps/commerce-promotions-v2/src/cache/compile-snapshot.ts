import { snapshotSchema, type Snapshot, type Rule } from '../types/rules'
import { removedOfferType, type PricingOffer } from '../types/offers'
import type { EnginePromotion, PromotionProfile, PromotionSelector } from '../promotion-engine/types'
import { moneyFor, type MoneyUnits } from '../engine/money'
import type { ProductLookupNeeds } from '../engine/product-facts'
import { appliesIn, homeWebsiteId, type Scoped } from '../types/scope'

export type PublishedPromotion = Rule | PricingOffer | EnginePromotion

export interface CompiledSnapshot {
  data: Snapshot
  money: MoneyUnits
  offersBySku: ReadonlyMap<string, readonly PricingOffer[]>
  /** First definition for each promotion ID across legacy rules, pricing offers and engine promotions. */
  promotionsById: ReadonlyMap<string, PublishedPromotion>
  /** Product facts the evaluable promotions need from Catalog Service at checkout. */
  lookup: ProductLookupNeeds
  /** Effective Promotion Engine profile (the published profile if enabled, or a synthesized default profile). */
  effectiveProfile: PromotionProfile
  /** True when evaluating a snapshot without an active promotion_profile (enables legacy-only stacking flags). */
  legacyStacking: boolean
  /** Pre-normalized legacy rules with effective stacking_mode applied. */
  compiledLegacyRules: readonly Rule[]
  /** The store view this compilation was scoped to; the publication's own store when absent. */
  storeViewId?: number
}

function freezeDeep(value: unknown): void {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child)
    Object.freeze(value)
  }
}

const byPriority = (a: { priority: number; id: string }, b: { priority: number; id: string }) =>
  a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Whether checkout can evaluate a promotion: live, or a coupon-controlled draft. */
const evaluable = (promotion: { status: string; requires_redemption?: boolean }) =>
  promotion.status === 'ACTIVE' || promotion.status === 'SCHEDULED' || promotion.status === 'DRAFT' && !!promotion.requires_redemption

/** Product facts the evaluable promotions of a workspace or publication need at checkout. */
export function lookupNeeds(data: Pick<Snapshot, 'rules' | 'promotion_profile'>): ProductLookupNeeds {
  const categoryIds = new Set<string>()
  let attributes = false
  for (const rule of data.rules) if (evaluable(rule)) rule.category_ids.forEach(id => categoryIds.add(id))
  const visit = (selector?: PromotionSelector) => {
    selector?.categoryIds?.forEach(id => categoryIds.add(id))
    if (selector?.attributes && Object.keys(selector.attributes).length) attributes = true
  }
  if (data.promotion_profile?.enabled) {
    for (const promotion of data.promotion_profile.promotions) {
      if (!evaluable(promotion)) continue
      visit(promotion.target); visit(promotion.exclude)
      if (promotion.benefit.type === 'BUY_X_GET_Y') visit(promotion.benefit.qualifier)
    }
  }
  return { categoryIds: [...categoryIds].sort(), attributes }
}

export function compileValidatedSnapshot(data: Snapshot, storeViewId?: number): CompiledSnapshot {
  // Older publications may still contain types that now belong to Commerce (catalog pricing, quantity rules,
  // fees) or need product data checkout does not provide. They are ignored rather than failing checkout.
  const offers = data.offers.filter(offer => !removedOfferType(offer.type)).sort(byPriority)
  const rules = [...data.rules].sort(byPriority)
  const promotionProfile = data.promotion_profile
    ? {
      ...data.promotion_profile,
      promotions: data.promotion_profile.promotions.filter(promotion => promotion.scope !== 'CATALOG')
    }
    : undefined
  const normalized: Snapshot = {
    ...data,
    rules,
    offers,
    ...(promotionProfile ? { promotion_profile: promotionProfile } : {})
  }
  const bySku = new Map<string, PricingOffer[]>()
  for (const offer of offers) {
    for (const sku of offer.skus) {
      const entries = bySku.get(sku) ?? []
      entries.push(offer); bySku.set(sku, entries)
    }
  }
  const promotionsById = new Map<string, PublishedPromotion>()
  for (const promotion of [...rules, ...offers, ...promotionProfile?.promotions ?? []]) {
    if (!promotionsById.has(promotion.id)) promotionsById.set(promotion.id, promotion)
  }
  const lookup = lookupNeeds(normalized)
  const defaultMode = normalized.config.stacking_behavior.default_stacking_mode
  const compiledLegacyRules = rules.map(rule => ({ ...rule, stacking_mode: rule.stacking_mode ?? defaultMode }))
  const legacyStacking = !promotionProfile?.enabled
  const effectiveProfile: PromotionProfile = promotionProfile?.enabled
    ? promotionProfile
    : {
      schemaVersion: 2,
      enabled: true,
      websiteId: 'default',
      websites: [{
        id: 'default',
        currency: normalized.base_currency_code,
        timeZone: 'UTC',
        storeIds: [storeViewId ?? normalized.store_id]
      }],
      promotions: []
    }
  freezeDeep(normalized)
  freezeDeep(lookup)
  freezeDeep(compiledLegacyRules)
  freezeDeep(effectiveProfile)
  return {
    data: normalized,
    money: moneyFor(normalized.base_currency_code),
    offersBySku: bySku,
    promotionsById,
    lookup,
    effectiveProfile,
    legacyStacking,
    compiledLegacyRules,
    ...storeViewId === undefined ? {} : { storeViewId }
  }
}

export function compileSnapshot(raw: unknown, storeViewId?: number): CompiledSnapshot {
  return compileValidatedSnapshot(snapshotSchema.parse(raw), storeViewId)
}

const scoped = new WeakMap<CompiledSnapshot, Map<number, CompiledSnapshot | null>>()

/**
 * The publication as one store view sees it: only promotions scoped to that view, with the view's own
 * Catalog Service codes. Undefined when the view is unknown or uses another base currency, in which case
 * the app has no promotions for it. Cached per compilation, so each store view compiles once per container.
 */
export function snapshotForStoreView(compiled: CompiledSnapshot, storeViewId: number): CompiledSnapshot | undefined {
  const data = compiled.data
  const stores = data.stores
  // Publications made before scopes only ever applied to their own store view.
  if (!stores) return storeViewId === data.store_id ? compiled : undefined
  let views = scoped.get(compiled)
  if (!views) scoped.set(compiled, views = new Map())
  const cached = views.get(storeViewId)
  if (cached !== undefined) return cached ?? undefined
  const view = stores.find(value => value.id === storeViewId)
  let result: CompiledSnapshot | null = null
  if (view && view.currency === data.base_currency_code) {
    const home = homeWebsiteId(stores, data.store_id)
    const inView = <T extends Scoped>(promotion: T) => appliesIn(promotion, view, home)
    const rules = data.rules.filter(inView)
    const offers = data.offers.filter(inView)
    if (storeViewId === data.store_id && rules.length === data.rules.length && offers.length === data.offers.length) result = compiled
    else {
      result = compileValidatedSnapshot({
        ...data, rules, offers,
        storefront: { ...data.storefront, storeCode: view.code, websiteCode: view.websiteCode, storeGroupCode: view.storeCode }
      }, storeViewId)
    }
  }
  views.set(storeViewId, result)
  return result ?? undefined
}
