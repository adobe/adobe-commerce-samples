import { randomUUID } from 'node:crypto'
import { AppError } from '../../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import { findDocument } from '../documents'
import { managementCollection, assertEditable, type ManagementDocument } from './management'
import { ManagementError } from '../../runtime/management-error'
import { emptyPresentation, presentationStateSchema, type PresentationRequest, type PresentationState } from '../../types/presentation'

interface PresentationRevision {
  _id: string
  presentation: PresentationState
  updatedBy: string
}

function checkedPresentation(storeId: number, value: PresentationState | undefined): PresentationState {
  const parsed = presentationStateSchema.safeParse(value === undefined ? emptyPresentation(storeId) : value)
  if (!parsed.success) throw new AppError('PRESENTATION_RECORD_INVALID')
  const result = parsed.data
  if (result.storeId !== storeId) throw new AppError('PRESENTATION_STORE_MISMATCH')
  return result
}

export async function readPromotionPresentation(
  db: DbClient, storeId: number, revision?: string
): Promise<PresentationState> {
  if (revision !== undefined) {
    const stored = await findDocument(db.collection<PresentationRevision>('promotion_presentation_revisions'), {
      _id: `${storeId}:${revision}`
    })
    if (!stored) throw new ManagementError(404, 'Presentation revision not found.')
    const result = checkedPresentation(storeId, stored.presentation)
    if (result.revision !== revision) throw new AppError('PRESENTATION_REVISION_MISMATCH')
    return result
  }
  const document = await findDocument(managementCollection(db), { _id: `store:${storeId}` }, {
    projection: { presentation: 1 }
  })
  return checkedPresentation(storeId, document?.presentation)
}

export async function savePromotionPresentation(
  db: DbClient, storeId: number, document: ManagementDocument, user: string,
  request: Extract<PresentationRequest, { operation: 'savePromotionPresentation' }>
): Promise<PresentationState> {
  if (document._id !== `store:${storeId}`) throw new AppError('PRESENTATION_STORE_MISMATCH')
  assertEditable(document, document.version)
  const current = checkedPresentation(storeId, document.presentation)
  if (current.version !== request.version) throw new ManagementError(409, 'Presentation changed. Reload before saving.')
  const ids = new Set([...document.rules, ...document.offers ?? [], ...document.promotionProfile?.promotions ?? []].map(value => value.id))
  if (request.promotions.some(value => !ids.has(value.promotionId))) {
    throw new ManagementError(409, 'Presentation must reference a saved promotion in this store.')
  }
  const next = presentationStateSchema.parse({
    schemaVersion: 1, storeId, version: current.version + 1,
    revision: randomUUID(), updatedAt: new Date().toISOString(),
    settings: request.settings, promotions: request.promotions
  })
  const inserted = await db.collection<PresentationRevision>('promotion_presentation_revisions').insertOne({
    _id: `${storeId}:${next.revision}`, presentation: next, updatedBy: user
  })
  if (inserted.acknowledged !== true) throw new AppError('PRESENTATION_REVISION_NOT_ACKNOWLEDGED')
  const updated = await managementCollection(db).findOneAndUpdate(
    { _id: document._id, version: document.version },
    { $set: { presentation: next, updatedAt: next.updatedAt!, updatedBy: user }, $inc: { version: 1 } },
    { returnDocument: 'after' }
  )
  if (!updated) throw new ManagementError(409, 'Workspace changed. Reload before saving; this presentation was not activated.')
  return next
}
