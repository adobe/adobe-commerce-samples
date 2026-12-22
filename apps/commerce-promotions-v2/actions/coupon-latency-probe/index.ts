import { randomUUID } from 'node:crypto'
import { AppError } from '../../src/errors'
import { connectDatabase } from '../../src/db/connection-pool'
import { CouponLedger } from '../../src/coupons/ledger'
import { findDocument } from '../../src/db/documents'
import { currentPublication } from '../../src/db/repositories/management'
import { getOrderPublication } from '../../src/coupons/publication'
import { couponAcceptanceScope } from '../../src/coupons/readiness'
import { resolveCouponInventory } from '../../src/coupons/inventory'
import type { CouponUsage } from '../../src/types/redemption'
import type { RuntimeParams } from '../../src/types/webhooks'

export async function main(params: RuntimeParams) {
  if (params.operation === 'checkout-read-timing') {
    const scope = couponAcceptanceScope(params)
    if (!scope) throw new AppError('COUPON_PRIVATE_SCOPE_REQUIRED')
    const started = performance.now()
    const db = await connectDatabase(params)
    const connectMs = performance.now() - started
    try {
      const samples = []
      for (let i = 0; i < 5; i++) {
        const start = performance.now()
        const reservation = await new CouponLedger(db).read(scope.storeId, scope.quoteIds[0]!)
        const readMs = performance.now() - start
        if (!reservation || reservation.coupons.some(coupon => !scope.poolIds.includes(coupon.poolId))) {
          throw new AppError('COUPON_PRIVATE_RESERVATION_REQUIRED')
        }
        const snapshot = await getOrderPublication(db, params)
        const publicationMs = performance.now() - start - readMs
        await resolveCouponInventory(db, snapshot, reservation.coupons.map(coupon => coupon.codeId))
        samples.push({ readMs, publicationMs, inventoryMs: performance.now() - start - readMs - publicationMs })
      }
      return { note: 'Read-only diagnostic, not native checkout acceptance.', connectMs, samples }
    } finally { await db.close() }
  }
  const storeId = Number(params.COMMERCE_STORE_ID)
  if (!Number.isSafeInteger(storeId) || storeId < 1) throw new AppError('DEPLOYMENT_STORE_NOT_CONFIGURED')
  const db = await connectDatabase(params)
  const quoteId = `latency-probe-${randomUUID()}`
  const requestId = randomUUID()
  const coupons = Array.from({ length: 5 }, (_, i) => ({
    codeId: `${storeId}:latency-probe-${quoteId}-${i}`,
    poolId: 'private-latency-probe', promotionId: `private-latency-probe-${i}`,
    capacity: 1, expiresAt: Date.now() + 60000
  }))
  const contests = [1, 3].map(capacity => ({
    capacity, coupon: {
      codeId: `${storeId}:latency-probe-${quoteId}-capacity-${capacity}`,
      poolId: 'private-latency-probe', promotionId: 'private-latency-probe-contended',
      capacity, expiresAt: Date.now() + 60000
    },
    requests: Array.from({ length: capacity === 1 ? 20 : 12 }, (_, i) => ({
      storeId, quoteId: `${quoteId}:capacity-${capacity}:${i}`, owner: 'private-latency-probe',
      revision: 'private-latency-probe', cartHash: 'private-latency-probe',
      requestId: randomUUID(), version: 0
    }))
  }))
  const ledger = new CouponLedger(db)
  const measure = async <T>(run: () => Promise<T>) => {
    const start = performance.now()
    const value = await run()
    return { value, ms: performance.now() - start }
  }
  try {
    const reserved = await ledger.apply({
      storeId, quoteId, owner: 'private-latency-probe', revision: 'private-latency-probe',
      cartHash: 'private-latency-probe', requestId, version: 0, coupons
    })
    const reads: number[] = []
    for (let i = 0; i < 20; i++) reads.push((await measure(() => ledger.read(storeId, quoteId))).ms)
    const publication = await measure(() => currentPublication(db, storeId))
    const cachedPublication = []
    if (publication.value) {
      await getOrderPublication(db, params)
      for (let i = 0; i < 20; i++) cachedPublication.push((await measure(() => getOrderPublication(db, params))).ms)
    }
    const fenced = await measure(async () => {
      const pending = await ledger.beginFence(storeId, quoteId, reserved.owner, reserved.revision, quoteId, reserved.cartHash)
      if (!pending) throw new AppError('PROBE_RESERVATION_NOT_ACQUIRED')
      return ledger.fence(pending, quoteId)
    })
    const usage = await findDocument(db.collection<CouponUsage>('coupon_usage'), { _id: coupons[0]!.codeId })
    const claim = usage?.claims[fenced.value.attemptId]
    if (!claim || claim.expiresAt !== fenced.value.expiresAt) {
      throw new AppError('PROBE_CLAIM_INVARIANT')
    }
    const committed = await measure(() => ledger.commit(fenced.value, quoteId, quoteId))
    const contention = []
    for (const contest of contests) {
      const results = await Promise.allSettled(contest.requests.map(request => ledger.apply({ ...request, coupons: [contest.coupon] })))
      const successful = results.filter(result => result.status === 'fulfilled').length
      const resource = await findDocument(db.collection<CouponUsage>('coupon_usage'), { _id: contest.coupon.codeId })
      if (successful !== contest.capacity || resource?.available !== 0 || resource.committed !== 0
        || Object.keys(resource.claims).length !== contest.capacity) throw new AppError('PROBE_CAPACITY_INVARIANT')
      contention.push({ capacity: contest.capacity, contenders: contest.requests.length, successful })
    }
    return {
      note: 'Runtime-side ABDB operation timings only; excludes gateway and native Commerce calls. Publication lookup is reported separately. Not a checkout acceptance receipt.',
      coupons: 5, readsMs: reads, publicationMs: publication.ms, publicationAvailable: !!publication.value,
      revalidatedPublicationMs: cachedPublication, fenceMs: fenced.ms, commitMs: committed.ms, contention
    }
  } finally {
    try {
      const deletions = await Promise.allSettled([
        db.collection('coupon_usage').deleteMany({ _id: { $in: [...coupons, ...contests.map(contest => contest.coupon)].map(coupon => coupon.codeId) } }),
        db.collection('coupon_reservations').deleteMany({ _id: { $in: [
          `${storeId}:${quoteId}`, ...contests.flatMap(contest => contest.requests.map(request => `${storeId}:${request.quoteId}`))
        ] } }),
        db.collection('coupon_operations').deleteMany({ _id: { $in: [
          `${storeId}:${requestId}`, ...contests.flatMap(contest => contest.requests.map(request => `${storeId}:${request.requestId}`))
        ] } })
      ])
      if (deletions.some(result => result.status === 'rejected' || result.value.acknowledged !== true)) {
        throw new AppError('PROBE_CLEANUP_NOT_ACKNOWLEDGED')
      }
    } finally { await db.close() }
  }
}
