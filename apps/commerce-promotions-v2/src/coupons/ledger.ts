import { randomUUID } from 'node:crypto'
import { AppError } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import { findDocument, normalizeDocument } from '../db/documents'
import { ManagementError } from '../runtime/management-error'
import { promotionFingerprint as digest } from './authorization'
import {
  assertReservationTransition, MAX_CART_COUPONS, MAX_CONFIGURED_CART_COUPONS, MAX_SHARED_CLAIMS, RESERVATION_MS,
  type CouponBudget, type CouponEntitlement, type CouponOperation, type CouponReconciliation, type CouponRemoval, type CouponReservation, type CouponUsage
} from '../types/redemption'

export interface ReservationInput {
  storeId: number
  quoteId: string
  owner: string
  revision: string
  cartHash: string
  requestId: string
  version: number
  coupons: CouponEntitlement[]
  maxCoupons?: number
  customerKey?: string
  encryptedCodes?: string
  requestVersion?: number
  leaseExpiresAt?: number
  reconciliation?: CouponReconciliation
  removals?: CouponRemoval[]
}
function conflict(message: string): never { throw new ManagementError(409, message) }

/** Optimistic-concurrency attempts per usage resource before reporting it busy. */
export const RESOURCE_RETRIES = 5
const RETRY_BASE_MS = 5
const RETRY_CAP_MS = 40
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
/** Full-jitter exponential backoff, so contending checkouts spread out instead of retrying in lockstep. */
export const couponRetryDelay = (retry: number, random = Math.random) =>
  Math.floor(random() * Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** retry))
const resources = (reservation: { coupons: CouponEntitlement[]; budgets?: CouponBudget[] }): CouponBudget[] =>
  [...reservation.coupons, ...reservation.budgets ?? []]

export function couponLeaseDeadline(reservation: CouponReservation) {
  return reservation.leaseExpiresAt ?? (reservation.expiresAt === Math.min(...reservation.coupons.map(coupon => coupon.expiresAt))
    ? reservation.updatedAt + RESERVATION_MS : reservation.expiresAt)
}

function promotionBudgets(input: ReservationInput): CouponBudget[] {
  const budgets = new Map<string, CouponBudget>()
  for (const coupon of input.coupons) {
    const policy = coupon.usagePolicy
    const prefix = `promotion:${input.storeId}:${encodeURIComponent(coupon.promotionId)}`
    if (policy?.maximumUses) budgets.set(prefix, { codeId: prefix, capacity: policy.maximumUses })
    if (policy?.maximumUsesPerCustomer) {
      if (!input.customerKey || !/^[a-f0-9]{64}$/.test(input.customerKey)) {
        conflict('A verified customer identity or guest email is required for this coupon.')
      }
      const codeId = `${prefix}:customer:${input.customerKey}`
      budgets.set(codeId, { codeId, capacity: policy.maximumUsesPerCustomer })
    }
  }
  return [...budgets.values()]
}

export class CouponLedger {
  private readonly db: DbClient
  private readonly clock: () => number
  private readonly checkpoint: () => void
  private readonly wait: (ms: number) => Promise<void>
  constructor(db: DbClient, clock = Date.now, checkpoint = () => {}, wait = sleep) {
    this.db = db; this.clock = clock; this.checkpoint = checkpoint; this.wait = wait
  }
  private async backoff(retry: number) {
    if (!retry) return
    this.checkpoint()
    await this.wait(couponRetryDelay(retry))
  }
  private reservations() { return this.db.collection<CouponReservation>('coupon_reservations') }
  private usage() { return this.db.collection<CouponUsage>('coupon_usage') }
  private key(storeId: number, quoteId: string) { return `${storeId}:${quoteId}` }

  async read(storeId: number, quoteId: string): Promise<CouponReservation | null> {
    this.checkpoint()
    return findDocument(this.reservations(), { _id: this.key(storeId, quoteId), storeId })
  }
  private async save(current: CouponReservation, next: CouponReservation): Promise<CouponReservation> {
    this.checkpoint()
    assertReservationTransition(current.phase, next.phase)
    const { _id, ...data } = next
    const unset = Object.fromEntries((['orderKey', 'orderId', 'compactedAt', 'nextCheckAt', 'budgets', 'encryptedCodes', 'customerKey', 'leaseExpiresAt', 'reconciliation', 'removals'] as const)
      .filter(key => data[key] === undefined).map(key => [key, '']))
    const set = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined))
    const saved = await this.reservations().findOneAndUpdate(
      { _id, version: current.version, attemptId: current.attemptId, phase: current.phase },
      { $set: { ...set, version: current.version + 1, updatedAt: this.clock() }, $unset: unset }, { returnDocument: 'after' }
    )
    if (!saved) conflict('Coupon checkout state changed. Reload the cart before retrying.')
    return normalizeDocument(saved)
  }
  private async saveUsage(current: CouponUsage, next: CouponUsage): Promise<boolean> {
    this.checkpoint()
    const { _id, ...data } = next
    const saved = await this.usage().findOneAndUpdate(
      { _id, version: current.version }, { $set: { ...data, version: current.version + 1 } }, { returnDocument: 'after' }
    )
    return !!saved
  }
  private async operation(input: ReservationInput | (Omit<ReservationInput, 'coupons' | 'revision' | 'cartHash'> & { remove: true; codeId?: string })) {
    const collection = this.db.collection<CouponOperation>('coupon_operations')
    const _id = `${input.storeId}:${input.requestId}`
    const { encryptedCodes: _encrypted, maxCoupons: _maximum, requestVersion, removals: _removals, customerKey, ...semantic } = input as ReservationInput
    const fingerprint = digest({
      ...semantic,
      version: requestVersion ?? input.version,
      ...(customerKey && (input as ReservationInput).coupons?.some(coupon => coupon.usagePolicy?.maximumUsesPerCustomer)
        ? { customerKey } : {})
    })
    let record = await findDocument(collection, { _id })
    if (!record) {
      try {
        const proposed = { _id, fingerprint, attemptId: randomUUID() }
        const result = await collection.insertOne(proposed)
        if (result.acknowledged !== true) throw new AppError('COUPON_OPERATION_NOT_ACKNOWLEDGED')
        record = proposed
      } catch (error) {
        record = await findDocument(collection, { _id })
        if (!record) throw error
      }
    }
    if (record.fingerprint !== fingerprint) conflict('This request ID was already used with different coupon details.')
    return record
  }
  private async resource(coupon: CouponBudget): Promise<CouponUsage> {
    this.checkpoint()
    let row = await findDocument(this.usage(), { _id: coupon.codeId })
    if (!row) {
      const proposed: CouponUsage = {
        _id: coupon.codeId, version: 0, capacity: coupon.capacity, available: coupon.capacity, committed: 0, claims: {}
      }
      try {
        const result = await this.usage().insertOne(proposed)
        if (result.acknowledged !== true) throw new AppError('COUPON_USAGE_NOT_ACKNOWLEDGED')
        row = proposed
      } catch (error) {
        row = await findDocument(this.usage(), { _id: coupon.codeId })
        if (!row) throw error
      }
    }
    if (row.capacity !== coupon.capacity) conflict('Coupon usage policy changed. Contact the merchant.')
    return row
  }
  private async stillPreparing(reservation: CouponReservation) {
    const observed = await this.read(reservation.storeId, reservation.quoteId)
    if (!observed || observed.attemptId !== reservation.attemptId || observed.phase !== 'PREPARING'
      || observed.expiresAt <= this.clock()) conflict('The coupon application attempt is no longer active.')
  }
  private async claim(reservation: CouponReservation, coupon: CouponBudget) {
    for (let retry = 0; retry < RESOURCE_RETRIES; retry++) {
      await this.backoff(retry)
      // Resource version must be read BEFORE coordinator validation. Abort cleanup
      // bumps this version even for an absent claim, fencing delayed writes.
      const current = await this.resource(coupon)
      await this.stillPreparing(reservation)
      const existing = current.claims[reservation.attemptId]
      if (existing) {
        if (existing.phase !== 'HELD' || existing.expiresAt !== reservation.expiresAt) conflict('Coupon claim is inconsistent.')
        return
      }
      const next = structuredClone(current)
      const old = reservation.previous && next.claims[reservation.previous.attemptId]
      if (old) {
        if (old.phase !== 'HELD') conflict('This coupon is already being submitted with an order.')
        delete next.claims[reservation.previous!.attemptId]
      } else {
        if (current.available < 1) conflict('A coupon has no remaining uses available.')
        if (Object.keys(current.claims).length >= MAX_SHARED_CLAIMS) {
          throw new ManagementError(429, 'This coupon has too many checkouts in progress. Retry later.')
        }
        next.available--
      }
      next.claims[reservation.attemptId] = { phase: 'HELD', expiresAt: reservation.expiresAt }
      if (await this.saveUsage(current, next)) return
    }
    throw new ManagementError(503, 'Coupon inventory is busy. Retry with the same request ID.')
  }
  private async releaseClaim(
    reservation: CouponReservation, coupon: CouponBudget, token: string,
    allowedPhases: readonly CouponReservation['phase'][]
  ) {
    for (let retry = 0; retry < RESOURCE_RETRIES; retry++) {
      await this.backoff(retry)
      const current = await this.resource(coupon)
      const coordinator = await this.read(reservation.storeId, reservation.quoteId)
      if (!coordinator || coordinator.attemptId !== reservation.attemptId || !allowedPhases.includes(coordinator.phase)) {
        conflict('Coupon cleanup was superseded by another checkout operation.')
      }
      const next = structuredClone(current)
      const claim = next.claims[token]
      if (claim) {
        if (claim.phase !== 'HELD') conflict('A committed coupon cannot be automatically released.')
        delete next.claims[token]
        next.available++
      }
      if (await this.saveUsage(current, next)) return
    }
    throw new ManagementError(503, 'Coupon cleanup is pending. Retry later.')
  }
  private async all<T>(values: readonly T[], work: (value: T) => Promise<void>) {
    const results = await Promise.allSettled(values.map(work))
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  async apply(input: ReservationInput): Promise<CouponReservation> {
    const coupons = [...input.coupons].sort((a, b) => a.codeId.localeCompare(b.codeId))
    const maximum = input.maxCoupons ?? MAX_CART_COUPONS
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > MAX_CONFIGURED_CART_COUPONS
      || !coupons.length || coupons.length > maximum
      || new Set(coupons.map(coupon => coupon.codeId)).size !== coupons.length
      || new Set(coupons.map(coupon => coupon.promotionId)).size !== coupons.length
      || coupons.some(coupon => !Number.isSafeInteger(coupon.capacity) || coupon.capacity < 1 || coupon.expiresAt <= this.clock())) {
      throw new ManagementError(400, `Provide one to ${maximum} distinct, valid coupons with positive usage limits.`)
    }
    const budgets = promotionBudgets(input)
    const leaseExpiresAt = input.leaseExpiresAt ?? this.clock() + RESERVATION_MS
    if (!Number.isSafeInteger(leaseExpiresAt) || leaseExpiresAt <= this.clock()) {
      conflict('Coupon reservation expired. Apply the coupons again.')
    }
    const operation = await this.operation({ ...input, coupons })
    let current = await this.read(input.storeId, input.quoteId)
    if (current?.attemptId === operation.attemptId) {
      if (current.phase === 'RESERVED' && current.expiresAt > this.clock()) return current
      if (current.phase !== 'PREPARING') conflict('This coupon attempt is finished or expired. Reload before starting another.')
    } else {
      if (current && (current.version !== input.version || !['RESERVED', 'RELEASED'].includes(current.phase))
        || !current && input.version !== 0) conflict('Reload the cart before changing coupons.')
      if (current && current.phase !== 'RELEASED' && current.owner !== input.owner) conflict('The cart customer session changed. Remove coupons before retrying.')
      const next: CouponReservation = {
        _id: this.key(input.storeId, input.quoteId), version: 1,
        storeId: input.storeId, quoteId: input.quoteId, owner: input.owner,
        attemptId: operation.attemptId, requestId: input.requestId, phase: 'PREPARING',
        revision: input.revision, cartHash: input.cartHash, coupons,
        ...(budgets.length ? { budgets } : {}),
        ...(budgets.some(budget => budget.codeId.includes(':customer:')) ? { customerKey: input.customerKey } : {}),
        ...(input.encryptedCodes ? { encryptedCodes: input.encryptedCodes } : {}),
        leaseExpiresAt,
        ...(input.reconciliation ? { reconciliation: input.reconciliation } : {}),
        ...(input.removals?.length ? { removals: input.removals } : {}),
        previous: current?.phase === 'RESERVED' ? {
          attemptId: current.attemptId, coupons: current.coupons, ...(current.budgets ? { budgets: current.budgets } : {})
        } : null,
        expiresAt: Math.min(leaseExpiresAt, ...coupons.map(coupon => coupon.expiresAt)),
        updatedAt: this.clock()
      }
      if (current) current = await this.save(current, next)
      else {
        try {
          const result = await this.reservations().insertOne(next)
          if (result.acknowledged !== true) throw new AppError('COUPON_RESERVATION_NOT_ACKNOWLEDGED')
          current = next
        } catch (error) {
          const saved = await this.read(input.storeId, input.quoteId)
          if (!saved || saved.attemptId !== operation.attemptId) throw error
          current = saved
        }
      }
    }
    const pending = current
    await this.all(resources(pending), coupon => this.claim(pending, coupon))
    if (pending.previous) await this.all(resources(pending.previous), coupon =>
      this.releaseClaim(pending, coupon, pending.previous!.attemptId, ['PREPARING']))
    await this.stillPreparing(pending)
    const observed = await this.read(input.storeId, input.quoteId)
    if (observed?.attemptId === pending.attemptId && observed.phase === 'RESERVED') return observed
    return this.save(pending, { ...pending, phase: 'RESERVED', previous: null })
  }
  async release(storeId: number, quoteId: string, owner: string, version: number, requestId: string, reconciliation?: CouponReconciliation) {
    await this.operation({ storeId, quoteId, owner, version, requestId, remove: true, ...(reconciliation ? { reconciliation } : {}) })
    const current = await this.read(storeId, quoteId)
    if (!current || current.owner !== owner) conflict('Coupon reservation not found for this customer session.')
    if (current.phase === 'RELEASED' && current.requestId === requestId) return current
    if (current.requestId === requestId && current.phase === 'FAILED') return this.cleanup(current)
    if (current.version !== version || !['PREPARING', 'RESERVED', 'FAILED', 'EXPIRED'].includes(current.phase)) {
      conflict('Coupons changed or an order is being submitted. Reload before removing them.')
    }
    const failed = await this.save(current, { ...current, phase: 'FAILED', requestId, reconciliation })
    return this.cleanup(failed)
  }
  async validateCodeRemoval(storeId: number, quoteId: string, owner: string, version: number, requestId: string, codeId: string) {
    await this.operation({ storeId, quoteId, owner, version, requestId: `remove:${requestId}`, remove: true, codeId })
  }
  async validateApplyRequest(input: {
    storeId: number; quoteId: string; owner: string; version: number; requestId: string; codes: string[]
  }, current: CouponReservation | null) {
    const prior = await findDocument(this.db.collection<CouponOperation>('coupon_operations'), {
      _id: `${input.storeId}:apply:${input.requestId}`
    })
    const resumed = !!prior && current?.reconciliation?.sourceVersion === input.version
    if (current && current.version !== input.version && current.requestId !== input.requestId && !resumed) {
      conflict('Reload the cart before changing coupons.')
    }
    const { codes, ...identity } = input
    await this.operation({ ...identity, requestId: `apply:${input.requestId}`, remove: true, codeId: digest(codes) })
    return resumed
  }
  async expire(current: CouponReservation) {
    if (current.expiresAt > this.clock() || !['PREPARING', 'RESERVED', 'FENCING'].includes(current.phase)) return current
    const leaseExpiresAt = couponLeaseDeadline(current)
    const remaining = current.coupons.filter(coupon => coupon.expiresAt > this.clock())
    if (current.phase === 'RESERVED' && leaseExpiresAt > this.clock() && remaining.length && remaining.length < current.coupons.length) {
      const reconciliation: CouponReconciliation = {
        sourceVersion: current.version, maximum: Math.max(MAX_CART_COUPONS, current.coupons.length),
        removed: current.coupons.filter(coupon => coupon.expiresAt <= this.clock()).map(coupon => ({
          codeId: coupon.codeId, promotionId: coupon.promotionId,
          reasonCode: 'COUPON_EXPIRED', messageKey: 'coupons.coupon_expired'
        }))
      }
      return this.apply({
        storeId: current.storeId, quoteId: current.quoteId, owner: current.owner, version: current.version,
        requestId: `expire:${current.attemptId}`, revision: current.revision, cartHash: current.cartHash,
        coupons: remaining, leaseExpiresAt, maxCoupons: reconciliation.maximum, reconciliation,
        ...(current.customerKey ? { customerKey: current.customerKey } : {}),
        ...(current.encryptedCodes ? { encryptedCodes: current.encryptedCodes } : {})
      })
    }
    // FENCING has never authorized order placement. The coordinator CAS defeats
    // a delayed FENCED write; fully FENCED orders are never reclaimed this way.
    const removals = current.coupons.map(coupon => ({
      codeId: coupon.codeId, promotionId: coupon.promotionId,
      reasonCode: 'COUPON_EXPIRED', messageKey: 'coupons.coupon_expired'
    }))
    return this.cleanup(await this.save(current, { ...current, phase: 'EXPIRED', removals }))
  }
  private async cleanup(current: CouponReservation) {
    await this.all(resources(current), coupon => this.releaseClaim(current, coupon, current.attemptId, ['FAILED', 'EXPIRED']))
    if (current.previous) await this.all(resources(current.previous), coupon =>
      this.releaseClaim(current, coupon, current.previous!.attemptId, ['FAILED', 'EXPIRED']))
    return this.save(current, { ...current, phase: 'RELEASED', previous: null })
  }
  async beginFence(storeId: number, quoteId: string, owner: string, revision: string | undefined, orderKey: string, cartHash: string) {
    this.checkpoint()
    return normalizeDocument(await this.reservations().findOneAndUpdate({
      _id: this.key(storeId, quoteId), storeId, owner, ...(revision ? { revision } : {}), phase: 'RESERVED',
      expiresAt: { $gt: this.clock() }
    }, {
      $set: { phase: 'FENCING', orderKey, cartHash, nextCheckAt: this.clock() + 30000, updatedAt: this.clock() },
      $inc: { version: 1 }
    }, { returnDocument: 'after' }))
  }
  async abortFence(current: CouponReservation) {
    if (current.phase !== 'FENCING') conflict('Only an unfinished order fence can be rolled back.')
    const { orderKey: _order, nextCheckAt: _check, ...data } = current
    return this.save(current, { ...data, phase: 'RESERVED' })
  }
  async fence(current: CouponReservation, orderKey: string, cartHash = current.cartHash): Promise<CouponReservation> {
    if (!orderKey || orderKey.length > 100) throw new ManagementError(400, 'A stable Commerce order key is required.')
    if (['FENCED', 'COMMITTED'].includes(current.phase) && current.orderKey === orderKey) {
      if (current.cartHash !== cartHash) conflict('Order contents changed after coupon fencing.')
      return current
    }
    if (current.phase === 'RESERVED') {
      if (current.expiresAt <= this.clock()) conflict('Coupon reservation expired. Apply the coupons again.')
    } else if (current.phase !== 'FENCING' || current.orderKey !== orderKey || current.cartHash !== cartHash) {
      conflict('Coupons are already bound to another order or are not ready.')
    }
    if (current.expiresAt <= this.clock()) conflict('Coupon reservation expired during order validation.')
    // Resource expiry is never independent of the coordinator. FENCED blocks
    // every release/transfer, protecting all claims with this single CAS.
    return this.save(current, { ...current, phase: 'FENCED', orderKey, cartHash, nextCheckAt: this.clock() + 30000 })
  }
  async commit(current: CouponReservation, orderKey: string, orderId: string) {
    if (!orderId || current.orderKey !== orderKey) conflict('Order does not match the coupon reservation.')
    if (current.phase === 'COMMITTED') {
      if (current.orderId !== orderId) conflict('Coupon reservation was committed to another order.')
      return current
    }
    if (current.phase !== 'FENCED') conflict('Order coupons were not fully fenced.')
    await this.all(resources(current), async coupon => {
      for (let retry = 0; retry < RESOURCE_RETRIES; retry++) {
        await this.backoff(retry)
        const resource = await this.resource(coupon)
        const coordinator = await this.read(current.storeId, current.quoteId)
        if (coordinator?.attemptId !== current.attemptId || coordinator.orderKey !== orderKey
          || !['FENCED', 'COMMITTED'].includes(coordinator.phase)
          || coordinator.orderId && coordinator.orderId !== orderId) {
          conflict('Order commit was superseded by cancellation or another checkout operation.')
        }
        const claim = resource.claims[current.attemptId]
        if (!claim || claim.expiresAt !== current.expiresAt) conflict('Order coupon claim is missing or mismatched.')
        if (claim.phase === 'COMMITTED') {
          if (claim.orderKey !== orderKey) conflict('Coupon was committed to another order.')
          return
        }
        if (claim.phase !== 'HELD') conflict('Cancelled coupon usage cannot be committed again.')
        const next = structuredClone(resource)
        next.claims[current.attemptId] = { ...claim, phase: 'COMMITTED', orderKey }
        next.committed++
        if (await this.saveUsage(resource, next)) return
      }
      throw new ManagementError(503, 'Coupon commit is pending reconciliation.')
    })
    const latest = await this.read(current.storeId, current.quoteId)
    if (latest?.attemptId === current.attemptId && latest.phase === 'COMMITTED') {
      if (latest.orderId !== orderId) conflict('Coupon reservation was committed to another order.')
      return latest
    }
    return this.save(current, { ...current, phase: 'COMMITTED', orderId })
  }
  async reconcile(current: CouponReservation) {
    if (current.phase === 'FAILED' || current.phase === 'EXPIRED') return this.cleanup(current)
    if (current.phase === 'FENCING' && current.expiresAt > this.clock()
      && current.nextCheckAt !== undefined && current.nextCheckAt <= this.clock()) {
      return this.abortFence(current)
    }
    if (['PREPARING', 'RESERVED', 'FENCING'].includes(current.phase)) return this.expire(current)
    if (current.phase === 'CANCELLING') return this.finishCancellation(current)
    if (current.phase === 'COMMITTED' || current.phase === 'CANCELLED') {
      if (current.compactedAt !== undefined) return current
      await this.all(resources(current), async coupon => {
        for (let retry = 0; retry < RESOURCE_RETRIES; retry++) {
          await this.backoff(retry)
          const resource = await this.resource(coupon)
          const coordinator = await this.read(current.storeId, current.quoteId)
          if (coordinator?.phase !== current.phase || coordinator.attemptId !== current.attemptId
            || coordinator.orderId !== current.orderId) conflict('Order commit changed during claim compaction.')
          const claim = resource.claims[current.attemptId]
          if (!claim) return
          if (claim.phase !== (current.phase === 'CANCELLED' ? 'RELEASED' : 'COMMITTED')
            || claim.orderKey !== current.orderKey) conflict('Order claim is not committed.')
          const next = structuredClone(resource)
          delete next.claims[current.attemptId]
          if (await this.saveUsage(resource, next)) return
        }
        throw new ManagementError(503, 'Coupon claim compaction is pending.')
      })
      return this.save(current, { ...current, compactedAt: this.clock() })
    }
    return current
  }
  async cancelCommitted(current: CouponReservation, orderKey: string, orderId: string): Promise<CouponReservation> {
    if (current.orderKey !== orderKey || current.orderId !== orderId) conflict('Cancellation does not match the committed order.')
    if (current.phase === 'CANCELLED') return this.reconcile(current)
    if (current.phase === 'CANCELLING') return this.finishCancellation(current)
    if (current.phase !== 'COMMITTED') conflict('Only a verified committed order can release coupon usage.')
    const { compactedAt: _compacted, ...data } = current
    return this.finishCancellation(await this.save(current, { ...data, phase: 'CANCELLING' }))
  }
  private async finishCancellation(current: CouponReservation): Promise<CouponReservation> {
    await this.all(resources(current), async coupon => {
      for (let retry = 0; retry < RESOURCE_RETRIES; retry++) {
        await this.backoff(retry)
        const resource = await this.resource(coupon)
        const coordinator = await this.read(current.storeId, current.quoteId)
        if (coordinator?.attemptId !== current.attemptId || coordinator.orderId !== current.orderId) {
          conflict('Cancellation was superseded by another order.')
        }
        if (coordinator.phase === 'CANCELLED') return
        if (coordinator.phase !== 'CANCELLING') conflict('Order cancellation is no longer active.')
        const claim = resource.claims[current.attemptId]
        if (claim?.phase === 'RELEASED') {
          if (claim.orderKey !== current.orderKey) conflict('Coupon cancellation belongs to another order.')
          return
        }
        if (claim && (claim.phase !== 'COMMITTED' || claim.orderKey !== current.orderKey)
          || resource.committed < 1) conflict('Committed coupon accounting could not be verified.')
        const next = structuredClone(resource)
        // A short-lived tombstone makes retries safe even when the original
        // committed claim was compacted before cancellation arrived.
        next.claims[current.attemptId] = { phase: 'RELEASED', expiresAt: current.expiresAt, orderKey: current.orderKey }
        next.committed--
        next.available++
        if (await this.saveUsage(resource, next)) return
      }
      throw new ManagementError(503, 'Coupon cancellation is pending reconciliation.')
    })
    const latest = await this.read(current.storeId, current.quoteId)
    if (latest?.attemptId === current.attemptId && latest.phase === 'CANCELLED') return this.reconcile(latest)
    return this.reconcile(await this.save(current, { ...current, phase: 'CANCELLED' }))
  }
}
