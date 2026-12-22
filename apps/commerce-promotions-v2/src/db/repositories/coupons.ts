import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { AppError } from '../../errors'
import type { DbClient, DbCollection } from '@adobe/aio-lib-db'
import { couponPoolSchema, couponResponseSchema, type CouponPool, type CouponRequest, type CouponResponse } from '../../types/coupons'
import type { ManagementDocument } from './management'
import { ManagementError } from '../../runtime/management-error'
import { findDocument, normalizeDocument } from '../documents'
import type { CouponUsage } from '../../types/redemption'
import { couponSecret as secretKey, couponLookupId as codeId } from '../../coupons/keys'
import { promotionFingerprint } from '../../coupons/authorization'
import { configurePromotionCouponPolicy } from '../../coupons/policy'
import { couponParentTiming, couponPoolOutlivesParent, supportedCouponParent } from '../../coupons/parents'
import { approvalPending } from '../../management/approvals'
import { valueFor } from '../../utils'

export interface PoolDocument { _id: string; storeId: number; pool: CouponPool; requestHash: string; createdBy: string; sharedCodeId?: string; pendingBatchId?: string; pendingBatch?: BatchDocument }
export interface CodeDocument { _id: string; storeId: number; poolId: string; batchId: string; hint: string; createdAt: string }
interface BatchDocument {
  _id: string; storeId: number; poolId: string; requestHash: string; encryptedCodes: string
  status: 'PENDING' | 'COMPLETE'; createdAt: string; createdBy: string
  origin?: 'IMPORT'; source?: string; count?: number
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const poolKey = (storeId: number, id: string) => `${storeId}:${id}`

function encrypt(codes: string[], key: Buffer, batchId: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(batchId))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(codes)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}
function decrypt(value: string, key: Buffer, batchId: string): string[] {
  const data = Buffer.from(value, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
  decipher.setAAD(Buffer.from(batchId))
  decipher.setAuthTag(data.subarray(12, 28))
  return couponResponseSchema.shape.batch.unwrap().shape.codes.parse(
    JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString())
  )
}
function assertParent(document: ManagementDocument, promotionId: string) {
  const campaign = [...document.rules, ...document.offers ?? [], ...document.promotionProfile?.promotions ?? []].find(item => item.id === promotionId)
  if (!campaign || !supportedCouponParent(campaign) || !campaign.requires_redemption || campaign.status !== 'DRAFT'
    || 'type' in campaign && campaign.type !== 'BOGO') {
    throw new ManagementError(409, 'Choose a saved coupon-required draft percentage, fixed, milestone or BOGO promotion.')
  }
  return campaign
}

interface CouponContext {
  readonly db: DbClient
  readonly storeId: number
  readonly user: string
  readonly document: ManagementDocument
  readonly secret: unknown
  readonly now: number
  readonly stamp: string
  readonly redemptionEnabled: boolean
  readonly allowedTestPoolIds: readonly string[]
  readonly closed: { readonly redemptionEnabled: boolean }
  readonly pools: DbCollection<PoolDocument>
  readonly codes: DbCollection<CodeDocument>
  readonly batches: DbCollection<BatchDocument>
  loadPool(id: string): Promise<PoolDocument>
  usageSummary(pool: CouponPool, usage: CouponUsage | undefined): NonNullable<CouponResponse['codeUsage']>[number]
  finishBatch(pool: CouponPool, batch: BatchDocument, key: Buffer): Promise<string[]>
}

type CouponHandler<K extends CouponRequest['operation']> = (
  ctx: CouponContext,
  request: Extract<CouponRequest, { operation: K }>
) => Promise<CouponResponse>

function assertDraftPool(ctx: CouponContext, stored: PoolDocument, version: number) {
  const { pool } = stored
  const parent = assertParent(ctx.document, pool.promotionId)
  if (pool.status !== 'DRAFT' || pool.version !== version || Date.parse(pool.expiresAt) <= ctx.now
    || couponPoolOutlivesParent(pool.expiresAt, parent, ctx.document.promotionProfile)) {
    throw new ManagementError(409, 'Pool is suspended, expired, changed, or outside its promotion dates. Reload before issuing codes.')
  }
}

async function claimBatch(ctx: CouponContext, pool: CouponPool, version: number, candidate: BatchDocument) {
  const batchId = candidate._id
  const claimed = await ctx.pools.findOneAndUpdate({
    _id: poolKey(ctx.storeId, pool.id), 'pool.version': version, 'pool.status': 'DRAFT',
    pendingBatchId: { $exists: false }
  }, { $set: { pendingBatchId: batchId, pendingBatch: candidate } }, { returnDocument: 'after' })
  const owner = claimed ?? await ctx.loadPool(pool.id)
  if (owner.pendingBatchId !== batchId || owner.pool.status !== 'DRAFT' || owner.pool.version !== version) {
    throw new ManagementError(409, 'Another generation request is unfinished or this group changed. Resume the saved request before generating or activating codes.')
  }
  if (owner.pendingBatch && owner.pendingBatch.requestHash !== candidate.requestHash) {
    throw new ManagementError(409, 'This batch request ID was already used with different details.')
  }
  return owner.pendingBatch ?? candidate
}

async function persistBatch(ctx: CouponContext, candidate: BatchDocument) {
  try {
    const result = await ctx.batches.insertOne(candidate)
    if (result.acknowledged !== true) throw new AppError('COUPON_BATCH_INSERT_NOT_ACKNOWLEDGED')
    return candidate
  } catch (error) {
    const saved = await findDocument(ctx.batches, { _id: candidate._id })
    if (!saved) throw error
    if (saved.requestHash !== candidate.requestHash) throw new ManagementError(409, 'This batch request ID was already used with different details.')
    return saved
  }
}

const couponHandlers: { readonly [K in CouponRequest['operation']]: CouponHandler<K> } = {
  async couponPools(ctx, request) {
    const cursor = ctx.pools.find({
      storeId: ctx.storeId,
      ...(request.after ? { _id: { $gt: poolKey(ctx.storeId, request.after) } } : {})
    }).sort({ _id: 1 }).limit(51)
    try {
      const rows = await cursor.toArray()
      const visible = rows.slice(0, 50)
      return { ...ctx.closed, pools: visible.map(row => couponPoolSchema.parse(row.pool)), next: rows.length > 50 ? visible[49]!.pool.id : null }
    } finally { await cursor.close() }
  },

  async couponImports(ctx, request) {
    const after = request.after ? `${ctx.storeId}:${request.after}` : undefined
    const cursor = ctx.batches.find({
      storeId: ctx.storeId, origin: 'IMPORT', ...(after ? { _id: { $gt: after } } : {})
    }, { projection: { _id: 1, poolId: 1, source: 1, count: 1, status: 1, createdAt: 1 } })
      .sort({ _id: 1 }).limit(21)
    const pendingCursor = ctx.pools.find({
      storeId: ctx.storeId, 'pendingBatch.origin': 'IMPORT',
      ...(after ? { pendingBatchId: { $gt: after } } : {})
    }, { projection: {
      pendingBatchId: 1, 'pendingBatch._id': 1, 'pendingBatch.poolId': 1,
      'pendingBatch.source': 1, 'pendingBatch.count': 1, 'pendingBatch.createdAt': 1
    } }).sort({ pendingBatchId: 1 }).limit(21)
    try {
      const [rows, pending] = await Promise.all([cursor.toArray(), pendingCursor.toArray()])
      const merged = new Map(rows.map(row => [row._id, row]))
      for (const row of pending) {
        if (row.pendingBatch && row.pendingBatchId === row.pendingBatch._id) {
          merged.set(row.pendingBatchId, { ...row.pendingBatch, status: 'PENDING' })
        }
      }
      const ordered = [...merged.values()].sort((a, b) => a._id < b._id ? -1 : a._id > b._id ? 1 : 0)
      const visible = ordered.slice(0, 20)
      return couponResponseSchema.parse({
        ...ctx.closed, pools: [], next: null,
        imports: visible.map(row => ({
          source: row.source, requestId: row._id.slice(`${ctx.storeId}:${row.poolId}:`.length),
          poolId: row.poolId, status: row.status, count: row.count, createdAt: row.createdAt
        })),
        importsNext: ordered.length > 20 ? visible[19]!._id.slice(`${ctx.storeId}:`.length) : null
      })
    } finally { await Promise.all([cursor.close(), pendingCursor.close()]) }
  },

  async couponCreatePool(ctx, request) {
    const parent = assertParent(ctx.document, request.promotionId)
    if (request.type === 'UNIQUE' && request.maximumUses !== undefined && request.maximumUses !== 1) {
      throw new ManagementError(400, 'Unique codes are single-use.')
    }
    if (Date.parse(request.expiresAt) <= ctx.now || couponPoolOutlivesParent(request.expiresAt, parent, ctx.document.promotionProfile)) {
      throw new ManagementError(400, 'Pool expiry must be in the future and no later than its promotion end date.')
    }
    const { operation: _operation, ...data } = request
    const requestHash = hash(JSON.stringify(data))
    const id = poolKey(ctx.storeId, request.id)
    const pool = couponPoolSchema.parse({ ...data, status: 'DRAFT', version: 1, createdAt: ctx.stamp, updatedAt: ctx.stamp })
    const existing = await findDocument(ctx.pools, { _id: id })
    if (existing) {
      if (existing.requestHash !== requestHash) throw new ManagementError(409, 'This pool request ID was already used with different details.')
      return { ...ctx.closed, pools: [existing.pool], next: null }
    }
    if (request.promotionUsagePolicy) await configurePromotionCouponPolicy(ctx.db, ctx.storeId, request.promotionId, request.promotionUsagePolicy)
    try {
      const result = await ctx.pools.insertOne({ _id: id, storeId: ctx.storeId, pool, requestHash, createdBy: ctx.user })
      if (result.acknowledged !== true) throw new AppError('COUPON_POOL_INSERT_NOT_ACKNOWLEDGED')
    } catch (error) {
      const saved = await findDocument(ctx.pools, { _id: id })
      if (!saved) throw error
      if (saved.requestHash !== requestHash) throw new ManagementError(409, 'This pool request ID was already used with different details.')
      return { ...ctx.closed, pools: [saved.pool], next: null }
    }
    return { ...ctx.closed, pools: [pool], next: null }
  },

  async couponActivatePool(ctx, request) {
    if (!ctx.redemptionEnabled && !ctx.allowedTestPoolIds.includes(request.poolId)) {
      throw new ManagementError(503, 'Checkout redemption has not passed deployment acceptance gates for this coupon group.')
    }
    secretKey(ctx.secret)
    const stored = await ctx.loadPool(request.poolId)
    const parent = assertParent(ctx.document, stored.pool.promotionId)
    if ('kind' in parent && approvalPending(parent, valueFor(ctx.document.approvals, parent.id))) {
      throw new ManagementError(409, 'Promotion approval is pending. One requested approver must approve before coupon activation.')
    }
    if (Date.parse(stored.pool.expiresAt) <= ctx.now || couponPoolOutlivesParent(stored.pool.expiresAt, parent, ctx.document.promotionProfile)) {
      throw new ManagementError(409, 'Pool expired or exceeds its promotion dates.')
    }
    if (stored.pool.type === 'UNIQUE' && request.maximumUses !== 1) throw new ManagementError(400, 'Unique codes are single-use.')
    if (stored.pool.maximumUses !== undefined && stored.pool.maximumUses !== request.maximumUses) {
      throw new ManagementError(409, 'Usage capacity cannot change after activation. Create a new pool.')
    }
    const [complete, pending] = await Promise.all([
      findDocument(ctx.batches, { storeId: ctx.storeId, poolId: stored.pool.id, status: 'COMPLETE' }),
      findDocument(ctx.batches, { storeId: ctx.storeId, poolId: stored.pool.id, status: 'PENDING' })
    ])
    if (!complete || pending || stored.pendingBatchId || !await findDocument(ctx.codes, { storeId: ctx.storeId, poolId: stored.pool.id, batchId: complete._id })) {
      throw new ManagementError(409, 'Generate a complete set of coupon codes before activation. Retry any unfinished generation request first.')
    }
    if (stored.pool.status === 'ACTIVE' && stored.pool.version === request.version + 1
      && stored.pool.maximumUses === request.maximumUses && stored.pool.promotionHash === promotionFingerprint(parent)) {
      return { ...ctx.closed, pools: [stored.pool], next: null }
    }
    const updated = await ctx.pools.findOneAndUpdate({
      _id: stored._id, 'pool.version': request.version, 'pool.status': { $in: ['DRAFT', 'SUSPENDED'] },
      pendingBatchId: { $exists: false }
    }, { $set: {
      'pool.status': 'ACTIVE', 'pool.maximumUses': request.maximumUses,
      'pool.promotionHash': promotionFingerprint(parent), 'pool.updatedAt': ctx.stamp
    }, $inc: { 'pool.version': 1 } }, { returnDocument: 'after' })
    if (!updated) throw new ManagementError(409, 'Pool changed. Reload before activation.')
    return { ...ctx.closed, pools: [updated.pool], next: null }
  },

  async couponSuspendPool(ctx, request) {
    const stored = await ctx.loadPool(request.poolId)
    if (stored.pool.status === 'SUSPENDED' && stored.pool.version === request.version + 1) {
      return { ...ctx.closed, pools: [stored.pool], next: null }
    }
    const updated = await ctx.pools.findOneAndUpdate({
      _id: stored._id, 'pool.version': request.version, 'pool.status': { $in: ['DRAFT', 'ACTIVE'] },
      pendingBatchId: { $exists: false }
    }, {
      $set: { 'pool.status': 'SUSPENDED', 'pool.updatedAt': ctx.stamp }, $inc: { 'pool.version': 1 }
    }, { returnDocument: 'after' })
    if (!updated) throw new ManagementError(409, 'Pool changed. Reload before suspending.')
    return { ...ctx.closed, pools: [updated.pool], next: null }
  },

  async couponBatches(ctx, request) {
    secretKey(ctx.secret)
    const stored = await ctx.loadPool(request.poolId)
    const { pool } = stored
    const cursor = ctx.batches.find({
      storeId: ctx.storeId, poolId: pool.id,
      ...(request.after ? { _id: { $gt: `${ctx.storeId}:${pool.id}:${request.after}` } } : {})
    }, { projection: { _id: 1, createdAt: 1, status: 1 } }).sort({ _id: 1 }).limit(21)
    try {
      const rows = await cursor.toArray()
      // The lock owns the encrypted request even if its batch insert never succeeded.
      const pending = stored.pendingBatch
      if (pending && stored.pendingBatchId === pending._id
        && (!request.after || pending._id > `${ctx.storeId}:${pool.id}:${request.after}`)
        && !rows.some(row => row._id === pending._id)) {
        rows.push(pending)
        rows.sort((a, b) => a._id.localeCompare(b._id))
      }
      const visible = rows.slice(0, 20)
      const requestId = (row: BatchDocument) => row._id.slice(`${ctx.storeId}:${pool.id}:`.length)
      return {
        ...ctx.closed, pools: [pool], next: null,
        batches: visible.map(row => ({
          requestId: requestId(row), createdAt: row.createdAt,
          ...(row.status === 'PENDING' || stored.pendingBatchId === row._id ? { status: 'PENDING' as const } : {})
        })),
        batchesNext: rows.length > 20 ? requestId(visible[19]!) : null
      }
    } finally { await cursor.close() }
  },

  async couponViewBatch(ctx, request) {
    const key = secretKey(ctx.secret)
    const { pool } = await ctx.loadPool(request.poolId)
    const batchId = `${ctx.storeId}:${pool.id}:${request.requestId}`
    const batch = await findDocument(ctx.batches, { _id: batchId, storeId: ctx.storeId, poolId: pool.id })
    if (!batch) throw new ManagementError(404, 'Coupon codes not found.')
    if (batch.status !== 'COMPLETE') throw new ManagementError(409, 'Code generation is incomplete. Retry the original generation request before viewing codes.')
    const generated = decrypt(batch.encryptedCodes, key, batchId)
    const ids = generated.map(code => codeId(ctx.storeId, code, key))
    const cursor = ctx.db.collection<CouponUsage>('coupon_usage').find({ _id: { $in: ids } }).limit(ids.length)
    try {
      const usage = new Map(normalizeDocument(await cursor.toArray()).map(row => [row._id, row]))
      return {
        ...ctx.closed, pools: [pool], next: null,
        batch: { requestId: request.requestId, codes: generated, count: generated.length },
        codeUsage: ids.map(id => ctx.usageSummary(pool, usage.get(id)))
      }
    } finally { await cursor.close() }
  },

  async couponInspect(ctx, request) {
    const key = secretKey(ctx.secret)
    const record = await findDocument(ctx.codes, { _id: codeId(ctx.storeId, request.code, key), storeId: ctx.storeId })
    if (!record) return { ...ctx.closed, pools: [], next: null, inspection: {
      inventoryStatus: 'NOT_FOUND', authorized: false, reason: ctx.redemptionEnabled ? 'INVENTORY_ONLY' : 'CHECKOUT_REDEMPTION_NOT_ENABLED'
    } }
    const [{ pool }, usage] = await Promise.all([
      ctx.loadPool(record.poolId), findDocument(ctx.db.collection<CouponUsage>('coupon_usage'), { _id: record._id })
    ])
    return { ...ctx.closed, pools: [pool], next: null, inspection: {
      inventoryStatus: pool.status === 'SUSPENDED' ? 'SUSPENDED' : Date.parse(pool.expiresAt) <= ctx.now ? 'EXPIRED' : pool.status,
      poolId: pool.id, promotionId: pool.promotionId, authorized: false,
      usage: ctx.usageSummary(pool, usage ?? undefined),
      reason: ctx.redemptionEnabled ? 'INVENTORY_ONLY' : 'CHECKOUT_REDEMPTION_NOT_ENABLED'
    } }
  },

  async couponResumeBatch(ctx, request) {
    const key = secretKey(ctx.secret)
    const stored = await ctx.loadPool(request.poolId)
    assertDraftPool(ctx, stored, request.version)
    const batchId = `${ctx.storeId}:${stored.pool.id}:${request.requestId}`
    const batch = await findDocument(ctx.batches, { _id: batchId, storeId: ctx.storeId, poolId: stored.pool.id })
      ?? (stored.pendingBatchId === batchId ? stored.pendingBatch : undefined)
    if (!batch) throw new ManagementError(404, 'Coupon generation request not found.')
    const saved = await persistBatch(ctx, await claimBatch(ctx, stored.pool, request.version, batch))
    const generated = await ctx.finishBatch(stored.pool, saved, key)
    return { ...ctx.closed, pools: [stored.pool], next: null, batch: { requestId: request.requestId, codes: generated, count: generated.length } }
  },

  async couponImport(ctx, request) {
    const key = secretKey(ctx.secret)
    const stored = await ctx.loadPool(request.poolId)
    const { pool } = stored
    assertDraftPool(ctx, stored, request.version)
    if (pool.type === 'SHARED' && request.codes.length !== 1) {
      throw new ManagementError(400, 'Shared pools require exactly one imported code.')
    }
    const batchId = `${ctx.storeId}:${pool.id}:${request.requestId}`
    const requestHash = createHmac('sha256', key).update(`coupon-request:${JSON.stringify({
      operation: request.operation, poolId: pool.id, version: request.version,
      requestId: request.requestId, source: request.source, codes: request.codes
    })}`).digest('hex')
    let batch = await findDocument(ctx.batches, { _id: batchId, storeId: ctx.storeId, poolId: pool.id })
      ?? (stored.pendingBatchId === batchId ? stored.pendingBatch : undefined)
    if (batch && batch.requestHash !== requestHash) {
      throw new ManagementError(409, 'This batch request ID was already used with different details.')
    }
    // Reject known collisions before taking a durable lock; insertion still checks races.
    const collisionCursor = ctx.codes.find({
      _id: { $in: request.codes.map(code => codeId(ctx.storeId, code, key)) }
    }, { projection: { batchId: 1 } }).limit(request.codes.length)
    try {
      if ((await collisionCursor.toArray()).some(row => row.batchId !== batchId)) {
        throw new ManagementError(409, 'A code already exists in another batch or pool. No existing code was overwritten.')
      }
    } finally { await collisionCursor.close() }
    if (pool.type === 'SHARED') {
      const sharedCodeId = codeId(ctx.storeId, request.codes[0]!, key)
      const claimed = await ctx.pools.findOneAndUpdate({
        _id: stored._id, 'pool.version': request.version, 'pool.status': 'DRAFT',
        pendingBatchId: stored.pendingBatchId === batchId ? batchId : { $exists: false },
        $or: [{ sharedCodeId: { $exists: false } }, { sharedCodeId }]
      }, { $set: { sharedCodeId } }, { returnDocument: 'after' })
      if (!claimed) throw new ManagementError(409, 'This shared pool already has a different code or has changed. Create another pool for a different code.')
    }
    batch ??= {
      _id: batchId, storeId: ctx.storeId, poolId: pool.id, requestHash,
      encryptedCodes: encrypt(request.codes, key, batchId),
      status: 'PENDING', createdAt: ctx.stamp, createdBy: ctx.user,
      origin: 'IMPORT', source: request.source, count: request.codes.length
    }
    batch = await persistBatch(ctx, await claimBatch(ctx, pool, request.version, batch))
    if (batch.requestHash !== requestHash) throw new ManagementError(409, 'This batch request ID was already used with different details.')
    const imported = await ctx.finishBatch(pool, batch, key)
    return { ...ctx.closed, pools: [pool], next: null, batch: { requestId: request.requestId, codes: imported, count: imported.length } }
  },

  async couponIssue(ctx, request) {
    const key = secretKey(ctx.secret)
    const stored = await ctx.loadPool(request.poolId)
    const { pool } = stored
    assertDraftPool(ctx, stored, request.version)
    if (pool.type === 'SHARED' ? !request.sharedCode || request.count !== 1 || request.prefix !== ''
      : !!request.sharedCode) throw new ManagementError(400, 'Shared pools require one fixed code and no prefix; unique pools require generated codes.')
    const batchId = `${ctx.storeId}:${request.poolId}:${request.requestId}`
    const requestHash = createHmac('sha256', key).update(`coupon-request:${JSON.stringify(request)}`).digest('hex')
    let batch = await findDocument(ctx.batches, { _id: batchId })
    if (batch && batch.requestHash !== requestHash) throw new ManagementError(409, 'This batch request ID was already used with different details.')
    if (pool.type === 'SHARED') {
      const sharedCodeId = codeId(ctx.storeId, request.sharedCode!, key)
      const existingCode = await findDocument(ctx.codes, { _id: sharedCodeId, storeId: ctx.storeId })
      if (existingCode && existingCode.batchId !== batchId) {
        throw new ManagementError(409, 'This shared code already belongs to a saved code set. View the original codes or create a different code.')
      }
      const claimed = await ctx.pools.findOneAndUpdate({
        _id: poolKey(ctx.storeId, pool.id), 'pool.version': request.version, 'pool.status': 'DRAFT',
        $or: [{ sharedCodeId: { $exists: false } }, { sharedCodeId }]
      }, { $set: { sharedCodeId } }, { returnDocument: 'after' })
      if (!claimed) throw new ManagementError(409, 'This shared pool already has a different code or has changed. Create another pool for a different code.')
    }
    if (!batch) {
      const generated = request.sharedCode ? [request.sharedCode] : Array.from({ length: request.count }, () => {
        const suffix = randomBytes(16).toString('hex').toUpperCase().match(/.{8}/g)!.join('-')
        return `${request.prefix ? `${request.prefix}-` : ''}${suffix}`
      })
      batch = {
        _id: batchId, storeId: ctx.storeId, poolId: pool.id, requestHash, encryptedCodes: encrypt(generated, key, batchId),
        status: 'PENDING', createdAt: ctx.stamp, createdBy: ctx.user
      }
    }
    batch = await persistBatch(ctx, await claimBatch(ctx, pool, request.version, batch))
    if (batch.requestHash !== requestHash) throw new ManagementError(409, 'This batch request ID was already used with different details.')
    const generated = await ctx.finishBatch(pool, batch, key)
    return { ...ctx.closed, pools: [pool], next: null, batch: { requestId: request.requestId, codes: generated, count: generated.length } }
  }
}

export async function manageCoupons(
  db: DbClient, storeId: number, user: string, document: ManagementDocument,
  request: CouponRequest, secret: unknown, now = Date.now(), redemptionEnabled = false,
  allowedTestPoolIds: readonly string[] = []
): Promise<CouponResponse> {
  const closed = { redemptionEnabled }
  const pools = db.collection<PoolDocument>('coupon_pools')
  const codes = db.collection<CodeDocument>('coupon_codes')
  const batches = db.collection<BatchDocument>('coupon_batches')
  const stamp = new Date(now).toISOString()
  const usageSummary = (pool: CouponPool, usage: CouponUsage | undefined) => {
    const capacity = pool.type === 'UNIQUE' ? 1 : pool.maximumUses ?? 0
    const committed = usage?.committed ?? 0
    const available = usage?.available ?? capacity
    const reserved = Math.max(0, capacity - committed - available)
    const parent = [...document.rules, ...document.offers ?? [], ...document.promotionProfile?.promotions ?? []].find(item => item.id === pool.promotionId)
    const timing = parent ? couponParentTiming(parent, now, document.promotionProfile) : undefined
    const state = capacity > 0 && committed >= capacity ? 'REDEEMED'
      : Date.parse(pool.expiresAt) <= now ? 'EXPIRED'
        : pool.status !== 'ACTIVE' ? pool.status
          : !parent || !supportedCouponParent(parent) || parent.status !== 'DRAFT' || !parent.requires_redemption || pool.promotionHash !== promotionFingerprint(parent) ? 'CHANGED'
            : timing?.expired ? 'EXPIRED'
              : timing?.scheduled ? 'SCHEDULED'
                : available === 0 && reserved > 0 ? 'HELD' : 'AVAILABLE'
    return { state, committed, available, reserved } satisfies NonNullable<CouponResponse['codeUsage']>[number]
  }
  const loadPool = async (id: string) => {
    const stored = await findDocument(pools, { _id: poolKey(storeId, id), storeId })
    if (!stored) throw new ManagementError(404, 'Coupon pool not found.')
    return stored
  }
  const finishBatch = async (pool: CouponPool, batch: BatchDocument, key: Buffer) => {
    const batchId = batch._id
    const generated = decrypt(batch.encryptedCodes, key, batchId)
    if (batch.status !== 'COMPLETE') {
      // Resume the persisted code list; never generate replacements after an unknown outcome.
      for (let offset = 0; offset < generated.length; offset += 20) {
        const results = await Promise.allSettled(generated.slice(offset, offset + 20).map(async code => {
          const id = codeId(storeId, code, key)
          const existing = await findDocument(codes, { _id: id })
          if (existing) {
            if (existing.batchId !== batchId) throw new ManagementError(409, 'A code already exists in another batch or pool. No existing code was overwritten.')
            return
          }
          try {
            const result = await codes.insertOne({ _id: id, storeId, poolId: pool.id, batchId, hint: batch.origin === 'IMPORT' ? '' : code.slice(-4), createdAt: stamp })
            if (result.acknowledged !== true) throw new AppError('COUPON_CODE_INSERT_NOT_ACKNOWLEDGED')
          } catch (error) {
            const saved = await findDocument(codes, { _id: id })
            if (!saved) throw error
            if (saved.batchId !== batchId) throw new ManagementError(409, 'A code already exists in another batch or pool. No existing code was overwritten.')
          }
        }))
        const failed = results.find(result => result.status === 'rejected')
        if (failed?.status === 'rejected') throw failed.reason
      }
      const result = await batches.updateOne({ _id: batchId, requestHash: batch.requestHash }, { $set: { status: 'COMPLETE' } })
      if (result.acknowledged !== true) throw new AppError('COUPON_BATCH_COMPLETION_NOT_ACKNOWLEDGED')
    }
    const released = await pools.updateOne({ _id: poolKey(storeId, pool.id), pendingBatchId: batchId }, { $unset: { pendingBatchId: '', pendingBatch: '' } })
    if (released.acknowledged !== true) throw new AppError('COUPON_GENERATION_RELEASE_NOT_ACKNOWLEDGED')
    return generated
  }
  const ctx: CouponContext = {
    db, storeId, user, document, secret, now, stamp, redemptionEnabled, allowedTestPoolIds,
    closed, pools, codes, batches, loadPool, usageSummary, finishBatch
  }
  const handler = couponHandlers[request.operation] as (c: CouponContext, r: CouponRequest) => Promise<CouponResponse>
  return handler(ctx, request)
}
