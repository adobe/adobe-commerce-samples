import * as z from 'zod'
import { errorLogFields } from '../../src/errors'
import { withDatabase } from '../../src/db/with-database'
import { getPublishedSnapshot } from '../../src/cache/published-cache'
import { loadInactiveCouponStatus, loadShopperCart } from '../../src/coupons/commerce-cart'
import { handleShopperCoupons, handleShopperRewards } from '../../src/coupons/shopper'
import { couponAcceptanceScope, redemptionReady, requireRedemptionReady } from '../../src/coupons/readiness'
import { shopperCouponRequestSchema } from '../../src/types/redemption'
import { allowStorefrontOrigin, PromotionDisplayError } from '../../src/runtime/storefront'
import { response } from '../../src/runtime/webhook'
import { ManagementError } from '../../src/runtime/management-error'
import { CouponError, couponErrorDetails } from '../../src/coupons/errors'
import { configuredCartCouponMaximum } from '../../src/coupons/policy'
import type { RuntimeParams, ActionResponse } from '../../src/types/webhooks'
import { MAX_CONFIGURED_CART_COUPONS } from '../../src/types/redemption'

export async function main(params: RuntimeParams): Promise<ActionResponse> {
  try {
    allowStorefrontOrigin(params)
    if (params.__ow_method?.toLowerCase() === 'options') return response(200, {})
    if (params.__ow_method?.toLowerCase() !== 'post') throw new ManagementError(405, 'Use POST for coupons.')
    if (!params.__ow_body || params.__ow_body.length > 4 * Math.ceil((1024 + MAX_CONFIGURED_CART_COUPONS * 67) / 3)) {
      throw new ManagementError(400, 'Coupon request exceeds the supported batch size.')
    }
    const request = shopperCouponRequestSchema.parse(JSON.parse(Buffer.from(params.__ow_body, 'base64').toString('utf8')))
    const maximum = configuredCartCouponMaximum(params.COUPON_MAX_CART_COUPONS)
    if (request.operation === 'apply' && request.codes.length > maximum) {
      throw new CouponError(400, 'COUPON_LIMIT_EXCEEDED', `At most ${maximum} coupons can be applied to a cart.`)
    }
    return await withDatabase(params, async db => {
      if (request.operation === 'rewards') {
        const cart = await loadShopperCart(params, request.cartId, db, { allowEmpty: true })
        return response(200, await handleShopperRewards(request, cart, db, params.COUPON_SECRET_KEY, Date.now()))
      }
      if (request.operation === 'status') {
        const inactive = await loadInactiveCouponStatus(params, request.cartId, db)
        if (inactive) return response(200, inactive)
      }
      let allowedPoolIds: readonly string[] | undefined
      if (request.operation === 'apply') {
        const scope = couponAcceptanceScope(params)
        const generalReady = await redemptionReady(db, params)
        if (!scope && !generalReady) await requireRedemptionReady(db, params)
        allowedPoolIds = generalReady ? undefined : scope?.poolIds
      }
      const [cart, snapshot] = await Promise.all([
        loadShopperCart(params, request.cartId, db, { allowEmpty: request.operation !== 'apply' }),
        request.operation === 'remove' ? undefined : getPublishedSnapshot(params)
      ])
      if (request.operation === 'apply') await requireRedemptionReady(db, params, { quoteId: cart.quoteId })
      return response(200, await handleShopperCoupons(request, cart, db, snapshot, params.COUPON_SECRET_KEY,
        Date.now(), allowedPoolIds, { maxCoupons: maximum }))
    })
  } catch (error) {
    console.error(JSON.stringify({ event: 'shopper_coupon_rejected', reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error) }))
    const invalid = error instanceof z.ZodError || error instanceof SyntaxError
    return response(error instanceof ManagementError ? error.status : error instanceof PromotionDisplayError ? error.statusCode : invalid ? 400 : 503, {
      error: error instanceof ManagementError || error instanceof PromotionDisplayError ? error.message : invalid ? 'Invalid coupon request.' : 'Coupons are temporarily unavailable. Retry with the same request ID.',
      ...couponErrorDetails(error, invalid)
    })
  }
}
