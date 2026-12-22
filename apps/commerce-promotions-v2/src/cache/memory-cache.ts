import bundledSnapshot from './snapshot.json'
import { AppError } from '../errors'
import { compileSnapshot, type CompiledSnapshot } from './compile-snapshot'
export { compileSnapshot, type CompiledSnapshot } from './compile-snapshot'

declare global {
  var commercePromotionsSnapshot: CompiledSnapshot | undefined
}

if (bundledSnapshot !== null && !globalThis.commercePromotionsSnapshot) {
  try {
    globalThis.commercePromotionsSnapshot = compileSnapshot(bundledSnapshot)
  } catch {
    console.error(JSON.stringify({ event: 'snapshot_invalid', action: 'fail_open_until_redeploy' }))
  }
}

export function getSnapshot(storeId: number, now: number): CompiledSnapshot {
  const snapshot = globalThis.commercePromotionsSnapshot
  if (!snapshot) throw new AppError('SNAPSHOT_UNAVAILABLE')
  if (snapshot.data.store_id !== storeId) throw new AppError('STORE_MISMATCH')
  if (now < Date.parse(snapshot.data.published_at) || now >= Date.parse(snapshot.data.expires_at)) {
    throw new AppError('SNAPSHOT_EXPIRED')
  }
  return snapshot
}
