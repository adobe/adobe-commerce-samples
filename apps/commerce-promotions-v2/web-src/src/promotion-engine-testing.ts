import * as z from 'zod'
import { promotionProfileSchema, type PromotionProfile, type PromotionSelector } from '../../src/promotion-engine/types'
import { requestManagement, type ConnectionSettings } from './management'
import { enginePreviewRequestSchema } from '../../src/types/promotion-engine-management'

export const promotionProfileStateSchema = z.object({
  storeId: z.number().int().positive(), version: z.number().int().nonnegative(),
  revision: z.string().uuid().nullable(), profile: promotionProfileSchema.nullable()
})
export type PromotionProfileState = z.infer<typeof promotionProfileStateSchema>

export type EnginePreviewRequest = z.infer<typeof enginePreviewRequestSchema>

export function withExcludedSkus(exclude: PromotionSelector | undefined, skus: string[]): PromotionSelector | undefined {
  const { skus: _skus, ...rest } = exclude ?? {}
  if (skus.length) return { ...rest, skus }
  return rest.categoryIds?.length || Object.keys(rest.attributes ?? {}).length ? rest : undefined
}

export function editPromotionWebsite(profile: PromotionProfile, patch: Partial<PromotionProfile['websites'][number]>): PromotionProfile {
  const oldId = profile.websiteId
  const id = patch.id ?? oldId
  return {
    ...profile, websiteId: id,
    websites: profile.websites.map(value => value.id === oldId ? { ...value, ...patch } : value),
    promotions: profile.promotions.map(promotion => ({
      ...promotion,
      ...(promotion.websiteIds ? { websiteIds: promotion.websiteIds.map(value => value === oldId ? id : value) } : {}),
      ...(promotion.conditions?.minimumSubtotalByWebsite ? { conditions: {
        ...promotion.conditions,
        minimumSubtotalByWebsite: Object.fromEntries(Object.entries(promotion.conditions.minimumSubtotalByWebsite)
          .map(([key, value]) => [key === oldId ? id : key, value]))
      } } : {})
    }))
  }
}

const money = z.number().int().nonnegative()
const allocation = z.object({ itemId: z.string(), amount: money })
export const enginePreviewResultSchema = z.object({
  version: z.literal(1), mode: z.literal('PREVIEW'), currency: z.string(), moneyUnit: z.literal('MINOR_UNITS'), minorUnitDigits: z.number().int().min(0).max(4),
  reservesCoupons: z.literal(false), updatesNativeCart: z.literal(false),
  subtotal: money, cartDiscount: money, discount: money, total: money,
  lines: z.array(z.object({
    id: z.string(), sku: z.string(), quantity: z.number(),
    unitPrice: money, cartDiscount: money, subtotal: money, total: money
  })),
  shippingMethods: z.array(z.object({ code: z.string(), amount: money, discount: money, total: money, rank: z.number() })),
  applied: z.array(z.object({
    id: z.string(), description: z.string(), scope: z.enum(['CATALOG', 'CART', 'SHIPPING']),
    placement: z.enum(['ITEM', 'CART', 'SHIPPING']), discount: money,
    allocations: z.array(allocation), shippingAllocations: z.array(z.object({ code: z.string(), amount: money }))
  })),
  decisions: z.array(z.object({
    id: z.string(), description: z.string(), scope: z.enum(['CATALOG', 'CART', 'SHIPPING']),
    outcome: z.enum(['APPLIED', 'SKIPPED']), reason: z.string(), discount: money
  }))
})
export type EnginePreviewResult = z.infer<typeof enginePreviewResultSchema>

export const readPromotionProfile = async (settings: ConnectionSettings) =>
  promotionProfileStateSchema.parse(await requestManagement(settings, { operation: 'promotionProfile' }))

export function newPromotionProfile(storeId: number, currency: string): PromotionProfile {
  const websiteId = `store-${storeId}`
  return promotionProfileSchema.parse({
    schemaVersion: 2, enabled: false, websiteId,
    websites: [{ id: websiteId, storeIds: [storeId], currency, timeZone: 'UTC' }], promotions: []
  })
}

export async function savePromotionTestProfile(
  settings: ConnectionSettings, state: PromotionProfileState, profile: PromotionProfile,
  enabled: boolean, activationConfirmed = false
) {
  if (enabled && !activationConfirmed) throw new Error('Confirm live activation before enabling Promotion Engine pricing.')
  const parsed = promotionProfileSchema.parse({ ...profile, enabled })
  return promotionProfileStateSchema.extend({ profile: promotionProfileSchema }).parse(await requestManagement(settings, {
    operation: 'savePromotionProfile', version: state.version, profile: parsed
  }))
}

export const previewPromotionEngine = async (settings: ConnectionSettings, request: EnginePreviewRequest) =>
  enginePreviewResultSchema.parse(await requestManagement(settings, enginePreviewRequestSchema.parse(request)))

export const inspectPromotionOrder = async (settings: ConnectionSettings, orderId: string) =>
  requestManagement(settings, { operation: 'orderPromotions', orderId: z.string().regex(/^[1-9]\d*$/, 'Enter a positive numeric order ID.').parse(orderId.trim()) })

export const splitIds = (value: string) => value.split(/[,\s]+/).map(value => value.trim()).filter(Boolean)
