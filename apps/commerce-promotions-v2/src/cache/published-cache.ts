import { withDatabase } from '../db/with-database'
import { AppError, errorCode, errorLogFields } from '../errors'
import { currentPublication } from '../db/repositories/management'
import { compileSnapshot, type CompiledSnapshot } from './compile-snapshot'
import type { Snapshot } from '../types/rules'
import type { RuntimeParams } from '../types/webhooks'

/** A cached publication older than this is refreshed in the background. */
export const PUBLICATION_REFRESH_MS = 5000
/** After a failed refresh, the last good publication may serve requests until it is this old. */
export const PUBLICATION_MAX_STALE_MS = 60000
export const PUBLICATION_READ_TIMEOUT_MS = 2000

// These outcomes are authoritative answers from storage, not transient failures:
// pricing must stop rather than keep serving a withdrawn publication.
const AUTHORITATIVE_FAILURES = new Set(['SNAPSHOT_UNAVAILABLE', 'STORE_MISMATCH'])
const isAuthoritative = (error: unknown) => AUTHORITATIVE_FAILURES.has(errorCode(error))

async function loadPublication(params: RuntimeParams, previous?: Snapshot): Promise<Snapshot> {
  return withDatabase(params, async db => {
    const snapshot = await currentPublication(db, Number(params.COMMERCE_STORE_ID), previous)
    if (!snapshot) throw new AppError('SNAPSHOT_UNAVAILABLE')
    return snapshot
  })
}

export interface PublishedSnapshotOptions {
  refreshMs?: number
  maxStaleMs?: number
  readTimeoutMs?: number
}

interface Entry { snapshot?: CompiledSnapshot; refreshedAt?: number; pending?: Promise<CompiledSnapshot> }

export function createPublishedSnapshotLoader(load = loadPublication, options: PublishedSnapshotOptions = {}) {
  const refreshMs = options.refreshMs ?? PUBLICATION_REFRESH_MS
  const maxStaleMs = Math.max(refreshMs, options.maxStaleMs ?? PUBLICATION_MAX_STALE_MS)
  const readTimeoutMs = options.readTimeoutMs ?? PUBLICATION_READ_TIMEOUT_MS
  const entries = new Map<string, Entry>()

  function refresh(entry: Entry, params: RuntimeParams, storeId: number, startedAt: number): Promise<CompiledSnapshot> {
    entry.pending ??= load(params, entry.snapshot?.data).then(raw => {
      const compiled = entry.snapshot?.data === raw ? entry.snapshot : compileSnapshot(raw)
      if (compiled.data.store_id !== storeId) throw new AppError('STORE_MISMATCH')
      entry.snapshot = compiled
      entry.refreshedAt = startedAt
      return compiled
    }).catch(error => {
      // Also sees STORE_MISMATCH thrown by the success handler above.
      if (isAuthoritative(error)) {
        entry.snapshot = undefined
        entry.refreshedAt = undefined
      }
      throw error
    }).finally(() => { entry.pending = undefined })
    return entry.pending
  }

  async function bounded(pending: Promise<CompiledSnapshot>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new AppError('PUBLICATION_READ_TIMEOUT')), readTimeoutMs)
        })
      ])
    } finally { clearTimeout(timer) }
  }

  return async (params: RuntimeParams): Promise<CompiledSnapshot> => {
    const namespace = process.env.__OW_NAMESPACE ?? params.AIO_RUNTIME_NAMESPACE ?? params.AIO_runtime_namespace
    const storeId = Number(params.COMMERCE_STORE_ID)
    if (typeof namespace !== 'string' || !namespace || !Number.isSafeInteger(storeId) || storeId < 1) {
      throw new AppError('DEPLOYMENT_STORE_NOT_CONFIGURED')
    }
    const key = `${namespace}:${storeId}`
    const entry = entries.get(key) ?? {}
    entries.set(key, entry)
    const now = Date.now()
    const age = entry.snapshot && entry.refreshedAt !== undefined ? now - entry.refreshedAt : Infinity
    if (age >= refreshMs) {
      const pending = refresh(entry, params, storeId, now)
      if (age >= maxStaleMs) await bounded(pending)
      else {
        // Stale-while-revalidate: this request uses the last good publication; a failed
        // background refresh is retried by the next request until maxStaleMs elapses.
        pending.catch(error => console.warn(JSON.stringify({
          event: 'publication_refresh_failed', ageMs: age, servingStale: !isAuthoritative(error),
          ...errorLogFields(error)
        })))
      }
    }
    const snapshot = entry.snapshot
    if (!snapshot) throw new AppError('SNAPSHOT_UNAVAILABLE')
    if (Date.now() < Date.parse(snapshot.data.published_at) || Date.now() >= Date.parse(snapshot.data.expires_at)) {
      throw new AppError('SNAPSHOT_EXPIRED')
    }
    return snapshot
  }
}

export const getPublishedSnapshot = createPublishedSnapshotLoader()
