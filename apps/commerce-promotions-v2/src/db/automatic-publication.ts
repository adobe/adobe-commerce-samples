import { randomUUID } from 'node:crypto'
import { snapshotSchema, type Snapshot } from '../types/rules'
import { publicationSchema } from '../types/publication'
import type { RuntimeParams } from '../types/webhooks'
import { commerceCatalogConnection } from '../runtime/commerce-data'
import { ManagementError } from '../runtime/management-error'
import type { ManagementDocument } from './repositories/management'
import { defaultConfig } from '../types/config'
import { promotionBoundary } from '../promotion-engine/dates'
import { lookupNeeds } from '../cache/compile-snapshot'
import { productLookupNeeded } from '../runtime/product-lookup'
import { associatedGraphqlUrl } from '../runtime/catalog-url'
import type { CatalogEndpoint, StoreCodes } from '../types/storefront'
import type { CommerceCatalogConnection } from '../types/commerce-data'
import { homeWebsiteId, scopeProblem, type StoreView } from '../types/scope'
import { publishableRules } from '../management/approvals'

export const storeCodes = (connection: CommerceCatalogConnection): StoreCodes => ({
  storeCode: connection.storeCode, websiteCode: connection.websiteCode, storeGroupCode: connection.storeGroupCode
})
export const storefrontBinding = (connection: CommerceCatalogConnection): CatalogEndpoint => ({
  graphqlUrl: `${connection.baseUrl.replace(/\/$/, '')}/graphql`, ...storeCodes(connection)
})

/** Catalog Service address for admin lookups, resolved the same way checkout resolves it. */
export async function resolveStorefront(params: RuntimeParams, published: Snapshot | null | undefined): Promise<CatalogEndpoint> {
  const codes = published?.store_id === Number(params.COMMERCE_STORE_ID) ? published.storefront : undefined
  if (codes) {
    const graphqlUrl = await associatedGraphqlUrl() ?? codes.graphqlUrl
    if (graphqlUrl) return { ...codes, graphqlUrl }
  }
  if (!params.AIO_COMMERCE_AUTH_IMS_CLIENT_ID) {
    throw new ManagementError(503, 'Product lookups need the Commerce association. Configure Commerce server credentials.')
  }
  return storefrontBinding(await commerceCatalogConnection(params))
}

/**
 * Resolves the Catalog Service address and store currency. A published binding is reused; Commerce is
 * asked only for the first publication or when no binding was recorded yet.
 */
async function storeBinding(params: RuntimeParams, published: Snapshot | null | undefined, currency: string, stores?: StoreView[]) {
  if (published?.storefront && published.store_id === Number(params.COMMERCE_STORE_ID) && (stores ?? published.stores)) {
    return { storefront: published.storefront, currency: currency || published.base_currency_code, stores: stores ?? published.stores }
  }
  if (!params.AIO_COMMERCE_AUTH_IMS_CLIENT_ID) return { storefront: published?.storefront, currency, stores: stores ?? published?.stores }
  const connection = await commerceCatalogConnection(params)
  if (currency && currency !== connection.currency) {
    throw new ManagementError(409, 'Workspace currency differs from the associated Commerce store.')
  }
  return { storefront: storefrontBinding(connection), currency: connection.currency, stores: stores ?? connection.stores }
}

/**
 * Builds the publication for a saved workspace. Publications hold promotions and settings only: prices come
 * from the checkout payload and product categories/attributes from Catalog Service at checkout time.
 */
export async function prepareAutomaticPublication(document: ManagementDocument, params: RuntimeParams, options: {
  published?: Snapshot | null
} = {}): Promise<Snapshot | null> {
  const rules = publishableRules(document)
  const campaigns = [...rules, ...(document.offers ?? [])]
  const enabled = campaigns.filter(campaign => ['ACTIVE', 'SCHEDULED'].includes(campaign.status))
  const promotionEngineEnabled = !!document.promotionProfile?.enabled
    && document.promotionProfile.promotions.some(campaign => ['ACTIVE', 'SCHEDULED'].includes(campaign.status))
  const hasEnabled = enabled.length > 0 || promotionEngineEnabled
  if (!hasEnabled && !document.liveRevision && !options.published) return null
  const needs = lookupNeeds({ rules, promotion_profile: document.promotionProfile })
  const { storefront, currency, stores } = hasEnabled
    ? await storeBinding(params, options.published, document.currency ?? '', document.stores)
    : { storefront: options.published?.storefront, currency: document.currency ?? options.published?.base_currency_code ?? '',
      stores: document.stores ?? options.published?.stores }
  if (productLookupNeeded(needs) && !storefront) {
    throw new ManagementError(503, 'Category and attribute targeting needs the Commerce association. Configure Commerce server credentials, then save again.')
  }
  if (!currency) throw new ManagementError(409, 'Set the store currency or configure the Commerce association before publishing.')
  const storeId = Number(params.COMMERCE_STORE_ID)
  const home = stores && homeWebsiteId(stores, storeId)
  for (const campaign of campaigns) {
    if (campaign.status === 'ARCHIVED') continue
    const problem = scopeProblem({ ...campaign, type: 'type' in campaign ? campaign.type : undefined }, stores ?? [], home, currency)
    if (problem) throw new ManagementError(400, `${campaign.description}: ${problem}`)
  }
  const now = Date.now()
  const publication = publicationSchema.parse({
    store_id: Number(params.COMMERCE_STORE_ID), base_currency_code: currency,
    config: document.config ?? defaultConfig,
    rules, offers: document.offers ?? [], use_app_management_config: false,
    ...(document.promotionProfile ? { promotion_profile: document.promotionProfile } : {}),
    ...(storefront ? { storefront } : {}),
    // A map without this store (stale or from another association) is left out rather than failing checkout.
    ...(stores?.some(view => view.id === storeId && view.currency === currency) ? { stores } : {}),
    expires_at: new Date(Math.max(
      now + 30 * 86400000, ...enabled.map(campaign => Date.parse(campaign.valid_to)),
      ...(promotionEngineEnabled ? document.promotionProfile!.promotions
        .filter(campaign => ['ACTIVE', 'SCHEDULED'].includes(campaign.status))
        .flatMap(campaign => document.promotionProfile!.websites
          .filter(website => !campaign.websiteIds || campaign.websiteIds.includes(website.id))
          .map(website => promotionBoundary(campaign.valid_to ?? '9999-12-31T23:59:59Z', website.timeZone, true))) : [])
    )).toISOString()
  })
  const { use_app_management_config: _use, ...source } = publication
  return snapshotSchema.parse({ ...source, revision: randomUUID(), published_at: new Date(now).toISOString() })
}
