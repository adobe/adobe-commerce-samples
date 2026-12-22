import * as z from 'zod'

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const amount = z.number().finite()
const stamp = z.iso.datetime({ offset: true })
const day = z.iso.date()
const windowSchema = z.object({
  start: stamp, endExclusive: stamp, timezone: z.literal('UTC'),
  days: z.literal(14), includesPartialToday: z.literal(true)
}).strict()
const unavailableSchema = z.object({
  status: z.literal('INCOMPLETE'), reason: z.string().min(1), data: z.null()
}).strict()
const measuresSchema = z.object({
  orderCount: count, merchandiseNetRevenue: amount, discountAmount: amount.nonnegative()
}).strict()
const dailySchema = measuresSchema.extend({ date: day }).strict()
const orderDataSchema = z.object({
  totals: measuresSchema, daily: z.array(dailySchema).length(14)
}).strict()
const phasesSchema = z.object({
  PREPARING: count, RESERVED: count, FENCING: count, FENCED: count,
  COMMITTED: count, FAILED: count, RELEASED: count, EXPIRED: count
}).strict()
const promotionMetricSchema = z.object({
  promotionId: z.string().min(1),
  description: z.string().min(1),
  scope: z.enum(['CART', 'CATALOG']),
  orderCount: count,
  couponOrderCount: count,
  discountAmount: amount.nonnegative()
}).strict()
const complete = <T extends z.ZodType>(data: T) => z.object({
  status: z.literal('COMPLETE'), data
}).strict()

export const dashboardResponseSchema = z.object({
  storeId: count.refine(value => value > 0),
  asOf: stamp,
  currency: z.string().regex(/^[A-Z]{3}$/),
  scope: z.literal('associated sandbox store'),
  definitions: z.object({
    revenue: z.literal('base_subtotal + base_discount_amount; excludes tax and shipping totals; refunds are not deducted'),
    discounts: z.literal('-base_discount_amount (native order discount is negative)'),
    couponLinked: z.literal('distinct order entity IDs from COMMITTED coupon reservations; not marketing attribution'),
    consistency: z.literal('bounded live reads, not a transactional snapshot')
  }).strict(),
  orders: z.object({
    source: z.literal('Commerce REST orders'),
    window: windowSchema,
    result: z.discriminatedUnion('status', [complete(orderDataSchema), unavailableSchema])
  }).strict(),
  couponLinkedOrders: z.object({
    source: z.literal('Commerce REST orders joined to coupon_reservations COMMITTED orderId'),
    window: windowSchema,
    result: z.discriminatedUnion('status', [complete(orderDataSchema), unavailableSchema])
  }).strict(),
  reservations: z.object({
    source: z.literal('coupon_reservations filtered by storeId'),
    coverage: z.literal('current persisted phases, all dates; expired/fenced states are not released'),
    result: z.discriminatedUnion('status', [
      complete(z.object({ total: count, phases: phasesSchema }).strict()), unavailableSchema
    ])
  }).strict(),
  usageCapacity: z.object({
    source: z.literal('coupon_usage filtered by store-prefixed code IDs'),
    coverage: z.literal('initialized usage ledger only, all dates; not all issued codes or currently redeemable inventory'),
    result: z.discriminatedUnion('status', [
      complete(z.object({
        initializedCodes: count, capacity: count, available: count, committed: count, held: count
      }).strict()), unavailableSchema
    ])
  }).strict(),
  promotionPerformance: z.object({
    source: z.literal('order_promotion_records filtered by storeId within the 14-day window'),
    window: windowSchema,
    result: z.discriminatedUnion('status', [
      complete(z.object({
        recordedOrders: count,
        promotions: z.array(promotionMetricSchema)
      }).strict()), unavailableSchema
    ])
  }).strict(),
  nextOrderRewards: z.object({
    source: z.literal('next_order_rewards filtered by storeId'),
    result: z.discriminatedUnion('status', [
      complete(z.object({
        issuedCount: count,
        redeemedCount: count,
        expiredCount: count,
        revokedCount: count,
        outstandingAmount: amount.nonnegative()
      }).strict()), unavailableSchema
    ])
  }).strict().optional()
}).strict()

export type DashboardResponse = z.infer<typeof dashboardResponseSchema>
