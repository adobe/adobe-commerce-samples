import { createHash } from 'node:crypto'
import { AppError } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import { z } from 'zod'
import { commerceOrderSchema, orderPricing, orderFingerprint, discountsMatch } from '../coupons/orders'
import { cartSkus, evaluateTotalsDetailed } from '../engine/evaluators'
import { withProductFacts, type EvaluationContext } from './webhook'
import { readPromotionPresentation } from '../db/repositories/presentation'
import { resolvePromotionPresentation } from './promotion-presentation'
import { findDocument, normalizeDocument } from '../db/documents'
import { ManagementError } from './management-error'
import type { RuntimeParams } from '../types/webhooks'
import type { CouponReservation } from '../types/redemption'
import { CouponLedger } from '../coupons/ledger'
import { recoverReservationCodes } from '../coupons/keys'
import { readPublication } from '../db/repositories/publications'

interface OrderPromotionRecord {
  _id: string
  storeId: number
  quoteId: string
  fingerprint: string
  pricingRevision: string
  presentationRevision: string | null
  capturedAt: string
  promotions: {
    id: string
    description: string
    discount: number
    /** CATALOG only on records written before Commerce owned catalog pricing. */
    scope: 'CATALOG' | 'CART'
    placement: 'ITEM' | 'CART'
    allocations: { itemId: string; discount: number }[]
    presentation: ReturnType<typeof resolvePromotionPresentation>
    couponReferences: { codeId: string; poolId: string }[]
  }[]
}

function decisionId(storeId: number, raw: unknown) {
  const order = commerceOrderSchema.parse(raw)
  const fingerprint = createHash('sha256').update(JSON.stringify(orderFingerprint(order))).digest('hex')
  return { order, fingerprint, id: `${storeId}:${String(order.quote_id)}:${fingerprint}` }
}

export async function recordOrderPromotions(
  db: DbClient, raw: unknown, context: EvaluationContext, reservation?: CouponReservation
): Promise<void> {
  const { snapshot, checkBudget } = context
  if (!snapshot.data.promotion_profile) return
  const storeId = snapshot.data.store_id
  const { order, fingerprint, id } = decisionId(storeId, raw)
  const input = orderPricing(order)
  if (input.quote.store_id !== storeId || input.quote.base_currency_code !== snapshot.data.base_currency_code) {
    throw new AppError('ORDER_PROMOTION_CONTEXT_MISMATCH')
  }
  const general = snapshot.data.config.general
  const enforcing = general.enabled && general.execution_mode === 'ACTIVE_ENFORCEMENT'
  const evaluated = enforcing
    ? evaluateTotalsDetailed(input, await withProductFacts(context, cartSkus(input))) : { applied: [] }
  if (!discountsMatch(order, evaluated.applied)) throw new AppError('ORDER_PROMOTION_TOTALS_MISMATCH')
  checkBudget()
  const presentation = await readPromotionPresentation(db, storeId)
  checkBudget()
  const definitions = new Map([
    ...snapshot.data.rules, ...snapshot.data.offers, ...snapshot.data.promotion_profile?.promotions ?? []
  ].map(value => [value.id, value]))
  const texts = new Map(presentation.promotions.map(value => [value.promotionId, value]))
  const record: OrderPromotionRecord = {
    _id: id, storeId, quoteId: String(order.quote_id), fingerprint,
    pricingRevision: snapshot.data.revision, presentationRevision: presentation.revision,
    capturedAt: new Date().toISOString(),
    promotions: evaluated.applied.map(value => ({ ...value, scope: 'CART' as const })).map(value => ({
      id: value.id, description: value.description, discount: value.discount, placement: value.placement,
      scope: value.scope,
      allocations: [...value.allocations].map(([itemId, discount]) => ({ itemId, discount })),
      presentation: resolvePromotionPresentation(
        definitions.get(value.id) ?? { description: value.description }, texts.get(value.id),
        presentation.settings, '', value.scope
      ),
      couponReferences: (reservation?.coupons ?? []).filter(coupon => coupon.promotionId === value.id)
        .map(coupon => ({ codeId: coupon.codeId, poolId: coupon.poolId }))
    }))
  }
  const saved = normalizeDocument(await db.collection<OrderPromotionRecord>('order_promotion_records').findOneAndUpdate(
    { _id: id }, { $setOnInsert: record }, { upsert: true, returnDocument: 'after' }
  ))
  if (!saved) throw new AppError('ORDER_PROMOTION_RECORD_NOT_ACKNOWLEDGED')
  if (saved.storeId !== storeId || saved.fingerprint !== fingerprint
    || JSON.stringify(saved.promotions.map(value => ({ ...value, presentation: undefined })))
      !== JSON.stringify(record.promotions.map(value => ({ ...value, presentation: undefined })))) {
    throw new AppError('ORDER_PROMOTION_DECISION_CONFLICT')
  }
}

type CommerceProvider = typeof import('./commerce-data').commerceDataClient

export async function readNativeOrder(params: RuntimeParams, orderId: string, provider?: CommerceProvider) {
  z.string().regex(/^[1-9]\d*$/).parse(orderId)
  const load = provider ?? (await import('./commerce-data')).commerceDataClient
  const { client, connection } = await load(params)
  const proof: unknown = await client.get(`orders/${orderId}`, { timeout: 5000 }).json()
  const parsed = commerceOrderSchema.safeParse(proof)
  if (!parsed.success) throw new AppError('ORDER_PROMOTION_NATIVE_PROOF_INVALID')
  const order = parsed.data
  if (String(order.entity_id) !== orderId || Number(order.store_id) !== Number(params.COMMERCE_STORE_ID)) {
    throw new AppError('ORDER_PROMOTION_NATIVE_PROOF_MISMATCH')
  }
  return { proof, order, storeView: connection.storeCode }
}

export async function readOrderPromotions(db: DbClient, params: RuntimeParams, orderId: string, provider?: CommerceProvider) {
  const { order, storeView } = await readNativeOrder(params, orderId, provider)
  const storeId = Number(params.COMMERCE_STORE_ID)
  const { id, fingerprint } = decisionId(storeId, order)
  const record = await findDocument(db.collection<OrderPromotionRecord>('order_promotion_records'), { _id: id, storeId })
  if (!record) throw new ManagementError(404, 'No captured promotion decision matches this native order. Historical orders are never replayed using current rules.')
  if (record.fingerprint !== fingerprint || record.storeId !== storeId) throw new AppError('ORDER_PROMOTION_RECORD_MISMATCH')
  const [snapshot, presentation, reservation] = await Promise.all([
    readPublication(db, record.pricingRevision),
    record.presentationRevision ? readPromotionPresentation(db, storeId, record.presentationRevision) : null,
    record.promotions.some(value => value.couponReferences.length) ? new CouponLedger(db).read(storeId, record.quoteId) : null
  ])
  if (snapshot.store_id !== storeId) throw new AppError('ORDER_PROMOTION_HISTORY_STORE_MISMATCH')
  if (record.promotions.some(value => value.couponReferences.length) && !reservation) throw new AppError('ORDER_COUPON_RECEIPT_UNAVAILABLE')
  const codes = reservation ? recoverReservationCodes(reservation, params.COUPON_SECRET_KEY) : {}
  const definitions = new Map([
    ...snapshot.rules, ...snapshot.offers, ...snapshot.promotion_profile?.promotions ?? []
  ].map(value => [value.id, value]))
  const texts = new Map(presentation?.promotions.map(value => [value.promotionId, value]))
  const nativeItemIds = new Map(order.items.flatMap(item =>
    item.quote_item_id != null && item.item_id != null ? [[String(item.quote_item_id), String(item.item_id)] as const] : []
  ))
  const { _id: _recordId, ...data } = record
  return {
    version: 1, orderId, storeView, ...data,
    promotions: record.promotions.map(value => ({
      ...value,
      presentation: resolvePromotionPresentation(
        definitions.get(value.id) ?? { description: value.description }, texts.get(value.id),
        presentation?.settings ?? null, storeView, value.scope
      ),
      allocations: value.allocations.map(line => ({
        ...line, orderItemId: nativeItemIds.get(line.itemId) ?? null
      })),
      couponReferences: value.couponReferences.map(reference => ({
        ...reference, code: codes[reference.codeId] ?? null,
        codeAvailability: codes[reference.codeId] ? 'AVAILABLE' : 'LEGACY_RECEIPT_UNAVAILABLE'
      }))
    }))
  }
}
