import type { DbClient, DbCollection } from '@adobe/aio-lib-db'
import { testDatabase } from './database-fixture'
import { emptyPresentation, presentationRequestSchema, type PresentationState } from '../src/types/presentation'
import type { ManagementDocument } from '../src/db/repositories/management'
import { rule } from './fixtures'

jest.mock('../src/db/documents', () => ({ findDocument: jest.fn() }))
const { readPromotionPresentation, savePromotionPresentation }:
  typeof import('../src/db/repositories/presentation') = require('../src/db/repositories/presentation')
const find = jest.mocked(require('../src/db/documents') as typeof import('../src/db/documents')).findDocument
const saveRequest = presentationRequestSchema.options[1].parse({
  operation: 'savePromotionPresentation', version: 0,
  settings: { timeZone: 'America/New_York', storeViews: {} },
  promotions: [{ promotionId: 'a', default: { label: 'Display label' }, storeViews: {}, canBeDisplayed: true }]
})
const document = (): ManagementDocument => ({
  _id: 'store:1', version: 3, rules: [rule()], updatedAt: new Date().toISOString(), updatedBy: 'test'
})
const stored = (): PresentationState => ({
  ...emptyPresentation(1), version: 1, revision: '6a48ebe4-ce9d-4c64-bec7-270318bd55db',
  updatedAt: '2026-11-16T12:00:00Z', settings: saveRequest.settings, promotions: saveRequest.promotions
})

let db: DbClient
let rejectRevision = false
let rejectPointer = false
const inserted = jest.fn()
const updated = jest.fn()
beforeEach(async () => {
  db = await testDatabase()
  rejectRevision = false
  rejectPointer = false
  const original = db.collection.bind(db)
  jest.spyOn(db, 'collection').mockImplementation(<T extends object>(name: string): DbCollection<T> => {
    const collection = original<T>(name)
    jest.spyOn(collection, 'insertOne').mockImplementation(async value => {
      inserted(name, value)
      return { acknowledged: !rejectRevision }
    })
    jest.spyOn(collection, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
      updated(name, filter, update)
      return rejectPointer ? null : Object.assign({}, update.$set) as T
    })
    return collection
  })
})
afterEach(async () => { await db.close(); jest.restoreAllMocks() })

test('metadata persists an immutable revision before activating a version-checked pointer, without changing rules', async () => {
  const workspace = document()
  const before = JSON.stringify(workspace)
  const result = await savePromotionPresentation(db, 1, workspace, 'admin', saveRequest)
  expect(result).toMatchObject({ version: 1, promotions: saveRequest.promotions, settings: saveRequest.settings })
  expect(inserted).toHaveBeenCalledWith('promotion_presentation_revisions', {
    _id: `1:${result.revision}`, presentation: result, updatedBy: 'admin'
  })
  expect(updated).toHaveBeenCalledWith('promotion_workspaces', { _id: 'store:1', version: 3 }, {
    $set: { presentation: result, updatedAt: result.updatedAt, updatedBy: 'admin' }, $inc: { version: 1 }
  })
  expect(inserted.mock.invocationCallOrder[0]).toBeLessThan(updated.mock.invocationCallOrder[0]!)
  expect(JSON.stringify(workspace)).toBe(before)
  expect(JSON.stringify(updated.mock.calls)).not.toContain('promotionHash')
})

test('stale metadata, rollout locks, unknown promotion IDs and wrong stores never write', async () => {
  await expect(savePromotionPresentation(db, 1, document(), 'admin', { ...saveRequest, version: 1 }))
    .rejects.toMatchObject({ status: 409 })
  await expect(savePromotionPresentation(db, 1, { ...document(), presentation: stored() }, 'admin', saveRequest))
    .rejects.toMatchObject({ status: 409 })
  await expect(savePromotionPresentation(db, 1, { ...document(), rules: [] }, 'admin', saveRequest))
    .rejects.toMatchObject({ status: 409 })
  await expect(savePromotionPresentation(db, 2, document(), 'admin', saveRequest)).rejects.toThrow('STORE_MISMATCH')
  await expect(savePromotionPresentation(db, 1, { ...document(), rollout: {
    id: 'r', revision: 'r', status: 'DISPATCH_UNKNOWN', requestedAt: '', requestedBy: ''
  } }, 'admin', saveRequest)).rejects.toMatchObject({ status: 409 })
  expect(inserted).not.toHaveBeenCalled()
  expect(updated).not.toHaveBeenCalled()
})

test('unacknowledged revisions and losing workspace races never report successful activation', async () => {
  rejectRevision = true
  await expect(savePromotionPresentation(db, 1, document(), 'admin', saveRequest)).rejects.toThrow('NOT_ACKNOWLEDGED')
  expect(updated).not.toHaveBeenCalled()
  rejectRevision = false
  rejectPointer = true
  await expect(savePromotionPresentation(db, 1, document(), 'admin', saveRequest))
    .rejects.toMatchObject({ status: 409, message: expect.stringContaining('not activated') })
})

test('reads are store-scoped, retain historical revisions and never hide database failures or corruption', async () => {
  find.mockResolvedValueOnce(null)
  expect(await readPromotionPresentation(db, 1)).toEqual(emptyPresentation(1))
  find.mockResolvedValueOnce({ presentation: stored() })
  expect(await readPromotionPresentation(db, 1)).toEqual(stored())
  expect(find.mock.calls[1]?.[1]).toEqual({ _id: 'store:1' })
  find.mockResolvedValueOnce({ presentation: stored() })
  expect(await readPromotionPresentation(db, 1, stored().revision!)).toEqual(stored())
  expect(find.mock.calls[2]?.[1]).toEqual({ _id: `1:${stored().revision}` })
  find.mockResolvedValueOnce(null)
  await expect(readPromotionPresentation(db, 2, stored().revision!)).rejects.toMatchObject({ status: 404 })
  find.mockResolvedValueOnce({ presentation: { ...stored(), storeId: 2 } })
  await expect(readPromotionPresentation(db, 1)).rejects.toThrow('STORE_MISMATCH')
  find.mockResolvedValueOnce({ presentation: { ...stored(), settings: null } })
  await expect(readPromotionPresentation(db, 1)).rejects.toThrow('RECORD_INVALID')
  find.mockRejectedValueOnce(new Error('DATABASE_UNAVAILABLE'))
  await expect(readPromotionPresentation(db, 1)).rejects.toThrow('DATABASE_UNAVAILABLE')
})
