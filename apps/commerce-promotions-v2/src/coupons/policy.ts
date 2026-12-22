import type { DbClient } from '@adobe/aio-lib-db'
import { AppError } from '../errors'
import type { PromotionUsagePolicy } from '../types/coupons'
import { findDocument } from '../db/documents'
import { ManagementError } from '../runtime/management-error'
import { promotionFingerprint } from './authorization'
import { MAX_CART_COUPONS, MAX_CONFIGURED_CART_COUPONS } from '../types/redemption'
import { CouponError } from './errors'

export function configuredCartCouponMaximum(value: unknown): number {
  const configured = typeof value === 'string' ? value.trim() : value
  if (configured === undefined || configured === '') return MAX_CART_COUPONS
  const maximum = typeof configured === 'string' && /^[1-9]\d*$/.test(configured)
    ? Number(configured) : configured
  if (typeof maximum !== 'number' || !Number.isSafeInteger(maximum)
    || maximum < 1 || maximum > MAX_CONFIGURED_CART_COUPONS) {
    throw new CouponError(503, 'COUPON_POLICY_INVALID', 'The cart coupon limit is not configured correctly.')
  }
  return maximum
}

export interface PromotionCouponPolicy {
  _id: string
  storeId: number
  promotionId: string
  policy: PromotionUsagePolicy
}
export async function readPromotionCouponPolicy(db: DbClient, storeId: number, promotionId: string) {
  return findDocument(db.collection<PromotionCouponPolicy>('coupon_promotion_policies'), { _id: `${storeId}:${promotionId}`, storeId })
}
export async function configurePromotionCouponPolicy(
  db: DbClient, storeId: number, promotionId: string, policy: PromotionUsagePolicy
) {
  const collection = db.collection<PromotionCouponPolicy>('coupon_promotion_policies')
  let saved = await readPromotionCouponPolicy(db, storeId, promotionId)
  if (!saved) {
    const proposed = { _id: `${storeId}:${promotionId}`, storeId, promotionId, policy }
    try {
      const result = await collection.insertOne(proposed)
      if (result.acknowledged !== true) throw new AppError('COUPON_PROMOTION_POLICY_NOT_ACKNOWLEDGED')
      saved = proposed
    } catch (error) {
      saved = await readPromotionCouponPolicy(db, storeId, promotionId)
      if (!saved) throw error
    }
  }
  if (promotionFingerprint(saved.policy) !== promotionFingerprint(policy)) {
    throw new ManagementError(409, 'All coupon pools for a promotion must use the same immutable promotion usage policy.')
  }
  return saved.policy
}
