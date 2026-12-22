import * as z from 'zod'
import type { Rule } from '../types/rules'
import type { PricingOffer } from '../types/offers'
import { promotionBoundary } from './dates'

const money = z.number().finite().min(0).max(1_000_000_000)
const quantity = z.number().int().positive().max(100_000_000)
const strings = z.array(z.string().min(1)).max(10000)
const selectorSchema = z.object({
  skus: strings.optional(),
  categoryIds: strings.optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()])).optional()
}).strict()
// Nested reductions apply per selected unit. A cart-wide fixed award is
// expressed separately by FIXED/per:CART, never inferred from a tier.
const reductionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('PERCENT'), value: z.number().min(0).max(100) }).strict(),
  z.object({ type: z.literal('FIXED'), value: money }).strict(),
  z.object({ type: z.literal('TARGET_PRICE'), value: money }).strict()
])
const benefitSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('PERCENT'), value: z.number().min(0).max(100) }).strict(),
  z.object({ type: z.literal('FIXED'), value: money, per: z.enum(['UNIT', 'LINE', 'CART']), maxQuantityPerLine: quantity.optional() }).strict(),
  z.object({ type: z.literal('TARGET_PRICE'), value: money }).strict(),
  // `discount` defaults to free units; `maxUnits` caps reward units per order.
  z.object({ type: z.literal('BOGO'), buy: quantity, free: quantity, discount: reductionSchema.optional(), maxUnits: quantity.optional() }).strict(),
  z.object({
    type: z.literal('BUY_X_GET_Y'), qualifier: selectorSchema, buy: quantity, get: quantity,
    discount: reductionSchema, repeat: z.boolean(),
    overlap: z.enum(['DISALLOW', 'SEPARATE_UNITS']), selection: z.enum(['CHEAPEST', 'MOST_EXPENSIVE', 'INPUT_ORDER']),
    maxUnits: quantity.optional()
  }).strict(),
  z.object({
    type: z.literal('PRODUCT_SET'), skus: strings.min(1),
    quantities: z.record(z.string().min(1), quantity).optional(),
    setPrice: money.optional(),
    repeat: z.boolean().optional(),
    maxSets: quantity.optional(),
    discount: reductionSchema
  }).strict(),
  z.object({
    type: z.literal('GROUP_PRICE'), groupSize: z.number().int().min(2).max(100_000), groupPrice: money,
    selection: z.enum(['MOST_EXPENSIVE', 'CHEAPEST']).default('MOST_EXPENSIVE'),
    maxGroups: quantity.optional()
  }).strict(),
  z.object({
    type: z.literal('TIERS'), metric: z.enum(['QUANTITY', 'VALUE']), aggregation: z.enum(['LINE', 'TARGET']),
    mode: z.literal('ALL_UNITS'),
    tiers: z.array(z.object({ minimum: money, discount: reductionSchema }).strict()).min(1).max(100)
  }).strict(),
  z.object({
    type: z.literal('SHIPPING_FREE'), methodCodes: strings.optional(),
    referenceMethodCode: z.string().min(1).optional(), includeSlower: z.boolean()
  }).strict()
])
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })], {
  error: 'Use a valid local YYYY-MM-DD or an ISO timestamp with offset'
}).nullable()

export const enginePromotionSchema = z.object({
  id: z.string().min(1).max(100),
  description: z.string().min(1).max(500),
  status: z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'EXPIRED', 'ARCHIVED']),
  requires_redemption: z.boolean(),
  valid_from: date, valid_to: date,
  priority: z.number().int(),
  /** CATALOG remains readable for older stored profiles; it is never evaluated or published. */
  scope: z.enum(['CATALOG', 'CART', 'SHIPPING']),
  websiteIds: strings.optional(),
  target: selectorSchema.optional(),
  exclude: selectorSchema.optional(),
  customer: z.object({ groupIds: strings.optional(), customerIds: strings.optional(), segmentIds: strings.optional() }).strict().optional(),
  conditions: z.object({
    minimumSubtotal: money.optional(), maximumSubtotal: money.optional(),
    minimumSubtotalByWebsite: z.record(z.string(), money).optional(),
    minimumQuantity: quantity.optional(), maximumQuantity: quantity.optional()
  }).strict().optional(),
  benefit: benefitSchema,
  mostExpensiveUnits: quantity.optional(),
  maximumDiscount: money.optional(),
  stop: z.boolean().default(false),
  percentageBasis: z.enum(['ORIGINAL', 'COMPOUND']).default('COMPOUND'),
  catalogGroup: z.object({ id: z.string().min(1), role: z.enum(['BASELINE', 'REPLACEMENT']) }).strict().optional()
}).strict().superRefine((promotion, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (promotion.valid_from && promotion.valid_to) {
    if (promotion.valid_from.length === 10 && promotion.valid_to.length === 10) {
      if (promotion.valid_to < promotion.valid_from) error('End date must not precede start date')
    } else if (promotion.valid_from.length > 10 && promotion.valid_to.length > 10
      && Date.parse(promotion.valid_to) <= Date.parse(promotion.valid_from)) error('End timestamp must follow start timestamp')
  }
  if (promotion.scope === 'CATALOG') {
    if (promotion.requires_redemption) error('Catalog coupon promotions are unsupported')
    if (!['PERCENT', 'FIXED', 'TARGET_PRICE'].includes(promotion.benefit.type)) error('Unsupported catalog benefit')
    if (promotion.benefit.type === 'FIXED' && promotion.benefit.per !== 'UNIT') error('Catalog fixed benefits must be per UNIT')
    if (promotion.maximumDiscount !== undefined || promotion.mostExpensiveUnits !== undefined) error('Catalog pricing cannot depend on cart-wide caps or unit selection')
    if (promotion.conditions) error('Catalog pricing cannot depend on cart conditions')
    if (promotion.benefit.type === 'FIXED' && promotion.benefit.maxQuantityPerLine !== undefined) error('Catalog pricing cannot depend on line quantities')
  } else if (promotion.catalogGroup) error('catalogGroup is only valid for catalog promotions')
  if ((promotion.scope === 'SHIPPING') !== (promotion.benefit.type === 'SHIPPING_FREE')) error('Shipping scope requires SHIPPING_FREE, and vice versa')
  if (promotion.benefit.type === 'BOGO' && promotion.benefit.free > promotion.benefit.buy) error('BOGO free must not exceed buy')
  if (promotion.benefit.type === 'PRODUCT_SET' && new Set(promotion.benefit.skus).size !== promotion.benefit.skus.length) error('Product set SKUs must be unique')
  if (promotion.benefit.type === 'TIERS' && new Set(promotion.benefit.tiers.map(t => t.minimum)).size !== promotion.benefit.tiers.length) error('Tier thresholds must be unique')
  if (promotion.benefit.type === 'TIERS' && promotion.benefit.metric === 'QUANTITY'
    && promotion.benefit.tiers.some(t => !Number.isInteger(t.minimum))) error('Quantity tier thresholds must be integers')
  if (promotion.benefit.type === 'SHIPPING_FREE' && promotion.benefit.includeSlower && !promotion.benefit.referenceMethodCode) error('Slower-free requires a reference method')
  if (promotion.conditions?.minimumQuantity !== undefined && promotion.conditions.maximumQuantity !== undefined
    && promotion.conditions.maximumQuantity < promotion.conditions.minimumQuantity) error('Maximum quantity must not be below minimum quantity')
  if (promotion.conditions?.minimumSubtotal !== undefined && promotion.conditions.maximumSubtotal !== undefined
    && promotion.conditions.maximumSubtotal < promotion.conditions.minimumSubtotal) error('Maximum subtotal must not be below minimum subtotal')
})

export const promotionProfileSchema = z.object({
  schemaVersion: z.literal(2), enabled: z.boolean(), websiteId: z.string().min(1),
  websites: z.array(z.object({
    id: z.string().min(1), currency: z.string().regex(/^[A-Z]{3}$/),
    timeZone: z.string().refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false } }, 'Invalid time zone'),
    storeIds: z.array(z.number().int().nonnegative())
  }).strict()).min(1),
  promotions: z.array(enginePromotionSchema).max(10000)
}).strict().superRefine((profile, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (!profile.websites.some(w => w.id === profile.websiteId)) error('Current website must be configured')
  if (new Set(profile.websites.map(w => w.id)).size !== profile.websites.length) error('Duplicate website IDs')
  if (new Set(profile.websites.flatMap(w => w.storeIds)).size !== profile.websites.flatMap(w => w.storeIds).length) error('Store IDs must map to exactly one website')
  if (new Set(profile.promotions.map(p => p.id)).size !== profile.promotions.length) error('Duplicate promotion IDs')
  for (const promotion of profile.promotions) {
    if (promotion.websiteIds?.some(id => !profile.websites.some(w => w.id === id))) error(`Unknown website on ${promotion.id}`)
    if (Object.keys(promotion.conditions?.minimumSubtotalByWebsite ?? {}).some(id => !profile.websites.some(w => w.id === id))) error(`Unknown threshold website on ${promotion.id}`)
    if (promotion.valid_from && promotion.valid_to && (promotion.valid_from.length === 10) !== (promotion.valid_to.length === 10)) {
      for (const website of profile.websites.filter(value => !promotion.websiteIds || promotion.websiteIds.includes(value.id))) {
        if (promotionBoundary(promotion.valid_to, website.timeZone, true) <= promotionBoundary(promotion.valid_from, website.timeZone)) {
          error(`End must follow start on ${promotion.id}/${website.id}`)
        }
      }
    }
  }
})

export type PromotionProfile = z.infer<typeof promotionProfileSchema>
export type EnginePromotion = z.infer<typeof enginePromotionSchema>
export type PromotionSelector = z.infer<typeof selectorSchema>
export interface PromotionEngineItem {
  id: string; sku: string; quantity: number
  /** Commerce unit price in minor units; it already includes native catalog price rules. */
  unitPrice: number
  categoryIds?: string[]; attributes?: Record<string, string | number | boolean>
  /** Verified subscription line facts (for future S1-S7 subscription conditions). */
  subscription?: {
    isSubscription: boolean
    subscriptionId?: string
    planId?: string
    cycleNumber?: number
    subscriberSince?: string
    renewalCycleId?: string
  }
}
export interface PromotionEngineInput {
  websiteId: string; currency: string; time: number | string
  customerGroup?: string; customerId?: string; segmentIds?: readonly string[]
  authorizedPromotionIds?: ReadonlySet<string>; checkBudget?: () => void
  items: readonly PromotionEngineItem[]
  shippingMethods?: readonly { code: string; amount: number; rank: number }[]
  legacyRules?: readonly Rule[]; legacyOffers?: readonly PricingOffer[]
  /** Internal: enables legacy-only stacking modes when evaluating a snapshot without an active promotion_profile. */
  allowLegacyStacking?: boolean
  /** Internal: mirrors config.stacking_behavior.allow_shipping_discount_override for legacy ITEM stop_scope_processing. */
  allowShippingOverride?: boolean
}
export interface AppliedEnginePromotion {
  id: string; description: string; scope: EnginePromotion['scope']; placement: 'ITEM' | 'CART' | 'SHIPPING'
  discount: number; allocations: Map<string, number>; shippingAllocations: Map<string, number>
}
export interface PromotionDecision {
  id: string; description: string; scope: EnginePromotion['scope']
  outcome: 'APPLIED' | 'SKIPPED'; reason: string; discount: number
}
export interface PromotionEngineLineResult {
  id: string; sku: string; quantity: number; unitPrice: number; cartDiscount: number; subtotal: number; total: number
}
export interface PromotionEngineResult {
  subtotal: number; cartDiscount: number; discount: number; total: number
  lines: Map<string, PromotionEngineLineResult>
  cartAllocations: Map<string, number>; allocations: Map<string, number>
  shippingMethods: Map<string, { code: string; amount: number; discount: number; total: number; rank: number }>
  applied: AppliedEnginePromotion[]; decisions: PromotionDecision[]
  /** Spend each eligible rule was measured against (minor units), used by approaching-promotions. */
  bases?: ReadonlyMap<string, number>
}
