import * as z from 'zod'
import { AppError } from '../errors'
import { couponCodeSchema } from './coupons'
import type { Rule } from './rules'
import type { PricingOffer } from './offers'
import type { EnginePromotion } from '../promotion-engine/types'
import type { PromotionUsagePolicy } from './coupons'

export const MAX_CART_COUPONS = 5
export const MAX_CONFIGURED_CART_COUPONS = 100
export const MAX_SHARED_CLAIMS = 1000
export const RESERVATION_MS = 15 * 60 * 1000

const cartId = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/)
export const shopperCouponRequestSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('status'), cartId }).strict(),
  z.object({
    operation: z.literal('rewards'), cartId,
    orderId: z.string().regex(/^[1-9]\d*$/).optional()
  }).strict(),
  z.object({
    operation: z.literal('apply'), cartId, requestId: z.string().uuid(),
    version: z.number().int().nonnegative(),
    codes: z.array(couponCodeSchema).min(1).max(MAX_CONFIGURED_CART_COUPONS)
  }).strict(),
  z.object({
    operation: z.literal('remove'), cartId, requestId: z.string().uuid(),
    version: z.number().int().positive(), code: couponCodeSchema.optional()
  }).strict()
])
export type ShopperCouponRequest = z.infer<typeof shopperCouponRequestSchema>

export interface CouponEntitlement {
  codeId: string
  poolId: string
  promotionId: string
  capacity: number
  expiresAt: number
  cycleId?: string
  benefit?: Rule | PricingOffer | EnginePromotion
  usagePolicy?: PromotionUsagePolicy
}
export interface CouponBudget { codeId: string; capacity: number; cycleId?: string }
export interface CouponRemoval {
  codeId: string
  promotionId: string
  reasonCode: string
  messageKey: string
}
export interface CouponReconciliation {
  sourceVersion: number
  maximum: number
  removed: CouponRemoval[]
}
export type ReservationPhase = 'PREPARING' | 'RESERVED' | 'FENCING' | 'FENCED' | 'COMMITTED' | 'FAILED' | 'RELEASED' | 'EXPIRED' | 'CANCELLING' | 'CANCELLED'

/**
 * Every coordinator phase change the ledger may persist. Same-phase entries are metadata
 * updates (for example claim compaction). Keyed by every phase, so adding a phase fails
 * type-checking until its transitions are declared.
 */
export const RESERVATION_TRANSITIONS: Readonly<Record<ReservationPhase, readonly ReservationPhase[]>> = Object.freeze({
  PREPARING: ['RESERVED', 'FAILED', 'EXPIRED'],
  RESERVED: ['PREPARING', 'FENCING', 'FENCED', 'FAILED', 'EXPIRED'],
  FENCING: ['RESERVED', 'FENCED', 'EXPIRED'],
  FENCED: ['COMMITTED'],
  COMMITTED: ['COMMITTED', 'CANCELLING'],
  CANCELLING: ['CANCELLED'],
  CANCELLED: ['CANCELLED'],
  FAILED: ['FAILED', 'RELEASED'],
  EXPIRED: ['FAILED', 'RELEASED'],
  RELEASED: ['PREPARING']
})

export function assertReservationTransition(from: ReservationPhase, to: ReservationPhase): void {
  if (!RESERVATION_TRANSITIONS[from].includes(to)) throw new AppError('COUPON_INVALID_PHASE_TRANSITION')
}
export interface CouponReservation {
  _id: string
  version: number
  storeId: number
  quoteId: string
  owner: string
  attemptId: string
  requestId: string
  revision: string
  cartHash: string
  phase: ReservationPhase
  coupons: CouponEntitlement[]
  budgets?: CouponBudget[]
  encryptedCodes?: string
  customerKey?: string
  leaseExpiresAt?: number
  reconciliation?: CouponReconciliation
  removals?: CouponRemoval[]
  previous: { attemptId: string; coupons: CouponEntitlement[]; budgets?: CouponBudget[] } | null
  expiresAt: number
  updatedAt: number
  orderKey?: string
  orderId?: string
  compactedAt?: number
  nextCheckAt?: number
}
export interface CouponUsage {
  _id: string
  version: number
  capacity: number
  available: number
  committed: number
  claims: Record<string, { phase: 'HELD' | 'COMMITTED' | 'RELEASED'; expiresAt: number; orderKey?: string }>
}
export interface CouponOperation {
  _id: string
  fingerprint: string
  attemptId: string
}
