import { createHash } from 'node:crypto'
import * as z from 'zod'
import { AppError } from '../errors'

/**
 * Live product facts for checkout. Commerce's totals webhook sends only SKU, price and quantity per line,
 * so categories and storefront attributes are read from the Commerce Catalog Service GraphQL API on demand.
 * Nothing is persisted: results are memoized in this container's memory for a short time only.
 */

export { storefrontBindingSchema, type StorefrontBinding, type CatalogEndpoint } from '../types/storefront'
export { productLookupNeeded, type AttributeValue, type ProductFacts, type ProductFactsBySku, type ProductLookupNeeds } from '../engine/product-facts'
import type { CatalogEndpoint } from '../types/storefront'
import type { AttributeValue, ProductFacts, ProductFactsBySku, ProductLookupNeeds } from '../engine/product-facts'

export interface ProductLookupOptions {
  fetcher?: typeof fetch
  timeoutMs?: number
  ttlMs?: number
  now?: () => number
}

export const PRODUCT_LOOKUP_TIMEOUT_MS = 500
export const PRODUCT_LOOKUP_TTL_MS = 60_000
const MEMO_LIMIT = 5000
const BATCH = 100

type Attributes = Readonly<Record<string, AttributeValue>>
const memo = new Map<string, { expires: number; value: Attributes | boolean | null }>()

function remember(key: string, value: Attributes | boolean | null, expires: number): void {
  memo.delete(key)
  memo.set(key, { expires, value })
  // Maps iterate in insertion order, so the first key is the least recently stored.
  while (memo.size > MEMO_LIMIT) memo.delete(memo.keys().next().value!)
}

function recall(key: string, now: number): Attributes | boolean | null | undefined {
  const hit = memo.get(key)
  if (!hit) return undefined
  if (hit.expires <= now) { memo.delete(key); return undefined }
  return hit.value
}

/** Clears memoized lookups (tests and store re-binding). */
export function clearProductLookupMemo(): void { memo.clear() }

const scalar = z.union([z.string(), z.number().finite(), z.boolean()])
const productsResponse = z.object({
  data: z.object({
    products: z.array(z.object({
      sku: z.string().min(1),
      attributes: z.array(z.object({ name: z.string().min(1), value: z.unknown() })).nullish()
    }).nullable())
  })
})
const membershipResponse = z.object({
  data: z.record(z.string(), z.object({ items: z.array(z.object({ productView: z.object({ sku: z.string() }).nullable() })).nullish() }).nullable())
})
// Categories checked per request; each becomes one aliased productSearch.
const CATEGORY_CHUNK = 10

async function query(
  binding: CatalogEndpoint, body: unknown, options: Required<Pick<ProductLookupOptions, 'fetcher' | 'timeoutMs'>>,
  customerGroup?: string
): Promise<unknown> {
  let response: Response
  try {
    response = await options.fetcher(binding.graphqlUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs),
      headers: {
        'Content-Type': 'application/json',
        'Magento-Store-View-Code': binding.storeCode,
        'Magento-Website-Code': binding.websiteCode,
        'Magento-Store-Code': binding.storeGroupCode,
        ...(customerGroup === undefined ? {} : { 'Magento-Customer-Group': createHash('sha1').update(customerGroup).digest('hex') })
      },
      body: JSON.stringify(body)
    })
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    throw new AppError('PRODUCT_LOOKUP_FAILED', 'Product lookup failed.', { status: 503, details: { reason: timedOut ? 'timeout' : 'network' } })
  }
  if (!response.ok) throw new AppError('PRODUCT_LOOKUP_FAILED', 'Product lookup failed.', { status: 503, details: { status: response.status } })
  const json = await response.json().catch(() => undefined) as { errors?: unknown[] } | undefined
  if (!json || json.errors?.length) throw new AppError('PRODUCT_LOOKUP_FAILED', 'Product lookup failed.', { details: { reason: 'graphql' } })
  return json
}

function toAttributes(product: z.infer<typeof productsResponse>['data']['products'][number] & object): Attributes {
  const attributes: Record<string, AttributeValue> = {}
  for (const attribute of product.attributes ?? []) {
    const value = scalar.safeParse(attribute.value)
    if (value.success) attributes[attribute.name] = value.data
  }
  return attributes
}

/**
 * Category membership comes from productSearch filtered by category ID and SKU, not from ProductView
 * categories: tenants without category families return an empty categories list for every product.
 */
function membershipQuery(categoryIds: readonly string[], size: number) {
  const variables = categoryIds.map((_, index) => `$c${index}:String`).join(',')
  const searches = categoryIds.map((_, index) => `c${index}:productSearch(phrase:"",page_size:${size},` +
    `filter:[{attribute:"categoryIds",eq:$c${index}},{attribute:"sku",in:$skus}]){items{productView{sku}}}`).join(' ')
  return `query($skus:[String],${variables}){${searches}}`
}

/**
 * Resolves categories and attributes for the given SKUs. Throws PRODUCT_LOOKUP_FAILED when Catalog Service
 * cannot answer in time. SKUs that Catalog Service does not return (for example configurable child SKUs)
 * resolve to no categories and no attributes.
 */
export async function lookupProducts(
  binding: CatalogEndpoint, skus: readonly string[], needs: ProductLookupNeeds, options: ProductLookupOptions = {}
): Promise<ProductFactsBySku> {
  const settings = {
    fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? PRODUCT_LOOKUP_TIMEOUT_MS
  }
  const ttl = options.ttlMs ?? PRODUCT_LOOKUP_TTL_MS
  const now = (options.now ?? Date.now)()
  const started = performance.now()
  const scope = `${binding.graphqlUrl}|${binding.storeCode}`
  const unique = [...new Set(skus)]
  const categoryIds = [...new Set(needs.categoryIds)]
  const attributeKey = (sku: string) => `${scope}|attributes|${sku}`
  const memberKey = (id: string, sku: string) => `${scope}|member|${id}|${sku}`

  const attributes = new Map<string, Attributes | null>()
  const missingSkus: string[] = []
  if (needs.attributes) {
    for (const sku of unique) {
      const hit = ttl > 0 ? recall(attributeKey(sku), now) : undefined
      if (hit === undefined || typeof hit === 'boolean') missingSkus.push(sku)
      else attributes.set(sku, hit)
    }
  }
  const membership = new Map<string, boolean>()
  const unknownSkus = new Set<string>()
  const unknownCategories: string[] = []
  for (const id of categoryIds) {
    let unknown = false
    for (const sku of unique) {
      const hit = ttl > 0 ? recall(memberKey(id, sku), now) : undefined
      if (typeof hit === 'boolean') membership.set(memberKey(id, sku), hit)
      else { unknown = true; unknownSkus.add(sku) }
    }
    if (unknown) unknownCategories.push(id)
  }

  const requests: Promise<void>[] = []
  for (let offset = 0; offset < missingSkus.length; offset += BATCH) {
    const batch = missingSkus.slice(offset, offset + BATCH)
    requests.push(query(binding, {
      query: 'query($skus:[String]){products(skus:$skus){sku attributes{name value}}}', variables: { skus: batch }
    }, settings).then(json => {
      const parsed = productsResponse.safeParse(json)
      if (!parsed.success) throw new AppError('PRODUCT_LOOKUP_FAILED', 'Product lookup failed.', { details: { reason: 'response' } })
      const found = new Map(parsed.data.data.products.flatMap(product => product ? [[product.sku, toAttributes(product)] as const] : []))
      for (const sku of batch) attributes.set(sku, found.get(sku) ?? null)
    }))
  }
  const pendingSkus = [...unknownSkus]
  for (let offset = 0; offset < pendingSkus.length; offset += BATCH) {
    const batch = pendingSkus.slice(offset, offset + BATCH)
    for (let start = 0; start < unknownCategories.length; start += CATEGORY_CHUNK) {
      const ids = unknownCategories.slice(start, start + CATEGORY_CHUNK)
      requests.push(query(binding, {
        query: membershipQuery(ids, batch.length),
        variables: { skus: batch, ...Object.fromEntries(ids.map((id, index) => [`c${index}`, id])) }
      }, settings).then(json => {
        const parsed = membershipResponse.safeParse(json)
        if (!parsed.success) throw new AppError('PRODUCT_LOOKUP_FAILED', 'Product lookup failed.', { details: { reason: 'response' } })
        ids.forEach((id, index) => {
          const members = new Set((parsed.data.data[`c${index}`]?.items ?? []).flatMap(item => item.productView ? [item.productView.sku] : []))
          for (const sku of batch) membership.set(memberKey(id, sku), members.has(sku))
        })
      }))
    }
  }
  await Promise.all(requests)

  if (ttl > 0) {
    for (const sku of missingSkus) remember(attributeKey(sku), attributes.get(sku) ?? null, now + ttl)
    for (const id of unknownCategories) for (const sku of pendingSkus) remember(memberKey(id, sku), membership.get(memberKey(id, sku)) ?? false, now + ttl)
  }
  const result = new Map(unique.map(sku => [sku, {
    categoryIds: categoryIds.filter(id => membership.get(memberKey(id, sku))),
    attributes: needs.attributes ? attributes.get(sku) ?? {} : {}
  }]))
  // One event per checkout lookup: what the live call costs and how often the memo answers it.
  console.info(JSON.stringify({
    event: 'product_lookup', durationMs: Math.round(performance.now() - started), skus: unique.length,
    fetchedSkus: missingSkus.length, fetchedMemberships: unknownCategories.length * pendingSkus.length,
    unresolved: unique.filter(sku => !result.get(sku)!.categoryIds.length && !Object.keys(result.get(sku)!.attributes).length).length
  }))
  return result
}

const amount = z.object({ value: z.number().finite().nonnegative(), currency: z.string().regex(/^[A-Z]{3}$/) })
const previewProductSchema = z.object({
  sku: z.string().min(1), name: z.string().nullish(), __typename: z.string(),
  price: z.object({ final: z.object({ amount }) }).nullish(),
  categories: z.array(z.object({ slug: z.string() })).nullish(),
  attributes: z.array(z.object({ name: z.string().min(1), value: z.unknown() })).nullish()
})
const previewResponse = z.object({
  data: z.object({
    products: z.array(previewProductSchema.nullable())
  })
})
const variantsResponse = z.object({
  data: z.object({
    variants: z.object({
      variants: z.array(z.object({
        product: previewProductSchema.nullable()
      }).nullable()).nullish()
    }).nullable()
  })
})

export type PreviewProductRequest = string | { readonly sku: string; readonly parentSku?: string }

export interface PreviewProduct extends ProductFacts {
  readonly sku: string
  readonly name: string
  /** Commerce's final unit price for the customer group, in the store currency. */
  readonly price: number
  readonly currency: string
}

/**
 * Live product data for the admin preview: the same facts checkout uses plus Commerce's own price. Never
 * memoized. Standalone SKUs Catalog Service cannot price (for example configurable parents or unlinked
 * children) are reported as missing; configurable children with a parentSku are priced via Catalog
 * Service's variants query and inherit their parent's categories and attributes.
 */
export async function lookupPreviewProducts(
  binding: CatalogEndpoint, items: readonly PreviewProductRequest[], needs: ProductLookupNeeds,
  options: ProductLookupOptions & { customerGroup?: string } = {}
): Promise<{ products: PreviewProduct[]; missing: string[] }> {
  const settings = { fetcher: options.fetcher ?? fetch, timeoutMs: options.timeoutMs ?? 5000 }
  const uniqueItems = [...new Map(items.map(item => {
    const normalized = typeof item === 'string' ? { sku: item } : item
    return [normalized.sku, normalized] as const
  })).values()]
  const directSkus = uniqueItems.filter(item => !item.parentSku).map(item => item.sku)
  const parentSkus = [...new Set(uniqueItems.flatMap(item => item.parentSku ? [item.parentSku] : []))]
  const factSkus = [...new Set(uniqueItems.flatMap(item => item.parentSku ? [item.sku, item.parentSku] : [item.sku]))]

  const [products, variantProducts, facts] = await Promise.all([
    directSkus.length
      ? query(binding, {
        query: 'query($skus:[String]){products(skus:$skus){sku name __typename ...on SimpleProductView{price{final{amount{value currency}}}}}}',
        variables: { skus: directSkus }
      }, settings, options.customerGroup).then(json => {
        const parsed = previewResponse.safeParse(json)
        if (!parsed.success) throw new AppError('PRODUCT_LOOKUP_FAILED', 'Product lookup failed.', { details: { reason: 'response' } })
        return new Map(parsed.data.data.products.flatMap(product => product?.price ? [[product.sku, product] as const] : []))
      })
      : Promise.resolve(new Map<string, z.infer<typeof previewProductSchema>>()),
    Promise.all(parentSkus.map(async parentSku => {
      const json = await query(binding, {
        query: 'query($sku:String!){variants(sku:$sku){variants{product{sku name __typename ...on SimpleProductView{price{final{amount{value currency}}}} attributes{name value}}}}}',
        variables: { sku: parentSku }
      }, settings, options.customerGroup)
      const parsed = variantsResponse.safeParse(json)
      if (!parsed.success) throw new AppError('PRODUCT_LOOKUP_FAILED', 'Product lookup failed.', { details: { reason: 'response' } })
      return (parsed.data.data.variants?.variants ?? []).flatMap(entry =>
        entry?.product?.price ? [[`${parentSku}|${entry.product.sku}`, entry.product] as const] : []
      )
    })).then(entries => new Map(entries.flat())),
    lookupProducts(binding, factSkus, { ...needs, attributes: true }, { ...settings, ttlMs: 0 })
  ])

  const resolved = new Map<string, PreviewProduct>()
  const missing: string[] = []
  for (const item of uniqueItems) {
    const product = item.parentSku
      ? variantProducts.get(`${item.parentSku}|${item.sku}`)
      : products.get(item.sku)
    const own = facts.get(item.sku)
    if (!product?.price || !own) {
      missing.push(item.sku)
      continue
    }
    const inherited = item.parentSku && item.parentSku !== item.sku ? facts.get(item.parentSku) : undefined
    resolved.set(item.sku, {
      sku: item.sku, name: product.name ?? item.sku,
      price: product.price.final.amount.value, currency: product.price.final.amount.currency,
      categoryIds: inherited ? [...new Set([...inherited.categoryIds, ...own.categoryIds])] : own.categoryIds,
      attributes: { ...(inherited?.attributes ?? {}), ...own.attributes, ...toAttributes(product) }
    })
  }
  return {
    products: uniqueItems.flatMap(item => {
      const entry = resolved.get(item.sku)
      return entry ? [entry] : []
    }),
    missing
  }
}
