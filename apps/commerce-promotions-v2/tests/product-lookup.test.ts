import { clearProductLookupMemo, lookupProducts, lookupPreviewProducts, type CatalogEndpoint } from '../src/runtime/product-lookup'
import { AppError } from '../src/errors'
import { loadProductFacts } from '../src/runtime/webhook'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import type { Snapshot } from '../src/types/rules'
import { rule, snapshot } from './fixtures'

const binding: CatalogEndpoint = {
  graphqlUrl: 'https://commerce.example/tenant/graphql', storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main'
}

type Product = { sku: string; categoryIds?: string[]; attributes?: { name: string; value: unknown }[] }
/** Catalog Service stub: products(skus) answers attributes; aliased productSearch answers category membership. */
function catalogService(products: Product[]) {
  const calls: { query: string; variables: Record<string, string[] | string> }[] = []
  const fetcher = jest.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    calls.push(body)
    const skus: string[] = body.variables.skus
    const data = body.query.includes('productSearch')
      ? Object.fromEntries(Object.entries(body.variables).filter(([key]) => key !== 'skus').map(([alias, id]) => [alias, {
        items: products.filter(product => skus.includes(product.sku) && product.categoryIds?.includes(String(id)))
          .map(product => ({ productView: { sku: product.sku } }))
      }]))
      : { products: products.filter(product => skus.includes(product.sku)) }
    return new Response(JSON.stringify({ data }), { status: 200 })
  }) as unknown as typeof fetch
  return { fetcher, calls }
}

beforeEach(() => clearProductLookupMemo())

test('resolves category membership by searching each referenced category for the cart SKUs, and keeps scalar attributes', async () => {
  const service = catalogService([{
    sku: 'TEE', categoryIds: ['10', '12'],
    attributes: [{ name: 'color', value: 'Blue' }, { name: 'weight', value: 2 }, { name: 'inventory', value: { qty: 1 } }]
  }])
  const facts = await lookupProducts(binding, ['TEE', 'TEE'], { categoryIds: ['10', '11', '404'], attributes: true }, { fetcher: service.fetcher })
  expect(facts.get('TEE')).toEqual({ categoryIds: ['10'], attributes: { color: 'Blue', weight: 2 } })
  const search = service.calls.find(call => call.query.includes('productSearch'))!
  expect(search.query).toContain('{attribute:"categoryIds",eq:$c0},{attribute:"sku",in:$skus}')
  expect(search.variables).toEqual({ skus: ['TEE'], c0: '10', c1: '11', c2: '404' })
  expect(service.calls.find(call => !call.query.includes('productSearch'))!.query).not.toContain('categories')
})

test('logs one timing event per lookup with memo effectiveness', async () => {
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  const service = catalogService([{ sku: 'TEE', categoryIds: ['10'] }])
  await lookupProducts(binding, ['TEE', 'GONE'], { categoryIds: ['10'], attributes: false }, { fetcher: service.fetcher })
  await lookupProducts(binding, ['TEE', 'GONE'], { categoryIds: ['10'], attributes: false }, { fetcher: service.fetcher })
  const events = info.mock.calls.map(([line]) => JSON.parse(String(line)))
  expect(events).toEqual([
    expect.objectContaining({ event: 'product_lookup', skus: 2, fetchedSkus: 0, fetchedMemberships: 2, unresolved: 1, durationMs: expect.any(Number) }),
    expect.objectContaining({ event: 'product_lookup', skus: 2, fetchedSkus: 0, fetchedMemberships: 0, unresolved: 1 })
  ])
  info.mockRestore()
})

test('SKUs Catalog Service does not return, such as configurable children, have no facts', async () => {
  const service = catalogService([])
  const facts = await lookupProducts(binding, ['CHILD-BLUE-M'], { categoryIds: ['10'], attributes: true }, { fetcher: service.fetcher })
  expect(facts.get('CHILD-BLUE-M')).toEqual({ categoryIds: [], attributes: {} })
})

test('memoizes attributes and category membership until the TTL expires', async () => {
  const service = catalogService([{ sku: 'TEE', categoryIds: ['10'] }])
  let now = 1000
  const options = { fetcher: service.fetcher, ttlMs: 60_000, now: () => now }
  await lookupProducts(binding, ['TEE'], { categoryIds: ['10'], attributes: true }, options)
  await lookupProducts(binding, ['TEE'], { categoryIds: ['10'], attributes: true }, options)
  expect(service.calls).toHaveLength(2)
  now += 60_000
  await lookupProducts(binding, ['TEE'], { categoryIds: ['10'], attributes: true }, options)
  expect(service.calls).toHaveLength(4)
})

test('a TTL of zero always reads live', async () => {
  const service = catalogService([{ sku: 'TEE' }])
  await lookupProducts(binding, ['TEE'], { categoryIds: [], attributes: true }, { fetcher: service.fetcher, ttlMs: 0 })
  await lookupProducts(binding, ['TEE'], { categoryIds: [], attributes: true }, { fetcher: service.fetcher, ttlMs: 0 })
  expect(service.calls).toHaveLength(2)
})

test('batches large carts', async () => {
  const skus = Array.from({ length: 250 }, (_, index) => `SKU-${index}`)
  const service = catalogService(skus.map(sku => ({ sku })))
  const facts = await lookupProducts(binding, skus, { categoryIds: [], attributes: true }, { fetcher: service.fetcher })
  expect(service.calls.map(call => call.variables.skus!.length)).toEqual([100, 100, 50])
  expect(facts.size).toBe(250)
})

test.each([
  ['a timeout', async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }],
  ['an HTTP error', async () => new Response('', { status: 502 })],
  ['GraphQL errors', async () => new Response(JSON.stringify({ errors: [{ message: 'bad' }] }), { status: 200 })],
  ['an unexpected response', async () => new Response(JSON.stringify({ data: { products: 'x' } }), { status: 200 })]
])('fails with PRODUCT_LOOKUP_FAILED on %s and memoizes nothing', async (_label, respond) => {
  const fetcher = jest.fn(respond) as unknown as typeof fetch
  await expect(lookupProducts(binding, ['TEE'], { categoryIds: [], attributes: true }, { fetcher }))
    .rejects.toMatchObject({ code: 'PRODUCT_LOOKUP_FAILED' })
  await expect(lookupProducts(binding, ['TEE'], { categoryIds: [], attributes: true }, { fetcher })).rejects.toBeInstanceOf(AppError)
  expect(fetcher).toHaveBeenCalledTimes(2)
})

describe('loadProductFacts store binding', () => {
  const codes = { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' }
  const categorySnapshot = (storefront?: Snapshot['storefront']) =>
    compileSnapshot(snapshot({ rules: [rule({ category_ids: ['10'] })], ...storefront ? { storefront } : {} }))

  test('prefers the associated tenant URL over the recorded one', async () => {
    const service = catalogService([{ sku: 'TEE' }])
    await loadProductFacts(categorySnapshot({ ...codes, graphqlUrl: 'https://old.example/graphql' }), ['TEE'], {
      fetcher: service.fetcher, graphqlUrl: async () => 'https://tenant.example/graphql'
    })
    expect(service.fetcher).toHaveBeenCalledWith('https://tenant.example/graphql', expect.anything())
  })

  test('falls back to the recorded URL when the association cannot be read', async () => {
    const service = catalogService([{ sku: 'TEE' }])
    await loadProductFacts(categorySnapshot({ ...codes, graphqlUrl: 'https://old.example/graphql' }), ['TEE'], {
      fetcher: service.fetcher, graphqlUrl: async () => undefined
    })
    expect(service.fetcher).toHaveBeenCalledWith('https://old.example/graphql', expect.anything())
  })

  test.each([
    ['no store codes', undefined, 'https://tenant.example/graphql'],
    ['codes but no URL from anywhere', codes, undefined]
  ] as const)('fails with STOREFRONT_BINDING_MISSING given %s', async (_label, storefront?: Snapshot['storefront'], graphqlUrl?: string) => {
    const fetcher = jest.fn() as unknown as typeof fetch
    await expect(loadProductFacts(categorySnapshot(storefront), ['TEE'], { fetcher, graphqlUrl: async () => graphqlUrl }))
      .rejects.toMatchObject({ code: 'STOREFRONT_BINDING_MISSING' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('lookupPreviewProducts configurable variants', () => {
  test('prices a configurable variant via variants(sku) and inherits parent categories and attributes', async () => {
    const fetcher = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      const query: string = body.query
      if (query.includes('variants(sku:')) {
        return new Response(JSON.stringify({
          data: {
            variants: {
              variants: [{
                product: {
                  sku: 'DroidView1-Starlight-512GB', name: 'DroidView 1 Starlight 512GB', __typename: 'SimpleProductView',
                  price: { final: { amount: { value: 799, currency: 'USD' } } },
                  attributes: [{ name: 'color', value: 'Starlight' }]
                }
              }]
            }
          }
        }), { status: 200 })
      }
      if (query.includes('productSearch')) {
        return new Response(JSON.stringify({
          data: { c0: { items: [{ productView: { sku: 'DroidView1' } }] } }
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        data: {
          products: [{
            sku: 'DroidView1',
            attributes: [{ name: 'brand', value: 'Droid' }, { name: 'color', value: 'Default' }]
          }]
        }
      }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await lookupPreviewProducts(
      binding,
      [{ sku: 'DroidView1-Starlight-512GB', parentSku: 'DroidView1' }],
      { categoryIds: ['10'], attributes: true },
      { fetcher, customerGroup: '2' }
    )

    expect(result.missing).toEqual([])
    expect(result.products).toEqual([{
      sku: 'DroidView1-Starlight-512GB',
      name: 'DroidView 1 Starlight 512GB',
      price: 799,
      currency: 'USD',
      categoryIds: ['10'],
      attributes: { brand: 'Droid', color: 'Starlight' }
    }])
  })

  test('reports a configurable variant as missing when Catalog Service variants does not return a price', async () => {
    const fetcher = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if (String(body.query).includes('variants(sku:')) {
        return new Response(JSON.stringify({ data: { variants: { variants: [] } } }), { status: 200 })
      }
      return new Response(JSON.stringify({ data: { products: [] } }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await lookupPreviewProducts(
      binding,
      [{ sku: 'DroidView1-Starlight-512GB', parentSku: 'DroidView1' }],
      { categoryIds: [], attributes: false },
      { fetcher }
    )
    expect(result.products).toEqual([])
    expect(result.missing).toEqual(['DroidView1-Starlight-512GB'])
  })
})
