import { snapshot } from './fixtures'
import { AppError } from '../src/errors'
import type { Snapshot } from '../src/types/rules'
import { redemptionDatabase } from './redemption-fixture'

jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
const { connectDatabase }: typeof import('../src/db/connection-pool') = require('../src/db/connection-pool')
const { createPublishedSnapshotLoader, PUBLICATION_REFRESH_MS, PUBLICATION_READ_TIMEOUT_MS, PUBLICATION_MAX_STALE_MS }:
  typeof import('../src/cache/published-cache') = require('../src/cache/published-cache')

const params = { AIO_RUNTIME_NAMESPACE: 'workspace', COMMERCE_STORE_ID: '1' }
// Lets a background refresh started by the previous request settle.
const settle = () => jest.advanceTimersByTimeAsync(0)
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.useFakeTimers()
  jest.setSystemTime(new Date('2030-01-15T12:00:00Z'))
})
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks() })

test('a cold container loads the current publication and cached requests avoid storage reads', async () => {
  const load = jest.fn().mockResolvedValue(snapshot())
  const read = createPublishedSnapshotLoader(load)
  expect((await read(params)).data.revision).toBe('test-revision')
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS - 1)
  await read(params)
  expect(load).toHaveBeenCalledTimes(1)
  load.mockResolvedValue(snapshot({ revision: 'saved-without-redeployment' }))
  await jest.advanceTimersByTimeAsync(1)
  // The due refresh runs in the background; the next request sees the new revision.
  expect((await read(params)).data.revision).toBe('test-revision')
  await settle()
  expect((await read(params)).data.revision).toBe('saved-without-redeployment')
  expect(load).toHaveBeenCalledTimes(2)
})

test('concurrent cold requests share one publication read', async () => {
  let resolve!: (value: Snapshot) => void
  const load = jest.fn(() => new Promise<Snapshot>(done => { resolve = done }))
  const read = createPublishedSnapshotLoader(load)
  const first = read(params)
  const second = read(params)
  resolve(snapshot())
  expect(await first).toBe(await second)
  expect(load).toHaveBeenCalledTimes(1)
})

test('a transient refresh failure keeps serving the last good publication until the staleness bound', async () => {
  const load = jest.fn().mockResolvedValueOnce(snapshot()).mockRejectedValue(new Error('Database unavailable'))
  const read = createPublishedSnapshotLoader(load)
  await read(params)
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  expect((await read(params)).data.revision).toBe('test-revision')
  await settle()
  expect((await read(params)).data.revision).toBe('test-revision')
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"servingStale":true'))
  await jest.advanceTimersByTimeAsync(PUBLICATION_MAX_STALE_MS - PUBLICATION_REFRESH_MS)
  await expect(read(params)).rejects.toThrow('Database unavailable')
  load.mockResolvedValue(snapshot({ revision: 'recovered' }))
  expect((await read(params)).data.revision).toBe('recovered')
})

test('an authoritative withdrawal stops pricing at once instead of serving stale data', async () => {
  const load = jest.fn().mockResolvedValueOnce(snapshot()).mockRejectedValue(new AppError('SNAPSHOT_UNAVAILABLE'))
  const read = createPublishedSnapshotLoader(load)
  await read(params)
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  await read(params)
  await settle()
  await expect(read(params)).rejects.toThrow('SNAPSHOT_UNAVAILABLE')
})

test('a refreshed publication for another store stops serving the cached one', async () => {
  const load = jest.fn().mockResolvedValueOnce(snapshot()).mockResolvedValue(snapshot({ store_id: 2 }))
  const read = createPublishedSnapshotLoader(load)
  await read(params)
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  await read(params)
  await settle()
  await expect(read(params)).rejects.toThrow()
  expect(load).toHaveBeenCalledTimes(3)
})

test('a hung read is bounded and subsequent requests share the existing in-flight read', async () => {
  let resolve!: (value: Snapshot) => void
  const load = jest.fn(() => new Promise<Snapshot>(done => { resolve = done }))
  const read = createPublishedSnapshotLoader(load)
  const first = expect(read(params)).rejects.toThrow('PUBLICATION_READ_TIMEOUT')
  await jest.advanceTimersByTimeAsync(PUBLICATION_READ_TIMEOUT_MS)
  await first
  const next = read(params)
  expect(load).toHaveBeenCalledTimes(1)
  resolve(snapshot())
  expect((await next).data.revision).toBe('test-revision')
})

test('expiry is enforced even inside the cache refresh interval', async () => {
  const read = createPublishedSnapshotLoader(async () => snapshot({ expires_at: new Date(Date.now() + 1000).toISOString() }))
  await read(params)
  await jest.advanceTimersByTimeAsync(1000)
  await expect(read(params)).rejects.toThrow('SNAPSHOT_EXPIRED')
})

test('wrong-store publications are rejected and namespaces do not share caches', async () => {
  const load = jest.fn().mockResolvedValue(snapshot())
  const read = createPublishedSnapshotLoader(load)
  await read(params)
  await read({ ...params, AIO_RUNTIME_NAMESPACE: 'other-workspace' })
  expect(load).toHaveBeenCalledTimes(2)
  await expect(read({ ...params, COMMERCE_STORE_ID: '2' })).rejects.toThrow('STORE_MISMATCH')
})

test('refreshes re-read the live pointer but reuse an unchanged immutable publication and compilation', async () => {
  const fixture = await redemptionDatabase()
  jest.mocked(connectDatabase).mockResolvedValue(fixture.db)
  await fixture.db.collection('promotion_workspaces').insertOne({ _id: 'store:1', liveRevision: 'test-revision' })
  await fixture.db.collection('snapshots').insertOne({ _id: 'test-revision', snapshot: snapshot() })
  const reads: string[] = []
  fixture.setHook(async (collection, operation) => { if (operation === 'read') reads.push(collection) })
  const read = createPublishedSnapshotLoader()
  const first = await read(params)
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  expect(await read(params)).toBe(first)
  await settle()
  expect(await read(params)).toBe(first)
  expect(reads).toEqual(['promotion_workspaces', 'snapshots', 'promotion_workspaces'])

  fixture.tables.get('promotion_workspaces')!.get('store:1')!.liveRevision = 'new-revision'
  await fixture.db.collection('snapshots').insertOne({ _id: 'new-revision', snapshot: snapshot({ revision: 'new-revision' }) })
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  await read(params)
  await settle()
  expect((await read(params)).data.revision).toBe('new-revision')
  expect(reads.slice(-2)).toEqual(['promotion_workspaces', 'snapshots'])

  fixture.tables.get('promotion_workspaces')!.clear()
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  await read(params)
  await settle()
  await expect(read(params)).rejects.toThrow('SNAPSHOT_UNAVAILABLE')
})

test('legacy publications are reloaded even when their revision string is unchanged', async () => {
  const fixture = await redemptionDatabase()
  jest.mocked(connectDatabase).mockResolvedValue(fixture.db)
  await fixture.db.collection('business_config').insertOne({ _id: 'current:1', snapshot: snapshot() })
  const read = createPublishedSnapshotLoader()
  const first = await read(params)
  fixture.tables.get('business_config')!.get('current:1')!.snapshot = snapshot({ base_currency_code: 'CAD' })
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  await read(params)
  await settle()
  const refreshed = await read(params)
  expect(refreshed).not.toBe(first)
  expect(refreshed.data.base_currency_code).toBe('CAD')
})

test('live-pointer storage failures serve the cached publication but never past its expiry', async () => {
  const fixture = await redemptionDatabase()
  jest.mocked(connectDatabase).mockResolvedValue(fixture.db)
  await fixture.db.collection('promotion_workspaces').insertOne({ _id: 'store:1', liveRevision: 'test-revision' })
  await fixture.db.collection('snapshots').insertOne({
    _id: 'test-revision', snapshot: snapshot({ expires_at: new Date(Date.now() + PUBLICATION_REFRESH_MS * 3).toISOString() })
  })
  const read = createPublishedSnapshotLoader()
  await read(params)
  fixture.setHook(async (collection, operation) => {
    if (collection === 'promotion_workspaces' && operation === 'read') throw new Error('DATABASE_UNAVAILABLE')
  })
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS)
  expect((await read(params)).data.revision).toBe('test-revision')
  await settle()
  expect((await read(params)).data.revision).toBe('test-revision')
  await jest.advanceTimersByTimeAsync(PUBLICATION_REFRESH_MS * 2)
  await expect(read(params)).rejects.toThrow('SNAPSHOT_EXPIRED')
})
