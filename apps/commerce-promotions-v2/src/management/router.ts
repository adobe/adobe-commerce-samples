import type { DbClient } from '@adobe/aio-lib-db'
import * as z from 'zod'
import { connectDatabase } from '../db/connection-pool'
import { workspace, assertEditable } from '../db/repositories/management'
import { managementRequestSchema } from '../types/management'
import type { RuntimeParams } from '../types/webhooks'
import { commerceDataClient, configurableChildren, searchCommerce, commerceWebhooks, workspaceAvailable } from '../runtime/commerce-data'
import { couponRequestSchema, couponResponseSchema } from '../types/coupons'
import { manageCoupons } from '../db/repositories/coupons'
import { couponCheckoutStatus } from '../coupons/readiness'
import { readDashboard } from '../runtime/dashboard'
import { dashboardResponseSchema } from '../types/dashboard'
import { presentationRequestSchema } from '../types/presentation'
import { readPromotionPresentation, savePromotionPresentation } from '../db/repositories/presentation'
import { managePromotionProfile } from '../promotion-engine/profile-store'
import { readOrderPromotions } from '../runtime/order-promotions'
import { manageNativeCatalog } from '../runtime/native-catalog'
import { runWorkspaceOperation } from './workspace-operations'
import { currentPublication } from '../db/repositories/management'
import { resolveStorefront } from '../db/automatic-publication'
import { lookupNeeds } from '../cache/compile-snapshot'
import { lookupPreviewProducts } from '../runtime/product-lookup'
import type { ManagerIdentity } from '../runtime/management-auth'

/** Per-request state shared by management handlers. The database connects on first use. */
export interface ManagementRequestContext {
  readonly params: RuntimeParams
  readonly user: ManagerIdentity
  db(): Promise<DbClient>
}

type ManagementHandler = (json: unknown, context: ManagementRequestContext) => Promise<unknown>

const storeIdOf = (params: RuntimeParams) => z.coerce.number().int().positive().parse(params.COMMERCE_STORE_ID)
const READ_ONLY_COUPON_OPERATIONS = new Set(['couponPools', 'couponInspect', 'couponBatches', 'couponViewBatch', 'couponImports'])

const nativeCatalog: ManagementHandler = async (json, { params, db }) => manageNativeCatalog(await db(), params, json)

const orderPromotions: ManagementHandler = async (json, { params, db }) => {
  const request = z.object({ operation: z.literal('orderPromotions'), orderId: z.string().regex(/^[1-9]\d*$/) }).strict().parse(json)
  return readOrderPromotions(await db(), params, request.orderId)
}

const promotionProfile: ManagementHandler = async (json, { params, user, db }) => managePromotionProfile(await db(), params, user.id, json)

const presentation: ManagementHandler = async (json, { params, user, db }) => {
  const request = presentationRequestSchema.parse(json)
  const storeId = storeIdOf(params)
  const client = await db()
  return request.operation === 'promotionPresentation'
    ? readPromotionPresentation(client, storeId, request.revision)
    : savePromotionPresentation(client, storeId, await workspace(client, storeId), user.id, request)
}

const coupons: ManagementHandler = async (json, { params, user, db }) => {
  const request = couponRequestSchema.parse(json)
  const storeId = storeIdOf(params)
  const client = await db()
  const document = await workspace(client, storeId)
  if (!READ_ONLY_COUPON_OPERATIONS.has(request.operation)) assertEditable(document, document.version)
  const checkout = await couponCheckoutStatus(client, params)
  const result = await manageCoupons(
    client, storeId, user.id, document, request, params.COUPON_SECRET_KEY, Date.now(),
    checkout.state === 'READY' || checkout.state === 'SANDBOX_READY', checkout.testPoolIds
  )
  return couponResponseSchema.parse({ ...result, checkout })
}

/** load, save, deploy, dashboard and Commerce connection operations. */
const workspaceOperations: ManagementHandler = async (json, { params, user, db }) => {
  const request = managementRequestSchema.parse(json)
  const storeId = storeIdOf(params)
  if (request.operation === 'commerceStatus' || request.operation === 'commerceSearch' || request.operation === 'productVariants') {
    const { client, connection } = await commerceDataClient(params)
    if (request.operation === 'commerceStatus') {
      const [storage, hooks] = await Promise.allSettled([workspaceAvailable(params), commerceWebhooks(client)])
      if (storage.status === 'rejected') throw storage.reason
      if (hooks.status === 'rejected') throw hooks.reason
      return { ...connection, workspaceAvailable: storage.value, webhooks: hooks.value }
    }
    if (request.operation === 'productVariants') return { items: await configurableChildren(client, request.sku) }
    return { ...await searchCommerce(client, request.entity, request.query, request.page, request.pageSize, request.ids) }
  }
  const client = await db()
  if (request.operation === 'previewProducts') {
    const [document, published] = await Promise.all([workspace(client, storeId), currentPublication(client, storeId)])
    const profile = document.promotionProfile && { ...document.promotionProfile, enabled: true }
    const items = request.items ?? request.skus!
    const result = await lookupPreviewProducts(
      await resolveStorefront(params, published), items,
      lookupNeeds({ rules: document.rules, promotion_profile: profile }), { customerGroup: request.customerGroup }
    )
    return { ...result, products: result.products.map(product => ({ ...product, attributes: { ...product.attributes } })) }
  }
  if (request.operation === 'dashboard') {
    const commerce = await commerceDataClient(params)
    return dashboardResponseSchema.parse(await readDashboard({ commerce, db: client, storeId }))
  }
  return runWorkspaceOperation({ db: client, params, user, storeId }, request)
}

const routes: Readonly<Record<string, ManagementHandler>> = {
  nativeCatalogList: nativeCatalog,
  nativeCatalogSave: nativeCatalog,
  nativeCatalogStatus: nativeCatalog,
  orderPromotions,
  promotionProfile,
  savePromotionProfile: promotionProfile,
  evaluatePromotions: promotionProfile,
  promotionPresentation: presentation,
  savePromotionPresentation: presentation
}

/** Selects the handler for a request; unknown operations fall through to schema validation. */
export function managementHandlerFor(json: unknown): ManagementHandler {
  const operation = json && typeof json === 'object' && 'operation' in json && typeof json.operation === 'string'
    ? json.operation : undefined
  if (operation !== undefined && Object.hasOwn(routes, operation)) return routes[operation]!
  if (operation?.startsWith('coupon')) return coupons
  return workspaceOperations
}

/** Routes one authenticated management request and closes its database session. */
export async function handleManagementRequest(json: unknown, params: RuntimeParams, user: ManagerIdentity): Promise<unknown> {
  let connection: Promise<DbClient> | undefined
  const context: ManagementRequestContext = { params, user, db: () => connection ??= connectDatabase(params) }
  try {
    return await managementHandlerFor(json)(json, context)
  } finally {
    if (connection) await (await connection.catch(() => undefined))?.close()
  }
}
