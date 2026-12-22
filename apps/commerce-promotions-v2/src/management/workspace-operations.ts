import { randomUUID } from 'node:crypto'
import { AppError, errorLogFields } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import { findDocument, normalizeDocument } from '../db/documents'
import { currentPublication, managementCollection, workspace, assertEditable, setupFingerprint, REMOVED_WORKSPACE_FIELDS, type ManagementDocument } from '../db/repositories/management'
import { savePublication, saveImmutablePublication } from '../db/repositories/publications'
import { prepareAutomaticPublication, storeCodes, storefrontBinding } from '../db/automatic-publication'
import { managerStateSchema, rolloutInProgress, type ManagementRequest, type Rollout } from '../types/management'
import { publicationSchema } from '../types/publication'
import { snapshotSchema, type Snapshot } from '../types/rules'
import { ManagementError, type ManagerIdentity } from '../runtime/management-auth'
import type { RuntimeParams } from '../types/webhooks'
import { commerceCatalogConnection } from '../runtime/commerce-data'
import { removedOfferType, pricingOffersSchema } from '../types/offers'
import { couponCheckoutStatus } from '../coupons/readiness'
import { resolveWorkspace, type WorkspaceView } from './workspace-view'
import { assertDocumentSize } from '../db/document-size'
import { FREE_SHIPPING_RULE_FORMAT, isFreeShipping, syncFreeShipping } from '../runtime/free-shipping'
import { approvalStates, canApprove, publishableRules, updateApprovalRequests } from './approvals'
import { valueFor } from '../utils'

type WorkspaceRequest = Extract<ManagementRequest, { operation: 'load' | 'save' | 'deploy' | 'approvePromotion' }>
interface Session { db: DbClient; params: RuntimeParams; user: ManagerIdentity; storeId: number }

export const rolloutConfigured = (params: RuntimeParams) =>
  typeof params.ROLLOUT_GITHUB_TOKEN === 'string' && !!params.ROLLOUT_GITHUB_TOKEN &&
  typeof params.ROLLOUT_GITHUB_REPOSITORY === 'string' && /^[\w.-]+\/[\w.-]+$/.test(params.ROLLOUT_GITHUB_REPOSITORY)

async function saveWorkspace(
  session: Session, document: ManagementDocument, version: number,
  data: Omit<WorkspaceView, 'config'> & Pick<Required<ManagementDocument>, 'config'> & Pick<ManagementDocument, 'approvals'>,
  published: Snapshot | null
): Promise<ManagementDocument> {
  const { db, params, user } = session
  // Callers that do not change approvals keep the saved ones.
  const { approvals = document.approvals ?? {}, ...workspaceData } = data
  // The workspace also keeps deployed copies of rules and offers.
  assertDocumentSize('This workspace', { ...document, ...workspaceData, approvals })
  const snapshot = await prepareAutomaticPublication({ ...document, ...workspaceData, approvals }, params, { published })
  if (snapshot) await saveImmutablePublication(db, snapshot)
  // The workspace CAS publishes the pointer only after the complete revision exists.
  const updated = normalizeDocument(await managementCollection(db).findOneAndUpdate(
    { _id: document._id, version },
    {
      $set: {
        ...workspaceData, approvals, updatedBy: user.id, updatedAt: new Date().toISOString(),
        ...(snapshot ? {
          currency: snapshot.base_currency_code,
          liveRevision: snapshot.revision, liveExpiresAt: snapshot.expires_at,
          deployedRules: snapshot.rules, deployedOffers: snapshot.offers,
          deployedSetupFingerprint: setupFingerprint(snapshot.config, snapshot.base_currency_code)
        } : {})
      },
      $inc: { version: 1 },
      $unset: { ...REMOVED_WORKSPACE_FIELDS, ...(snapshot ? { rollout: '' } : {}) }
    }, { returnDocument: 'after' }
  ))
  if (!updated) {
    throw new ManagementError(409, 'Workspace changed. Reload before saving; this publication was not activated.')
  }
  return updated
}

async function save(
  session: Session, document: ManagementDocument, baseline: Snapshot | null, request: Extract<WorkspaceRequest, { operation: 'save' }>
) {
  const view = resolveWorkspace(document, baseline)
  const offers = request.offers ?? view.offers
  const config = request.config ?? view.config
  const currency = request.currency ?? view.currency
  const approvals = updateApprovalRequests(document, request.rules, request.approvalRequests ?? {})
  const previousOffers = pricingOffersSchema.parse(view.offers)
  if (offers.some(offer => removedOfferType(offer.type) && (!previousOffers.some(previous => previous.id === offer.id && previous.type === offer.type)
    || JSON.stringify(offer) !== JSON.stringify(previousOffers.find(previous => previous.id === offer.id)) && offer.status !== 'ARCHIVED'))) {
    throw new ManagementError(400, 'Unit pricing, B2B contracts, fees, quantity safeguards and payment-terms rebate authoring is removed. Existing campaigns may only be archived.')
  }
  const ids = [...request.rules.map(rule => rule.id), ...offers.map(offer => offer.id)]
  if (new Set(ids).size !== ids.length) throw new ManagementError(400, 'Campaign IDs must be unique across all offer types.')
  const freeShipping = [...offers, ...previousOffers].some(isFreeShipping)
  if (freeShipping && !session.params.AIO_COMMERCE_AUTH_IMS_CLIENT_ID) {
    throw new ManagementError(503, 'Free shipping needs the Commerce association. Configure Commerce server credentials.')
  }
  const saved = await saveWorkspace(session, document, request.version, { rules: request.rules, offers, config, currency, approvals }, baseline)
  if (freeShipping) {
    try { return await mirrorFreeShipping(session, saved) }
    catch (error) {
      console.error(JSON.stringify({ event: 'free_shipping_sync_failed', ...errorLogFields(error) }))
      throw new ManagementError(502, 'Your changes were saved, but free shipping could not be updated in Commerce. It will finish the next time Promotions opens, or save again.')
    }
  }
  return saved
}

const freeShippingSyncKey = (document: ManagementDocument) => `${document.version}/${FREE_SHIPPING_RULE_FORMAT}`

/** Mirrors the workspace's free-shipping promotions to Commerce and records the version that was mirrored. */
async function mirrorFreeShipping(session: Session, document: ManagementDocument): Promise<ManagementDocument> {
  await syncFreeShipping(session.params, pricingOffersSchema.parse(document.offers ?? []))
  const synced = freeShippingSyncKey(document)
  await managementCollection(session.db).updateOne({ _id: document._id, version: document.version }, { $set: { freeShippingSynced: synced } })
  return { ...document, freeShippingSynced: synced }
}

/**
 * Finishes a free-shipping sync that a save could not complete (Commerce unavailable, or saved by an older
 * deployment). Best effort: the admin still loads if Commerce is down.
 */
async function finishFreeShippingSync(session: Session, document: ManagementDocument): Promise<ManagementDocument> {
  if (document.freeShippingSynced === freeShippingSyncKey(document) || !session.params.AIO_COMMERCE_AUTH_IMS_CLIENT_ID
    || !(document.offers ?? []).some(offer => offer.type === 'FREE_SHIPPING')) return document
  try { return await mirrorFreeShipping(session, document) }
  catch (error) {
    console.warn(JSON.stringify({ event: 'free_shipping_sync_pending', ...errorLogFields(error) }))
    return document
  }
}

async function deploy(
  session: Session, document: ManagementDocument, baseline: Snapshot | null, request: Extract<WorkspaceRequest, { operation: 'deploy' }>
) {
  const { db, params, user, storeId } = session
  const collection = managementCollection(db)
  if (!rolloutConfigured(params)) throw new ManagementError(503, 'Configure the GitHub rollout repository and token before deploying.')
  const view = resolveWorkspace(document, baseline)
  const rules = publishableRules(document)
  let storefront = baseline?.storefront
  if (params.AIO_COMMERCE_AUTH_IMS_CLIENT_ID) {
    const connection = await commerceCatalogConnection(params)
    if ((document.currency ?? baseline?.base_currency_code) !== connection.currency) {
      throw new ManagementError(409, 'Workspace currency differs from the associated Commerce store. Review the monetary settings before deployment.')
    }
    storefront = storefrontBinding(connection)
  } else if (rules.some(rule => rule.category_ids?.length || rule.customer_ids?.length)) {
    throw new ManagementError(503, 'REST-targeted promotions require configured Commerce server credentials and association before deployment.')
  }
  const source = publicationSchema.parse({
    store_id: storeId, base_currency_code: view.currency, config: view.config,
    rules, offers: view.offers, ...(storefront ? { storefront } : {}),
    ...(document.promotionProfile ? { promotion_profile: document.promotionProfile } : {}),
    use_app_management_config: false, expires_at: request.expiresAt
  })
  if (Date.parse(request.expiresAt) <= Date.now()) throw new ManagementError(400, 'Snapshot expiry must be in the future.')
  const { use_app_management_config: _useConfig, ...snapshotSource } = source
  const snapshot = snapshotSchema.parse({
    ...snapshotSource,
    revision: `${Date.now()}-${randomUUID()}`, published_at: new Date().toISOString()
  })
  const rollout: Rollout = {
    id: randomUUID(), revision: snapshot.revision, status: 'QUEUED',
    requestedAt: new Date().toISOString(), requestedBy: user.id,
    runUrl: `https://github.com/${params.ROLLOUT_GITHUB_REPOSITORY}/actions`
  }
  const claimed = await collection.findOneAndUpdate(
    { _id: document._id, version: request.version },
    { $set: { rollout }, $inc: { version: 1 } }, { returnDocument: 'after' }
  )
  if (!claimed) throw new ManagementError(409, 'Workspace changed. Reload before deploying.')
  try {
    await savePublication(db, snapshot)
  } catch (error) {
    await collection.updateOne({ _id: claimed._id, 'rollout.id': rollout.id }, { $set: {
      'rollout.status': 'FAILED', 'rollout.message': 'Publication failed. Inspect the database before retrying.',
      'rollout.finishedAt': new Date().toISOString()
    } })
    throw error
  }
  let dispatched: Response
  try {
    dispatched = await fetch(`https://api.github.com/repos/${params.ROLLOUT_GITHUB_REPOSITORY}/dispatches`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `Bearer ${params.ROLLOUT_GITHUB_TOKEN}`, Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify({
        event_type: 'promotions-rollout',
        client_payload: { rollout_id: rollout.id, revision: rollout.revision, store_id: storeId }
      })
    })
  } catch {
    await collection.updateOne({ _id: claimed._id, 'rollout.id': rollout.id, 'rollout.status': 'QUEUED' }, { $set: {
      'rollout.status': 'DISPATCH_UNKNOWN',
      'rollout.message': 'GitHub dispatch could not be confirmed. Check Actions before retrying; edits are locked.'
    } })
    throw new ManagementError(503, 'Deployment dispatch is uncertain. Reload status and check GitHub Actions; do not retry blindly.')
  }
  if (!dispatched.ok) {
    const uncertain = dispatched.status >= 500 || dispatched.status === 408
    await collection.updateOne({ _id: claimed._id, 'rollout.id': rollout.id, 'rollout.status': 'QUEUED' }, { $set: {
      'rollout.status': uncertain ? 'DISPATCH_UNKNOWN' : 'FAILED',
      'rollout.message': `GitHub returned HTTP ${dispatched.status}. ${uncertain ? 'Check Actions before retrying; edits are locked.' : 'Check runner configuration.'}`,
      ...(!uncertain ? { 'rollout.finishedAt': new Date().toISOString() } : {})
    } })
    throw new ManagementError(503, `GitHub returned HTTP ${dispatched.status}. ${uncertain ? 'Dispatch is uncertain; check Actions before retrying.' : 'No deployment was confirmed.'}`)
  }
  const latest = await findDocument(collection, { _id: claimed._id })
  if (!latest) throw new AppError('WORKSPACE_MISSING_AFTER_DISPATCH', 'Workspace disappeared after dispatch')
  return { ...latest, approvals: document.approvals }
}

export const STORE_MAP_REFRESH_MS = 5 * 60_000

/**
 * Records the store's Catalog Service codes and the instance's store views (websites, stores, store views and
 * their currencies), refreshing the map at most every few minutes. When Commerce's stores changed, the live
 * publication is rebuilt so checkout scopes promotions with the new map. Best effort: a Commerce outage must
 * not block the admin.
 */
async function recordStores(session: Session, document: ManagementDocument, baseline: Snapshot | null): Promise<ManagementDocument> {
  if (!session.params.AIO_COMMERCE_AUTH_IMS_CLIENT_ID) return document
  const checked = document.storesCheckedAt ? Date.parse(document.storesCheckedAt) : NaN
  if (document.storefront && document.stores && Date.now() - checked < STORE_MAP_REFRESH_MS) return document
  try {
    const connection = await commerceCatalogConnection(session.params)
    const storefront = document.storefront ?? storeCodes(connection)
    const changed = JSON.stringify(document.stores) !== JSON.stringify(connection.stores)
    const storesCheckedAt = new Date().toISOString()
    await managementCollection(session.db).updateOne({ _id: document._id },
      { $set: { storefront, stores: connection.stores, storesCheckedAt } })
    const updated = { ...document, storefront, stores: connection.stores, storesCheckedAt }
    if (!changed || !document.liveRevision || rolloutInProgress(document.rollout)) return updated
    const view = resolveWorkspace(updated, baseline)
    return await saveWorkspace(session, updated, updated.version,
      { rules: updated.rules, offers: view.offers, config: view.config, currency: view.currency }, baseline)
  } catch (error) {
    console.warn(JSON.stringify({ event: 'store_map_unrecorded', ...errorLogFields(error) }))
    return document
  }
}

/** Handles load/save/deploy and returns the resulting manager state. */
export async function runWorkspaceOperation(session: Session, request: WorkspaceRequest) {
  const { db, params, user, storeId } = session
  let baseline = await currentPublication(db, storeId)
  let document = await workspace(db, storeId)
  const recorded = await recordStores(session, document, baseline)
  if (recorded.liveRevision !== document.liveRevision) baseline = await currentPublication(db, storeId)
  document = recorded
  if (request.operation === 'load') document = await finishFreeShippingSync(session, document)
  if (request.operation !== 'load') assertEditable(document, request.version)
  if (request.operation === 'save') document = await save(session, document, baseline, request)
  if (request.operation === 'approvePromotion') {
    const rule = document.rules.find(rule => rule.id === request.promotionId)
    const approval = valueFor(document.approvals, request.promotionId)
    if (!rule || !approval || !user.email || !canApprove(rule, approval, user.email)) {
      throw new ManagementError(403, 'Only a requested approver with a pending request can approve this promotion. Reload its status.')
    }
    const view = resolveWorkspace(document, baseline)
    document = await saveWorkspace(session, document, request.version, {
      ...view, approvals: { ...document.approvals, [rule.id]: {
        ...approval, approved: true, approvedBy: user.name ?? user.email, approvedAt: new Date().toISOString()
      } }
    }, baseline)
  }
  if (request.operation === 'deploy') document = await deploy(session, document, baseline, request)
  const view = resolveWorkspace(document, baseline)
  const approvals = approvalStates(document, user.email)
  return managerStateSchema.parse({
    couponCheckout: await couponCheckoutStatus(db, params),
    version: document.version, rules: document.rules, approvals, storeId,
    offers: view.offers, config: view.config, currency: view.currency,
    baselineRevision: baseline?.revision ?? null, liveRevision: document.liveRevision ?? null,
    liveExpiresAt: document.liveExpiresAt ?? null,
    deployedRules: document.deployedRules ?? [], rollout: document.rollout ?? null,
    deployedOffers: document.deployedOffers ?? [], deployedSetupFingerprint: document.deployedSetupFingerprint ?? null,
    setupFingerprint: setupFingerprint(view.config, view.currency),
    stores: document.stores ?? baseline?.stores ?? [],
    rolloutConfigured: rolloutConfigured(params), updatedAt: document.updatedAt
  })
}
