import * as z from 'zod'
import { promotionProfileSchema } from '../promotion-engine/types'

export const enginePreviewRequestSchema = z.object({
  operation: z.literal('evaluatePromotions'), time: z.iso.datetime({ offset: true }).optional(),
  customerGroup: z.string().min(1).optional(), customerId: z.string().regex(/^[1-9]\d*$/).optional(),
  segmentIds: z.array(z.string().min(1)).max(1000).optional(),
  authorizedPromotionIds: z.array(z.string().min(1)).max(100).default([]),
  items: z.array(z.object({
    id: z.string().min(1).max(256), sku: z.string().min(1).max(256),
    parentSku: z.string().min(1).max(256).optional(),
    quantity: z.number().int().positive().max(1_000_000)
  }).strict()).max(1000),
  shippingMethods: z.array(z.object({
    code: z.string().min(1), amount: z.number().int().nonnegative(), rank: z.number().int().nonnegative()
  }).strict()).max(100).optional()
}).strict()

export const promotionProfileRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('promotionProfile'), revision: z.string().uuid().optional() }).strict(),
  z.object({
    operation: z.literal('savePromotionProfile'), version: z.number().int().nonnegative(),
    profile: promotionProfileSchema
  }).strict(),
  enginePreviewRequestSchema
])
