import { createHash } from 'node:crypto'
import { errorLogFields } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import type { AdobeCommerceHttpClient } from '@adobe/aio-commerce-sdk/api'
import * as z from 'zod'
import {
  nativeCatalogMetadataSchema, nativeCatalogRequestSchema, nativeCatalogRuleSchema,
  type CatalogCondition, type NativeCatalogRule
} from '../types/native-catalog'
import type { RuntimeParams } from '../types/webhooks'
import { commerceDataClient } from './commerce-data'
import { currentPublication, workspaceStores } from '../db/repositories/management'
import { ManagementError } from './management-error'

const pageSize = 25
const unavailable = 'Custom Promotion Engine catalog definitions are still published. Disable them before enabling native catalog rules.'
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`).join(',')}}`
  return JSON.stringify(value)
}
export const nativeFingerprint = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex')
export const nativeCatalogFingerprint = (rule: NativeCatalogRule) => nativeFingerprint(rule)

export async function nativeRequest(client: AdobeCommerceHttpClient, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, searchParams?: URLSearchParams) {
  try {
    return await client[method](path, { ...(body ? { json: body } : {}), searchParams, retry: 0, timeout: 15000 }).json<unknown>()
  } catch (error) {
    console.error(JSON.stringify({ event: 'native_catalog_request_failed', method, reason: error instanceof Error ? error.name : 'UnknownError', ...errorLogFields(error) }))
    const status = error instanceof Error && 'response' in error && error.response instanceof Response ? error.response.status : undefined
    throw new ManagementError(status === 404 ? 503 : 502, method === 'get'
      ? `Native catalog API could not be read${status ? ` (HTTP ${status})` : ''}. Check endpoint availability and API permissions; no data was substituted.`
      : `Native catalog write was not confirmed${status ? ` (HTTP ${status})` : ''}. Reload and inspect native rules before retrying; the request may have been saved.`)
  }
}
export function parseNative<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    console.error(JSON.stringify({ event: 'native_catalog_response_invalid', issues: parsed.error.issues.map(issue => ({ path: issue.path, code: issue.code })) }))
    throw new ManagementError(502, 'Native catalog API returned an unsupported response. Reload before retrying a write; it may already have succeeded.')
  }
  return parsed.data
}
function normalizeCondition(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  const node = z.record(z.string(), z.unknown()).parse(value)
  return Object.fromEntries(Object.entries(node).filter(([, child]) => child !== null).map(([key, child]) => [
    key, key === 'conditions' && Array.isArray(child) ? child.map(normalizeCondition) : child
  ]))
}
function readRule(raw: unknown) {
  const source = parseNative(z.record(z.string(), z.unknown()), raw)
  return parseNative(nativeCatalogRuleSchema, {
    ...source, description: source.description ?? '', from_date: source.from_date ?? '', to_date: source.to_date ?? '',
    condition: normalizeCondition(source.condition)
  })
}
export async function nativeCatalogWebsite(client: AdobeCommerceHttpClient, params: RuntimeParams, storeCode: string) {
  const storeId = z.coerce.number().int().positive().parse(params.COMMERCE_STORE_ID)
  const views = parseNative(z.array(z.object({
    id: z.coerce.number().int().nonnegative(), website_id: z.coerce.number().int().nonnegative(), code: z.string()
  })), await nativeRequest(client, 'get', 'store/storeViews'))
  const view = views.find(value => value.id === storeId && value.code === storeCode)
  if (!view || view.website_id < 1) throw new ManagementError(502, 'Native catalog website could not be bound to the associated store.')
  return view.website_id
}
/**
 * Catalog rule condition attributes. Commerce offers only attributes flagged "Use for Promo Rule Conditions",
 * and many tenants ship with SKU unflagged. Promotions replace the Commerce rule screens, so SKU targeting is
 * made available once by setting that flag on the system `sku` attribute (all other settings are resent unchanged).
 */
async function catalogMetadata(client: AdobeCommerceHttpClient): Promise<unknown> {
  const metadata = await nativeRequest(client, 'get', 'catalogPriceRules/metadata')
  const parsed = nativeCatalogMetadataSchema.safeParse(metadata)
  if (!parsed.success || parsed.data.condition_attributes.some(attribute => attribute.attribute_code === 'sku')) return metadata
  const sku = parseNative(z.record(z.string(), z.unknown()), await nativeRequest(client, 'get', 'products/attributes/sku'))
  await nativeRequest(client, 'put', 'products/attributes/sku', { attribute: { ...sku, is_used_for_promo_rules: '1' } })
  console.info(JSON.stringify({ event: 'sku_promo_conditions_enabled' }))
  return nativeRequest(client, 'get', 'catalogPriceRules/metadata')
}

export async function manageNativeCatalog(db: DbClient, params: RuntimeParams, raw: unknown) {
  const request = nativeCatalogRequestSchema.parse(raw)
  const storeId = z.coerce.number().int().positive().parse(params.COMMERCE_STORE_ID)
  const { client, connection } = await commerceDataClient(params)
  const websiteId = await nativeCatalogWebsite(client, params, connection.storeCode)
  const published = await currentPublication(db, storeId)
  // Catalog rules may target any website whose store views all use this store's currency.
  const stores = await workspaceStores(db, storeId)
  const allowed = new Set([websiteId, ...[...new Set(stores.map(view => view.websiteId))]
    .filter(id => stores.filter(view => view.websiteId === id).every(view => view.currency === connection.currency))])
  const allowedRule = (ids: readonly number[]) => ids.every(id => allowed.has(id))
  // Checkout prices come from Commerce, so native catalog rules apply first and cart promotions build on them.
  const activationReady = !(published?.promotion_profile?.enabled && published.promotion_profile.promotions.some(value =>
    value.scope === 'CATALOG' && ['ACTIVE', 'SCHEDULED'].includes(value.status)))
  if (request.operation === 'nativeCatalogList') {
    const [metadata, result] = await Promise.all([
      catalogMetadata(client),
      nativeRequest(client, 'get', 'catalogPriceRules/search', undefined, new URLSearchParams({
        'searchCriteria[pageSize]': String(pageSize), 'searchCriteria[currentPage]': String(request.page),
        'searchCriteria[sortOrders][0][field]': 'rule_id', 'searchCriteria[sortOrders][0][direction]': 'ASC'
      }))
    ])
    const page = parseNative(z.object({ items: z.array(z.unknown()), total_count: z.number().int().nonnegative() }), result)
    const rules = page.items.map(readRule).filter(value => value.website_ids.some(id => allowed.has(id)))
    return {
      websiteId, storeCode: connection.storeCode, currency: connection.currency,
      stores, allowedWebsiteIds: [...allowed].sort((a, b) => a - b),
      metadata: parseNative(nativeCatalogMetadataSchema, metadata), rules,
      fingerprints: Object.fromEntries(rules.map(rule => [rule.rule_id, nativeCatalogFingerprint(rule)])),
      page: request.page, pageSize, total: page.total_count, activationReady,
      activationMessage: activationReady ? 'Commerce owns catalog pricing. Cart promotions apply to Commerce prices at checkout.' : unavailable
    }
  }
  let existing: NativeCatalogRule | undefined
  if (request.ruleId !== undefined) {
    existing = readRule(await nativeRequest(client, 'get', `catalogPriceRules/${request.ruleId}`))
    if (existing.rule_id !== request.ruleId || !allowedRule(existing.website_ids)) {
      throw new ManagementError(409, `Only rules on websites that use ${connection.currency} can be edited here. Rules on other websites are read-only.`)
    }
    if (nativeCatalogFingerprint(existing) !== request.expectedFingerprint) {
      throw new ManagementError(409, 'The native catalog rule changed. Reload before saving; your edits were not sent.')
    }
  }
  if (request.operation === 'nativeCatalogStatus') {
    if (request.enabled && !activationReady) throw new ManagementError(409, unavailable)
    const rule = readRule(await nativeRequest(client, 'put', `catalogPriceRules/${request.ruleId}`, {
      rule: { is_active: request.enabled ? 1 : 0 }
    }))
    if (rule.rule_id !== request.ruleId || rule.is_active !== (request.enabled ? 1 : 0)) {
      throw new ManagementError(502, 'Native rule status was not confirmed. Reload before retrying.')
    }
    return { rule, fingerprint: nativeCatalogFingerprint(rule) }
  }
  if (request.enabled && !activationReady) throw new ManagementError(409, unavailable)
  const metadata = parseNative(nativeCatalogMetadataSchema, await catalogMetadata(client))
  if (!metadata.simple_actions.includes(request.rule.simple_action)) throw new ManagementError(400, 'This discount action is not supported by the associated tenant.')
  let count = 0
  const validate = (node: CatalogCondition, depth = 0) => {
    if (++count > 200 || depth > 10) throw new ManagementError(400, 'Catalog conditions exceed the supported size or depth.')
    if (node.conditions) {
      node.conditions.forEach(child => validate(child, depth + 1))
    } else {
      const attribute = metadata.condition_attributes.find(value => value.attribute_code === node.attribute_code)
      if (!attribute || !node.operator || !attribute.operators.includes(node.operator)) {
        throw new ManagementError(400, 'A catalog condition uses an attribute or operator not advertised by this tenant.')
      }
    }
  }
  validate(request.rule.condition)
  const websiteIds = [...new Set(request.rule.website_ids ?? existing?.website_ids ?? [websiteId])].sort((a, b) => a - b)
  if (!allowedRule(websiteIds)) throw new ManagementError(400, `Choose websites that use ${connection.currency}.`)
  const rule = readRule(await nativeRequest(client, existing ? 'put' : 'post',
    existing ? `catalogPriceRules/${existing.rule_id}` : 'catalogPriceRules', {
      rule: { ...request.rule, website_ids: websiteIds, is_active: request.enabled ? 1 : 0 }
    }))
  if (rule.is_active !== (request.enabled ? 1 : 0) || [...rule.website_ids].sort((a, b) => a - b).join() !== websiteIds.join() ||
    existing && rule.rule_id !== existing.rule_id) throw new ManagementError(502, 'Native catalog save returned an unexpected scope or status. Inspect native rules before retrying.')
  return { rule, fingerprint: nativeCatalogFingerprint(rule) }
}
