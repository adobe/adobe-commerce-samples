import type { DbClient } from '@adobe/aio-lib-db'
import { AppError } from '../../errors'
import { snapshotSchema, type Snapshot } from '../../types/rules'
import { findDocument } from '../documents'
import { assertDocumentSize } from '../document-size'

interface PublicationDocument { _id: string; snapshot: Snapshot }

export async function saveImmutablePublication(db: DbClient, snapshot: Snapshot): Promise<void> {
  const canonical = snapshotSchema.parse(snapshot)
  assertDocumentSize('This publication', canonical)
  const inserted = await db.collection<PublicationDocument>('snapshots').insertOne({ _id: canonical.revision, snapshot: canonical })
  if (inserted.acknowledged !== true) throw new AppError('PUBLICATION_NOT_ACKNOWLEDGED', 'Immutable publication was not acknowledged.', { retryable: true })
}

export async function savePublication(db: DbClient, snapshot: Snapshot): Promise<void> {
  const canonical = snapshotSchema.parse(snapshot)
  await saveImmutablePublication(db, canonical)
  const updated = await db.collection<PublicationDocument>('business_config').replaceOne(
    { _id: `current:${canonical.store_id}` }, { _id: `current:${canonical.store_id}`, snapshot: canonical }, { upsert: true }
  )
  if (updated.acknowledged !== true) throw new AppError('PUBLICATION_POINTER_NOT_ACKNOWLEDGED', 'Current publication pointer was not acknowledged; the immutable revision remains available.', { retryable: true })
}

export async function readPublication(db: DbClient, revision: string): Promise<Snapshot> {
  const document = await findDocument(db.collection<PublicationDocument>('snapshots'), { _id: revision })
  if (!document) throw new AppError('PUBLICATION_NOT_FOUND', 'Publication not found', { status: 404 })
  const snapshot = snapshotSchema.parse(document.snapshot)
  if (snapshot.revision !== revision) throw new AppError('PUBLICATION_REVISION_MISMATCH', 'Publication revision does not match the requested revision')
  return snapshot
}
