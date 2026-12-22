import { connectDatabase } from './connection-pool'
import type { RuntimeParams } from '../types/webhooks'

export async function withDatabase<T>(
  params: RuntimeParams,
  run: (db: Awaited<ReturnType<typeof connectDatabase>>) => Promise<T>
): Promise<T> {
  const db = await connectDatabase(params)
  try { return await run(db) }
  finally { await db.close() }
}
