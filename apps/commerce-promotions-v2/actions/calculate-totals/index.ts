import type { RuntimeParams } from '../../src/types/webhooks'
import { runCouponTotals } from '../../src/runtime/coupon-webhooks'

export const main = async (params: RuntimeParams) => {
  return runCouponTotals(params)
}
