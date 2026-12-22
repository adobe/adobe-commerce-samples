import * as z from 'zod'
import type { DbClient, Filter } from '@adobe/aio-lib-db'
import type { AdobeCommerceHttpClient } from '@adobe/aio-commerce-sdk/api'
import type { CommerceConnection } from '../types/commerce-data'
import { dashboardResponseSchema, type DashboardResponse } from '../types/dashboard'
import { normalizeDocument } from '../db/documents'
import { moneyFor, type MoneyUnits } from '../engine/money'
import { ManagementError } from './management-error'

const CAPS = { reservations: 2000, usage: 500, claims: 20000, pageSize: 100, pages: 20, milliseconds: 30000 }
export interface DashboardDependencies {
  /** Pass commerceDataClient's server-authenticated result, never a browser-supplied client. */
  commerce: {
    client: Pick<AdobeCommerceHttpClient, 'get'>
    connection: Pick<CommerceConnection, 'currency' | 'source'>
  }
  db: DbClient
  storeId: number
  now?: number
  clock?: () => number
  /** Tests may lower, but never raise, production budgets. */
  limits?: Partial<typeof CAPS>
}
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const orderId = z.union([z.string().regex(/^[1-9]\d*$/), integer.refine(value => value > 0)])
  .transform(String)
const reservationSchema = z.object({
  _id: z.string().min(1), storeId: integer,
  phase: z.enum(['PREPARING', 'RESERVED', 'FENCING', 'FENCED', 'COMMITTED', 'FAILED', 'RELEASED', 'EXPIRED']),
  orderId: orderId.optional()
}).superRefine((row, ctx) => {
  if (row.phase === 'COMMITTED' && !row.orderId) ctx.addIssue({ code: 'custom', message: 'Missing committed order ID' })
})
const usageSchema = z.object({
  _id: z.string().min(1), capacity: integer, available: integer, committed: integer,
  claims: z.record(z.string(), z.object({
    phase: z.enum(['HELD', 'COMMITTED']), expiresAt: integer
  }))
}).superRefine((row, ctx) => {
  const claims = Object.values(row.claims)
  if (claims.length > 1000 || row.capacity !== row.available + row.committed + claims.filter(c => c.phase === 'HELD').length
    || claims.filter(c => c.phase === 'COMMITTED').length > row.committed) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent usage capacity' })
  }
})
const createdAt = z.string().transform((value, ctx) => {
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,3})?$/.test(value)
    ? `${value.replace(' ', 'T')}Z` : value
  if (!z.iso.datetime({ offset: true }).safeParse(iso).success) {
    ctx.addIssue({ code: 'custom', message: 'Invalid Commerce UTC order timestamp' })
    return z.NEVER
  }
  return Date.parse(iso)
})
const orderPromotionRecordSchema = z.object({
  _id: z.string().min(1),
  storeId: integer,
  capturedAt: createdAt,
  promotions: z.array(z.object({
    id: z.string().min(1),
    description: z.string().min(1),
    discount: integer,
    scope: z.enum(['CATALOG', 'CART']),
    couponReferences: z.array(z.object({ codeId: z.string(), poolId: z.string() })).optional()
  }))
})
const orderSchema = z.object({
  entity_id: orderId, store_id: integer, created_at: createdAt,
  state: z.string().min(1), status: z.string().min(1),
  base_currency_code: z.string().regex(/^[A-Z]{3}$/),
  base_subtotal: z.number().finite().nonnegative()
    .refine(value => Number.isSafeInteger(Math.round((value + Number.EPSILON) * 100))),
  base_discount_amount: z.number().finite().nonpositive()
    .refine(value => Number.isSafeInteger(Math.round((-value + Number.EPSILON) * 100)))
})
const pageSchema = z.object({ items: z.array(orderSchema).max(CAPS.pageSize), total_count: integer })
function validate<T>(schema: z.ZodType<T>, value: unknown, status: number, message: string): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new ManagementError(status, message)
  return result.data
}
const incomplete = (reason: string) => ({ status: 'INCOMPLETE' as const, reason, data: null })
const measures = () => ({ orderCount: 0, netCents: 0, discountCents: 0 })
type Measures = ReturnType<typeof measures>
function add(target: Measures, net: number, discount: number) {
  target.orderCount++
  target.netCents += net
  target.discountCents += discount
  if (!Number.isSafeInteger(target.netCents) || !Number.isSafeInteger(target.discountCents)) {
    throw new ManagementError(502, 'Dashboard financial totals exceed the supported numeric range.')
  }
}
function responseMeasures(value: Measures, money: MoneyUnits) {
  return {
    orderCount: value.orderCount,
    merchandiseNetRevenue: value.netCents < 0 ? -money.fromMinor(-value.netCents) : money.fromMinor(value.netCents),
    discountAmount: money.fromMinor(value.discountCents)
  }
}
function responseOrderData(data: { totals: Measures; daily: Array<Measures & { date: string }> }, money: MoneyUnits) {
  return {
    totals: responseMeasures(data.totals, money),
    daily: data.daily.map(day => ({ date: day.date, ...responseMeasures(day, money) }))
  }
}

/** Read-only: the caller retains ownership of the associated client and database connection. */
export async function readDashboard(deps: DashboardDependencies): Promise<DashboardResponse> {
  const storeId = validate(integer.refine(value => value > 0), deps.storeId, 400, 'Provide a valid configured store ID.')
  const now = validate(integer, deps.now ?? Date.now(), 400, 'Provide a valid dashboard timestamp.')
  if (!Number.isFinite(new Date(now).getTime())) throw new ManagementError(400, 'Provide a valid dashboard timestamp.')
  const asOf = validate(z.iso.datetime(), new Date(now).toISOString(), 400, 'Provide a supported dashboard timestamp.')
  const currency = validate(z.string().regex(/^[A-Z]{3}$/), deps.commerce.connection.currency, 503, 'Configured Commerce base currency is invalid.')
  const money = moneyFor(currency)
  if (deps.commerce.connection.source !== 'association') throw new ManagementError(409, 'Dashboard reporting requires the associated Commerce store.')
  const limits = { ...CAPS, ...deps.limits }
  for (const name of Object.keys(CAPS) as Array<keyof typeof CAPS>) {
    if (!Number.isSafeInteger(limits[name]) || limits[name] < 1 || limits[name] > CAPS[name]) {
      throw new ManagementError(400, 'Dashboard budgets must be positive integers within supported limits.')
    }
  }
  const clock = deps.clock ?? Date.now
  const deadline = clock() + limits.milliseconds
  const remaining = () => {
    const time = deadline - clock()
    if (!Number.isFinite(time) || time <= 0) throw new ManagementError(504, 'Dashboard reporting exceeded its read budget; no partial totals were returned.')
    return Math.min(10000, time)
  }
  // No aggregation fixture/service evidence exists here; bounded, projected cursors use
  // the repository's supported read path. The sentinel row prevents silent truncation.
  async function rows(name: string, filter: Filter<Record<string, unknown>>, projection: Record<string, 0 | 1>, limit: number) {
    const cursor = deps.db.collection(name).find(filter, { projection, maxTimeMS: remaining(), batchSize: 100 })
      .sort({ _id: 1 }).limit(limit + 1)
    try {
      const result = normalizeDocument(await cursor.toArray())
      remaining()
      return result
    } catch (error) {
      if (error instanceof Error && error.name === 'DbError') throw new ManagementError(502, 'Dashboard database read failed; no partial totals were returned.')
      throw error
    } finally { await cursor.close() }
  }
  const [reservationRead, usageRead, promotionRead, rewardRead] = await Promise.allSettled([
    rows('coupon_reservations', { storeId }, { _id: 1, storeId: 1, phase: 1, orderId: 1 }, limits.reservations),
    // Usage has no storeId field; its HMAC code keys are explicitly store-prefixed.
    rows('coupon_usage', { _id: { $regex: `^${storeId}:` } },
      { _id: 1, capacity: 1, available: 1, committed: 1, claims: 1 }, limits.usage),
    rows('order_promotion_records', { storeId },
      { _id: 1, storeId: 1, capturedAt: 1, promotions: 1 }, limits.reservations),
    rows('next_order_rewards', { storeId },
      { _id: 1, storeId: 1, status: 1, rewardType: 1, rewardValue: 1, expiresAt: 1 }, limits.reservations)
  ])
  if (reservationRead.status === 'rejected') throw reservationRead.reason
  if (usageRead.status === 'rejected') throw usageRead.reason
  const rawReservations = reservationRead.value
  const rawUsage = usageRead.value
  const rawPromotions = promotionRead.status === 'fulfilled' ? promotionRead.value : []
  const rawRewards = rewardRead.status === 'fulfilled' ? rewardRead.value : []
  const committedIds = new Set<string>()
  let reservationResult: DashboardResponse['reservations']['result']
  if (rawReservations.length > limits.reservations) reservationResult = incomplete('Reservation row budget exceeded; coupon-linked reporting is unavailable.')
  else {
    const phases = { PREPARING: 0, RESERVED: 0, FENCING: 0, FENCED: 0, COMMITTED: 0, FAILED: 0, RELEASED: 0, EXPIRED: 0 }
    const ids = new Set<string>()
    for (const raw of rawReservations) {
      const row = validate(reservationSchema, raw, 502, 'Dashboard reservation data is invalid.')
      if (row.storeId !== storeId || !row._id.startsWith(`${storeId}:`) || ids.has(row._id)) {
        throw new ManagementError(502, 'Dashboard reservation scope or cursor consistency is invalid.')
      }
      ids.add(row._id)
      phases[row.phase]++
      if (row.phase === 'COMMITTED') committedIds.add(row.orderId!)
    }
    reservationResult = { status: 'COMPLETE', data: { total: rawReservations.length, phases } }
  }
  let usageResult: DashboardResponse['usageCapacity']['result']
  if (rawUsage.length > limits.usage) usageResult = incomplete('Initialized coupon usage row budget exceeded.')
  else {
    const data = { initializedCodes: rawUsage.length, capacity: 0, available: 0, committed: 0, held: 0 }
    let claimCount = 0
    const ids = new Set<string>()
    for (const raw of rawUsage) {
      const row = validate(usageSchema, raw, 502, 'Dashboard coupon usage data is invalid.')
      if (!row._id.startsWith(`${storeId}:`) || ids.has(row._id)) throw new ManagementError(502, 'Dashboard usage scope or cursor consistency is invalid.')
      ids.add(row._id)
      claimCount += Object.keys(row.claims).length
      data.capacity += row.capacity; data.available += row.available; data.committed += row.committed
      data.held += row.capacity - row.available - row.committed
    }
    usageResult = claimCount > limits.claims ? incomplete('Coupon usage claim budget exceeded.')
      : { status: 'COMPLETE', data }
  }
  const midnight = new Date(now)
  midnight.setUTCHours(0, 0, 0, 0)
  const start = midnight.getTime() - 13 * 86400000
  const window = {
    start: new Date(start).toISOString(), endExclusive: new Date(now).toISOString(),
    timezone: 'UTC' as const, days: 14 as const, includesPartialToday: true as const
  }
  const makeData = () => ({
    totals: measures(),
    daily: Array.from({ length: 14 }, (_, index) => ({
      date: new Date(start + index * 86400000).toISOString().slice(0, 10), ...measures()
    }))
  })
  const orderData = makeData(), linkedData = makeData()
  let orderResult: DashboardResponse['orders']['result'] | undefined
  let total: number | undefined
  let processed = 0
  const seen = new Set<string>()
  for (let page = 1; page <= limits.pages; page++) {
    const searchParams = new URLSearchParams({
      'searchCriteria[pageSize]': String(limits.pageSize), 'searchCriteria[currentPage]': String(page),
      'searchCriteria[sortOrders][0][field]': 'entity_id', 'searchCriteria[sortOrders][0][direction]': 'ASC',
      fields: 'items[entity_id,store_id,created_at,state,status,base_currency_code,base_subtotal,base_discount_amount],total_count'
    })
    const dateFilter = (iso: string) => iso.replace('T', ' ').replace('Z', '')
    const filters = [
      ['store_id', 'eq', String(storeId)], ['created_at', 'gteq', dateFilter(window.start)],
      ['created_at', 'lt', dateFilter(window.endExclusive)], ['state', 'neq', 'canceled']
    ]
    filters.forEach(([field, condition, value], index) => {
      const prefix = `searchCriteria[filterGroups][${index}][filters][0]`
      searchParams.set(`${prefix}[field]`, field!)
      searchParams.set(`${prefix}[conditionType]`, condition!)
      searchParams.set(`${prefix}[value]`, value!)
    })
    let json: unknown
    try { json = await deps.commerce.client.get('orders', { searchParams, timeout: remaining(), retry: 0 }).json() }
    catch (error) {
      if (error instanceof SyntaxError) throw new ManagementError(502, 'Commerce dashboard orders returned invalid JSON.')
      if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) throw new ManagementError(504, 'Commerce dashboard orders timed out; no partial totals were returned.')
      if (error instanceof Error && 'response' in error && error.response instanceof Response) {
        throw new ManagementError([401, 403].includes(error.response.status) ? 503 : 502, `Commerce dashboard orders returned HTTP ${error.response.status}; no partial totals were returned.`)
      }
      throw error
    }
    remaining()
    const data = validate(pageSchema, json, 502, 'Commerce dashboard orders returned invalid data.')
    if (total !== undefined && data.total_count !== total) throw new ManagementError(502, 'Commerce order pagination changed during reporting; retry for complete totals.')
    total = data.total_count
    if (total > limits.pages * limits.pageSize) {
      orderResult = incomplete('Commerce order page budget exceeded.')
      break
    }
    if (data.items.length !== Math.min(limits.pageSize, total - processed)) {
      throw new ManagementError(502, 'Commerce order pagination is incomplete; no partial totals were returned.')
    }
    for (const order of data.items) {
      if (seen.has(order.entity_id)) throw new ManagementError(502, 'Commerce order pagination repeated an order; no partial totals were returned.')
      seen.add(order.entity_id)
      // Defend against ignored REST filters; never report another store's orders.
      if (order.store_id !== storeId || order.created_at < start || order.created_at >= now
        || order.state === 'canceled' || order.status === 'canceled') continue
      if (order.base_currency_code !== currency) throw new ManagementError(409, 'An order base currency differs from the configured store currency; amounts cannot be combined.')
      const discount = money.toMinor(-order.base_discount_amount)
      const net = money.toMinor(order.base_subtotal) - discount
      const index = Math.floor((order.created_at - start) / 86400000)
      add(orderData.totals, net, discount); add(orderData.daily[index]!, net, discount)
      if (committedIds.has(order.entity_id)) {
        add(linkedData.totals, net, discount); add(linkedData.daily[index]!, net, discount)
      }
    }
    processed += data.items.length
    if (processed === total) {
      orderResult = { status: 'COMPLETE', data: responseOrderData(orderData, money) }
      break
    }
  }
  orderResult ??= incomplete('Commerce order page budget exceeded.')
  const linkedResult = orderResult.status === 'INCOMPLETE' ? incomplete(orderResult.reason)
    : reservationResult.status === 'INCOMPLETE' ? incomplete(reservationResult.reason)
      : { status: 'COMPLETE' as const, data: responseOrderData(linkedData, money) }
  let promotionResult: DashboardResponse['promotionPerformance']['result']
  if (promotionRead.status === 'rejected') {
    promotionResult = incomplete('Captured promotion decision records could not be read.')
  } else if (rawPromotions.length > limits.reservations) {
    promotionResult = incomplete('Promotion decision record budget exceeded.')
  } else {
    let recordedOrders = 0
    const byPromotion = new Map<string, {
      promotionId: string; description: string; scope: 'CART' | 'CATALOG'
      orderCount: number; couponOrderCount: number; discountCents: number
    }>()
    for (const raw of rawPromotions) {
      const parsed = orderPromotionRecordSchema.safeParse(raw)
      if (!parsed.success) continue
      const record = parsed.data
      if (record.storeId !== storeId || record.capturedAt < start || record.capturedAt >= now) continue
      recordedOrders++
      for (const promo of record.promotions) {
        const entry = byPromotion.get(promo.id) ?? {
          promotionId: promo.id, description: promo.description, scope: promo.scope,
          orderCount: 0, couponOrderCount: 0, discountCents: 0
        }
        entry.orderCount++
        if (promo.couponReferences?.length) entry.couponOrderCount++
        entry.discountCents += promo.discount
        if (!Number.isSafeInteger(entry.discountCents)) {
          throw new ManagementError(502, 'Dashboard promotion discount totals exceed the supported numeric range.')
        }
        byPromotion.set(promo.id, entry)
      }
    }
    const promotions = [...byPromotion.values()]
      .sort((a, b) => b.discountCents - a.discountCents || b.orderCount - a.orderCount || a.promotionId.localeCompare(b.promotionId))
      .map(entry => ({
        promotionId: entry.promotionId,
        description: entry.description,
        scope: entry.scope,
        orderCount: entry.orderCount,
        couponOrderCount: entry.couponOrderCount,
        discountAmount: money.fromMinor(entry.discountCents)
      }))
    promotionResult = { status: 'COMPLETE', data: { recordedOrders, promotions } }
  }
  let rewardsResult: NonNullable<DashboardResponse['nextOrderRewards']>['result']
  if (rewardRead.status === 'rejected') {
    rewardsResult = incomplete('Next-order reward records could not be read.')
  } else if (rawRewards.length > limits.reservations) {
    rewardsResult = incomplete('Next-order reward record budget exceeded.')
  } else {
    let issuedCount = 0, redeemedCount = 0, expiredCount = 0, revokedCount = 0, outstandingCents = 0
    for (const raw of rawRewards) {
      const r = raw as { storeId?: number; status?: string; rewardType?: string; rewardValue?: number; expiresAt?: number }
      if (r.storeId !== storeId) continue
      const expired = (r.status === 'ISSUED' || r.status === 'RESERVED') && typeof r.expiresAt === 'number' && now >= r.expiresAt
      if (r.status === 'REDEEMED') redeemedCount++
      else if (r.status === 'REVOKED') revokedCount++
      else if (r.status === 'EXPIRED' || expired) expiredCount++
      else if (r.status === 'ISSUED' || r.status === 'RESERVED') {
        issuedCount++
        if (r.rewardType === 'AMOUNT_OFF' && typeof r.rewardValue === 'number') outstandingCents += money.toMinor(r.rewardValue)
      }
    }
    rewardsResult = { status: 'COMPLETE', data: { issuedCount, redeemedCount, expiredCount, revokedCount, outstandingAmount: money.fromMinor(outstandingCents) } }
  }
  return validate(dashboardResponseSchema, {
    storeId, asOf, currency, scope: 'associated sandbox store',
    definitions: {
      revenue: 'base_subtotal + base_discount_amount; excludes tax and shipping totals; refunds are not deducted',
      discounts: '-base_discount_amount (native order discount is negative)',
      couponLinked: 'distinct order entity IDs from COMMITTED coupon reservations; not marketing attribution',
      consistency: 'bounded live reads, not a transactional snapshot'
    },
    orders: { source: 'Commerce REST orders', window, result: orderResult },
    couponLinkedOrders: { source: 'Commerce REST orders joined to coupon_reservations COMMITTED orderId', window, result: linkedResult },
    reservations: { source: 'coupon_reservations filtered by storeId', coverage: 'current persisted phases, all dates; expired/fenced states are not released', result: reservationResult },
    usageCapacity: { source: 'coupon_usage filtered by store-prefixed code IDs', coverage: 'initialized usage ledger only, all dates; not all issued codes or currently redeemable inventory', result: usageResult },
    promotionPerformance: {
      source: 'order_promotion_records filtered by storeId within the 14-day window',
      window, result: promotionResult
    },
    nextOrderRewards: { source: 'next_order_rewards filtered by storeId', result: rewardsResult }
  }, 502, 'Dashboard result exceeded supported numeric limits or failed validation.')
}
