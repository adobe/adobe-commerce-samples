import * as z from 'zod'
import { configSchema } from './config'
import { storefrontBindingSchema } from './storefront'
import { pricingOffersSchema, removedOfferType } from './offers'
import { promotionProfileSchema } from '../promotion-engine/types'
import { scopeFields, storeMapSchema } from './scope'

const money = z.number().finite().min(0).max(1_000_000_000)
const isoDate = z.iso.datetime({ offset: true })
export const ruleSchema = z.object({
  id: z.string().min(1).max(100),
  description: z.string().min(1).max(500),
  status: z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'EXPIRED', 'ARCHIVED']),
  valid_from: isoDate,
  valid_to: isoDate,
  priority: z.number().int(),
  scope: z.enum(['ITEM', 'CART', 'SHIPPING']),
  stacking_mode: z.enum(['ADDITIVE', 'COMPOUND', 'EXCLUSIVE_GLOBAL', 'BEST_VALUE']).optional(),
  /** STEP: `value` off for every `step_amount` of eligible spend. */
  kind: z.enum(['PERCENT', 'FIXED', 'MILESTONE', 'STEP', 'QUANTITY_TIERS', 'PRODUCT_SET', 'GROUP_PRICE']),
  value: money,
  step_amount: money.positive().optional(),
  /** Most this promotion can take off one order (percent and every-$X promotions). */
  maximum_discount: money.positive().optional(),
  minimum_subtotal: money.default(0),
  skus: z.array(z.string().min(1)).max(10000).default([]),
  customer_groups: z.array(z.string()).default([]),
  customer_ids: z.array(z.string().regex(/^[1-9]\d*$/)).max(10000).default([]),
  category_ids: z.array(z.string().min(1)).max(10000).default([]),
  milestones: z.array(z.object({ threshold: money, discount: money }).strict()).default([]),
  quantity_tiers: z.array(z.object({
    minimum: z.number().int().positive().max(100_000_000),
    discount_type: z.enum(['PERCENT', 'AMOUNT_OFF']),
    value: money
  }).strict()).optional(),
  tier_aggregation: z.enum(['LINE', 'TARGET']).optional(),
  set_items: z.array(z.object({
    sku: z.string().min(1),
    quantity: z.number().int().positive().max(100_000)
  }).strict()).optional(),
  set_discount_type: z.enum(['SET_PRICE', 'PERCENT']).optional(),
  set_limit: z.number().int().positive().max(100_000).optional(),
  group_size: z.number().int().min(2).max(100_000).optional(),
  group_selection: z.enum(['MOST_EXPENSIVE', 'CHEAPEST']).optional(),
  group_limit: z.number().int().positive().max(100_000).optional(),
  stop_further_processing: z.boolean().default(false),
  stop_scope_processing: z.boolean().default(false),
  exclusive_group: z.string().optional(),
  requires_redemption: z.boolean().default(false),
  ...scopeFields
}).strict().superRefine((rule, ctx) => {
  if (Date.parse(rule.valid_to) <= Date.parse(rule.valid_from)) {
    ctx.addIssue({ code: 'custom', message: 'valid_to must follow valid_from' })
  }
  if ((rule.kind === 'PERCENT' || (rule.kind === 'PRODUCT_SET' && rule.set_discount_type === 'PERCENT')) && rule.value > 100) {
    ctx.addIssue({ code: 'custom', message: 'Percentage cannot exceed 100' })
  }
  if ((rule.kind === 'STEP') !== (rule.step_amount !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['step_amount'], message: 'A spend step is required for, and only for, every-$X promotions' })
  }
  if (rule.maximum_discount !== undefined && rule.kind !== 'PERCENT' && rule.kind !== 'STEP') {
    ctx.addIssue({ code: 'custom', path: ['maximum_discount'], message: 'Only percentage and every-$X promotions take a maximum discount' })
  }
  if (rule.kind === 'QUANTITY_TIERS') {
    const tiers = rule.quantity_tiers ?? []
    if (!tiers.length) ctx.addIssue({ code: 'custom', path: ['quantity_tiers'], message: 'Add at least one quantity tier' })
    if (new Set(tiers.map(t => t.minimum)).size !== tiers.length) {
      ctx.addIssue({ code: 'custom', path: ['quantity_tiers'], message: 'Quantity tier thresholds must be unique' })
    }
    if (tiers.some(t => t.discount_type === 'PERCENT' && t.value > 100)) {
      ctx.addIssue({ code: 'custom', path: ['quantity_tiers'], message: 'Percentage cannot exceed 100' })
    }
  } else if (rule.quantity_tiers?.length || rule.tier_aggregation !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['quantity_tiers'], message: 'Quantity tiers only apply to quantity-tier promotions' })
  }
  if (rule.kind === 'PRODUCT_SET') {
    const items = rule.set_items ?? []
    if (!items.length) ctx.addIssue({ code: 'custom', path: ['set_items'], message: 'Add at least one product to the set' })
    if (new Set(items.map(i => i.sku)).size !== items.length) {
      ctx.addIssue({ code: 'custom', path: ['set_items'], message: 'Each product in a set may appear only once' })
    }
    if (!rule.set_discount_type) {
      ctx.addIssue({ code: 'custom', path: ['set_discount_type'], message: 'Choose a set price or percent off the set' })
    }
  } else if (rule.set_items?.length || rule.set_discount_type !== undefined || rule.set_limit !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['set_items'], message: 'Product set fields only apply to product-set promotions' })
  }
  if (rule.kind === 'GROUP_PRICE') {
    if (!rule.group_size || rule.group_size < 2) {
      ctx.addIssue({ code: 'custom', path: ['group_size'], message: 'Group price requires a group size of at least 2' })
    }
  } else if (rule.group_size !== undefined || rule.group_selection !== undefined || rule.group_limit !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['group_size'], message: 'Group price fields only apply to group-price promotions' })
  }
})

/**
 * Fields from when publications carried a copy of the Commerce catalog and B2B contract prices.
 * Product data now comes from the checkout payload and live Catalog Service lookups, so stored
 * copies are ignored on read.
 */
export function stripRemovedCatalogFields(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const { catalog: _catalog, contracts: _contracts, ...current } = raw as Record<string, unknown>
  return current
}

const currentSnapshotSchema = z.object({
  revision: z.string().min(1),
  store_id: z.number().int().positive(),
  base_currency_code: z.string().length(3),
  published_at: isoDate,
  expires_at: isoDate,
  config: configSchema,
  rules: z.array(ruleSchema).max(10000),
  offers: pricingOffersSchema.default([]),
  promotion_profile: promotionProfileSchema.optional(),
  /** Catalog Service address for live product lookups; absent on publications made before it existed. */
  storefront: storefrontBindingSchema.optional(),
  /** Every store view of the instance, for scoped promotions; absent on publications made before scopes. */
  stores: storeMapSchema.optional()
}).strict().superRefine((s, ctx) => {
  if (Date.parse(s.expires_at) <= Date.parse(s.published_at)) ctx.addIssue({ code: 'custom', message: 'Invalid snapshot lifetime' })
  if (s.stores && !s.stores.some(view => view.id === s.store_id && view.currency === s.base_currency_code)) {
    ctx.addIssue({ code: 'custom', path: ['stores'], message: 'The store map must include the publication store in its currency.' })
  }
  if (new Set(s.rules.map(rule => rule.id)).size !== s.rules.length) ctx.addIssue({ code: 'custom', message: 'Duplicate rules keys' })
  const ids = [...s.rules.map(rule => rule.id), ...s.offers.map(offer => offer.id), ...s.promotion_profile?.promotions.map(promotion => promotion.id) ?? []]
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Campaign IDs must be unique across rules and pricing offers.' })
  if (s.promotion_profile) {
    const profile = s.promotion_profile
    const website = profile.websites.find(value => value.id === profile.websiteId)
    if (!website?.storeIds.includes(s.store_id) || website.currency !== s.base_currency_code) {
      ctx.addIssue({ code: 'custom', path: ['promotion_profile'], message: 'Promotion Engine website must match the publication store and currency.' })
    }
    if (profile.enabled) {
      const executable = profile.promotions.filter(value => ['ACTIVE', 'SCHEDULED'].includes(value.status)
        || value.status === 'DRAFT' && value.requires_redemption)
      if (executable.some(value => value.scope === 'SHIPPING')) {
        ctx.addIssue({ code: 'custom', path: ['promotion_profile'], message: 'Native shipping-rate modification needs a verified Commerce adapter. Keep shipping definitions disabled until that binding exists.' })
      }
      if (s.rules.some(value => (['ACTIVE', 'SCHEDULED'].includes(value.status) || value.status === 'DRAFT' && value.requires_redemption)
        && (['BEST_VALUE', 'EXCLUSIVE_GLOBAL'].includes(value.stacking_mode ?? s.config.stacking_behavior.default_stacking_mode)
          || value.stop_scope_processing || value.exclusive_group))) {
        ctx.addIssue({ code: 'custom', path: ['promotion_profile'], message: 'Legacy global exclusivity and best-value campaigns cannot be combined with Promotion Engine item-local stacking.' })
      }
      if (s.offers.some(value => ['ACTIVE', 'SCHEDULED'].includes(value.status) && value.type !== 'BOGO' && value.type !== 'FREE_SHIPPING' && value.type !== 'NEXT_ORDER' && value.type !== 'GWP' && !removedOfferType(value.type))) {
        ctx.addIssue({ code: 'custom', path: ['promotion_profile'], message: 'Migrate legacy pricing offers to explicit Promotion Engine benefits before enabling this profile.' })
      }
    }
  }
})

export const snapshotSchema = z.preprocess(stripRemovedCatalogFields, currentSnapshotSchema)

export type Rule = z.infer<typeof ruleSchema>
export type Snapshot = z.infer<typeof snapshotSchema>
export type Scope = Rule['scope']
