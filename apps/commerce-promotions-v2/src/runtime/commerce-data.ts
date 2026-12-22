import * as z from 'zod'
import { AdobeCommerceHttpClient } from '@adobe/aio-commerce-sdk/api'
import { resolveImsAuthParams } from '@adobe/aio-commerce-sdk/auth'
import type { RuntimeParams } from '../types/webhooks'
import type { CommerceEntity, CommerceOption, CommerceConnection, CommerceSearchResult, CommerceCatalogConnection } from '../types/commerce-data'
import { ManagementError } from './management-error'
import { commerceInstance } from './commerce-instance'
import { connectDatabase } from '../db/connection-pool'
import { findDocument } from '../db/documents'
import { storeMapSchema, type StoreView } from '../types/scope'

/** Base currency per store view from the last storeConfigs read on a client. */
const storeCurrencies = new WeakMap<AdobeCommerceHttpClient, Map<string, string>>()

const id = z.union([z.string().min(1), z.number().int().nonnegative()]).transform(String)
const attribute = z.object({ attribute_code: z.string(), value: z.unknown() })
const productSchema = z.object({
  id, sku: z.string().min(1), name: z.string().min(1),
  price: z.number().finite().nonnegative(), type_id: z.string(),
  custom_attributes: z.array(attribute).default([])
})
const categorySchema = z.object({ id, name: z.string().min(1) })
const customerSchema = z.object({ id, firstname: z.string(), lastname: z.string(), email: z.string() })
const groupSchema = z.object({ id, code: z.string().min(1) })
const storeSchema = z.object({ id, code: z.string().min(1), base_currency_code: z.string().regex(/^[A-Z]{3}$/) })
const pageSchema = z.object({ items: z.array(z.unknown()), total_count: z.number().int().nonnegative() })
function validateResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    console.error(JSON.stringify({ event: 'commerce_rest_response_invalid', issues: result.error.issues.map(issue => ({ path: issue.path, code: issue.code })) }))
    throw new ManagementError(502, 'Commerce REST returned an invalid response. Check the action logs; no data was substituted.')
  }
  return result.data
}
async function restJson(client: AdobeCommerceHttpClient, endpoint: string, searchParams?: URLSearchParams, timeout = 10000): Promise<unknown> {
  try { return await client.get(endpoint, { searchParams, timeout }).json() }
  catch (error) {
    if (error instanceof SyntaxError) {
      throw new ManagementError(502, 'Commerce REST returned invalid JSON. No data was substituted.')
    }
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ManagementError(504, 'Commerce REST timed out. Retry the operation; no partial refresh was saved.')
    }
    if (error instanceof Error && 'response' in error && error.response instanceof Response) {
      const status = error.response.status
      throw new ManagementError(status === 401 || status === 403 ? 503 : 502,
        `Commerce REST returned HTTP ${status}. Check the refreshed IMS scopes and Commerce API permissions${status === 404 ? ' or the requested resource' : ''}.`)
    }
    throw error
  }
}

export async function commerceDataClient(params: RuntimeParams) {
  const { baseUrl, source } = await commerceInstance(params)
  let auth: ReturnType<typeof resolveImsAuthParams>
  try { auth = resolveImsAuthParams(params) }
  catch { throw new ManagementError(503, 'Commerce server credentials are incomplete. Sync the updated Console workspace IMS credentials and redeploy the management action.') }
  const client = new AdobeCommerceHttpClient({
    auth, config: { flavor: 'saas', baseUrl, storeViewCode: 'all' },
    fetchOptions: { timeout: 10000, retry: 0, redirect: 'error' }
  })
  const stores = validateResponse(z.array(storeSchema), await restJson(client, 'store/storeConfigs'))
  const store = stores.find(item => item.id === String(params.COMMERCE_STORE_ID))
  if (!store) throw new ManagementError(409, 'The configured Commerce store ID does not exist in the associated tenant.')
  const connection: CommerceConnection = {
    baseUrl, source, storeCode: store.code, currency: store.base_currency_code,
    workspaceAvailable: false,
    webhooks: []
  }

  const storeClient = commerceClientForConnection(params, connection)
  storeCurrencies.set(storeClient, new Map(stores.map(item => [item.id, item.base_currency_code])))
  return { client: storeClient, connection }
}

export function commerceClientForConnection(params: RuntimeParams, connection: Pick<CommerceConnection, 'baseUrl' | 'storeCode'>) {
  return new AdobeCommerceHttpClient({
    auth: resolveImsAuthParams(params),
    config: { flavor: 'saas', baseUrl: connection.baseUrl, storeViewCode: connection.storeCode },
    fetchOptions: { timeout: 10000, retry: 0, redirect: 'error' }
  })
}

export async function commerceCatalogConnection(params: RuntimeParams): Promise<CommerceCatalogConnection> {
  const { client, connection } = await commerceDataClient(params)
  const named = { name: z.string().nullish().transform(value => value ?? '') }
  const [views, groups, websites] = await Promise.all([
    restJson(client, 'store/storeViews').then(value => validateResponse(z.array(z.object({
      id, code: z.string().min(1), website_id: id, store_group_id: id, ...named
    })), value)),
    restJson(client, 'store/storeGroups').then(value => validateResponse(z.array(z.object({
      id, code: z.string().min(1), website_id: id, ...named
    })), value)),
    restJson(client, 'store/websites').then(value => validateResponse(z.array(z.object({
      id, code: z.string().min(1), ...named
    })), value))
  ])
  const view = views.find(value => value.id === String(params.COMMERCE_STORE_ID))
  const group = groups.find(value => value.id === view?.store_group_id)
  const website = websites.find(value => value.id === view?.website_id)
  if (!view || view.code !== connection.storeCode || !group || !website || group.website_id !== website.id) {
    throw new ManagementError(502, 'Commerce returned inconsistent store, website or catalog bindings.')
  }
  const currencies = storeCurrencies.get(client) ?? new Map<string, string>()
  // Store view 0 and website 0 are Commerce's admin scope, never a storefront.
  const map: StoreView[] = views.filter(value => value.id !== '0' && value.website_id !== '0' && currencies.has(value.id)).flatMap(value => {
    const viewGroup = groups.find(item => item.id === value.store_group_id)
    const viewWebsite = websites.find(item => item.id === value.website_id)
    return viewGroup && viewWebsite ? [{
      id: Number(value.id), code: value.code, name: value.name || value.code,
      storeId: Number(viewGroup.id), storeCode: viewGroup.code, storeName: viewGroup.name || viewGroup.code,
      websiteId: Number(viewWebsite.id), websiteCode: viewWebsite.code, websiteName: viewWebsite.name || viewWebsite.code,
      currency: currencies.get(value.id)!
    }] : []
  }).sort((a, b) => a.websiteId - b.websiteId || a.storeId - b.storeId || a.id - b.id)
  return { ...connection, websiteCode: website.code, storeGroupCode: group.code, stores: storeMapSchema.parse(map) }
}

export async function workspaceAvailable(params: RuntimeParams): Promise<boolean> {
  const db = await connectDatabase(params)
  try {
    await findDocument(db.collection('promotion_workspaces'), { _id: `store:${params.COMMERCE_STORE_ID}` })
    return true
  } finally { await db.close() }
}

export async function searchCommerce(client: AdobeCommerceHttpClient, entity: CommerceEntity, query: string, page: number, pageSize: number, ids?: readonly string[], timeout = 10000): Promise<CommerceSearchResult> {
  const searchParams = new URLSearchParams({
    'searchCriteria[pageSize]': String(pageSize), 'searchCriteria[currentPage]': String(page),
    'searchCriteria[sortOrders][0][field]': entity === 'products' ? 'entity_id' : entity === 'categories' ? 'entity_id' : entity === 'customers' ? 'entity_id' : 'customer_group_id',
    'searchCriteria[sortOrders][0][direction]': 'ASC'
  })
  const fields = entity === 'products' ? ['sku', 'name'] : entity === 'customers' ? ['email', 'firstname', 'lastname'] : entity === 'categories' ? ['name'] : ['customer_group_code']
  if (ids?.length) {
    if (ids.some(value => value.includes(','))) throw new ManagementError(400, 'Comma-containing identifiers are not supported by Commerce search filters.')
    const prefix = 'searchCriteria[filterGroups][0][filters][0]'
    searchParams.set(`${prefix}[field]`, entity === 'products' ? 'sku' : entity === 'customer-groups' ? 'customer_group_id' : 'entity_id')
    searchParams.set(`${prefix}[conditionType]`, 'in')
    searchParams.set(`${prefix}[value]`, ids.join(','))
  } else if (query.trim()) fields.forEach((field, index) => {
    const prefix = `searchCriteria[filterGroups][0][filters][${index}]`
    searchParams.set(`${prefix}[field]`, field)
    searchParams.set(`${prefix}[conditionType]`, 'like')
    searchParams.set(`${prefix}[value]`, `%${query.trim().replace(/[%_]/g, '\\$&')}%`)
  })
  const endpoint = entity === 'categories' ? 'categories/list' : entity === 'customers' ? 'customers/search'
    : entity === 'customer-groups' ? 'customerGroups/search' : 'products'
  const data = validateResponse(pageSchema, await restJson(client, endpoint, searchParams, timeout))
  const items: CommerceOption[] = data.items.map(raw => {
    if (entity === 'products') {
      const product = validateResponse(productSchema, raw)
      const cost = product.custom_attributes.find(item => item.attribute_code === 'cost')?.value
      const categoryIds = product.custom_attributes.find(item => item.attribute_code === 'category_ids')?.value
      const attributes = Object.fromEntries(product.custom_attributes.flatMap(item =>
        typeof item.value === 'string' || typeof item.value === 'boolean'
          || typeof item.value === 'number' && Number.isFinite(item.value)
          ? [[item.attribute_code, item.value]] : []
      ))
      return {
        id: product.sku, sku: product.sku, label: `${product.name} (${product.sku})`,
        price: product.price, productType: product.type_id,
        ...(cost !== undefined && cost !== null && cost !== '' ? { cost: validateResponse(z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite().nonnegative()), cost) } : {}),
        categoryIds: categoryIds === undefined ? [] : validateResponse(z.array(id), categoryIds),
        ...(Object.keys(attributes).length ? { attributes } : {})
      }
    }
    if (entity === 'categories') {
      const category = validateResponse(categorySchema, raw); return { id: category.id, label: category.name }
    }
    if (entity === 'customers') {
      const customer = validateResponse(customerSchema, raw)
      return { id: customer.id, label: `${customer.firstname} ${customer.lastname} (${customer.email})` }
    }
    const group = validateResponse(groupSchema, raw); return { id: group.id, label: group.code }
  })
  return { items, total: data.total_count, page, pageSize }
}

export async function configurableChildren(client: AdobeCommerceHttpClient, sku: string, timeout = 10000): Promise<CommerceOption[]> {
  const raw = validateResponse(z.array(z.unknown()), await restJson(client, `configurable-products/${encodeURIComponent(sku)}/children`, undefined, timeout))
  return raw.map(entry => {
    const product = validateResponse(productSchema, entry)
    return {
      id: product.sku, sku: product.sku, label: `${product.name} (${product.sku})`,
      price: product.price, productType: product.type_id
    }
  })
}

export async function commerceWebhooks(client: AdobeCommerceHttpClient): Promise<CommerceConnection['webhooks']> {
  const schema = z.array(z.object({
    webhook_method: z.string(), hook_name: z.string(),
    fields: z.array(z.union([z.string(), z.object({ name: z.string() })])).default([])
  }))
  return validateResponse(schema, await restJson(client, 'webhooks/list')).map(item => ({
    method: item.webhook_method, name: item.hook_name, fields: item.fields.map(field => typeof field === 'string' ? field : field.name)
  }))
}
