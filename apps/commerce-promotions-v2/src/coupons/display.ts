import { connectDatabase } from '../db/connection-pool'
import { CouponLedger } from './ledger'
import { loadShopperCart, numericCommerceUid, type VerifiedCartContext } from './commerce-cart'
import { requireRedemptionReady } from './readiness'
import type { RuntimeParams } from '../types/webhooks'
import { getPublishedSnapshot } from '../cache/published-cache'
import { couponAuthorizationState, promotionFingerprint } from './authorization'
import { resolveCouponInventory } from './inventory'
import { findQuoteForCartItem } from './cart-identity'

export async function couponDisplayAuthorization(params: RuntimeParams, cartId: string, verified?: VerifiedCartContext) {
  const db = await connectDatabase(params)
  try {
    if (verified) {
      const item = verified.native.cart.itemsV2.items[0]
      if (!item) return undefined
      const storeId = Number(params.COMMERCE_STORE_ID)
      const quoteId = await findQuoteForCartItem(db, storeId, numericCommerceUid(item.uid))
      if (!quoteId) return undefined
      const reservation = await new CouponLedger(db).read(storeId, quoteId)
      if (!reservation || reservation.phase === 'RELEASED') return undefined
    }
    const cart = await loadShopperCart(params, cartId, db, { verified })
    const reservation = await new CouponLedger(db).read(Number(params.COMMERCE_STORE_ID), cart.quoteId)
    if (!reservation || reservation.phase === 'RELEASED') return undefined
    if (reservation.customerKey && reservation.customerKey !== cart.customerKey) return undefined
    await requireRedemptionReady(db, params, { quoteId: cart.quoteId, poolIds: reservation.coupons.map(coupon => coupon.poolId) })
    const snapshot = await getPublishedSnapshot(params)
    if (couponAuthorizationState({ snapshot, time: Date.now() }, reservation, cart.owner) !== 'VALID') return undefined
    const inventory = await resolveCouponInventory(db, snapshot, reservation.coupons)
    if (inventory.some(coupon => promotionFingerprint(coupon.usagePolicy ?? null)
      !== promotionFingerprint(reservation.coupons.find(held => held.codeId === coupon.codeId)?.usagePolicy ?? null))) return undefined
    return { reservation, owner: cart.owner }
  } finally { await db.close() }
}
