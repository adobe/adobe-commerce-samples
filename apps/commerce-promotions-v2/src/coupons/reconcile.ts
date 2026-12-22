import * as z from 'zod'
import { AppError, errorLogFields } from '../errors'
import type { DbClient, DbCollection, Filter } from '@adobe/aio-lib-db'
import type { CouponReservation } from '../types/redemption'
import type { CompiledSnapshot } from '../cache/compile-snapshot'
import { issueNextOrderRewardsForOrder } from './next-order-rewards'
import { CouponLedger } from './ledger'
import { commerceOrderSchema, confirmCouponOrder, enqueueOrderSignal, orderFingerprint, OrderProofError, type OrderSignal } from './orders'
import { findDocument, normalizeDocument } from '../db/documents'

async function batch<T extends object>(collection: DbCollection<T>, filter: Filter<T>, limit: number) {
  const cursor = collection.find(filter).sort({ nextAttemptAt: 1, nextCheckAt: 1, _id: 1 }).limit(limit)
  try { return normalizeDocument(await cursor.toArray()) }
  finally { await cursor.close() }
}
export async function reconcileCoupons(
  db: DbClient, storeId: number, readOrder: (id: string) => Promise<unknown>,
  findOrder: (quoteId: string, orderKey: string) => Promise<unknown | null>, now = Date.now(),
  rewards?: { snapshot: () => Promise<CompiledSnapshot | undefined>; secret: unknown }
) {
  const ledger = new CouponLedger(db, () => now)
  const reservations = db.collection<CouponReservation>('coupon_reservations')
  let processed = 0
  let failures = 0
  let unresolved = 0
  const started = performance.now()
  const attempt = async (operation: () => Promise<unknown>, failed?: (error: unknown) => Promise<void>) => {
    try { await operation(); processed++ }
    catch (error) {
      failures++
      console.error(JSON.stringify({ event: 'coupon_reconciliation_failed', reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error) }))
      if (failed) await failed(error)
    }
  }
  const process = async <T>(rows: T[], work: (row: T) => Promise<void>, budget = 45000) => {
    for (let offset = 0; offset < rows.length && performance.now() - started < budget; offset += 5) {
      const results = await Promise.allSettled(rows.slice(offset, offset + 5).map(work))
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    }
  }
  const signalsCollection = db.collection<OrderSignal>('coupon_order_signals')
  const reviewReason = (error: unknown): OrderSignal['reviewReason'] =>
    error instanceof z.ZodError ? 'INVALID_ORDER_SCHEMA' : error instanceof OrderProofError ? 'ORDER_PROOF_MISMATCH' : undefined
  const logQuarantine = (signal: OrderSignal) => console.error(JSON.stringify({
    event: 'coupon_order_quarantined', storeId: signal.storeId, signalId: signal._id,
    reason: signal.reviewReason
  }))
  const defer = async (row: CouponReservation) => {
    const result = await reservations.updateOne({ _id: row._id, attemptId: row.attemptId, phase: row.phase }, {
      $set: { nextCheckAt: now + 60000 }
    })
    if (result.acknowledged !== true) throw new AppError('COUPON_RECONCILIATION_RETRY_NOT_ACKNOWLEDGED')
  }
  const stopFenceRetries = async (fence: CouponReservation) => {
    const result = await reservations.updateOne({ _id: fence._id, attemptId: fence.attemptId, phase: 'FENCED' }, {
      $unset: { nextCheckAt: '' }
    })
    if (result.acknowledged !== true) throw new AppError('COUPON_RECONCILIATION_RETRY_NOT_ACKNOWLEDGED')
  }
  const signals = await batch(signalsCollection, { storeId, status: 'PENDING', nextAttemptAt: { $lte: now } }, 100)
  await process(signals, signal => attempt(async () => {
    const proof = await readOrder(signal.orderId)
    await confirmCouponOrder(signal, proof, db)
    if (rewards) {
      const snapshot = await rewards.snapshot()
      if (snapshot?.data.offers.some(offer => offer.type === 'NEXT_ORDER')) {
        await issueNextOrderRewardsForOrder(db, storeId, commerceOrderSchema.parse(proof), snapshot, rewards.secret, now)
      }
    }
  }, async error => {
    const reason = reviewReason(error)
    const result = await signalsCollection.updateOne({ _id: signal._id, status: 'PENDING' }, {
      $set: { nextAttemptAt: now + 60000, ...(reason ? { status: 'REVIEW_REQUIRED', reviewReason: reason, reviewedAt: now } : {}) }
    })
    if (result.acknowledged !== true) throw new AppError('COUPON_RECONCILIATION_RETRY_NOT_ACKNOWLEDGED')
    if (reason && result.matchedCount === 1) logQuarantine({ ...signal, reviewReason: reason })
  }), 20000)
  // Signal reads can overrun their share by one five-second batch; leave the
  // remaining worker budget for database-only lease cleanup before fence reads.
  for (const phase of ['PREPARING', 'RESERVED', 'FENCING', 'FAILED', 'EXPIRED', 'COMMITTED', 'CANCELLING', 'CANCELLED'] as const) {
    if (performance.now() - started >= 45000) break
    const rows = await batch(reservations, {
      storeId, phase, $or: [{ nextCheckAt: { $exists: false } }, { nextCheckAt: { $lte: now } }],
      ...(phase === 'COMMITTED' || phase === 'CANCELLED' ? { compactedAt: { $exists: false } }
        : phase === 'FAILED' || phase === 'EXPIRED' || phase === 'CANCELLING' ? {}
          : phase === 'FENCING' ? { nextCheckAt: { $lte: now } } : { expiresAt: { $lte: now } })
    }, 100)
    await process(rows, row => attempt(() => ledger.reconcile(row), () => defer(row)))
  }
  const fences = performance.now() - started >= 45000 ? [] : await batch(reservations, { storeId, phase: 'FENCED', nextCheckAt: { $lte: now } }, 100)
  await process(fences, fence => attempt(async () => {
    const quarantined = await findDocument(signalsCollection, {
      storeId, quoteId: fence.quoteId, orderKey: fence.orderKey, status: 'REVIEW_REQUIRED'
    })
    if (quarantined) return stopFenceRetries(fence)
    if (!fence.orderKey) throw new AppError('FENCED_ORDER_KEY_MISSING')
    const proof = await findOrder(fence.quoteId, fence.orderKey)
    if (!proof) {
      unresolved++
      console.warn(JSON.stringify({ event: 'coupon_order_outcome_unknown', phase: fence.phase }))
      await defer(fence)
      return
    }
    const order = commerceOrderSchema.parse(proof)
    if (!order.entity_id || Number(order.store_id) !== storeId || order.quote_id !== fence.quoteId
      || order.increment_id !== fence.orderKey || orderFingerprint(order) !== fence.cartHash) {
      throw new OrderProofError('Native order proof does not match the coupon fence.')
    }
    await enqueueOrderSignal(proof, db, storeId, now)
    const id = order.entity_id
    const signal = await findDocument(db.collection<OrderSignal>('coupon_order_signals'), { _id: `${storeId}:${id}` })
    if (!signal) throw new AppError('COUPON_ORDER_SIGNAL_MISSING')
    return confirmCouponOrder(signal, proof, db)
  }, async error => {
    const reason = reviewReason(error)
    if (!reason) return defer(fence)
    // A malformed proof may have no usable order id. Key the terminal review
    // record by the trusted fence instead of retaining any unverified payload.
    const signal: OrderSignal = {
      _id: `fence:${fence._id}:${fence.attemptId}`, storeId, quoteId: fence.quoteId,
      orderKey: fence.orderKey!, orderId: '', createdAt: now, nextAttemptAt: now,
      status: 'REVIEW_REQUIRED', reviewReason: reason, reviewedAt: now
    }
    try {
      const result = await signalsCollection.insertOne(signal)
      if (result.acknowledged !== true) throw new AppError('COUPON_ORDER_SIGNAL_NOT_ACKNOWLEDGED')
    } catch (insertError) {
      const saved = await findDocument(signalsCollection, { _id: signal._id, status: 'REVIEW_REQUIRED' })
      if (!saved) throw insertError
    }
    logQuarantine(signal)
    await stopFenceRetries(fence)
  }))
  if (failures) throw new AppError('COUPON_RECONCILIATION_PARTIAL')
  return { processed, failures, unresolved }
}
