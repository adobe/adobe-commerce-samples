import { z } from 'zod'
import { AppError, errorCode, errorLogFields, errorStatus } from '../src/errors'
import { ManagementError } from '../src/runtime/management-error'
import { CouponError } from '../src/coupons/errors'
import { AuthenticationError } from '../src/runtime/auth'

test('only AppError codes are trusted; plain error messages never become log codes', () => {
  expect(errorCode(new AppError('SNAPSHOT_EXPIRED'))).toBe('SNAPSHOT_EXPIRED')
  // A dependency error message may contain shopper data such as an uppercase coupon code.
  expect(errorCode(new Error('SAVE20_CUSTOMER_CODE'))).toBe('UNEXPECTED_ERROR')
  expect(errorCode(Object.assign(new Error('Document not found'), { name: 'DbError' }))).toBe('DbError')
  expect(errorCode(Object.assign(new Error('x'), { name: 'name with secret value' }))).toBe('UNEXPECTED_ERROR')
  expect(errorCode(z.string().safeParse(1).error)).toBe('INVALID_PAYLOAD')
  expect(errorCode('thrown string')).toBe('UNKNOWN_ERROR')
})

test('boundary statuses, retryability and log fields come from the error type', () => {
  expect(errorStatus(new ManagementError(409, 'Reload before saving.'))).toBe(409)
  expect(errorStatus(z.string().safeParse(1).error)).toBe(400)
  expect(errorStatus(new Error('boom'))).toBe(503)
  expect(new ManagementError(429, 'Busy').retryable).toBe(true)
  expect(new ManagementError(409, 'Conflict').retryable).toBe(false)
  expect(new ManagementError(409, 'Conflict')).toMatchObject({ code: 'CONFLICT', name: 'ManagementError' })
  expect(new CouponError(409, 'COUPON_EXPIRED', 'Expired').code).toBe('COUPON_EXPIRED')
  expect(new AuthenticationError('Signed POST required')).toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 401 })
  expect(errorLogFields(new AppError('PROMOTION_ENGINE_UNKNOWN_WEBSITE', 'Unknown website: eu', { details: { websiteId: 'eu' } })))
    .toEqual({ code: 'PROMOTION_ENGINE_UNKNOWN_WEBSITE', retryable: false, details: { websiteId: 'eu' } })
})
