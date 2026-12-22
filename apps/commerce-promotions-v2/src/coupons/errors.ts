import { ManagementError } from '../runtime/management-error'

export class CouponError extends ManagementError {
  readonly reasonCode: string
  constructor(status: number, reasonCode: string, message: string) { super(status, message, reasonCode); this.reasonCode = reasonCode }
}
export function couponErrorDetails(error: unknown, invalid = false) {
  const reasonCode = error instanceof CouponError ? error.reasonCode
    : invalid ? 'COUPON_INVALID_REQUEST'
      : error instanceof ManagementError
        ? ({ 400: 'COUPON_INVALID_REQUEST', 401: 'COUPON_UNAUTHORIZED', 403: 'COUPON_FORBIDDEN',
            404: 'COUPON_CART_NOT_FOUND', 409: 'COUPON_STATE_CONFLICT', 422: 'COUPON_CART_UNSUPPORTED',
            429: 'COUPON_BUSY' }[error.status] ?? 'COUPON_UNAVAILABLE')
        : 'COUPON_UNAVAILABLE'
  return { reasonCode, messageKey: `coupons.${reasonCode.toLowerCase()}` }
}
