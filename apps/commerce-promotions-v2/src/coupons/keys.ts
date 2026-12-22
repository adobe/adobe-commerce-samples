import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { AppError } from '../errors'
import { ManagementError } from '../runtime/management-error'
import { couponCodeSchema } from '../types/coupons'
import type { CouponReservation } from '../types/redemption'

export function couponSecret(secret: unknown): Buffer {
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new ManagementError(503, 'Configure COUPON_SECRET_KEY as 32 random bytes encoded in hex before using coupons.')
  }
  return Buffer.from(secret, 'hex')
}

export function couponLookupId(storeId: number, code: string, key: Buffer): string {
  return `${storeId}:${createHmac('sha256', key).update(`coupon-lookup:${storeId}:${code}`).digest('hex')}`
}
export function couponCartOwner(storeId: number, quoteId: string, customerId: string | number | undefined, secret: unknown) {
  return createHmac('sha256', couponSecret(secret))
    .update(`coupon-owner:${storeId}:${quoteId}:${customerId && String(customerId) !== '0' ? customerId : 'guest'}`).digest('hex')
}
export function couponCustomerKey(storeId: number, customerId: string | undefined, email: string | undefined, secret: unknown) {
  const identity = customerId ? `customer:${customerId}` : email?.trim() ? `email:${email.trim().toLowerCase()}` : undefined
  return identity ? createHmac('sha256', couponSecret(secret)).update(`coupon-customer:${storeId}:${identity}`).digest('hex') : undefined
}
export function encryptAppliedCodes(codes: Record<string, string>, storeId: number, quoteId: string, owner: string, secret: unknown) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', couponSecret(secret), iv)
  cipher.setAAD(Buffer.from(`coupon-cart:${storeId}:${quoteId}:${owner}`))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(codes)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}
export function decryptAppliedCodes(value: string | undefined, storeId: number, quoteId: string, owner: string, secret: unknown): Record<string, string> {
  if (!value) return {}
  const data = Buffer.from(value, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', couponSecret(secret), data.subarray(0, 12))
  decipher.setAAD(Buffer.from(`coupon-cart:${storeId}:${quoteId}:${owner}`))
  decipher.setAuthTag(data.subarray(12, 28))
  const decoded: unknown = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString())
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new AppError('INVALID_APPLIED_COUPON_CODES')
  return Object.fromEntries(Object.entries(decoded).map(([id, code]) => [id, couponCodeSchema.parse(code)]))
}

/** Caller must independently authorize the order and verify its saved native proof. */
export function recoverReservationCodes(reservation: CouponReservation, secret: unknown): Record<string, string> {
  const decoded = decryptAppliedCodes(reservation.encryptedCodes, reservation.storeId, reservation.quoteId, reservation.owner, secret)
  const applied: Record<string, string> = {}
  for (const coupon of reservation.coupons) {
    const code = decoded[coupon.codeId]
    if (!code) continue
    if (couponLookupId(reservation.storeId, code, couponSecret(secret)) !== coupon.codeId) {
      throw new AppError('APPLIED_COUPON_CODE_ID_MISMATCH')
    }
    applied[coupon.codeId] = code
  }
  return applied
}
