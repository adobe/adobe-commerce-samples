import { z } from 'zod'
import { errorLogFields } from '../../src/errors'
import { oauthWebhookPayload, AuthenticationError } from '../../src/runtime/auth'
import { readNativeOrder } from '../../src/runtime/order-promotions'
import { confirmCouponCancellation } from '../../src/coupons/orders'
import { revokeNextOrderRewardsForOrder } from '../../src/coupons/next-order-rewards'
import { connectDatabase } from '../../src/db/connection-pool'
import { response } from '../../src/runtime/webhook'
import type { RuntimeParams, ActionResponse } from '../../src/types/webhooks'
import { CouponLedger } from '../../src/coupons/ledger'
import { ManagementError } from '../../src/runtime/management-error'

const nativeOrderId = z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()]).transform(String)
const cancellation = z.union([
  z.object({ order: z.object({ entity_id: nativeOrderId }) }).transform(body => body.order.entity_id),
  z.object({ id: nativeOrderId }).transform(body => body.id)
])

export async function main(params: RuntimeParams): Promise<ActionResponse> {
  try {
    const orderId = cancellation.parse(oauthWebhookPayload(params))
    const { proof, order } = await readNativeOrder(params, orderId)
    const db = await connectDatabase(params)
    try {
      const storeId = Number(params.COMMERCE_STORE_ID)
      const reservation = await new CouponLedger(db).read(storeId, String(order.quote_id))
      if (!reservation) {
        if (typeof db.collection === 'function') await revokeNextOrderRewardsForOrder(db, storeId, orderId)
        console.info(JSON.stringify({ event: 'coupon_cancellation_without_reservation' }))
        return response(200, [{ op: 'success' }])
      }
      await confirmCouponCancellation(proof, db, storeId)
    }
    finally { await db.close() }
    return response(200, [{ op: 'success' }])
  } catch (error) {
    console.error(JSON.stringify({
      event: 'coupon_cancellation_rejected', reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error),
      ...(error instanceof z.ZodError ? { issues: error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.code })) } : {}),
      ...(error instanceof ManagementError ? { status: error.status, message: error.message } : {})
    }))
    return response(error instanceof AuthenticationError ? 401 : 503, {
      error: 'Cancellation was not confirmed. Coupon usage remains held until verified full-order cancellation succeeds.'
    })
  }
}
