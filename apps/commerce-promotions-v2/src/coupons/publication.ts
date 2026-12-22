import type { DbClient } from '@adobe/aio-lib-db'
import { AppError } from '../errors'
import type { RuntimeParams } from '../types/webhooks'
import { currentPublicationRevision } from '../db/repositories/management'
import { readPublication } from '../db/repositories/publications'
import { compileSnapshot, type CompiledSnapshot } from '../cache/compile-snapshot'

export function createOrderPublicationLoader() {
  const entries = new Map<string, { revision: string; snapshot?: CompiledSnapshot; pending?: Promise<CompiledSnapshot> }>()
  return async (db: DbClient, params: RuntimeParams, checkpoint = () => {}) => {
    const namespace = process.env.__OW_NAMESPACE ?? params.AIO_RUNTIME_NAMESPACE ?? params.AIO_runtime_namespace
    const storeId = Number(params.COMMERCE_STORE_ID)
    if (typeof namespace !== 'string' || !namespace || !Number.isSafeInteger(storeId) || storeId < 1) {
      throw new AppError('DEPLOYMENT_STORE_NOT_CONFIGURED')
    }
    const revision = await currentPublicationRevision(db, storeId)
    checkpoint()
    if (!revision) throw new AppError('COUPON_MANAGED_PUBLICATION_REQUIRED')
    const key = `${namespace}:${storeId}`
    let entry = entries.get(key)
    if (!entry || entry.revision !== revision) {
      entry = { revision }
      entries.set(key, entry)
    }
    if (!entry.snapshot) {
      entry.pending ??= readPublication(db, revision).then(raw => compileSnapshot(raw))
      try { entry.snapshot = await entry.pending }
      finally { entry.pending = undefined }
    }
    checkpoint()
    const snapshot = entry.snapshot
    if (snapshot.data.store_id !== storeId) throw new AppError('STORE_MISMATCH')
    if (Date.now() < Date.parse(snapshot.data.published_at) || Date.now() >= Date.parse(snapshot.data.expires_at)) {
      throw new AppError('SNAPSHOT_EXPIRED')
    }
    return snapshot
  }
}

// Only immutable configuration is reused. Every guard re-reads the live pointer,
// inventory and coordinator; neither entitlement nor pool-active state is cached.
export const getOrderPublication = createOrderPublicationLoader()
