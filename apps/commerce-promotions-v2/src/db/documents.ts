import type { DbCollection, Filter } from '@adobe/aio-lib-db'
import { AppError } from '../errors'
import { Long } from 'bson'

export function normalizeDocument<T>(value: T): T {
  if (Long.isLong(value)) {
    const number = value.toNumber()
    if (!Number.isSafeInteger(number)) throw new AppError('DATABASE_INTEGER_OUT_OF_RANGE')
    return number as T
  }
  if (Array.isArray(value)) return value.map(normalizeDocument) as T
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeDocument(item)])) as T
  }
  return value
}

export async function findDocument<T extends object>(
  collection: DbCollection<T>, filter: Filter<T>, options?: { projection: Record<string, 0 | 1> }
): Promise<T | null> {
  try { return normalizeDocument(await (options ? collection.findOne(filter, options) : collection.findOne(filter))) }
  catch (error) {
    // ABDB 1.1 reports an absent document as HTTP 200 with this exact DbError.
    // Cursor reads add session-close I/O; no other failure may become "absent".
    if (error instanceof Error && error.name === 'DbError' && 'httpStatusCode' in error
      && error.httpStatusCode === 200 && error.message.endsWith(': Document not found')) return null
    throw error
  }
}
