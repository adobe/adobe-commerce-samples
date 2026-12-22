import * as z from 'zod'
import { errorLogFields } from '../../src/errors'
import { getPublishedSnapshot } from '../../src/cache/published-cache'
import { PromotionDisplayError } from '../../src/runtime/storefront'
import { commerceDataClient } from '../../src/runtime/commerce-data'
import { nativeCatalogWebsite, nativeRequest } from '../../src/runtime/native-catalog'
import { executePromotionsQuery } from '../../src/storefront/promotions-graphql'
import type { CatalogRuleSource } from '../../src/storefront/active-promotions'
import type { RuntimeParams, ActionResponse } from '../../src/types/webhooks'
import { loadProductFacts, productLookupOptions, response } from '../../src/runtime/webhook'

/** Catalog price rules change rarely; a warm container reuses them for five minutes. */
const CATALOG_TTL_MS = 300_000
let catalogCache: { expires: number; value: Promise<{ rules: CatalogRuleSource[]; websiteId: number } | undefined> } | undefined

function catalogRules(params: RuntimeParams) {
  const now = Date.now()
  if (catalogCache && catalogCache.expires > now) return catalogCache.value
  const entry = {
    expires: now + CATALOG_TTL_MS,
    value: (async () => {
      const { client, connection } = await commerceDataClient(params)
      const websiteId = await nativeCatalogWebsite(client, params, connection.storeCode)
      const page = z.object({ items: z.array(z.unknown()) }).parse(await nativeRequest(client, 'get', 'catalogPriceRules/search', undefined,
        new URLSearchParams({ 'searchCriteria[pageSize]': '200' })))
      return { rules: page.items as CatalogRuleSource[], websiteId }
    })().catch(error => {
      // Banners still render cart and shipping promotions if Commerce is briefly unavailable.
      console.warn(JSON.stringify({ event: 'storefront_catalog_promotions_unavailable', ...errorLogFields(error) }))
      entry.expires = Date.now() + 30_000
      return undefined
    })
  }
  catalogCache = entry
  return entry.value
}

const graphqlRequest = z.object({
  query: z.string().min(1),
  variables: z.union([z.record(z.string(), z.unknown()), z.string()]).nullish()
    .transform(value => typeof value === 'string' ? value ? JSON.parse(value) as Record<string, unknown> : undefined : value ?? undefined),
  operationName: z.string().nullish()
})

/**
 * Runtime parses JSON POST bodies and query strings into params (`query`, `variables`); a raw body appears only
 * for raw-http requests, so both are accepted.
 */
function request(params: RuntimeParams): { query: string; variables?: Record<string, unknown> } {
  const method = params.__ow_method?.toLowerCase()
  if (method !== 'get' && method !== 'post') throw new PromotionDisplayError(405, 'Use GET or POST for GraphQL.')
  const source = typeof (params as Record<string, unknown>).query === 'string' ? params
    : params.__ow_body ? JSON.parse(/^\s*\{/.test(params.__ow_body) ? params.__ow_body : Buffer.from(params.__ow_body, 'base64').toString('utf8'))
      : undefined
  const parsed = graphqlRequest.safeParse(source)
  if (!parsed.success) throw new PromotionDisplayError(400, 'Provide a GraphQL query.')
  return { query: parsed.data.query, ...parsed.data.variables ? { variables: parsed.data.variables } : {} }
}

/** The store view code a storefront sends in its Store header. */
const storeHeader = (params: RuntimeParams) => {
  const value = params.__ow_headers?.store
  return typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : undefined
}

export async function main(params: RuntimeParams): Promise<ActionResponse> {
  try {
    // Public, read-only marketing data: any origin may read it (storefronts, landing pages, GraphQL tools).
    if (params.__ow_method?.toLowerCase() === 'options') return response(200, {})
    const { query, variables } = request(params)
    let personalized = false
    const result = await executePromotionsQuery(query, variables, {
      snapshot: async () => (await getPublishedSnapshot(params)).data,
      pricing: () => getPublishedSnapshot(params),
      productFacts: (snapshot, skus) => loadProductFacts(snapshot, skus, productLookupOptions(params)),
      personalized: () => { personalized = true },
      ...storeHeader(params) ? { storeViewCode: storeHeader(params) } : {},
      catalog: () => catalogRules(params)
    })
    return {
      statusCode: 200,
      // Public, shared data: CDNs and browsers may reuse it briefly. Cart-specific answers are never shared.
      // Answers differ by store view, so shared caches must key on the Store header too.
      headers: { 'Content-Type': 'application/json', Vary: 'Store', 'Cache-Control': result.errors?.length || personalized ? 'no-store' : 'public, max-age=60' },
      body: { ...result }
    }
  } catch (error) {
    const status = error instanceof PromotionDisplayError ? error.statusCode : error instanceof SyntaxError || error instanceof z.ZodError ? 400 : 503
    if (status >= 500) console.error(JSON.stringify({ event: 'storefront_promotions_failed', ...errorLogFields(error) }))
    return response(status, { errors: [{ message: status >= 500 ? 'Promotions are temporarily unavailable.' : error instanceof Error ? error.message : 'Invalid request.' }] })
  }
}
