import { init, type AdobeState } from '@adobe/aio-lib-state'

let state: Promise<AdobeState> | undefined

export function stateClient(): Promise<AdobeState> {
  state ??= init()
  state.catch(() => { state = undefined })
  return state
}

export async function notifyRevision(storeId: number, revision: string): Promise<void> {
  const client = await stateClient()
  // Immutable notifications avoid older concurrent publishers overwriting a pointer.
  await client.put(`config_rev.${storeId}.${revision}`, revision, { ttl: 86400 })
}
