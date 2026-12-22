import type { DbClient } from '@adobe/aio-lib-db'
import { AppError } from '../../errors'
import type { Rule, Snapshot } from '../../types/rules'
import type { PricingOffer } from '../../types/offers'
import type { BusinessConfig } from '../../types/config'
import { createHash } from 'node:crypto'
import { snapshotSchema } from '../../types/rules'
import type { Rollout } from '../../types/management'
import { rolloutInProgress } from '../../types/management'
import { ManagementError } from '../../runtime/management-error'
import { findDocument } from '../documents'
import { readPublication } from './publications'
import type { PresentationState } from '../../types/presentation'
import type { PromotionProfile } from '../../promotion-engine/types'
import type { StoreCodes } from '../../types/storefront'
import type { StoreView } from '../../types/scope'
import type { PromotionApprovals } from '../../types/approvals'

export interface ManagementDocument {
  _id: string
  version: number
  rules: Rule[]
  /** Approval requests keyed by promotion ID, saved with the rules they gate. */
  approvals?: PromotionApprovals
  offers?: PricingOffer[]
  config?: BusinessConfig
  currency?: string
  updatedAt: string
  updatedBy: string
  rollout?: Rollout
  liveRevision?: string
  liveExpiresAt?: string
  deployedRules?: Rule[]
  deployedOffers?: PricingOffer[]
  deployedSetupFingerprint?: string
  presentation?: PresentationState
  promotionProfile?: PromotionProfile
  promotionProfileRevision?: string
  /** Store codes for Catalog Service, recorded by the admin; fills publications made without them. */
  storefront?: StoreCodes
  /** `<workspace version>/<rule format>` whose free-shipping promotions were last mirrored to Commerce. */
  freeShippingSynced?: string
  /** Every store view of the instance, refreshed from Commerce when the admin loads. */
  stores?: StoreView[]
  storesCheckedAt?: string
}

export const managementCollection = (db: DbClient) => db.collection<ManagementDocument>('promotion_workspaces')
export const setupFingerprint = (config: BusinessConfig, currency: string) =>
  createHash('sha256').update(JSON.stringify({ config, currency })).digest('hex')

/** Workspace fields from when the app stored a product catalog and B2B contract prices; removed on the next save. */
export const REMOVED_WORKSPACE_FIELDS = { catalog: '', contracts: '' } as const

const publicationPointer = (db: DbClient, storeId: number) =>
  findDocument(managementCollection(db), { _id: `store:${storeId}` }, { projection: { liveRevision: 1, storefront: 1 } })

/** The store map recorded on the workspace by the admin; empty before the first load with the association. */
export async function workspaceStores(db: DbClient, storeId: number): Promise<StoreView[]> {
  return (await findDocument(managementCollection(db), { _id: `store:${storeId}` }, { projection: { stores: 1 } }))?.stores ?? []
}

export async function currentPublicationRevision(db: DbClient, storeId: number): Promise<string | null> {
  return (await publicationPointer(db, storeId))?.liveRevision ?? null
}

/**
 * Adds the workspace's store codes to a publication recorded without them. A reused previous publication
 * already carries them, so it is returned unchanged and its cached compilation stays valid.
 */
function withStoreCodes(snapshot: Snapshot, codes: StoreCodes | undefined): Snapshot {
  return snapshot.storefront || !codes ? snapshot : { ...snapshot, storefront: codes }
}

export async function currentPublication(db: DbClient, storeId: number, previous?: Snapshot): Promise<Snapshot | null> {
  const pointer = await publicationPointer(db, storeId)
  const revision = pointer?.liveRevision
  let snapshot: Snapshot
  if (revision) {
    snapshot = previous?.revision === revision ? previous : await readPublication(db, revision)
  } else {
    const current = await findDocument(db.collection<{ _id: string; snapshot: Snapshot }>('business_config'),
      { _id: `current:${storeId}` })
    if (!current) return null
    snapshot = snapshotSchema.parse(current.snapshot)
  }
  if (snapshot.store_id !== storeId) throw new AppError('STORE_MISMATCH', 'Current publication belongs to another store')
  return withStoreCodes(snapshot, pointer?.storefront)
}

export async function workspace(db: DbClient, storeId: number): Promise<ManagementDocument> {
  const collection = managementCollection(db)
  const id = `store:${storeId}`
  const existing = await findDocument(collection, { _id: id })
  if (existing) return existing
  const baseline = await currentPublication(db, storeId)
  await collection.updateOne({ _id: id }, { $setOnInsert: {
    version: 0, rules: baseline?.rules ?? [], offers: baseline?.offers ?? [],
    ...(baseline ? {
      config: baseline.config, currency: baseline.base_currency_code,
      ...(baseline.promotion_profile ? { promotionProfile: baseline.promotion_profile } : {})
    } : {}),
    updatedAt: new Date().toISOString(), updatedBy: 'initial-import'
  } }, { upsert: true })
  const created = await findDocument(collection, { _id: id })
  if (!created) throw new AppError('WORKSPACE_INIT_FAILED', 'Workspace initialization failed', { retryable: true })
  return created
}

export function assertEditable(document: ManagementDocument, version: number) {
  if (document.version !== version) throw new ManagementError(409, 'Another user changed this workspace. Reload before saving.')
  if (rolloutInProgress(document.rollout)) throw new ManagementError(409, 'A rollout is pending. Wait for it to finish before changing promotions.')
}
