import * as z from 'zod'
import type { DbClient } from '@adobe/aio-lib-db'
import { errorLogFields } from '../errors'
import type { RuntimeParams } from '../types/webhooks'
import { findDocument } from '../db/documents'
import { ManagementError } from '../runtime/management-error'
import type { CouponCheckout } from '../types/coupons'

export const REDEMPTION_CONTRACT = 'coupon-redemption-v1'
const acceptanceSchema = z.object({
  namespace: z.string().min(1), storeId: z.number().int().positive(),
  quoteIds: z.array(z.string().regex(/^[1-9]\d*$/)).min(1).max(25),
  poolIds: z.array(z.string().uuid()).min(1).max(25),
  issuedAt: z.number().int().positive(), expiresAt: z.number().int().positive()
}).strict()

export function couponAcceptanceScope(params: RuntimeParams) {
  const raw = params.COUPON_ACCEPTANCE_SCOPE
  if (raw === undefined || raw === '') return null
  const namespace = process.env.__OW_NAMESPACE ?? params.AIO_RUNTIME_NAMESPACE ?? params.AIO_runtime_namespace
  let scope: z.infer<typeof acceptanceSchema>
  try { scope = acceptanceSchema.parse(typeof raw === 'string' ? JSON.parse(raw) : null) }
  catch { throw new ManagementError(503, 'The private sandbox coupon scope is invalid.') }
  if (!namespace || scope.namespace !== namespace || scope.storeId !== Number(params.COMMERCE_STORE_ID)
    || scope.issuedAt > Date.now() || scope.expiresAt <= scope.issuedAt
    || scope.expiresAt - scope.issuedAt > 86400000) {
    throw new ManagementError(503, 'The private sandbox coupon scope does not match this deployment.')
  }
  return scope.expiresAt > Date.now() ? scope : null
}

export function couponCheckoutConfigured(params: RuntimeParams) {
  return params.COUPON_REDEMPTION_ENABLED === 'true'
    || typeof params.COUPON_ACCEPTANCE_SCOPE === 'string' && params.COUPON_ACCEPTANCE_SCOPE.length > 0
}

export function sandboxCheckout(params: RuntimeParams) {
  const mode = params.COUPON_CHECKOUT_MODE
  if (mode === undefined || mode === '' || mode === 'PRODUCTION') return false
  if (mode === 'SANDBOX') return true
  throw new ManagementError(503, 'Configure a supported coupon checkout mode.')
}

export function couponWebhookBudget(params: RuntimeParams, quoteId: string) {
  if (params.COUPON_REDEMPTION_ENABLED === 'true') return sandboxCheckout(params) ? 1500 : 100
  return couponAcceptanceScope(params)?.quoteIds.includes(quoteId) ? 500 : 100
}

export async function redemptionReady(db: DbClient, params: RuntimeParams): Promise<boolean> {
  if (params.COUPON_REDEMPTION_ENABLED !== 'true') return false
  const sandbox = sandboxCheckout(params)
  const record = await findDocument(db.collection<{
    _id: string; contract: string; expiresAt: number; nativeHooksVerified: boolean
    mode?: string; namespace?: string; functionalVerified?: boolean
    samples?: number; addedWarmP95Ms?: number
  }>('coupon_readiness'), { _id: `store:${Number(params.COMMERCE_STORE_ID)}` })
  if (!record || record.contract !== REDEMPTION_CONTRACT || !(record.expiresAt > Date.now())
    || record.nativeHooksVerified !== true) return false
  if (sandbox) {
    const namespace = process.env.__OW_NAMESPACE ?? params.AIO_RUNTIME_NAMESPACE ?? params.AIO_runtime_namespace
    return typeof namespace === 'string' && namespace.length > 0 && record.namespace === namespace
      && record.mode === 'SANDBOX' && record.functionalVerified === true
  }
  return record.mode !== 'SANDBOX' && typeof record.samples === 'number' && record.samples >= 1000
    && typeof record.addedWarmP95Ms === 'number' && Number.isFinite(record.addedWarmP95Ms)
    && record.addedWarmP95Ms >= 0 && record.addedWarmP95Ms <= 100
}
export async function requireRedemptionReady(
  db: DbClient, params: RuntimeParams, cart?: { quoteId: string; poolIds?: readonly string[] }
) {
  const scope = couponAcceptanceScope(params)
  if (cart && scope?.quoteIds.includes(cart.quoteId)
    && (!cart.poolIds || cart.poolIds.every(id => scope.poolIds.includes(id)))) return
  if (!await redemptionReady(db, params)) throw new ManagementError(503, 'Coupon checkout is not enabled or has not passed deployment acceptance gates.')
}

export async function couponCheckoutStatus(db: DbClient, params: RuntimeParams): Promise<CouponCheckout> {
  if (await redemptionReady(db, params)) return sandboxCheckout(params) ? {
    state: 'SANDBOX_READY',
    message: 'Sandbox checkout is enabled for this store. Create codes, then activate them in Coupons. Performance certification is deferred; this is not production readiness.',
    testPoolIds: []
  } : {
    state: 'READY', message: 'Coupon checkout is ready. Create codes, then activate them in Coupons.', testPoolIds: []
  }
  try {
    const scope = couponAcceptanceScope(params)
    if (scope) return {
      state: 'SANDBOX',
      message: 'Private sandbox testing only. Only designated test carts and coupon groups can redeem codes; normal shopper checkout remains disabled.',
      testPoolIds: scope.poolIds
    }
  } catch (error) {
    console.error(JSON.stringify({ event: 'coupon_sandbox_scope_invalid', reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error) }))
    return { state: 'BLOCKED', message: 'Sandbox coupon checkout is blocked by invalid deployment configuration.', testPoolIds: [] }
  }
  return couponCheckoutConfigured(params)
    ? { state: 'BLOCKED', message: 'Coupon checkout is blocked: deployment acceptance is incomplete or the sandbox test scope expired.', testPoolIds: [] }
    : { state: 'DISABLED', message: 'Coupon checkout is disabled. You can create and view codes, but shoppers cannot redeem them yet.', testPoolIds: [] }
}
