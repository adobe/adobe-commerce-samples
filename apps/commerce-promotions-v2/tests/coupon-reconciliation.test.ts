import { randomUUID } from 'node:crypto'
import { CouponLedger } from '../src/coupons/ledger'
import { reconcileCoupons } from '../src/coupons/reconcile'
import { commerceOrderSchema, enqueueOrderSignal, orderFingerprint, type OrderSignal } from '../src/coupons/orders'
import { ManagementError } from '../src/runtime/management-error'
import { RESERVATION_MS } from '../src/types/redemption'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'

const now = 1794346000000
const proof = () => ({
  entity_id: '999999', quote_id: '1', store_id: 1, increment_id: 'ORDER-1',
  customer_id: null, customer_group_id: 0, base_currency_code: 'USD',
  base_subtotal: 100, base_shipping_amount: 0, base_discount_amount: -10,
  items: [{ quote_item_id: '1', sku: 'A', qty_ordered: 1, base_price: 100, base_row_total: 100, base_discount_amount: 10 }]
})
let fixture: RedemptionDatabase
let ledger: CouponLedger
beforeEach(async () => {
  fixture = await redemptionDatabase()
  jest.spyOn(Date, 'now').mockReturnValue(now)
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  ledger = new CouponLedger(fixture.db, () => now)
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })
const held = () => ledger.apply({
  storeId: 1, quoteId: '1', owner: 'owner', revision: 'r1', cartHash: 'cart',
  requestId: randomUUID(), version: 0,
  coupons: [{ codeId: 'code', poolId: 'pool', promotionId: 'benefit', capacity: 1, expiresAt: now + RESERVATION_MS }]
})
const fenced = async () => ledger.fence(await held(), 'ORDER-1', orderFingerprint(commerceOrderSchema.parse(proof())))
const usage = () => fixture.tables.get('coupon_usage')!.get('code')!
const run = (time = now, readOrder: (id: string) => Promise<unknown> = async () => proof(),
  findOrder: (quote: string, key: string) => Promise<unknown | null> = async () => null) =>
  reconcileCoupons(fixture.db, 1, readOrder, findOrder, time)

test('a saved order signal commits once, compacts claims and is not polled again', async () => {
  await fenced()
  await enqueueOrderSignal(proof(), fixture.db, 1, now)
  const read = jest.fn(async () => proof())
  expect(await run(now, read)).toMatchObject({ failures: 0 })
  expect(usage().committed).toBe(1)
  expect(Object.keys(usage().claims as object)).toHaveLength(0)
  expect((await ledger.read(1, '1'))!.compactedAt).toBe(now)
  await run(now + 60000, read)
  expect(read).toHaveBeenCalledTimes(1)
  expect(usage().available).toBe(0)
})
test('a missed callback is recovered only through an exact native order proof', async () => {
  await fenced()
  const find = jest.fn(async () => proof())
  await run(now + 30000, async () => { throw new Error('UNEXPECTED_READ') }, find)
  expect(find).toHaveBeenCalledWith('1', 'ORDER-1')
  expect((await ledger.read(1, '1'))!.phase).toBe('COMMITTED')
  expect(fixture.tables.get('coupon_order_signals')!.get('1:999999')!.status).toBe('COMMITTED')
  expect(usage().committed).toBe(1)
})
test('unknown fully fenced outcomes retain their capacity indefinitely and back off', async () => {
  await fenced()
  const later = now + RESERVATION_MS * 10
  const find = jest.fn(async () => null)
  expect(await run(later, undefined, find)).toMatchObject({ unresolved: 1 })
  expect((await ledger.read(1, '1'))!.phase).toBe('FENCED')
  expect(usage().available).toBe(0)
  await run(later + 59999, undefined, find)
  expect(find).toHaveBeenCalledTimes(1)
})
test.each(['store', 'quote', 'financial', 'schema'])('mismatched %s proof is quarantined without consuming or releasing capacity', async kind => {
  await fenced()
  await enqueueOrderSignal(proof(), fixture.db, 1, now)
  const changes = kind === 'store' ? { store_id: 2 } : kind === 'quote' ? { quote_id: '2' }
    : kind === 'financial' ? { base_discount_amount: -11 } : { entity_id: 'SECRET-INVALID-ID' }
  await expect(run(now, async () => ({ ...proof(), ...changes }))).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  expect(fixture.tables.get('coupon_order_signals')!.get('1:999999')!.status).toBe('REVIEW_REQUIRED')
  expect((await ledger.read(1, '1'))!.phase).toBe('FENCED')
  expect(usage().available).toBe(0)
  expect(usage().committed).toBe(0)
  const signal = fixture.tables.get('coupon_order_signals')!.get('1:999999')!
  expect(signal.reviewReason).toBe(kind === 'schema' ? 'INVALID_ORDER_SCHEMA' : 'ORDER_PROOF_MISMATCH')
  expect(signal.reviewedAt).toBe(now)
  expect(console.error).toHaveBeenCalledWith(JSON.stringify({
    event: 'coupon_order_quarantined', storeId: 1, signalId: '1:999999', reason: signal.reviewReason
  }))
  const read = jest.fn(async () => proof())
  const find = jest.fn(async () => proof())
  await run(now + RESERVATION_MS * 10, read, find)
  expect(read).not.toHaveBeenCalled()
  expect(find).not.toHaveBeenCalled()
})
test.each(['schema', 'financial', 'store', 'quote', 'key', 'missing-id'])(
  'missing-callback %s proof persists terminal review without exposing raw proof or releasing capacity', async kind => {
    const fence = await fenced()
    const changes = kind === 'schema' ? { items: 'SECRET-RAW-PROOF' }
      : kind === 'financial' ? { base_discount_amount: -11 }
        : kind === 'store' ? { store_id: 2 } : kind === 'quote' ? { quote_id: '2' }
          : kind === 'key' ? { increment_id: 'SECRET-ORDER-KEY' } : { entity_id: null }
    const find = jest.fn(async () => ({ ...proof(), ...changes }))
    await expect(run(now + 30000, undefined, find)).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
    const signalId = `fence:${fence._id}:${fence.attemptId}`
    const signal = fixture.tables.get('coupon_order_signals')!.get(signalId)!
    expect(signal).toMatchObject({
      status: 'REVIEW_REQUIRED', storeId: 1, quoteId: '1', orderKey: 'ORDER-1', orderId: '',
      reviewReason: kind === 'schema' ? 'INVALID_ORDER_SCHEMA' : 'ORDER_PROOF_MISMATCH'
    })
    expect(console.error).toHaveBeenCalledWith(JSON.stringify({
      event: 'coupon_order_quarantined', storeId: 1, signalId, reason: signal.reviewReason
    }))
    expect(JSON.stringify(signal)).not.toContain('SECRET')
    expect(JSON.stringify(jest.mocked(console.error).mock.calls)).not.toContain('SECRET')
    await run(now + RESERVATION_MS * 10, undefined, find)
    expect(find).toHaveBeenCalledTimes(1)
    expect((await ledger.read(1, '1'))!.phase).toBe('FENCED')
    expect((await ledger.read(1, '1'))!.nextCheckAt).toBeUndefined()
    expect(usage().available).toBe(0)
    expect(usage().committed).toBe(0)
  }
)
test('a later saved-order signal cannot automatically bypass a missing-callback quarantine', async () => {
  await fenced()
  await expect(run(now + 30000, undefined, async () => ({ ...proof(), base_discount_amount: -11 })))
    .rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  await enqueueOrderSignal(proof(), fixture.db, 1, now + 60000)
  await expect(run(now + 60000)).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  expect(fixture.tables.get('coupon_order_signals')!.get('1:999999')!.status).toBe('REVIEW_REQUIRED')
  expect((await ledger.read(1, '1'))!.phase).toBe('FENCED')
  expect(usage().available).toBe(0)
  expect(usage().committed).toBe(0)
})
test('transient native failures retry after backoff and eventually commit', async () => {
  await fenced()
  await enqueueOrderSignal(proof(), fixture.db, 1, now)
  const read = jest.fn(async () => { throw new Error('NATIVE_UNAVAILABLE') })
  await expect(run(now, read)).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  expect(fixture.tables.get('coupon_order_signals')!.get('1:999999')!.status).toBe('PENDING')
  await run(now + 59999, read)
  expect(read).toHaveBeenCalledTimes(1)
  await run(now + 60000)
  expect(usage().committed).toBe(1)
})
test('an optimistic commit conflict is retried rather than misclassified as invalid order proof', async () => {
  await fenced()
  await enqueueOrderSignal(proof(), fixture.db, 1, now)
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_usage' && operation === 'update') throw new ManagementError(409, 'CAS_RETRY')
  })
  await expect(run()).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  expect(fixture.tables.get('coupon_order_signals')!.get('1:999999')!.status).toBe('PENDING')
  fixture.setHook(undefined)
  await run(now + 60000)
  expect(usage().committed).toBe(1)
})
test('expired reservations and unfinished fences refund exactly once, including BSON Long timestamps', async () => {
  const reserved = await held()
  await ledger.beginFence(1, '1', reserved.owner, reserved.revision, 'ORDER-1', 'order')
  await run(now + RESERVATION_MS)
  expect((await ledger.read(1, '1'))!.phase).toBe('RELEASED')
  expect(usage().available).toBe(1)
  await run(now + RESERVATION_MS * 2)
  expect(usage().available).toBe(1)
})
test.each(['before-refund', 'after-refund', 'before-release'])(
  'EXPIRED cleanup interrupted %s recovers idempotently on a later worker run', async interruption => {
    await held()
    fixture.setHook(async (collection, operation, row) => {
      if ((collection === 'coupon_usage' && operation === (interruption === 'after-refund' ? 'updated' : 'update')
        && interruption !== 'before-release')
        || (interruption === 'before-release' && collection === 'coupon_reservations'
          && operation === 'update' && row.phase === 'EXPIRED' && row.version !== undefined)) {
        throw new Error('DATABASE_UNAVAILABLE')
      }
    })
    await expect(run(now + RESERVATION_MS)).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
    expect((await ledger.read(1, '1'))!.phase).toBe('EXPIRED')
    fixture.setHook(undefined)
    await run(now + RESERVATION_MS + 60000)
    expect((await ledger.read(1, '1'))!.phase).toBe('RELEASED')
    expect(usage().available).toBe(1)
    expect(usage().claims).toEqual({})
    await run(now + RESERVATION_MS * 2)
    expect(usage().available).toBe(1)
  }
)
test('100 five-second native timeouts at concurrency five leave time for expired lease cleanup', async () => {
  await held()
  const later = now + RESERVATION_MS
  for (let i = 1000; i < 1100; i++) {
    await fixture.db.collection<OrderSignal>('coupon_order_signals').insertOne({
      _id: `1:${i}`, storeId: 1, quoteId: String(i), orderId: String(i), orderKey: String(i),
      createdAt: now, status: 'PENDING', nextAttemptAt: now
    })
  }
  let elapsed = 0
  let lookups = 0
  jest.spyOn(performance, 'now').mockImplementation(() => elapsed)
  const read = jest.fn(async () => {
    if (++lookups % 5 === 0) elapsed += 5000
    throw new Error('NATIVE_TIMEOUT')
  })
  await expect(run(later, read)).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  expect(read).toHaveBeenCalledTimes(20)
  expect(elapsed).toBeLessThan(45000)
  expect((await ledger.read(1, '1'))!.phase).toBe('RELEASED')
  expect(usage().available).toBe(1)
  expect([...fixture.tables.get('coupon_order_signals')!.values()]
    .filter(signal => signal.nextAttemptAt === now)).toHaveLength(80)
})
test('an interrupted unfinished fence recovers after its grace period without releasing its lease', async () => {
  const reserved = await held()
  const unfinished = (await ledger.beginFence(1, '1', reserved.owner, reserved.revision, 'ORDER-1', 'order'))!
  await run(now + 29999)
  expect((await ledger.read(1, '1'))!.phase).toBe('FENCING')
  await run(now + 30000)
  const recovered = (await ledger.read(1, '1'))!
  expect(recovered.phase).toBe('RESERVED')
  expect(recovered.orderKey).toBeUndefined()
  expect(usage().available).toBe(0)
  await expect(ledger.fence(unfinished, 'ORDER-1', 'order')).rejects.toMatchObject({ status: 409 })
})
test('retries are ordered behind unprocessed signals so 100 failing orders cannot starve the next order', async () => {
  await fenced()
  for (let i = 1000; i < 1100; i++) {
    await fixture.db.collection<OrderSignal>('coupon_order_signals').insertOne({
      _id: `1:${i}`, storeId: 1, quoteId: String(i), orderId: String(i), orderKey: String(i),
      createdAt: now, status: 'PENDING', nextAttemptAt: now
    })
  }
  await enqueueOrderSignal(proof(), fixture.db, 1, now)
  const read = jest.fn(async (id: string) => {
    if (id === '999999') return proof()
    throw new Error('NATIVE_UNAVAILABLE')
  })
  await expect(run(now, read)).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  expect(read).not.toHaveBeenCalledWith('999999')
  read.mockClear()
  await expect(run(now + 60000, read)).rejects.toThrow('COUPON_RECONCILIATION_PARTIAL')
  expect(read.mock.calls[0]).toEqual(['999999'])
  expect(usage().committed).toBe(1)
})
test('retry persistence failure drains every concurrently started native lookup before returning', async () => {
  for (const id of ['111', '222']) {
    await fixture.db.collection<OrderSignal>('coupon_order_signals').insertOne({
      _id: `1:${id}`, storeId: 1, quoteId: id, orderId: id, orderKey: `ORDER-${id}`,
      createdAt: now, status: 'PENDING', nextAttemptAt: now
    })
  }
  fixture.setHook(async (collection, operation, filter) => {
    if (collection === 'coupon_order_signals' && operation === 'update' && filter._id === '1:111') {
      throw new Error('RETRY_PERSISTENCE_FAILED')
    }
  })
  let release: ((value: unknown) => void) | undefined
  let settled = false
  const running = run(now, async id => {
    if (id === '111') throw new Error('NATIVE_UNAVAILABLE')
    return new Promise(resolve => { release = resolve })
  }).then(() => { settled = true; return null }, error => { settled = true; return error })
  while (!release) await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  expect(settled).toBe(false)
  release({ ...proof(), entity_id: '222', quote_id: '222', increment_id: 'ORDER-222' })
  expect(await running).toMatchObject({ message: 'RETRY_PERSISTENCE_FAILED' })
  expect(fixture.tables.get('coupon_order_signals')!.get('1:222')!.status).toBe('REVIEW_REQUIRED')
})
