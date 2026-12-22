import { createOrderPublicationLoader } from '../src/coupons/publication'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'
import { now, snapshot } from './fixtures'

let fixture: RedemptionDatabase
const params = { AIO_RUNTIME_NAMESPACE: 'unit-test', COMMERCE_STORE_ID: '1' }
beforeEach(async () => {
  fixture = await redemptionDatabase()
  jest.spyOn(Date, 'now').mockReturnValue(now)
  await fixture.db.collection('promotion_workspaces').insertOne({ _id: 'store:1', liveRevision: 'test-revision' })
  await fixture.db.collection('snapshots').insertOne({ _id: 'test-revision', snapshot: snapshot() })
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })

test('warm guards re-read the live pointer but reuse only the exact immutable revision', async () => {
  const load = createOrderPublicationLoader()
  const reads: string[] = []
  fixture.setHook(async (collection, operation) => { if (operation === 'read') reads.push(collection) })
  const first = await load(fixture.db, params)
  expect(await load(fixture.db, params)).toBe(first)
  expect(reads).toEqual(['promotion_workspaces', 'snapshots', 'promotion_workspaces'])
  fixture.tables.get('promotion_workspaces')!.get('store:1')!.liveRevision = 'new-revision'
  await fixture.db.collection('snapshots').insertOne({ _id: 'new-revision', snapshot: snapshot({ revision: 'new-revision' }) })
  expect((await load(fixture.db, params)).data.revision).toBe('new-revision')
  expect(reads.slice(-2)).toEqual(['promotion_workspaces', 'snapshots'])
})
test('missing or unavailable live pointers never fall back to a previously cached publication', async () => {
  const load = createOrderPublicationLoader()
  await load(fixture.db, params)
  fixture.tables.get('promotion_workspaces')!.clear()
  await expect(load(fixture.db, params)).rejects.toThrow('COUPON_MANAGED_PUBLICATION_REQUIRED')
  fixture.setHook(async (collection, operation) => {
    if (collection === 'promotion_workspaces' && operation === 'read') throw new Error('DATABASE_UNAVAILABLE')
  })
  await expect(load(fixture.db, params)).rejects.toThrow('DATABASE_UNAVAILABLE')
})
test('failed revision loads are retryable and never reuse an older revision', async () => {
  const load = createOrderPublicationLoader()
  await load(fixture.db, params)
  fixture.tables.get('promotion_workspaces')!.get('store:1')!.liveRevision = 'new-revision'
  await expect(load(fixture.db, params)).rejects.toThrow('not found')
  await fixture.db.collection('snapshots').insertOne({ _id: 'new-revision', snapshot: snapshot({ revision: 'new-revision' }) })
  expect((await load(fixture.db, params)).data.revision).toBe('new-revision')
})
test('cached revisions are still checked for expiry on every request', async () => {
  const load = createOrderPublicationLoader()
  const value = await load(fixture.db, params)
  jest.mocked(Date.now).mockReturnValue(Date.parse(value.data.expires_at))
  await expect(load(fixture.db, params)).rejects.toThrow('SNAPSHOT_EXPIRED')
})
test('tenant/store mismatches and invalid deployment configuration are rejected', async () => {
  const load = createOrderPublicationLoader()
  await expect(load(fixture.db, { ...params, COMMERCE_STORE_ID: 'bad' })).rejects.toThrow('DEPLOYMENT_STORE_NOT_CONFIGURED')
  const row = fixture.tables.get('snapshots')!.get('test-revision')!
  row.snapshot = snapshot({ store_id: 2 })
  await expect(load(fixture.db, params)).rejects.toThrow('STORE_MISMATCH')
})
test('concurrent guards share one immutable revision fetch, never one live-pointer check', async () => {
  const load = createOrderPublicationLoader()
  let immutableReads = 0
  let pointers = 0
  fixture.setHook(async (collection, operation) => {
    if (operation !== 'read') return
    if (collection === 'snapshots') immutableReads++
    if (collection === 'promotion_workspaces') pointers++
  })
  const values = await Promise.all(Array.from({ length: 10 }, () => load(fixture.db, params)))
  expect(new Set(values).size).toBe(1)
  expect(immutableReads).toBe(1)
  expect(pointers).toBe(10)
})
