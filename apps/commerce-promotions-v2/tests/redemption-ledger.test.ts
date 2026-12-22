import { randomUUID } from 'node:crypto'
import { CouponLedger, RESOURCE_RETRIES, couponRetryDelay, type ReservationInput } from '../src/coupons/ledger'
import { RESERVATION_MS, type CouponEntitlement } from '../src/types/redemption'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'

let fixture: RedemptionDatabase
let time: number
let ledger: CouponLedger
const coupon = (id = 'code-a', capacity = 1): CouponEntitlement => ({
  codeId: id, poolId: `pool-${id}`, promotionId: `promotion-${id}`, capacity, expiresAt: 9999999999999
})
const input = (changes: Partial<ReservationInput> = {}): ReservationInput => ({
  storeId: 1, quoteId: '1', owner: 'guest-cart-owner', revision: 'r1', cartHash: 'cart-shape',
  requestId: randomUUID(), version: 0, coupons: [coupon()], ...changes
})
const usage = (id = 'code-a') => {
  const row = fixture.tables.get('coupon_usage')!.get(id)!
  return { available: row.available, committed: row.committed, claims: row.claims as Record<string, unknown> }
}

beforeEach(async () => {
  fixture = await redemptionDatabase()
  time = 1000000
  ledger = new CouponLedger(fixture.db, () => time)
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })

test('release clears optional reconciliation without conflicting native update paths and refunds only once', async () => {
  const held = await ledger.apply(input({
    reconciliation: { sourceVersion: 0, maximum: 5, removed: [] }
  }))
  const requestId = randomUUID()
  const released = await ledger.release(1, '1', held.owner, held.version, requestId)
  expect(released.phase).toBe('RELEASED')
  expect(released.reconciliation).toBeUndefined()
  expect(fixture.tables.get('coupon_reservations')!.get('1:1')).not.toHaveProperty('reconciliation')
  expect(usage().available).toBe(1)
  expect(await ledger.release(1, '1', held.owner, held.version, requestId)).toEqual(released)
  expect(usage().available).toBe(1)
})

test('realistic BSON Long lease timestamps remain numeric, expire exactly and refund once', async () => {
  time = 1794346000000
  const held = await ledger.apply(input())
  expect(typeof held.expiresAt).toBe('number')
  expect((await ledger.read(1, '1'))!.expiresAt).toBe(time + RESERVATION_MS)
  time = held.expiresAt - 1
  expect((await ledger.expire(held)).phase).toBe('RESERVED')
  time++
  expect((await ledger.expire(held)).phase).toBe('RELEASED')
  const released = (await ledger.read(1, '1'))!
  expect((await ledger.expire(released)).phase).toBe('RELEASED')
  expect(usage().available).toBe(1)
})
test('a shared code rejects the 1001st outstanding claim without changing its usage count', async () => {
  const shared = coupon('shared', 2000)
  await fixture.db.collection('coupon_usage').insertOne({
    _id: shared.codeId, version: 0, capacity: 2000, available: 1000, committed: 0,
    claims: Object.fromEntries(Array.from({ length: 1000 }, (_, i) =>
      [`other-cart-${i}`, { phase: 'HELD', expiresAt: time + RESERVATION_MS }]))
  })
  await expect(ledger.apply(input({ coupons: [shared] }))).rejects.toMatchObject({ status: 429 })
  expect(usage('shared').available).toBe(1000)
  expect(Object.keys(usage('shared').claims)).toHaveLength(1000)
  expect((await ledger.read(1, '1'))!.phase).toBe('PREPARING')
})
test('a five-code fence uses exactly one coordinator CAS write and no resource operations', async () => {
  const held = await ledger.apply(input({ coupons: Array.from({ length: 5 }, (_, i) => coupon(`code-${i}`)) }))
  const calls: string[] = []
  fixture.setHook(async (collection, operation) => { calls.push(`${collection}:${operation}`) })
  const fenced = await ledger.fence(held, 'order-1', 'order-fingerprint')
  expect(fenced.phase).toBe('FENCED')
  expect(fenced.version).toBe(held.version + 1)
  expect(calls).toEqual([
    'coupon_reservations:update', 'coupon_reservations:updated'
  ])
})
test('competing orders cannot both atomically fence the same reserved lease', async () => {
  const held = await ledger.apply(input())
  const outcomes = await Promise.allSettled([
    ledger.fence(held, 'order-1', 'cart-1'), ledger.fence(held, 'order-2', 'cart-2')
  ])
  const winners = outcomes.filter(outcome => outcome.status === 'fulfilled')
  expect(winners).toHaveLength(1)
  expect(outcomes.filter(outcome => outcome.status === 'rejected')).toHaveLength(1)
  expect((await ledger.read(1, '1'))!.orderKey).toBe(winners[0]!.value.orderKey)
  expect(usage().committed).toBe(0)
  expect(usage().available).toBe(0)
})
test('atomic fence acquisition rejects another owner, store, publication, phase or expired lease', async () => {
  const held = await ledger.apply(input())
  expect(await ledger.beginFence(1, '1', 'other-owner', held.revision, 'order-1', 'order')).toBeNull()
  expect(await ledger.beginFence(2, '1', held.owner, held.revision, 'order-1', 'order')).toBeNull()
  expect(await ledger.beginFence(1, '1', held.owner, 'other-revision', 'order-1', 'order')).toBeNull()
  time = held.expiresAt
  expect(await ledger.beginFence(1, '1', held.owner, held.revision, 'order-1', 'order')).toBeNull()
  time--
  expect(await ledger.beginFence(1, '1', held.owner, held.revision, 'order-1', 'order')).not.toBeNull()
  expect(await ledger.beginFence(1, '1', held.owner, held.revision, 'order-2', 'order')).toBeNull()
})
test('expiry winning against a delayed final fence releases claims and defeats the stale CAS', async () => {
  const held = await ledger.apply(input())
  const pending = held
  let proceed!: () => void
  let entered!: () => void
  const paused = new Promise<void>(resolve => { entered = resolve })
  const resume = new Promise<void>(resolve => { proceed = resolve })
  let intercept = true
  fixture.setHook(async (collection, operation, row) => {
    if (intercept && collection === 'coupon_reservations' && operation === 'update' && row.phase === 'RESERVED') {
      intercept = false
      entered()
      await resume
    }
  })
  const fencing = ledger.fence(pending, 'order-1', 'order')
  await paused
  time = held.expiresAt
  expect((await ledger.expire(pending)).phase).toBe('RELEASED')
  proceed()
  await expect(fencing).rejects.toMatchObject({ status: 409 })
  expect(usage().available).toBe(1)
  expect(Object.keys(usage().claims)).toHaveLength(0)
})
test('a completed coordinator fence defeats stale cleanup and survives a lost final acknowledgment', async () => {
  const held = await ledger.apply(input())
  fixture.setHook(async (collection, operation, row) => {
    if (collection === 'coupon_reservations' && operation === 'updated' && row.phase === 'FENCED') {
      throw new Error('RESPONSE_LOST')
    }
  })
  await expect(ledger.fence(held, 'order-1')).rejects.toThrow('RESPONSE_LOST')
  fixture.setHook(undefined)
  time = held.expiresAt + 1
  await expect(ledger.expire(held)).rejects.toMatchObject({ status: 409 })
  const fenced = (await ledger.read(1, '1'))!
  expect((await ledger.fence(fenced, 'order-1')).phase).toBe('FENCED')
  expect((await ledger.commit(fenced, 'order-1', '123')).phase).toBe('COMMITTED')
  expect(usage().available).toBe(0)
  expect(usage().committed).toBe(1)
})
test('reserve, fence and commit are idempotent and do not refund a redeemed unique code', async () => {
  const request = input()
  const held = await ledger.apply(request)
  expect(held.phase).toBe('RESERVED')
  expect(await ledger.apply(request)).toEqual(held)
  const fenced = await ledger.fence(held, 'order-1')
  expect(await ledger.fence(fenced, 'order-1')).toEqual(fenced)
  const committed = await ledger.commit(fenced, 'order-1', '123')
  expect(await ledger.commit(committed, 'order-1', '123')).toEqual(committed)
  expect(usage().committed).toBe(1)
  expect(usage().available).toBe(0)
  await ledger.reconcile(committed)
  expect(Object.keys(usage().claims)).toHaveLength(0)
  await expect(ledger.apply(input({ quoteId: '2' }))).rejects.toMatchObject({ status: 409 })
})
test('at most one competing cart can reserve a unique code', async () => {
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
    ledger.apply(input({ quoteId: String(i + 1) }))))
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(usage().available).toBe(0)
  expect(Object.keys(usage().claims)).toHaveLength(1)
})
test('shared capacity is conserved under contention and released capacity is reusable', async () => {
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
    ledger.apply(input({ quoteId: String(i + 1), coupons: [coupon('shared', 3)] }))))
  const held = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  expect(held).toHaveLength(3)
  expect(usage('shared').available).toBe(0)
  await ledger.release(1, held[0]!.quoteId, held[0]!.owner, held[0]!.version, randomUUID())
  expect(usage('shared').available).toBe(1)
  await ledger.apply(input({ quoteId: 'new', coupons: [coupon('shared', 3)] }))
  expect(usage('shared').available).toBe(0)
})
test('partially claimed multi-coupon attempts never become authorized and can be resumed', async () => {
  let fail = true
  fixture.setHook(async (collection, operation, row) => {
    if (fail && collection === 'coupon_usage' && operation === 'insert' && row._id === 'code-b') throw new Error('UNAVAILABLE')
  })
  const request = input({ coupons: [coupon(), coupon('code-b')] })
  await expect(ledger.apply(request)).rejects.toThrow('UNAVAILABLE')
  expect((await ledger.read(1, '1'))!.phase).toBe('PREPARING')
  fail = false
  expect((await ledger.apply(request)).phase).toBe('RESERVED')
  expect(usage().available).toBe(0)
  expect(usage('code-b').available).toBe(0)
})
test('expiry refunds only held claims; fenced and unknown orders never expire automatically', async () => {
  const held = await ledger.apply(input())
  time += RESERVATION_MS + 1
  expect((await ledger.expire(held)).phase).toBe('RELEASED')
  expect(usage().available).toBe(1)
  const again = await ledger.apply(input({ version: (await ledger.read(1, '1'))!.version }))
  const fenced = await ledger.fence(again, 'order-2')
  time += RESERVATION_MS * 10
  expect((await ledger.expire(fenced)).phase).toBe('FENCED')
  expect(usage().available).toBe(0)
  await expect(ledger.release(1, '1', fenced.owner, fenced.version, randomUUID())).rejects.toMatchObject({ status: 409 })
})
test('updating a cart transfers its old claims without consuming another use and releases removed codes', async () => {
  const initial = await ledger.apply(input({ coupons: [coupon(), coupon('code-b')] }))
  const updated = await ledger.apply(input({ version: initial.version, coupons: [coupon(), coupon('code-c')] }))
  expect(updated.phase).toBe('RESERVED')
  expect(usage().available).toBe(0)
  expect(usage('code-b').available).toBe(1)
  expect(usage('code-c').available).toBe(0)
})
test('duplicate promotions, excessive codes, stale versions, changed retry bodies and owner changes are rejected', async () => {
  await expect(ledger.apply(input({ coupons: [coupon(), { ...coupon('b'), promotionId: coupon().promotionId }] }))).rejects.toMatchObject({ status: 400 })
  await expect(ledger.apply(input({ coupons: Array.from({ length: 6 }, (_, i) => coupon(String(i))) }))).rejects.toMatchObject({ status: 400 })
  const request = input()
  const held = await ledger.apply(request)
  await expect(ledger.apply({ ...request, cartHash: 'changed' })).rejects.toMatchObject({ status: 409 })
  await expect(ledger.apply(input())).rejects.toMatchObject({ status: 409 })
  await expect(ledger.apply(input({ version: held.version, owner: 'different' }))).rejects.toMatchObject({ status: 409 })
  await expect(ledger.fence(held, 'order-1').then(fenced => ledger.commit(fenced, 'wrong-order', '123'))).rejects.toMatchObject({ status: 409 })
})
test('partial commit retries increment each code only once and cannot authorize a different order', async () => {
  const held = await ledger.apply(input({ coupons: [coupon(), coupon('code-b')] }))
  const fenced = await ledger.fence(held, 'order-1')
  let fail = true
  fixture.setHook(async (collection, operation, row) => {
    if (fail && collection === 'coupon_usage' && operation === 'update' && row._id === 'code-b') throw new Error('UNAVAILABLE')
  })
  await expect(ledger.commit(fenced, 'order-1', '123')).rejects.toThrow('UNAVAILABLE')
  expect(usage().committed).toBe(1)
  expect(usage('code-b').committed).toBe(0)
  fail = false
  const committed = await ledger.commit(fenced, 'order-1', '123')
  expect(usage().committed).toBe(1)
  expect(usage('code-b').committed).toBe(1)
  await expect(ledger.commit(committed, 'order-1', '124')).rejects.toMatchObject({ status: 409 })
})
test('a late resource CAS cannot recreate a claim after expiry cleanup fenced its version', async () => {
  let proceed: (() => void) | undefined
  let entered: (() => void) | undefined
  const paused = new Promise<void>(resolve => { entered = resolve })
  const resume = new Promise<void>(resolve => { proceed = resolve })
  let intercept = true
  fixture.setHook(async (collection, operation) => {
    if (intercept && collection === 'coupon_usage' && operation === 'update') {
      intercept = false; entered!(); await resume
    }
  })
  const pending = ledger.apply(input())
  await paused
  const preparing = (await ledger.read(1, '1'))!
  time += RESERVATION_MS + 1
  await ledger.expire(preparing)
  proceed!()
  await expect(pending).rejects.toMatchObject({ status: 409 })
  expect((await ledger.read(1, '1'))!.phase).toBe('RELEASED')
  expect(usage().available).toBe(1)
  expect(Object.keys(usage().claims)).toHaveLength(0)
})
test('lost resource acknowledgments are safely resumed without spending another use', async () => {
  let lose = true
  fixture.setHook(async (collection, operation) => {
    if (lose && collection === 'coupon_usage' && operation === 'updated') {
      lose = false
      throw new Error('RESPONSE_LOST')
    }
  })
  const request = input()
  await expect(ledger.apply(request)).rejects.toThrow('RESPONSE_LOST')
  expect((await ledger.apply(request)).phase).toBe('RESERVED')
  expect(usage().available).toBe(0)
  expect(Object.keys(usage().claims)).toHaveLength(1)
})
test('a legacy incomplete fence never authorizes checkout and can be expired using the coordinator CAS', async () => {
  const held = await ledger.apply(input({ coupons: [coupon(), coupon('code-b')] }))
  fixture.setHook(async (collection, operation, row) => {
    if (collection === 'coupon_reservations' && operation === 'updated' && row.phase === 'FENCING') throw new Error('UNAVAILABLE')
  })
  await expect(ledger.beginFence(1, '1', held.owner, held.revision, 'order-1', held.cartHash)).rejects.toThrow('UNAVAILABLE')
  const incomplete = (await ledger.read(1, '1'))!
  expect(incomplete.phase).toBe('FENCING')
  fixture.setHook(undefined)
  time += RESERVATION_MS + 1
  const released = await ledger.expire(incomplete)
  expect(released.phase).toBe('RELEASED')
  expect(usage().available).toBe(1)
  expect(usage('code-b').available).toBe(1)
  await expect(ledger.fence(incomplete, 'order-1')).rejects.toMatchObject({ status: 409 })
  const again = await ledger.apply(input({ version: released.version }))
  expect(again.orderKey).toBeUndefined()
  expect(again.orderId).toBeUndefined()
})

test('contended usage resources back off with jitter and succeed within the retry budget', async () => {
  await ledger.apply(input())
  await ledger.release(1, '1', 'guest-cart-owner', 2, randomUUID())
  const waits: number[] = []
  let contended = RESOURCE_RETRIES - 1
  fixture.setHook(async (collection, operation) => {
    // Another checkout wins the compare-and-swap on each of the first attempts.
    if (collection === 'coupon_usage' && operation === 'update' && contended-- > 0) {
      (fixture.tables.get('coupon_usage')!.get('code-a')!.version as number)++
    }
  })
  const contendedLedger = new CouponLedger(fixture.db, () => time, () => {}, async ms => { waits.push(ms) })
  const current = fixture.tables.get('coupon_reservations')!.get('1:1')!
  const held = await contendedLedger.apply(input({ version: current.version as number }))
  expect(held.phase).toBe('RESERVED')
  expect(usage().available).toBe(0)
  expect(waits).toHaveLength(RESOURCE_RETRIES - 1)
})

test('retry delays use full jitter capped at 40 ms', () => {
  expect(couponRetryDelay(1, () => 0.999)).toBe(9)
  expect(couponRetryDelay(3, () => 0.999)).toBe(39)
  expect(couponRetryDelay(10, () => 0.999)).toBe(39)
  expect(couponRetryDelay(4, () => 0)).toBe(0)
})
