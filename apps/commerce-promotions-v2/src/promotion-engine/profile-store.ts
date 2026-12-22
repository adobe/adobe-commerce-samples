import { randomUUID } from 'node:crypto'
import { AppError } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import * as z from 'zod'
import { promotionProfileSchema, type PromotionProfile } from './types'
import { assertEditable, currentPublication, managementCollection, workspace } from '../db/repositories/management'
import { saveImmutablePublication } from '../db/repositories/publications'
import { prepareAutomaticPublication } from '../db/automatic-publication'
import { setupFingerprint, REMOVED_WORKSPACE_FIELDS } from '../db/repositories/management'
import { resolveStorefront } from '../db/automatic-publication'
import { lookupNeeds } from '../cache/compile-snapshot'
import { lookupPreviewProducts } from '../runtime/product-lookup'
import { ManagementError } from '../runtime/management-error'
import type { RuntimeParams } from '../types/webhooks'
import { findDocument } from '../db/documents'
import { evaluatePromotions } from './engine'
import { moneyFor } from '../engine/money'
import { defaultConfig } from '../types/config'
import { promotionProfileRequestSchema } from '../types/promotion-engine-management'
import { removedOfferType } from '../types/offers'
import { rulesApprovedToRun } from '../management/approvals'
export { promotionProfileRequestSchema } from '../types/promotion-engine-management'

interface ProfileRevision {
  _id: string
  storeId: number
  revision: string
  profile: PromotionProfile
  updatedAt: string
  updatedBy: string
}

export async function managePromotionProfile(
  db: DbClient, params: RuntimeParams, user: string, raw: unknown
) {
  const request = promotionProfileRequestSchema.parse(raw)
  const storeId = z.coerce.number().int().positive().parse(params.COMMERCE_STORE_ID)
  if (request.operation === 'promotionProfile' && request.revision) {
    const key = { _id: `${storeId}:${request.revision}`, storeId }
    const saved = await findDocument(db.collection<ProfileRevision>('promotion_profile_revisions'), key)
    if (!saved) throw new ManagementError(404, 'Promotion profile revision not found.')
    if (saved.storeId !== storeId || saved.revision !== request.revision) throw new AppError('PROMOTION_PROFILE_REVISION_MISMATCH')
    const parsed = promotionProfileSchema.safeParse(saved.profile)
    if (!parsed.success) throw new AppError('PROMOTION_PROFILE_RECORD_INVALID')
    return { storeId, revision: saved.revision, profile: parsed.data }
  }
  const document = await workspace(db, storeId)
  if (request.operation === 'evaluatePromotions') {
    const profile = document.promotionProfile
    if (!profile) throw new ManagementError(409, 'Save a promotion profile before evaluating it.')
    const website = profile.websites.find(value => value.id === profile.websiteId)
    if (!website?.storeIds.includes(storeId)) throw new AppError('PROMOTION_PROFILE_STORE_MISMATCH')
    const config = document.config ?? defaultConfig
    const enabled = { ...profile, enabled: true }
    const live = await lookupPreviewProducts(
      await resolveStorefront(params, await currentPublication(db, storeId)),
      request.items.map(value => ({ sku: value.sku, ...(value.parentSku ? { parentSku: value.parentSku } : {}) })),
      lookupNeeds({ rules: document.rules, promotion_profile: enabled }), { customerGroup: request.customerGroup }
    )
    if (live.missing.length) {
      throw new ManagementError(409, `Commerce cannot price these SKUs as single products: ${live.missing.slice(0, 5).join(', ')}.`)
    }
    if (live.products.some(product => product.currency !== website.currency)) throw new AppError('PREVIEW_CURRENCY_MISMATCH')
    const products = new Map(live.products.map(product => [product.sku, product]))
    const money = moneyFor(website.currency)
    const started = performance.now()
    const result = evaluatePromotions(enabled, {
      websiteId: profile.websiteId, currency: website.currency, time: request.time ?? Date.now(),
      customerGroup: request.customerGroup, customerId: request.customerId, segmentIds: request.segmentIds,
      authorizedPromotionIds: new Set(request.authorizedPromotionIds), shippingMethods: request.shippingMethods,
      legacyRules: rulesApprovedToRun(document).map(rule => ({
        ...rule, stacking_mode: rule.stacking_mode ?? config.stacking_behavior.default_stacking_mode
      })),
      legacyOffers: (document.offers ?? []).filter(offer => !removedOfferType(offer.type)),
      checkBudget: () => { if (performance.now() - started > 1000) throw new ManagementError(503, 'Promotion Engine preview exceeded its execution budget.') },
      items: request.items.map(value => {
        const product = products.get(value.sku)!
        return {
          ...value, unitPrice: money.toMinor(product.price),
          categoryIds: [...product.categoryIds], attributes: { ...product.attributes }
        }
      })
    })
    return {
      version: 1, mode: 'PREVIEW', currency: website.currency, moneyUnit: 'MINOR_UNITS', minorUnitDigits: money.digits,
      reservesCoupons: false, updatesNativeCart: false,
      subtotal: result.subtotal, cartDiscount: result.cartDiscount,
      discount: result.discount, total: result.total,
      lines: [...result.lines.values()], shippingMethods: [...result.shippingMethods.values()],
      applied: result.applied.map(value => ({
        id: value.id, description: value.description, scope: value.scope, placement: value.placement, discount: value.discount,
        allocations: [...value.allocations].map(([itemId, amount]) => ({ itemId, amount })),
        shippingAllocations: [...value.shippingAllocations].map(([code, amount]) => ({ code, amount }))
      })),
      decisions: result.decisions
    }
  }
  if (request.operation === 'promotionProfile') {
    const parsed = document.promotionProfile === undefined ? null : promotionProfileSchema.safeParse(document.promotionProfile)
    if (parsed && !parsed.success) throw new AppError('PROMOTION_PROFILE_RECORD_INVALID')
    return { storeId, version: document.version, revision: document.promotionProfileRevision ?? null, profile: parsed?.data ?? null }
  }
  assertEditable(document, request.version)
  const profile = request.profile
  const website = profile.websites.find(value => value.id === profile.websiteId)
  if (!website || !website.storeIds.includes(storeId)) {
    throw new ManagementError(409, 'The promotion profile must include this associated store in its current website.')
  }
  const baseline = await currentPublication(db, storeId)
  const currency = document.currency ?? baseline?.base_currency_code
  if (currency && website.currency !== currency) throw new ManagementError(409, 'Promotion Engine website currency differs from this store.')
  const legacyIds = new Set([...document.rules, ...document.offers ?? []].map(value => value.id))
  if (profile.promotions.some(value => legacyIds.has(value.id))) {
    throw new ManagementError(409, 'Engine promotion IDs must be unique across legacy campaigns too.')
  }
  const publication = await prepareAutomaticPublication({ ...document, promotionProfile: profile }, params, { published: baseline })
  const revision = randomUUID()
  const updatedAt = new Date().toISOString()
  const record: ProfileRevision = { _id: `${storeId}:${revision}`, storeId, revision, profile, updatedAt, updatedBy: user }
  const written = await db.collection<ProfileRevision>('promotion_profile_revisions').insertOne(record)
  if (written.acknowledged !== true) throw new AppError('PROMOTION_PROFILE_REVISION_NOT_ACKNOWLEDGED')
  if (publication) await saveImmutablePublication(db, publication)
  const updated = await managementCollection(db).findOneAndUpdate(
    { _id: document._id, version: document.version },
    { $set: {
      promotionProfile: profile, promotionProfileRevision: revision, updatedAt, updatedBy: user,
      ...(publication ? {
        currency: publication.base_currency_code,
        liveRevision: publication.revision, liveExpiresAt: publication.expires_at,
        deployedRules: publication.rules, deployedOffers: publication.offers,
        deployedSetupFingerprint: setupFingerprint(publication.config, publication.base_currency_code)
      } : {})
    }, $unset: { ...REMOVED_WORKSPACE_FIELDS },
    $inc: { version: 1 } }, { returnDocument: 'after' }
  )
  if (!updated) throw new ManagementError(409, 'Workspace changed. Reload before retrying; this promotion profile was not activated.')
  return { storeId, version: document.version + 1, revision, profile, liveRevision: publication?.revision ?? document.liveRevision ?? null }
}
