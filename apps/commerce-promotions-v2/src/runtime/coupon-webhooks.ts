import { connectDatabase } from '../db/connection-pool'
import { withDatabase } from '../db/with-database'
import { snapshotForStoreView } from '../cache/compile-snapshot'
import { AppError, errorCode, errorLogFields } from '../errors'
import { oauthWebhookPayload } from './auth'
import { runPublishedWebhook } from './published-webhook'
import { dependencyFailed, productLookupOptions, response, withProductFacts } from './webhook'
import { CouponLedger } from '../coupons/ledger'
import { couponAcceptanceScope, couponWebhookBudget, requireRedemptionReady } from '../coupons/readiness'
import { guardCouponOrder, enqueueOrderSignal } from '../coupons/orders'
import { withCouponAuthorization, couponAuthorizationState } from '../coupons/authorization'
import { couponCartOwner, couponCustomerKey } from '../coupons/keys'
import { cartSkus, evaluateTotals, evaluateTotalsDetailed } from '../engine/evaluators'
import { totalsSchema, type RuntimeParams, type ActionResponse } from '../types/webhooks'
import { withinCouponBudget } from '../coupons/budget'
import { getOrderPublication } from '../coupons/publication'
import { resolveCouponInventory } from '../coupons/inventory'
import { z, ZodError } from 'zod'
import { ManagementError } from './management-error'
import { normalizeDocument } from '../db/documents'
import { evaluateCouponEligibility } from '../coupons/eligibility'
import { recordOrderPromotions } from './order-promotions'
import { currentPublication } from '../db/repositories/management'
import { reconcileTrustedCartCoupons } from '../coupons/reconcile-cart'
import { configuredCartCouponMaximum } from '../coupons/policy'

function rejected(event: string, error: unknown): ActionResponse {
  console.error(JSON.stringify({
    event, reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error),
    ...(error instanceof ZodError ? { issues: error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.code })) } : {}),
  }))
  if (dependencyFailed(error)) return response(503, { error: 'Product data is temporarily unavailable.' })
  return response(200, [{ op: 'exception', message: 'Coupon validation is unavailable or the cart changed. Refresh the cart or remove its coupons before retrying.' }])
}
const totalsIdentitySchema = z.object({
  quote: z.object({
    entity_id: totalsSchema.shape.quote.shape.entity_id.nullish(),
    store_id: totalsSchema.shape.quote.shape.store_id
  })
})

export async function runCouponTotals(params: RuntimeParams): Promise<ActionResponse> {
  const started = performance.now()
  let budgetMs = 100
  try {
    const raw = oauthWebhookPayload(params)
    const identity = totalsIdentitySchema.parse(raw)
    const withoutCoupons = (payload?: ReturnType<typeof totalsSchema.parse>) => runPublishedWebhook(params, totalsSchema, evaluateTotals,
      { ...payload ? { payload } : { raw }, skus: cartSkus, storeView: value => Number(value.quote.store_id) })
    // The coupon ledger belongs to the app's own store view; carts from other store views get their
    // scoped automatic promotions only.
    if (identity.quote.entity_id == null || Number(identity.quote.store_id) !== Number(params.COMMERCE_STORE_ID)) return withoutCoupons()
    const entityId = String(identity.quote.entity_id)
    const maxCoupons = configuredCartCouponMaximum(params.COUPON_MAX_CART_COUPONS)
    budgetMs = couponWebhookBudget(params, entityId)
    return await withinCouponBudget(async checkBudget => withDatabase(params, async db => {
      let reservation = await new CouponLedger(db, Date.now, checkBudget)
        .read(Number(params.COMMERCE_STORE_ID), entityId)
      checkBudget()
      if (!reservation || reservation.phase === 'RELEASED') return withoutCoupons()
      const payload = totalsSchema.parse(raw)
      const [, snapshot] = await Promise.all([
        requireRedemptionReady(db, params, {
          quoteId: String(payload.quote.entity_id), poolIds: reservation.coupons.map(coupon => coupon.poolId)
        }),
        getOrderPublication(db, params, checkBudget)
      ])
      checkBudget()
      const time = Date.now()
      const owner = couponCartOwner(snapshot.data.store_id, String(payload.quote.entity_id), payload.quote.customer_id, params.COUPON_SECRET_KEY)
      const customerId = payload.quote.customer_id == null || String(payload.quote.customer_id) === '0'
        ? undefined : String(payload.quote.customer_id)
      const reconciled = await reconcileTrustedCartCoupons({
        quoteId: String(payload.quote.entity_id), owner, pricing: payload,
        customerKey: couponCustomerKey(
          snapshot.data.store_id, customerId, payload.quote.customer_email ?? undefined, params.COUPON_SECRET_KEY
        )
      }, db, snapshot, params.COUPON_SECRET_KEY, time, {
        maxCoupons, checkBudget, expectedVersion: reservation.version
      })
      reservation = reconciled.reservation
      checkBudget()
      if (!reservation || reservation.phase === 'RELEASED') return withoutCoupons(payload)
      const state = couponAuthorizationState({ snapshot, time }, reservation, owner)
      if (state !== 'VALID') {
        console.warn(JSON.stringify({ event: 'coupon_not_applied', state }))
        return withoutCoupons(payload)
      }
      if (!snapshot.data.config.general.enabled || snapshot.data.config.general.execution_mode !== 'ACTIVE_ENFORCEMENT') {
        throw new AppError('COUPON_ENFORCEMENT_DISABLED')
      }
      if (reservation.phase !== 'RESERVED') await resolveCouponInventory(db, snapshot, reservation.coupons)
      checkBudget()
      const scoped = snapshotForStoreView(snapshot, Number(payload.quote.store_id))
      if (!scoped) throw new AppError('COUPON_SET_INELIGIBLE')
      const context = await withProductFacts(withCouponAuthorization({
        snapshot: scoped, time, checkBudget
      }, reservation, owner), cartSkus(payload), productLookupOptions(params))
      const pricing = evaluateTotalsDetailed(payload, context)
      if (!evaluateCouponEligibility(payload, context, reservation.coupons, pricing)) {
        throw new AppError('COUPON_SET_INELIGIBLE')
      }
      checkBudget()
      return response(200, pricing.patches)
    }), budgetMs)
  } catch (error) { return rejected('coupon_totals_rejected', error) }
  finally {
    console.info(JSON.stringify({ event: 'coupon_totals_timing', durationMs: performance.now() - started, budgetMs }))
  }
}

export async function runCouponOrderWebhook(params: RuntimeParams, mode: 'guard' | 'signal'): Promise<ActionResponse> {
  const started = performance.now()
  let budgetMs = 100
  let stage = 'database'
  const stages: { stage: string; elapsedMs: number }[] = []
  try {
    const body = oauthWebhookPayload(params)
    if (!body || typeof body !== 'object' || !('order' in body)) throw new AppError('ORDER_PAYLOAD_MISSING')
    const order = body.order
    if (!order || typeof order !== 'object' || !('quote_id' in order)
      || !/^[1-9]\d*$/.test(String(order.quote_id))) throw new AppError('ORDER_QUOTE_MISSING')
    const scope = params.COUPON_REDEMPTION_ENABLED !== 'true' ? couponAcceptanceScope(params) : null
    budgetMs = couponWebhookBudget(params, String(order.quote_id))
    const storeId = Number(params.COMMERCE_STORE_ID)
    return await withinCouponBudget(async deadline => {
      const checkBudget = (nextStage?: string) => {
        if (nextStage) {
          stage = nextStage
          stages.push({ stage, elapsedMs: performance.now() - started })
        }
        deadline()
      }
      const db = await connectDatabase(params)
      try {
        checkBudget('coordinator')
        const reservation = await new CouponLedger(db, Date.now, checkBudget).read(storeId, String(order.quote_id))
        if (!reservation) {
          if (mode === 'guard') {
            const published = await currentPublication(db, storeId)
            if (published?.promotion_profile) {
              const snapshot = await getOrderPublication(db, params, checkBudget)
              await recordOrderPromotions(db, order, { snapshot, time: Date.now(), checkBudget })
            }
          }
          return response(200, [{ op: 'success' }])
        }
        if (mode === 'guard' && !['RELEASED', 'FENCED', 'COMMITTED'].includes(reservation.phase)) {
          checkBudget('readiness')
          await requireRedemptionReady(db, params, {
            quoteId: String(order.quote_id), poolIds: reservation.coupons.map(coupon => coupon.poolId)
          })
          // Scope-bound fault injection can reject a test order, never authorize one.
          if (params.COUPON_REDEMPTION_ENABLED !== 'true'
            && params.__ow_headers?.['x-coupon-acceptance-reject'] === 'true'
            && couponAcceptanceScope(params)?.quoteIds.includes(String(order.quote_id))) {
            throw new AppError('COUPON_ACCEPTANCE_EXPECTED_REJECTION')
          }
        }
        if (mode === 'guard') {
          let snapshot: Awaited<ReturnType<typeof getOrderPublication>> | undefined
          const load = async () => snapshot ??= await getOrderPublication(db, params, checkBudget)
          if (reservation.phase === 'RESERVED' || reservation.phase === 'RELEASED') {
            const published = await load()
            const native = totalsSchema.shape.quote.shape.customer_id
            const customer = order && 'customer_id' in order ? native.parse(order.customer_id) : undefined
            const owner = couponCartOwner(storeId, String(order.quote_id), customer, params.COUPON_SECRET_KEY)
            const context = reservation.phase === 'RESERVED'
              ? withCouponAuthorization({ snapshot: published, time: Date.now(), checkBudget }, reservation, owner)
              : { snapshot: published, time: Date.now(), checkBudget }
            await recordOrderPromotions(db, order, context, reservation.phase === 'RESERVED' ? reservation : undefined)
          }
          await guardCouponOrder(body.order, db, {
            storeId, load, reservation
          }, params.COUPON_SECRET_KEY, Date.now(), checkBudget)
        } else {
          await enqueueOrderSignal(body.order, db, Number(params.COMMERCE_STORE_ID))
        }
        checkBudget()
        return response(200, [{ op: 'success' }])
      } catch (error) {
        if (mode === 'guard' && scope?.quoteIds.includes(String(order.quote_id))) {
          const diagnostic = {
            _id: `${storeId}:${order.quote_id}:guard`, scopeIssuedAt: scope.issuedAt, observedAt: Date.now(),
            stage, stages, elapsedMs: performance.now() - started,
            reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error),
            code: errorCode(error),
            message: error instanceof ManagementError ? error.message : null,
            issues: error instanceof ZodError ? error.issues.map(issue => ({ path: issue.path.join('.'), code: issue.code })) : []
          }
          const saved = normalizeDocument(await db.collection<typeof diagnostic>('coupon_acceptance_diagnostics').findOneAndUpdate(
            { _id: diagnostic._id }, { $set: diagnostic }, { upsert: true, returnDocument: 'after' }
          ))
          if (!saved || saved.observedAt !== diagnostic.observedAt) throw new AppError('COUPON_ACCEPTANCE_DIAGNOSTIC_NOT_ACKNOWLEDGED')
        }
        throw error
      } finally { await db.close() }
    }, budgetMs)
  } catch (error) {
    if (mode === 'guard') return rejected('coupon_order_guard_rejected', error)
    console.error(JSON.stringify({ event: 'coupon_order_confirmation_pending', reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error) }))
    return response(503, { error: 'Order confirmation is pending coupon reconciliation.' })
  }
  finally {
    console.info(JSON.stringify({ event: `coupon_order_${mode}_timing`, durationMs: performance.now() - started, budgetMs }))
  }
}
