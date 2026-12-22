import type { DbClient, DbCollection, FindCursor, FindOptions } from '@adobe/aio-lib-db'
import { Long } from 'bson'
import { readDashboard, type DashboardDependencies } from '../src/runtime/dashboard'
import { dashboardResponseSchema } from '../src/types/dashboard'
import { ManagementError } from '../src/runtime/management-error'
import { testDatabase } from './database-fixture'

const now = Date.parse('2026-11-14T12:30:00.000Z')
type Row = Record<string, unknown>
let db: DbClient
let tables: Record<string, Row[]>
let cursors: FindCursor[]
let reads: Array<{ name: string; filter: Row; options?: FindOptions }>
let failRead: string | undefined
let blockedReads: Record<string, Promise<void>>
const order = (id: number, changes: Row = {}) => ({
  entity_id: id, store_id: 1, created_at: '2026-11-14 10:00:00',
  state: 'processing', status: 'processing', base_currency_code: 'USD',
  base_subtotal: 100, base_discount_amount: -15,
  base_tax_amount: 20, base_shipping_amount: 30, base_total_refunded: 70,
  ...changes
})
const reservation = (quote: string, phase = 'COMMITTED', orderId?: string | number, storeId = 1) => ({
  _id: `${storeId}:${quote}`, storeId, phase, ...(orderId === undefined ? {} : { orderId })
})
function commerce(pages: unknown[]) {
  const get = jest.fn((_endpoint: string, _options?: unknown) => ({
    json: async () => {
      const value = pages[get.mock.calls.length - 1]
      if (value instanceof Error) throw value
      return value
    }
  }))
  return {
    get,
    commerce: { client: { get }, connection: { currency: 'USD', source: 'association' } } as unknown as DashboardDependencies['commerce']
  }
}
beforeEach(async () => {
  db = await testDatabase()
  tables = { coupon_reservations: [], coupon_usage: [], order_promotion_records: [], next_order_rewards: [] }
  cursors = []; reads = []; failRead = undefined; blockedReads = {}
  const original = db.collection.bind(db)
  jest.spyOn(db, 'collection').mockImplementation(<T extends object>(name: string): DbCollection<T> => {
    const collection = original<T>(name)
    const find = collection.find.bind(collection)
    jest.spyOn(collection, 'find').mockImplementation((filter = {}, options) => {
      reads.push({ name, filter, options })
      const cursor = find(filter, options)
      cursors.push(cursor as FindCursor)
      let limit = Infinity
      jest.spyOn(cursor, 'sort').mockReturnValue(cursor)
      jest.spyOn(cursor, 'limit').mockImplementation(value => { limit = value; return cursor })
      jest.spyOn(cursor, 'toArray').mockImplementation(async () => {
        if (blockedReads[name]) await blockedReads[name]
        if (name === failRead) throw Object.assign(new Error('database service failed'), { name: 'DbError' })
        const rows = tables[name]!.filter(row => Object.entries(filter).every(([key, value]) =>
          value && typeof value === 'object' && '$regex' in value
            ? new RegExp(String(value.$regex)).test(String(row[key])) : row[key] === value))
          .sort((a, b) => String(a._id).localeCompare(String(b._id))).slice(0, limit)
        return rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => options?.projection?.[key] === 1))) as T[]
      })
      jest.spyOn(cursor, 'close').mockResolvedValue()
      return cursor
    })
    for (const method of ['insertOne', 'updateOne', 'findOneAndUpdate', 'deleteMany'] as const) {
      jest.spyOn(collection, method).mockImplementation(async () => { throw new Error('Dashboard must be read-only') })
    }
    return collection
  })
})
afterEach(async () => { await db.close(); jest.restoreAllMocks() })
const run = (client: ReturnType<typeof commerce>, extra: Partial<DashboardDependencies> = {}) =>
  readDashboard({ db, storeId: 1, now, commerce: client.commerce, ...extra })

test('real store-scoped daily revenue and discounts join deduplicated committed order IDs, not current promotions', async () => {
  tables.coupon_reservations = [
    reservation('a', 'COMMITTED', '10'), reservation('b', 'COMMITTED', 10),
    reservation('c', 'FENCED', '11'), reservation('other', 'COMMITTED', '12', 2)
  ]
  const usage = {
    _id: '1:code', capacity: Long.fromNumber(4), available: Long.fromNumber(2), committed: 1,
    claims: {
      expiredButFenced: { phase: 'HELD', expiresAt: 1 },
      notYetCompacted: { phase: 'COMMITTED', expiresAt: 1 }
    }
  }
  tables.coupon_usage = [usage, { ...usage, _id: '2:other', capacity: 99 }]
  const snapshot = JSON.stringify(tables)
  const client = commerce([
    { total_count: 4, items: [order(10), order(11, { base_subtotal: 80, base_discount_amount: -5 })] },
    { total_count: 4, items: [order(12, { store_id: 2 }), order(13, { state: 'canceled' })] }
  ])
  const response = await run(client, { limits: { pageSize: 2 } })
  expect(response.orders.result).toMatchObject({
    status: 'COMPLETE', data: { totals: { orderCount: 2, merchandiseNetRevenue: 160, discountAmount: 20 } }
  })
  expect(response.couponLinkedOrders.result).toMatchObject({
    status: 'COMPLETE', data: { totals: { orderCount: 1, merchandiseNetRevenue: 85, discountAmount: 15 } }
  })
  expect(response.reservations.result).toMatchObject({ data: { total: 3, phases: { COMMITTED: 2, FENCED: 1 } } })
  expect(response.usageCapacity.result).toEqual({
    status: 'COMPLETE', data: { initializedCodes: 1, capacity: 4, available: 2, committed: 1, held: 1 }
  })
  expect(JSON.stringify(tables)).toBe(snapshot)
  expect(cursors.every(cursor => jest.mocked(cursor.close).mock.calls.length === 1)).toBe(true)
  expect(reads.map(read => read.name)).toEqual(['coupon_reservations', 'coupon_usage', 'order_promotion_records', 'next_order_rewards'])
  expect(response.asOf).toBe('2026-11-14T12:30:00.000Z')
  expect(response.orders.source).toBe('Commerce REST orders')
  expect(dashboardResponseSchema.safeParse(response).success).toBe(true)
  expect(dashboardResponseSchema.safeParse({ ...response, margin: 0 }).success).toBe(false)
  expect(JSON.stringify(response)).not.toContain('expiredButFenced')
  for (const [index, call] of client.get.mock.calls.entries()) {
    expect(call[0]).toBe('orders')
    const params = (call[1] as { searchParams: URLSearchParams }).searchParams
    expect(params.get('searchCriteria[currentPage]')).toBe(String(index + 1))
    expect(params.get('searchCriteria[filterGroups][0][filters][0][field]')).toBe('store_id')
    expect(params.get('searchCriteria[filterGroups][0][filters][0][value]')).toBe('1')
    expect(params.get('searchCriteria[filterGroups][1][filters][0][value]')).toBe('2026-11-01 00:00:00.000')
    expect(params.get('searchCriteria[filterGroups][2][filters][0][conditionType]')).toBe('lt')
    expect(params.get('searchCriteria[filterGroups][2][filters][0][value]')).toBe('2026-11-14 12:30:00.000')
  }
})

test('UTC start is inclusive, asOf is exclusive, today is partial, and canceled status is excluded', async () => {
  tables.coupon_reservations = [reservation('canceled', 'COMMITTED', '6')]
  const client = commerce([{ total_count: 6, items: [
    order(1, { created_at: '2026-10-31 23:59:59' }),
    order(2, { created_at: '2026-11-01 00:00:00', base_discount_amount: 0 }),
    order(3, { created_at: '2026-11-14T07:29:59-05:00' }),
    order(4, { created_at: '2026-11-14 12:30:00' }),
    order(5, { created_at: '2026-11-15 00:00:00' }),
    order(6, { status: 'canceled' })
  ] }])
  const response = await run(client)
  expect(response.orders.result.status).toBe('COMPLETE')
  if (response.orders.result.status !== 'COMPLETE') throw new Error('Expected complete')
  const { daily, totals } = response.orders.result.data
  expect(daily).toHaveLength(14)
  expect(daily[0]).toEqual({ date: '2026-11-01', orderCount: 1, merchandiseNetRevenue: 100, discountAmount: 0 })
  expect(daily[13]).toEqual({ date: '2026-11-14', orderCount: 1, merchandiseNetRevenue: 85, discountAmount: 15 })
  expect(daily[5]!.orderCount).toBe(0)
  expect(totals.orderCount).toBe(2)
  expect(response.couponLinkedOrders.result).toMatchObject({ data: { totals: { orderCount: 0 } } })
})

test('all persisted reservation phases count without expiring or releasing any state', async () => {
  const phases = ['PREPARING', 'RESERVED', 'FENCING', 'FENCED', 'COMMITTED', 'FAILED', 'RELEASED', 'EXPIRED']
  tables.coupon_reservations = phases.map((phase, index) => reservation(String(index), phase, phase === 'COMMITTED' ? '20' : undefined))
  const response = await run(commerce([{ items: [], total_count: 0 }]))
  expect(response.reservations.result).toEqual({
    status: 'COMPLETE', data: { total: 8, phases: Object.fromEntries(phases.map(phase => [phase, 1])) }
  })
  expect(response.usageCapacity.result).toMatchObject({ data: { initializedCodes: 0, capacity: 0 } })
})

test('fractional money sums exactly across pages, totals, daily buckets and coupon-linked orders', async () => {
  tables.coupon_reservations = [reservation('a', 'COMMITTED', '1'), reservation('b', 'COMMITTED', '2')]
  const response = await run(commerce([
    { total_count: 2, items: [order(1, { base_subtotal: 0.2, base_discount_amount: -0.1 })] },
    { total_count: 2, items: [order(2, { base_subtotal: 0.4, base_discount_amount: -0.2 })] }
  ]), { limits: { pageSize: 1 } })
  for (const result of [response.orders.result, response.couponLinkedOrders.result]) {
    if (result.status !== 'COMPLETE') throw new Error('Expected complete')
    expect(result.data.totals).toEqual({ orderCount: 2, merchandiseNetRevenue: 0.3, discountAmount: 0.3 })
    expect(result.data.daily[13]).toEqual({
      date: '2026-11-14', orderCount: 2, merchandiseNetRevenue: 0.3, discountAmount: 0.3
    })
  }
})

test('signed net revenue is preserved when discount exceeds merchandise subtotal', async () => {
  const response = await run(commerce([{ total_count: 1, items: [order(1, { base_subtotal: 0.1, base_discount_amount: -0.2 })] }]))
  expect(response.orders.result).toMatchObject({ data: { totals: { merchandiseNetRevenue: -0.1, discountAmount: 0.2 } } })
})

test('safe individual cent amounts cannot overflow aggregate integer cents', async () => {
  const response = run(commerce([{ total_count: 2, items: [
    order(1, { base_subtotal: 50000000000000, base_discount_amount: 0 }),
    order(2, { base_subtotal: 50000000000000, base_discount_amount: 0 })
  ] }]))
  await expect(response).rejects.toMatchObject({ status: 502 })
})

test.each([
  ['base currency mismatch', { base_currency_code: 'EUR' }, 409],
  ['positive native discount', { base_discount_amount: 15 }, 502],
  ['invalid date', { created_at: '2026-11-31 10:00:00' }, 502],
  ['missing financial field', { base_subtotal: undefined }, 502],
  ['infinite subtotal', { base_subtotal: Infinity }, 502],
  ['nonfinite discount', { base_discount_amount: NaN }, 502],
  ['subtotal exceeds safe integer cents', { base_subtotal: 100000000000000 }, 502],
  ['discount exceeds safe integer cents', { base_discount_amount: -100000000000000 }, 502]
])('%s is an explicit ManagementError, never a silent financial default', async (_label, changes, status) => {
  await expect(run(commerce([{ total_count: 1, items: [order(1, changes as Row)] }]))).rejects.toMatchObject({ status })
})

test('missing committed order ID fails rather than reporting false zero coupon revenue', async () => {
  tables.coupon_reservations = [reservation('broken')]
  await expect(run(commerce([{ total_count: 0, items: [] }]))).rejects.toBeInstanceOf(ManagementError)
  expect(cursors[0]!.close).toHaveBeenCalledTimes(1)
})

test('order budget overflow returns no partial financial totals', async () => {
  const client = commerce([{ total_count: 3, items: [order(1), order(2)] }])
  const response = await run(client, { limits: { pages: 1, pageSize: 2 } })
  expect(response.orders.result).toMatchObject({ status: 'INCOMPLETE', data: null })
  expect(response.couponLinkedOrders.result).toMatchObject({ status: 'INCOMPLETE', data: null })
  expect(client.get).toHaveBeenCalledTimes(1)
})

test('promotionPerformance aggregates per-promotion orders, coupon orders, and discount cost within the 14-day window', async () => {
  tables.order_promotion_records = [
    {
      _id: '1:10:fp1', storeId: 1, capturedAt: '2026-11-14T10:00:00.000Z',
      promotions: [
        { id: 'vip-15', description: '15% VIP', discount: 1500, scope: 'CART', couponReferences: [{ codeId: 'c1', poolId: 'p1' }] },
        { id: 'bogo-1', description: 'BOGO Shirt', discount: 500, scope: 'CART', couponReferences: [] }
      ]
    },
    {
      _id: '1:11:fp2', storeId: 1, capturedAt: '2026-11-13T10:00:00.000Z',
      promotions: [
        { id: 'vip-15', description: '15% VIP', discount: 1000, scope: 'CART', couponReferences: [] }
      ]
    },
    {
      _id: '1:old:fp3', storeId: 1, capturedAt: '2026-10-01T10:00:00.000Z',
      promotions: [{ id: 'vip-15', description: '15% VIP', discount: 9900, scope: 'CART', couponReferences: [] }]
    }
  ]
  const response = await run(commerce([{ items: [], total_count: 0 }]))
  expect(response.promotionPerformance.result).toEqual({
    status: 'COMPLETE',
    data: {
      recordedOrders: 2,
      promotions: [
        { promotionId: 'vip-15', description: '15% VIP', scope: 'CART', orderCount: 2, couponOrderCount: 1, discountAmount: 25 },
        { promotionId: 'bogo-1', description: 'BOGO Shirt', scope: 'CART', orderCount: 1, couponOrderCount: 0, discountAmount: 5 }
      ]
    }
  })
})

test('reservation overflow blocks only reservation/link totals; usage overflow blocks capacity totals', async () => {
  tables.coupon_reservations = [reservation('a', 'FENCED'), reservation('b', 'FENCED')]
  tables.coupon_usage = ['1:a', '1:b'].map(_id => ({ _id, capacity: 1, available: 1, committed: 0, claims: {} }))
  const response = await run(commerce([{ total_count: 1, items: [order(1)] }]), { limits: { reservations: 1, usage: 1 } })
  for (const result of [response.reservations.result, response.usageCapacity.result, response.couponLinkedOrders.result]) {
    expect(result).toMatchObject({ status: 'INCOMPLETE', data: null })
  }
  expect(response.orders.result).toMatchObject({ status: 'COMPLETE', data: { totals: { orderCount: 1 } } })
  expect(cursors.every(cursor => jest.mocked(cursor.close).mock.calls.length === 1)).toBe(true)
})

test('claim budget overflow is incomplete and inconsistent usage is not repaired or defaulted', async () => {
  tables.coupon_usage = [{
    _id: '1:a', capacity: 2, available: 0, committed: 0,
    claims: { a: { phase: 'HELD', expiresAt: 1 }, b: { phase: 'HELD', expiresAt: 1 } }
  }]
  const client = commerce([{ total_count: 0, items: [] }])
  expect((await run(client, { limits: { claims: 1 } })).usageCapacity.result).toMatchObject({ status: 'INCOMPLETE', data: null })
  tables.coupon_usage[0]!.available = 1
  await expect(run(client)).rejects.toMatchObject({ status: 502 })
})

test.each([
  ['short page', { total_count: 2, items: [] }],
  ['changed count', { total_count: 3, items: [order(2)] }],
  ['duplicate order', { total_count: 2, items: [order(1)] }],
  ['HTTP failure', Object.assign(new Error('HTTPError'), { response: new Response(null, { status: 503 }) })]
])('pagination %s never returns success-shaped undercounts', async (_label, second) => {
  const client = commerce([{ total_count: 2, items: [order(1)] }, second])
  await expect(run(client, { limits: { pageSize: 1 } })).rejects.toMatchObject({ status: 502 })
})

test('database failure closes its cursor and surfaces ManagementError', async () => {
  failRead = 'coupon_usage'
  await expect(run(commerce([]))).rejects.toMatchObject({ status: 502 })
  expect(cursors).toHaveLength(4)
  expect(cursors.every(cursor => jest.mocked(cursor.close).mock.calls.length === 1)).toBe(true)
})

test('independent ledger reads overlap, but errors wait for every open cursor to close', async () => {
  let release!: () => void
  blockedReads.coupon_reservations = new Promise<void>(resolve => { release = resolve })
  failRead = 'coupon_usage'
  let failed = false
  const pending = run(commerce([]))
  void pending.catch(() => { failed = true })
  await new Promise(setImmediate)
  expect(reads.map(read => read.name)).toEqual(['coupon_reservations', 'coupon_usage', 'order_promotion_records', 'next_order_rewards'])
  expect(cursors[0]!.close).not.toHaveBeenCalled()
  expect(cursors[1]!.close).toHaveBeenCalledTimes(1)
  expect(failed).toBe(false)
  release()
  await expect(pending).rejects.toMatchObject({ status: 502 })
  expect(cursors.every(cursor => jest.mocked(cursor.close).mock.calls.length === 1)).toBe(true)
})

test('elapsed budget failure closes cursor and does not return partial dashboard', async () => {
  let tick = 0
  await expect(run(commerce([]), { clock: () => tick++ * 1000, limits: { milliseconds: 1500 } })).rejects.toMatchObject({ status: 504 })
  expect(cursors[0]!.close).toHaveBeenCalledTimes(1)
})

test.each([
  { storeId: 0 }, { now: NaN }, { limits: { pages: 21 } },
  { commerce: { client: { get: jest.fn() }, connection: { currency: 'USD', source: 'test override' } } }
])('invalid dependency configuration fails before any reads', async extra => {
  await expect(run(commerce([]), extra as Partial<DashboardDependencies>)).rejects.toBeInstanceOf(ManagementError)
  expect(reads).toHaveLength(0)
})
