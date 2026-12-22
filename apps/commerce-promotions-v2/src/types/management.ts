import { storeMapSchema } from './scope'
import * as z from 'zod'
import { ruleSchema, type Rule } from './rules'
import { configSchema } from './config'
import { pricingOffersSchema } from './offers'
import { commerceEntitySchema } from './commerce-data'
import { couponCheckoutSchema } from './coupons'
import { approvalRequestsSchema, promotionApprovalStateSchema } from './approvals'

const validateManagedRules = (rules: Rule[], ctx: z.RefinementCtx) => {
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) {
    ctx.addIssue({ code: 'custom', message: 'Promotion IDs must be unique' })
  }
  if (rules.some(rule => rule.scope === 'SHIPPING')) {
    ctx.addIssue({ code: 'custom', message: 'Shipping discounts are not supported yet' })
  }
  if (rules.some(rule => rule.requires_redemption && !['DRAFT', 'ARCHIVED'].includes(rule.status))) {
    ctx.addIssue({ code: 'custom', message: 'Coupon-required promotions must remain Draft or Archived; activate their codes in Coupons instead.' })
  }
  rules.forEach((rule, index) => {
    if (rule.kind === 'STEP' && !(rule.value > 0)) {
      ctx.addIssue({ code: 'custom', path: [index, 'value'], message: 'Every-$X promotions need a positive discount per step.' })
    }
    if (rule.kind === 'MILESTONE' && (!rule.milestones.length
      || rule.milestones.some(tier => tier.threshold <= 0)
      || new Set(rule.milestones.map(tier => tier.threshold)).size !== rule.milestones.length)) {
      ctx.addIssue({ code: 'custom', path: [index, 'milestones'], message: 'Spend tiers require distinct positive thresholds.' })
    }
    if (rule.kind === 'QUANTITY_TIERS' && (!(rule.quantity_tiers?.length)
      || rule.quantity_tiers.some(tier => tier.value <= 0)
      || new Set(rule.quantity_tiers.map(tier => tier.minimum)).size !== rule.quantity_tiers.length)) {
      ctx.addIssue({ code: 'custom', path: [index, 'quantity_tiers'], message: 'Quantity tiers require distinct thresholds and positive discounts.' })
    }
    if (rule.kind === 'PRODUCT_SET' && rule.set_discount_type === 'PERCENT' && !(rule.value > 0 && rule.value <= 100)) {
      ctx.addIssue({ code: 'custom', path: [index, 'value'], message: 'Product set percentage must be between 0 and 100.' })
    }
    if (rule.kind === 'GROUP_PRICE' && !(rule.group_size && rule.group_size >= 2)) {
      ctx.addIssue({ code: 'custom', path: [index, 'group_size'], message: 'Group price requires a group size of at least 2.' })
    }
  })
}

export const managedRulesSchema = z.array(ruleSchema).max(10000).superRefine(validateManagedRules)

export const rolloutSchema = z.object({
  id: z.string(), revision: z.string(),
  status: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'DISPATCH_UNKNOWN']),
  requestedAt: z.string(), requestedBy: z.string(),
  finishedAt: z.string().optional(), runUrl: z.string().url().optional(),
  message: z.string().optional()
})
export type Rollout = z.infer<typeof rolloutSchema>

export const managerStateSchema = z.object({
  couponCheckout: couponCheckoutSchema.optional(),
  version: z.number().int().nonnegative(),
  rules: managedRulesSchema,
  /** Approval state keyed by promotion ID; promotions without an approval requirement are absent. */
  approvals: z.record(z.string().min(1).max(100), promotionApprovalStateSchema).default({}),
  offers: pricingOffersSchema.default([]),
  config: configSchema,
  storeId: z.number().int().positive(),
  currency: z.string(),
  baselineRevision: z.string().nullable(),
  liveRevision: z.string().nullable(),
  liveExpiresAt: z.iso.datetime({ offset: true }).nullable(),
  deployedRules: z.array(ruleSchema),
  deployedOffers: pricingOffersSchema.default([]),
  deployedSetupFingerprint: z.string().nullable().default(null),
  setupFingerprint: z.string(),
  /** Every store view of the instance; empty until the Commerce association is configured. */
  stores: storeMapSchema.default([]),
  rollout: rolloutSchema.nullable(),
  rolloutConfigured: z.boolean(),
  updatedAt: z.string().nullable()
})
export type ManagerState = z.infer<typeof managerStateSchema>

export const managementRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('dashboard') }).strict(),
  z.object({ operation: z.literal('commerceStatus') }).strict(),
  z.object({
    operation: z.literal('commerceSearch'), entity: commerceEntitySchema,
    query: z.string().max(200).default(''), page: z.number().int().min(1).max(100000).default(1),
    pageSize: z.number().int().min(1).max(100).default(25), ids: z.array(z.string().min(1)).min(1).max(100).optional()
  }).strict(),
  z.object({ operation: z.literal('load') }).strict(),
  z.object({
    operation: z.literal('approvePromotion'), version: z.number().int().nonnegative(),
    promotionId: z.string().min(1).max(100)
  }).strict(),
  z.object({
    operation: z.literal('previewProducts'),
    skus: z.array(z.string().min(1).max(256)).min(1).max(50).optional(),
    items: z.array(z.object({
      sku: z.string().min(1).max(256),
      parentSku: z.string().min(1).max(256).optional()
    }).strict()).min(1).max(50).optional(),
    customerGroup: z.string().regex(/^(?:0|[1-9]\d*)$/).optional()
  }).strict().refine(value => !!(value.skus?.length || value.items?.length), { message: 'skus or items is required' }),
  z.object({
    operation: z.literal('productVariants'),
    sku: z.string().min(1).max(256)
  }).strict(),
  z.object({
    operation: z.literal('save'), version: z.number().int().nonnegative(), rules: managedRulesSchema,
    offers: pricingOffersSchema.optional(),
    approvalRequests: approvalRequestsSchema.optional(),
    config: configSchema.optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional()
  }).strict(),
  z.object({
    operation: z.literal('deploy'), version: z.number().int().nonnegative(),
    expiresAt: z.iso.datetime({ offset: true })
  }).strict()
])

export type ManagementRequest = z.infer<typeof managementRequestSchema>

export const rolloutInProgress = (rollout: Rollout | null | undefined) =>
  !!rollout && ['QUEUED', 'RUNNING', 'DISPATCH_UNKNOWN'].includes(rollout.status)
