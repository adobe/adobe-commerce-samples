import { runCouponTotals } from '../../src/runtime/coupon-webhooks'
import type { RuntimeParams } from '../../src/types/webhooks'

export const main = (params: RuntimeParams) => runCouponTotals(params)
