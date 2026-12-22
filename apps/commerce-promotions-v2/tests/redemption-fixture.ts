import type { DbClient, DbCollection, Filter } from '@adobe/aio-lib-db'
import { testDatabase, missingDocumentError } from './database-fixture'
import { Long } from 'bson'

type Row = Record<string, unknown>
function databaseResponse<T>(value: T): T {
  if (typeof value === 'number' && Number.isInteger(value) && (value > 2147483647 || value < -2147483648)) {
    return Long.fromNumber(value) as T
  }
  if (Array.isArray(value)) return value.map(databaseResponse) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, databaseResponse(item)])) as T
  }
  return value
}
export async function redemptionDatabase() {
  const db = await testDatabase()
  const tables = new Map<string, Map<string, Row>>()
  let hook: ((collection: string, operation: string, row: Row) => Promise<void>) | undefined
  const original = db.collection.bind(db)
  const match = (row: Row, filter: Row): boolean => Object.entries(filter).every(([key, value]) => {
    if (key === '$or' && Array.isArray(value)) return value.some(item => match(row, item))
    if (value && typeof value === 'object') {
      if ('$lte' in value) return Number(row[key]) <= Number(value.$lte)
      if ('$gt' in value) return Number(row[key]) > Number(value.$gt)
      if ('$exists' in value) return (row[key] !== undefined) === value.$exists
      if ('$in' in value && Array.isArray(value.$in)) return value.$in.includes(row[key])
    }
    return row[key] === value
  })
  jest.spyOn(db, 'collection').mockImplementation(<T extends object>(name: string): DbCollection<T> => {
    const collection = original<T>(name)
    const rows = tables.get(name) ?? new Map<string, Row>()
    tables.set(name, rows)
    jest.spyOn(collection, 'findOne').mockImplementation(async filter => {
      await hook?.(name, 'read', filter)
      const row = [...rows.values()].find(candidate => match(candidate, filter))
      if (!row) throw missingDocumentError()
      return databaseResponse(structuredClone(row)) as T
    })
    const find = collection.find.bind(collection)
    jest.spyOn(collection, 'find').mockImplementation((filter: Filter<T> = {}) => {
      const cursor = find(filter)
      let limit = Infinity
      let order: Array<[string, number]> = []
      jest.spyOn(cursor, 'sort').mockImplementation(sort => {
        if (!sort || typeof sort !== 'object' || Array.isArray(sort)) throw new Error('UNSUPPORTED_TEST_SORT')
        order = Object.entries(sort).map(([key, direction]): [string, number] => [key, Number(direction)])
        return cursor
      })
      jest.spyOn(cursor, 'limit').mockImplementation(value => { limit = value; return cursor })
      jest.spyOn(cursor, 'toArray').mockImplementation(async () => {
        await hook?.(name, 'read', filter)
        const sorted = [...rows.values()].filter(row => match(row, filter)).sort((a, b) => {
          for (const [key, direction] of order) {
            if (a[key] === b[key]) continue
            if (a[key] === undefined) return -direction
            if (b[key] === undefined) return direction
            return (a[key]! < b[key]! ? -1 : 1) * direction
          }
          return 0
        })
        return databaseResponse(structuredClone(sorted.slice(0, limit))) as T[]
      })
      jest.spyOn(cursor, 'close').mockResolvedValue()
      return cursor
    })
    jest.spyOn(collection, 'insertOne').mockImplementation(async input => {
      const row = structuredClone(input) as Row
      await hook?.(name, 'insert', row)
      if (rows.has(String(row._id))) throw new Error('DUPLICATE_KEY')
      rows.set(String(row._id), row)
      return { acknowledged: true }
    })
    jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(async (filter, update, options) => {
      const conflicting = Object.keys(update.$set ?? {}).find(key => Object.hasOwn(update.$unset ?? {}, key))
      if (conflicting) throw new Error(`Conflicting native update path: ${conflicting}`)
      await hook?.(name, 'update', filter)
      let row = [...rows.values()].find(candidate => match(candidate, filter))
      if (!row && options?.upsert) {
        row = { ...structuredClone(filter), ...structuredClone(update.$setOnInsert ?? {}) }
        rows.set(String(row._id), row)
      }
      if (!row) return null
      Object.assign(row, structuredClone(update.$set ?? {}))
      for (const [key, increment] of Object.entries(update.$inc ?? {})) row[key] = Number(row[key]) + Number(increment)
      for (const key of Object.keys(update.$unset ?? {})) delete row[key]
      await hook?.(name, 'updated', row)
      return databaseResponse(structuredClone(row)) as T
    })
    jest.spyOn(collection, 'updateOne').mockImplementation(async (filter, update) => {
      await hook?.(name, 'update', filter)
      const row = [...rows.values()].find(candidate => match(candidate, filter))
      if (!row) return { acknowledged: true, matchedCount: 0 }
      Object.assign(row, structuredClone(update.$set ?? {}))
      for (const key of Object.keys(update.$unset ?? {})) delete row[key]
      await hook?.(name, 'updated', row)
      return { acknowledged: true, matchedCount: 1 }
    })
    jest.spyOn(collection, 'deleteMany').mockImplementation(async filter => {
      await hook?.(name, 'delete', filter ?? {})
      const matches = [...rows.values()].filter(row => match(row, filter ?? {}))
      for (const row of matches) rows.delete(String(row._id))
      return { acknowledged: true, deletedCount: matches.length }
    })
    return collection
  })
  return { db, tables, setHook: (value: typeof hook) => { hook = value } }
}
export type RedemptionDatabase = Awaited<ReturnType<typeof redemptionDatabase>>
