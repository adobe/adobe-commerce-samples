import type { DbClient, DbCollection } from '@adobe/aio-lib-db'
import { testDatabase } from './database-fixture'
import { promotionProfileSchema } from '../src/promotion-engine/types'
import { snapshot } from './fixtures'
import type { ManagementDocument } from '../src/db/repositories/management'

jest.mock('../src/db/automatic-publication', () => ({ prepareAutomaticPublication: jest.fn() }))
jest.mock('../src/db/repositories/management', () => ({
  ...jest.requireActual('../src/db/repositories/management'),
  workspace: jest.fn(), currentPublication: jest.fn()
}))
const { managePromotionProfile }: typeof import('../src/promotion-engine/profile-store') = require('../src/promotion-engine/profile-store')
const management = jest.mocked(require('../src/db/repositories/management') as typeof import('../src/db/repositories/management'))
const prepare = jest.mocked(require('../src/db/automatic-publication') as typeof import('../src/db/automatic-publication')).prepareAutomaticPublication
const profile = promotionProfileSchema.parse({
  schemaVersion: 2, enabled: false, websiteId: 'main',
  websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }], promotions: []
})
const source = (): ManagementDocument => ({
  _id: 'store:1', version: 3, rules: [], currency: 'USD', updatedAt: '', updatedBy: 'test'
})
const request = () => ({ operation: 'savePromotionProfile', version: 3, profile })
let db: DbClient
let rejectRevision = false
let rejectPointer = false
const insert = jest.fn()
const update = jest.fn()

beforeEach(async () => {
  jest.clearAllMocks()
  db = await testDatabase()
  rejectRevision = false
  rejectPointer = false
  management.workspace.mockResolvedValue(source())
  management.currentPublication.mockResolvedValue(null)
  prepare.mockResolvedValue(null)
  const original = db.collection.bind(db)
  jest.spyOn(db, 'collection').mockImplementation(<T extends object>(name: string): DbCollection<T> => {
    const collection = original<T>(name)
    jest.spyOn(collection, 'insertOne').mockImplementation(async record => {
      insert(name, record)
      return { acknowledged: !rejectRevision }
    })
    jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(async (filter, patch) => {
      update(name, filter, patch)
      return rejectPointer ? null : Object.assign({}, patch.$set) as T
    })
    return collection
  })
})
afterEach(async () => { await db.close(); jest.restoreAllMocks() })

test('Promotion Engine saves persist immutable profile and pricing revisions before the workspace CAS', async () => {
  const published = snapshot({ promotion_profile: profile })
  prepare.mockResolvedValue(published)
  const result = await managePromotionProfile(db, { COMMERCE_STORE_ID: '1' }, 'admin', request())
  expect(result).toMatchObject({ version: 4, profile, liveRevision: published.revision })
  expect(insert.mock.calls.map(call => call[0])).toEqual(['promotion_profile_revisions', 'snapshots'])
  expect(update).toHaveBeenCalledWith('promotion_workspaces', { _id: 'store:1', version: 3 }, expect.objectContaining({
    $set: expect.objectContaining({ promotionProfile: profile, liveRevision: published.revision }), $inc: { version: 1 }
  }))
  expect(insert.mock.invocationCallOrder[1]).toBeLessThan(update.mock.invocationCallOrder[0]!)
})

test('version conflicts and cross-store or currency mismatches cannot publish a promotion profile', async () => {
  await expect(managePromotionProfile(db, { COMMERCE_STORE_ID: '1' }, 'admin', { ...request(), version: 2 }))
    .rejects.toMatchObject({ status: 409 })
  await expect(managePromotionProfile(db, { COMMERCE_STORE_ID: '2' }, 'admin', request()))
    .rejects.toMatchObject({ status: 409 })
  management.workspace.mockResolvedValue({ ...source(), currency: 'EUR' })
  await expect(managePromotionProfile(db, { COMMERCE_STORE_ID: '1' }, 'admin', request()))
    .rejects.toMatchObject({ status: 409 })
  expect(insert).not.toHaveBeenCalled()
  expect(prepare).not.toHaveBeenCalled()
})

test('unacknowledged revisions and lost CAS races never report successful activation', async () => {
  rejectRevision = true
  await expect(managePromotionProfile(db, { COMMERCE_STORE_ID: '1' }, 'admin', request()))
    .rejects.toThrow('NOT_ACKNOWLEDGED')
  expect(update).not.toHaveBeenCalled()
  rejectRevision = false
  rejectPointer = true
  await expect(managePromotionProfile(db, { COMMERCE_STORE_ID: '1' }, 'admin', request()))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('not activated') })
})

test('saving a promotion profile retires stored-catalog workspace fields', async () => {
  await managePromotionProfile(db, { COMMERCE_STORE_ID: '1' }, 'admin', request())
  expect(update).toHaveBeenCalledWith('promotion_workspaces', { _id: 'store:1', version: 3 }, expect.objectContaining({
    $unset: { catalog: '', contracts: '' }
  }))
})

test('saved profile revisions are readable by revision id', async () => {
  const revision = '00000000-0000-4000-8000-000000000001'
  const previous = jest.mocked(db.collection).getMockImplementation()!
  jest.mocked(db.collection).mockImplementation(<T extends object>(name: string): DbCollection<T> => {
    const collection = previous(name) as unknown as DbCollection<T>
    jest.spyOn(collection, 'findOne').mockImplementation(async () => (name === 'promotion_profile_revisions'
      ? { _id: `1:${revision}`, storeId: 1, revision, profile, updatedAt: '', updatedBy: 'test' }
      : null) as never)
    return collection
  })
  await expect(managePromotionProfile(db, { COMMERCE_STORE_ID: '1' }, 'admin', { operation: 'promotionProfile', revision }))
    .resolves.toEqual({ storeId: 1, revision, profile })
})
