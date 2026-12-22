import { connectDatabase } from '../../src/db/connection-pool'
import { errorLogFields } from '../../src/errors'
import { oauthWebhookPayload } from '../../src/runtime/auth'
import { response } from '../../src/runtime/webhook'
import { couponCheckoutConfigured, requireRedemptionReady } from '../../src/coupons/readiness'
import { nativeCartIdentitySchema, recordCartIdentity } from '../../src/coupons/cart-identity'
import type { ActionResponse, RuntimeParams } from '../../src/types/webhooks'
import { ZodError } from 'zod'

export async function main(params: RuntimeParams): Promise<ActionResponse> {
  if (!couponCheckoutConfigured(params)) return response(200, [{ op: 'success' }])
  let db: Awaited<ReturnType<typeof connectDatabase>> | undefined
  try {
    const { quote } = nativeCartIdentitySchema.parse(oauthWebhookPayload(params))
    if (!quote.items.length) return response(200, [{ op: 'success' }])
    db = await connectDatabase(params)
    for (const quoteId of new Set(quote.items.map(item => item.quote_id))) {
      await requireRedemptionReady(db, params, { quoteId })
    }
    await recordCartIdentity(db, Number(params.COMMERCE_STORE_ID), quote)
    return response(200, [{ op: 'success' }])
  } catch (error) {
    console.error(JSON.stringify({
      event: 'coupon_cart_identity_failed', reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error),
      ...(error instanceof ZodError ? { issues: error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.code })) } : {})
    }))
    return response(503, { error: 'Native coupon cart identity could not be recorded.' })
  } finally { if (db) await db.close() }
}
