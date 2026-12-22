import { randomBytes } from 'node:crypto'
import type { DbClient } from '@adobe/aio-lib-db'
import type { CompiledSnapshot } from '../cache/compile-snapshot'
import { findDocument, normalizeDocument } from '../db/documents'
import type { CouponEntitlement } from '../types/redemption'
import { isRuleActive } from '../engine/staging-evaluator'
import { CouponError } from './errors'
import { couponIds } from './inventory'
import { couponCustomerKey, decryptAppliedCodes, encryptAppliedCodes } from './keys'
import type { CommerceOrder } from './orders'

export interface NextOrderRewardRecord {
  _id: string
  storeId: number
  orderId: string
  quoteId: string
  incrementId: string
  promotionId: string
  promotionDescription: string
  customerKey: string
  customerId: string | null
  codeId: string
  encryptedCode: string
  rewardType: 'PERCENT' | 'AMOUNT_OFF'
  rewardValue: number
  currency: string
  redeemMinimumSubtotal: number
  issuedAt: number
  expiresAt: number
  status: 'ISSUED' | 'RESERVED' | 'REDEEMED' | 'REVOKED' | 'EXPIRED'
  redeemedQuoteId?: string
  redeemedOrderId?: string
  redeemedAt?: number
  revokedAt?: number
}

export interface CustomerNextOrderReward {
  promotionId: string
  promotionDescription: string
  orderId: string
  code: string
  rewardType: 'PERCENT' | 'AMOUNT_OFF'
  rewardValue: number
  currency: string
  redeemMinimumSubtotal: number
  status: NextOrderRewardRecord['status']
  issuedAt: string
  expiresAt: string
}

const COLLECTION = 'next_order_rewards'
const generateVoucherCode = () => `NR-${randomBytes(5).toString('hex').toUpperCase()}`

function isDuplicateKeyError(error: unknown): boolean {
  return !!error && typeof error === 'object' && ('code' in error && (error as { code?: unknown }).code === 11000
    || 'message' in error && typeof (error as { message?: unknown }).message === 'string'
    && (error as { message: string }).message.includes('E11000'))
}

/**
 * Idempotently issues one unique single-use voucher per qualifying NEXT_ORDER offer on a verified order.
 * Replayed or duplicate order signals return the existing record without issuing a second code.
 */
export async function issueNextOrderRewardsForOrder(
  db: DbClient, storeId: number, order: CommerceOrder, snapshot: CompiledSnapshot, secret: unknown, now = Date.now()
): Promise<NextOrderRewardRecord[]> {
  if (!order.entity_id || Number(order.store_id) !== storeId) return []
  const customerKey = couponCustomerKey(storeId, order.customer_id ?? undefined, order.customer_email ?? undefined, secret)
  if (!customerKey) return []
  const collection = db.collection<NextOrderRewardRecord>(COLLECTION)
  const orderSkus = new Set(order.items.map(item => item.sku))
  const issued: NextOrderRewardRecord[] = []

  for (const offer of snapshot.data.offers) {
    if (offer.type !== 'NEXT_ORDER' || !isRuleActive(offer, now)) continue
    if (order.base_subtotal < offer.minimum_subtotal) continue
    if (offer.skus.length && !offer.skus.some(sku => orderSkus.has(sku))) continue

    const id = `${storeId}:${order.entity_id}:${offer.id}`
    const existing = await findDocument(collection, { _id: id })
    if (existing) {
      issued.push(existing)
      continue
    }

    if (offer.maximum_rewards_per_customer !== undefined) {
      const cursor = collection.find({
        storeId, promotionId: offer.id, customerKey, status: { $ne: 'REVOKED' }
      }).limit(offer.maximum_rewards_per_customer)
      const count = (await cursor.toArray()).length
      await cursor.close()
      if (count >= offer.maximum_rewards_per_customer) continue
    }

    const code = generateVoucherCode()
    const codeId = couponIds(storeId, [code], secret)[0]!
    const record: NextOrderRewardRecord = {
      _id: id,
      storeId,
      orderId: order.entity_id,
      quoteId: order.quote_id,
      incrementId: order.increment_id,
      promotionId: offer.id,
      promotionDescription: offer.description,
      customerKey,
      customerId: order.customer_id ?? null,
      codeId,
      encryptedCode: encryptAppliedCodes({ [codeId]: code }, storeId, order.entity_id, customerKey, secret),
      rewardType: offer.reward_type,
      rewardValue: offer.reward_value,
      currency: snapshot.data.base_currency_code,
      redeemMinimumSubtotal: offer.redeem_minimum_subtotal,
      issuedAt: now,
      expiresAt: now + offer.validity_days * 86_400_000,
      status: 'ISSUED'
    }
    try {
      await collection.insertOne(record)
      issued.push(record)
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error
      const concurrent = await findDocument(collection, { _id: id })
      if (concurrent) issued.push(concurrent)
    }
  }
  return issued
}

/** Revokes any unused next-order rewards earned on a fully cancelled order. */
export async function revokeNextOrderRewardsForOrder(
  db: DbClient, storeId: number, orderId: string, now = Date.now()
): Promise<number> {
  const collection = db.collection<NextOrderRewardRecord>(COLLECTION)
  const cursor = collection.find({ storeId, orderId, status: { $in: ['ISSUED', 'RESERVED'] } }).limit(100)
  let rows: NextOrderRewardRecord[]
  try { rows = normalizeDocument(await cursor.toArray()) }
  finally { await cursor.close() }
  let count = 0
  for (const row of rows) {
    const res = await collection.updateOne(
      { _id: row._id, status: row.status },
      { $set: { status: 'REVOKED', revokedAt: now } }
    )
    if (res.modifiedCount === 1 || res.matchedCount === 1) count++
  }
  return count
}

/**
 * Validates a next-order voucher for redemption:
 * 1. Bound to the issuing customerKey
 * 2. Never redeemable on the earning order (quoteId)
 * 3. Active, unredeemed, unrevoked, and within the validity window
 */
export async function reserveNextOrderRewardForCart(
  db: DbClient, storeId: number, code: string, quoteId: string, customerKey: string | undefined, secret: unknown, now = Date.now(),
  snapshot?: CompiledSnapshot
): Promise<{ record: NextOrderRewardRecord; entitlement: CouponEntitlement } | null> {
  const codeId = couponIds(storeId, [code], secret)[0]!
  const collection = db.collection<NextOrderRewardRecord>(COLLECTION)
  const record = await findDocument(collection, { storeId, codeId })
  if (!record) return null

  if (!customerKey || record.customerKey !== customerKey) {
    throw new CouponError(403, 'COUPON_CUSTOMER_MISMATCH', 'This reward voucher belongs to another customer.')
  }
  if (record.quoteId === quoteId) {
    throw new CouponError(409, 'COUPON_SAME_ORDER_FORBIDDEN', 'A next-order reward cannot be redeemed on the earning order.')
  }
  if (record.status === 'REVOKED') {
    throw new CouponError(409, 'COUPON_REVOKED', 'This reward voucher was revoked because the earning order was cancelled.')
  }
  if (record.status === 'REDEEMED') {
    throw new CouponError(409, 'COUPON_REDEEMED', 'This reward voucher has already been redeemed.')
  }
  if (record.status === 'EXPIRED' || now >= record.expiresAt) {
    if (record.status === 'ISSUED') {
      await collection.updateOne({ _id: record._id, status: 'ISSUED' }, { $set: { status: 'EXPIRED' } })
    }
    throw new CouponError(409, 'COUPON_EXPIRED', 'This reward voucher has expired.')
  }
  if (record.status === 'RESERVED' && record.redeemedQuoteId && record.redeemedQuoteId !== quoteId) {
    throw new CouponError(409, 'COUPON_RESERVED', 'This reward voucher is already applied to another cart.')
  }
  if (record.status === 'ISSUED') {
    const update = await collection.updateOne(
      { _id: record._id, status: 'ISSUED' },
      { $set: { status: 'RESERVED', redeemedQuoteId: quoteId } }
    )
    if (update.matchedCount !== 1) {
      throw new CouponError(409, 'COUPON_RESERVED', 'This reward voucher is already applied to another cart.')
    }
  }
  const sourceOffer = snapshot?.data.offers.find(offer => offer.id === record.promotionId && offer.type === 'NEXT_ORDER')
  return {
    record: { ...record, status: 'RESERVED', redeemedQuoteId: quoteId },
    entitlement: {
      codeId,
      poolId: record.promotionId,
      promotionId: record.promotionId,
      capacity: 1,
      expiresAt: Math.min(record.expiresAt, now + 900_000),
      ...(sourceOffer ? { benefit: sourceOffer } : {})
    }
  }
}

export async function confirmNextOrderRewardRedemption(
  db: DbClient, storeId: number, quoteId: string, orderId: string, now = Date.now()
): Promise<void> {
  const collection = db.collection<NextOrderRewardRecord>(COLLECTION)
  const cursor = collection.find({ storeId, redeemedQuoteId: quoteId, status: { $in: ['ISSUED', 'RESERVED'] } }).limit(100)
  let rows: NextOrderRewardRecord[]
  try { rows = normalizeDocument(await cursor.toArray()) }
  finally { await cursor.close() }
  for (const row of rows) {
    await collection.updateOne(
      { _id: row._id, status: row.status },
      { $set: { status: 'REDEEMED', redeemedOrderId: orderId, redeemedAt: now } }
    )
  }
}

export async function releaseNextOrderRewardReservation(
  db: DbClient, storeId: number, quoteId: string
): Promise<void> {
  const collection = db.collection<NextOrderRewardRecord>(COLLECTION)
  const cursor = collection.find({ storeId, redeemedQuoteId: quoteId, status: 'RESERVED' }).limit(100)
  let rows: NextOrderRewardRecord[]
  try { rows = normalizeDocument(await cursor.toArray()) }
  finally { await cursor.close() }
  for (const row of rows) {
    await collection.updateOne(
      { _id: row._id, status: 'RESERVED' },
      { $set: { status: 'ISSUED' }, $unset: { redeemedQuoteId: '' } }
    )
  }
}

export async function listCustomerNextOrderRewards(
  db: DbClient, storeId: number, customerKey: string, secret: unknown, now = Date.now(), orderId?: string
): Promise<CustomerNextOrderReward[]> {
  const cursor = db.collection<NextOrderRewardRecord>(COLLECTION).find({
    storeId, customerKey, ...(orderId ? { orderId } : {})
  }).sort({ issuedAt: -1 }).limit(100)
  let rows: NextOrderRewardRecord[]
  try { rows = normalizeDocument(await cursor.toArray()) }
  finally { await cursor.close() }
  return rows.map(row => {
    const decrypted = decryptAppliedCodes(row.encryptedCode, row.storeId, row.orderId, row.customerKey, secret)
    const status = row.status === 'ISSUED' && now >= row.expiresAt ? 'EXPIRED' : row.status
    return {
      promotionId: row.promotionId,
      promotionDescription: row.promotionDescription,
      orderId: row.orderId,
      code: decrypted[row.codeId] ?? '',
      rewardType: row.rewardType,
      rewardValue: row.rewardValue,
      currency: row.currency,
      redeemMinimumSubtotal: row.redeemMinimumSubtotal,
      status,
      issuedAt: new Date(row.issuedAt).toISOString(),
      expiresAt: new Date(row.expiresAt).toISOString()
    }
  })
}
