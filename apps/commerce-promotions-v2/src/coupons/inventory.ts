import type { DbClient } from '@adobe/aio-lib-db'
import type { CompiledSnapshot } from '../cache/compile-snapshot'
import type { CodeDocument, PoolDocument } from '../db/repositories/coupons'
import { findDocument } from '../db/documents'
import { ManagementError } from '../runtime/management-error'
import type { CouponEntitlement } from '../types/redemption'
import { couponLookupId, couponSecret } from './keys'
import { promotionFingerprint } from './authorization'
import { readPromotionCouponPolicy } from './policy'
import { couponParentTiming, supportedCouponParent } from './parents'

export async function resolveCouponInventory(
  db: DbClient, publication: CompiledSnapshot | { storeId: number; snapshot: Promise<CompiledSnapshot> },
  coupons: readonly (string | Pick<CouponEntitlement, 'codeId' | 'poolId'>)[], now = Date.now()
): Promise<CouponEntitlement[]> {
  const storeId = 'data' in publication ? publication.data.store_id : publication.storeId
  const snapshotPending = 'data' in publication ? Promise.resolve(publication) : publication.snapshot
  return Promise.all(coupons.map(async coupon => {
    const codeId = typeof coupon === 'string' ? coupon : coupon.codeId
    const readPool = (poolId: string) => findDocument(db.collection<PoolDocument>('coupon_pools'), {
      _id: `${storeId}:${poolId}`, storeId
    })
    const [snapshot, record, expectedPool] = await Promise.all([
      snapshotPending,
      findDocument(db.collection<CodeDocument>('coupon_codes'), { _id: codeId, storeId }),
      typeof coupon === 'string' ? undefined : readPool(coupon.poolId)
    ])
    if (snapshot.data.store_id !== storeId) throw new ManagementError(409, 'Publication store mismatch.')
    if (!record || typeof coupon !== 'string' && record.poolId !== coupon.poolId) {
      throw new ManagementError(409, 'A coupon is invalid or unavailable.')
    }
    const stored = typeof coupon === 'string' ? await readPool(record.poolId) : expectedPool
    const pool = stored?.pool
    const benefit = [...snapshot.data.rules, ...snapshot.data.offers, ...snapshot.data.promotion_profile?.promotions ?? []].find(item => item.id === pool?.promotionId)
    const timing = benefit ? couponParentTiming(benefit, now, snapshot.data.promotion_profile) : undefined
    if (!pool || pool.status !== 'ACTIVE' || !pool.maximumUses || !benefit || !supportedCouponParent(benefit) || !benefit.requires_redemption
      || benefit.status !== 'DRAFT' || 'type' in benefit && benefit.type !== 'BOGO'
      || promotionFingerprint(benefit) !== pool.promotionHash
      || Date.parse(pool.expiresAt) <= now || timing?.scheduled || timing?.expired) {
      throw new ManagementError(409, 'A coupon is expired, suspended, or its promotion changed.')
    }
    const policy = await readPromotionCouponPolicy(db, storeId, pool.promotionId)
    if (pool.promotionUsagePolicy && (!policy || promotionFingerprint(policy.policy) !== promotionFingerprint(pool.promotionUsagePolicy))) {
      throw new ManagementError(409, 'Coupon promotion usage policy is unavailable or inconsistent.')
    }
    return {
      codeId, poolId: pool.id, promotionId: pool.promotionId,
      capacity: pool.type === 'UNIQUE' ? 1 : pool.maximumUses,
      expiresAt: Math.min(Date.parse(pool.expiresAt), timing!.expiresAt), benefit,
      ...(policy ? { usagePolicy: policy.policy } : {})
    }
  }))
}

export function couponIds(storeId: number, codes: readonly string[], secret: unknown) {
  const key = couponSecret(secret)
  return codes.map(code => couponLookupId(storeId, code, key))
}
