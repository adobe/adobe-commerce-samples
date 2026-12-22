import * as z from 'zod'

const identifier = z.string().uuid()
const importCursor = z.string().length(73).refine(value => {
  const parts = value.split(':')
  return parts.length === 2 && parts.every(part => identifier.safeParse(part).success)
}, 'Invalid import cursor.')
export const couponCodeSchema = z.string().trim().toUpperCase().min(4).max(64).regex(/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/)
export const promotionUsagePolicySchema = z.object({
  maximumUses: z.number().int().positive().max(1000000000).optional(),
  maximumUsesPerCustomer: z.number().int().positive().max(1000000000).optional()
}).strict().refine(policy => policy.maximumUses !== undefined || policy.maximumUsesPerCustomer !== undefined,
  'Configure at least one promotion usage limit.')
export type PromotionUsagePolicy = z.infer<typeof promotionUsagePolicySchema>
export const couponPoolSchema = z.object({
  id: identifier,
  name: z.string().trim().min(1).max(200),
  promotionId: z.string().min(1).max(100),
  type: z.enum(['SHARED', 'UNIQUE']),
  status: z.enum(['DRAFT', 'ACTIVE', 'SUSPENDED']),
  maximumUses: z.number().int().positive().max(1000000000).optional(),
  promotionUsagePolicy: promotionUsagePolicySchema.optional(),
  promotionHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expiresAt: z.iso.datetime({ offset: true }),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true })
}).strict()
export type CouponPool = z.infer<typeof couponPoolSchema>

export const couponRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('couponPools'), after: identifier.optional() }).strict(),
  z.object({ operation: z.literal('couponImports'), after: importCursor.optional() }).strict(),
  z.object({
    operation: z.literal('couponImport'), poolId: identifier, version: z.number().int().positive(),
    requestId: identifier, source: z.string().trim().min(1).max(100),
    codes: z.array(couponCodeSchema).min(1).max(1000)
      .refine(codes => new Set(codes).size === codes.length, 'Imported codes must be unique.')
  }).strict(),
  z.object({ operation: z.literal('couponBatches'), poolId: identifier, after: identifier.optional() }).strict(),
  z.object({ operation: z.literal('couponViewBatch'), poolId: identifier, requestId: identifier }).strict(),
  z.object({
    operation: z.literal('couponResumeBatch'), poolId: identifier, requestId: identifier, version: z.number().int().positive()
  }).strict(),
  z.object({
    operation: z.literal('couponActivatePool'), poolId: identifier, version: z.number().int().positive(),
    maximumUses: z.number().int().positive().max(1000000000)
  }).strict(),
  z.object({
    operation: z.literal('couponCreatePool'), id: identifier,
    name: z.string().trim().min(1).max(200), promotionId: z.string().min(1).max(100),
    type: z.enum(['SHARED', 'UNIQUE']), expiresAt: z.iso.datetime({ offset: true }),
    promotionUsagePolicy: promotionUsagePolicySchema.optional(),
    maximumUses: z.number().int().positive().max(1000000000).optional()
  }).strict(),
  z.object({
    operation: z.literal('couponIssue'), poolId: identifier, version: z.number().int().positive(),
    requestId: identifier, count: z.number().int().min(1).max(1000),
    prefix: z.string().trim().toUpperCase().max(12).regex(/^[A-Z0-9]*$/).default(''),
    sharedCode: couponCodeSchema.optional()
  }).strict(),
  z.object({ operation: z.literal('couponInspect'), code: couponCodeSchema }).strict(),
  z.object({
    operation: z.literal('couponSuspendPool'), poolId: identifier, version: z.number().int().positive()
  }).strict()
])
export type CouponRequest = z.infer<typeof couponRequestSchema>

export const couponCheckoutSchema = z.object({
  state: z.enum(['DISABLED', 'SANDBOX', 'SANDBOX_READY', 'READY', 'BLOCKED']),
  message: z.string().min(1),
  testPoolIds: z.array(identifier).max(25)
})
export type CouponCheckout = z.infer<typeof couponCheckoutSchema>

export const couponCodeUsageSchema = z.object({
  state: z.enum(['AVAILABLE', 'HELD', 'REDEEMED', 'DRAFT', 'SUSPENDED', 'EXPIRED', 'CHANGED', 'SCHEDULED']),
  committed: z.number().int().nonnegative(),
  available: z.number().int().nonnegative(),
  reserved: z.number().int().nonnegative()
})
export const couponResponseSchema = z.object({
  redemptionEnabled: z.boolean(),
  checkout: couponCheckoutSchema.optional(),
  pools: z.array(couponPoolSchema),
  next: identifier.nullable(),
  batches: z.array(z.object({
    requestId: identifier, createdAt: z.iso.datetime({ offset: true }), status: z.literal('PENDING').optional()
  })).max(20).optional(),
  batchesNext: identifier.nullable().optional(),
  imports: z.array(z.object({
    source: z.string().trim().min(1).max(100), requestId: identifier, poolId: identifier,
    status: z.enum(['PENDING', 'COMPLETE']), count: z.number().int().min(1).max(1000),
    createdAt: z.iso.datetime({ offset: true })
  }).strict()).max(20).optional(),
  importsNext: importCursor.nullable().optional(),
  batch: z.object({ requestId: identifier, codes: z.array(couponCodeSchema), count: z.number().int().positive() }).optional(),
  codeUsage: z.array(couponCodeUsageSchema).max(1000).optional(),
  inspection: z.object({
    inventoryStatus: z.enum(['NOT_FOUND', 'DRAFT', 'ACTIVE', 'SUSPENDED', 'EXPIRED']),
    poolId: identifier.optional(), promotionId: z.string().optional(),
    usage: couponCodeUsageSchema.optional(),
    authorized: z.literal(false), reason: z.enum(['CHECKOUT_REDEMPTION_NOT_ENABLED', 'INVENTORY_ONLY'])
  }).optional()
}).strict()
export type CouponResponse = z.infer<typeof couponResponseSchema>
