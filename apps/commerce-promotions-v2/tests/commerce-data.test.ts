import { rule, context, cart, snapshot, facts } from './fixtures'
import { evaluateTotals } from '../src/engine/evaluators'
import { publicationSchema } from '../src/types/publication'
import { pricingOfferSchema } from '../src/types/offers'
import { businessSchema } from '../src/config/business-fields'
import { targetingLabel } from '../web-src/src/management'

const get = jest.fn()
const clientConstructor = jest.fn((params: { config: object }) => ({ get, config: params.config }))
const association = jest.fn(async () => ({ baseUrl: 'https://na1-sandbox.api.commerce.adobe.com/associated', env: 'saas' }))
class MissingAssociation extends Error {}
const resolveAuth = jest.fn(() => ({ clientId: 'test-only', clientSecrets: ['test-only'] }))
jest.mock('@adobe/aio-commerce-lib-app', () => ({
  getCommerceInstance: association, AssociationRecordNotFoundError: MissingAssociation
}))
jest.mock('@adobe/aio-commerce-sdk/api', () => ({ AdobeCommerceHttpClient: clientConstructor }))
jest.mock('@adobe/aio-commerce-sdk/auth', () => ({ resolveImsAuthParams: resolveAuth }))
jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
const database = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const { commerceDataClient, commerceCatalogConnection, searchCommerce, commerceWebhooks, workspaceAvailable }: typeof import('../src/runtime/commerce-data') = require('../src/runtime/commerce-data')
const params = { COMMERCE_STORE_ID: '1' }
const product = (extra: Record<string, unknown> = {}) => ({
  id: 1, sku: 'A', name: 'Product A', price: 90, type_id: 'simple',
  custom_attributes: [{ attribute_code: 'category_ids', value: ['7'] }], ...extra
})

beforeEach(() => {
  get.mockReset()
  clientConstructor.mockClear()
  association.mockReset().mockResolvedValue({ baseUrl: 'https://na1-sandbox.api.commerce.adobe.com/associated', env: 'saas' })
  resolveAuth.mockReset().mockReturnValue({ clientId: 'test-only', clientSecrets: ['test-only'] })
  get.mockImplementation((endpoint: string) => ({ json: async () => {
    if (endpoint === 'store/storeConfigs') return [{ id: 1, code: 'default', base_currency_code: 'USD' }]
    return { items: [product()], total_count: 1 }
  } }))
})
afterEach(() => jest.restoreAllMocks())

test('management rows describe category and individual-customer union targeting', () => {
  expect(targetingLabel(rule({ skus: ['A', 'B'], category_ids: ['7'], customer_groups: ['1'], customer_ids: ['42', '101'] })))
    .toBe('2 SKUs or 1 category | 1 customer group or 2 customers')
})
test('storage connection failures are surfaced, not reported as usable storage or silent local mode', async () => {
  database.connectDatabase.mockRejectedValue(new Error('App Builder database permission denied'))
  await expect(workspaceAvailable(params)).rejects.toThrow('App Builder database permission denied')
})
test('untargeted management rows do not claim family targeting', () => {
  expect(targetingLabel(rule())).toBe('All products')
})

test('association always wins over a configured test URL and store scope is discovered through REST', async () => {
  const result = await commerceDataClient({
    ...params, COMMERCE_REST_TEST_MODE: 'true', COMMERCE_REST_TEST_BASE_URL: 'https://na1-sandbox.api.commerce.adobe.com/test'
  })
  expect(result.connection).toMatchObject({ source: 'association', baseUrl: 'https://na1-sandbox.api.commerce.adobe.com/associated', storeCode: 'default', currency: 'USD' })
  expect(clientConstructor.mock.calls[1]?.[0].config).toMatchObject({ storeViewCode: 'default' })
})
test('catalog headers bind the configured view to its actual store group and website', async () => {
  const original = get.getMockImplementation()!
  let websiteId = 4
  get.mockImplementation((endpoint: string) => {
    if (endpoint === 'store/storeViews') return { json: async () => [{ id: 1, code: 'default', website_id: 4, store_group_id: 7 }] }
    if (endpoint === 'store/storeGroups') return { json: async () => [{ id: 7, code: 'actual-store', website_id: websiteId }] }
    if (endpoint === 'store/websites') return { json: async () => [{ id: 4, code: 'actual-website' }] }
    return original(endpoint)
  })
  expect(await commerceCatalogConnection(params)).toMatchObject({
    storeCode: 'default', storeGroupCode: 'actual-store', websiteCode: 'actual-website'
  })
  websiteId = 9
  await expect(commerceCatalogConnection(params)).rejects.toMatchObject({ status: 502 })
})
test('unassociated production is blocked; a test connection requires explicit opt-in', async () => {
  association.mockRejectedValue(new MissingAssociation())
  await expect(commerceDataClient({ ...params, COMMERCE_REST_TEST_BASE_URL: 'https://na1-sandbox.api.commerce.adobe.com/test' })).rejects.toMatchObject({ status: 409 })
  expect((await commerceDataClient({
    ...params, COMMERCE_REST_TEST_MODE: 'true', COMMERCE_REST_TEST_BASE_URL: 'https://na1-sandbox.api.commerce.adobe.com/test'
  })).connection.source).toBe('test override')
})
test('unexpected association failures are surfaced, never converted into a test fallback', async () => {
  association.mockRejectedValue(new Error('State service unavailable'))
  await expect(commerceDataClient({ ...params, COMMERCE_REST_TEST_MODE: 'true', COMMERCE_REST_TEST_BASE_URL: 'https://na1-sandbox.api.commerce.adobe.com/test' })).rejects.toThrow('State service unavailable')
})
test.each(['not a URL', 'http://na1.api.commerce.adobe.com/tenant', 'https://untrusted.invalid/tenant', 'https://user:password@na1.api.commerce.adobe.com/tenant'])(
  'unsafe association URL %s is rejected', async baseUrl => {
    association.mockResolvedValue({ baseUrl, env: 'saas' })
    await expect(commerceDataClient(params)).rejects.toMatchObject({ status: 400 })
  }
)
test('a missing configured store never defaults to another tenant store', async () => {
  await expect(commerceDataClient({ COMMERCE_STORE_ID: '99' })).rejects.toMatchObject({ status: 409 })
})
test('credential errors return setup guidance without credential contents', async () => {
  resolveAuth.mockImplementation(() => { throw new Error('sensitive validation details') })
  await expect(commerceDataClient(params)).rejects.toMatchObject({ status: 503, message: expect.stringContaining('Sync the updated Console') })
})
test('product discovery preserves pagination and does not invent absent COGS', async () => {
  const { client } = await commerceDataClient(params)
  const result = await searchCommerce(client, 'products', 'Product', 2, 25)
  expect(result.items[0]).toEqual({ id: 'A', sku: 'A', label: 'Product A (A)', price: 90, productType: 'simple', categoryIds: ['7'] })
  expect(result.items[0]).not.toHaveProperty('cost')
  const criteria: URLSearchParams = get.mock.calls[1]?.[1].searchParams
  expect(criteria.get('searchCriteria[currentPage]')).toBe('2')
  expect(criteria.get('searchCriteria[pageSize]')).toBe('25')
  expect(criteria.get('searchCriteria[filterGroups][0][filters][0][field]')).toBe('sku')
  expect(criteria.get('searchCriteria[filterGroups][0][filters][1][field]')).toBe('name')
})
test.each([
  ['categories', 'categories/list', { id: 7, name: 'Accessories' }, { id: '7', label: 'Accessories' }],
  ['customer-groups', 'customerGroups/search', { id: 0, code: 'Guest' }, { id: '0', label: 'Guest' }],
  ['customers', 'customers/search', { id: 42, firstname: 'Test', lastname: 'Customer', email: 'test@example.invalid', addresses: [{ secret: 'not returned' }] }, { id: '42', label: 'Test Customer (test@example.invalid)' }]
] as const)('normalizes %s without leaking extra REST fields', async (entity, endpoint, raw, expected) => {
  const { client } = await commerceDataClient(params)
  get.mockReturnValue({ json: async () => ({ items: [raw], total_count: 1 }) })
  expect((await searchCommerce(client, entity, '', 1, 25)).items).toEqual([expected])
  expect(get).toHaveBeenLastCalledWith(endpoint, expect.any(Object))
})
test('selected IDs use exact filters rather than shopper-controlled endpoint paths', async () => {
  const { client } = await commerceDataClient(params)
  await searchCommerce(client, 'products', '', 1, 100, ['A'])
  const criteria: URLSearchParams = get.mock.calls[1]?.[1].searchParams
  expect(criteria.get('searchCriteria[filterGroups][0][filters][0][conditionType]')).toBe('in')
  expect(criteria.get('searchCriteria[filterGroups][0][filters][0][value]')).toBe('A')
})
test('REST authorization and malformed data errors do not become empty success lists', async () => {
  const { client } = await commerceDataClient(params)
  get.mockReturnValue({ json: async () => { throw Object.assign(new Error('Forbidden'), { response: new Response(null, { status: 403 }) }) } })
  await expect(searchCommerce(client, 'products', '', 1, 25)).rejects.toMatchObject({ status: 503, message: expect.stringContaining('HTTP 403') })
  jest.spyOn(console, 'error').mockImplementation(() => {})
  get.mockReturnValue({ json: async () => ({ unexpected: true }) })
  await expect(searchCommerce(client, 'products', '', 1, 25)).rejects.toMatchObject({ status: 502 })
})
test.each([
  [new SyntaxError('private upstream content'), 502, 'invalid JSON'],
  [Object.assign(new Error('private timeout details'), { name: 'TimeoutError' }), 504, 'timed out'],
  [Object.assign(new Error('private abort details'), { name: 'AbortError' }), 504, 'timed out']
] as const)('invalid JSON and timeouts return sanitized actionable errors', async (error, status, message) => {
  const { client } = await commerceDataClient(params)
  get.mockReturnValue({ json: async () => { throw error } })
  await expect(searchCommerce(client, 'products', '', 1, 25)).rejects.toMatchObject({ status, message: expect.stringContaining(message) })
})
test('webhook discovery strips URLs, OAuth credentials and headers', async () => {
  const { client } = await commerceDataClient(params)
  get.mockReturnValue({ json: async () => [{
    webhook_method: 'plugin.test', hook_name: 'test', fields: ['quote', { name: 'total' }],
    url: 'https://private.invalid', headers: { authorization: 'secret' }, developer_console_oauth: { client_secret: 'secret' }
  }] })
  expect(await commerceWebhooks(client)).toEqual([{ method: 'plugin.test', name: 'test', fields: ['quote', 'total'] }])
})
test('category targeting discounts products whose live categories match, not unrelated lines', () => {
  const products = facts({ A: { categoryIds: ['7'] } })
  expect(evaluateTotals(cart(), context({ rules: [rule({ category_ids: ['7'] })] }, products))[0]).toMatchObject({ value: { base_discount: 10 } })
  expect(evaluateTotals(cart(), context({ rules: [rule({ category_ids: ['999'] })] }, products))).toEqual([{ op: 'success' }])
  expect(() => evaluateTotals(cart(), context({ rules: [rule({ category_ids: ['7'] })] }))).toThrow('PRODUCT_FACTS_NOT_LOADED')
})
test('individual customer and group targeting form a union; missing and guest identities cannot impersonate a customer', () => {
  const ctx = context({ rules: [rule({ customer_ids: ['42'], customer_groups: ['3'] })] })
  const payload = cart()
  expect(evaluateTotals(payload, ctx)).toEqual([{ op: 'success' }])
  payload.quote.customer_id = 42
  expect(evaluateTotals(payload, ctx)[0]).toMatchObject({ value: { base_discount: 10 } })
  payload.quote.customer_id = 0
  expect(evaluateTotals(payload, ctx)).toEqual([{ op: 'success' }])
  payload.quote.customer_group_id = 3
  expect(evaluateTotals(payload, ctx)[0]).toMatchObject({ value: { base_discount: 10 } })
})
test('removed B2B authoring is absent from business fields and publication rejects its activation', () => {
  expect(businessSchema.some(field => field.name.includes('contract-arbitration'))).toBe(false)
  const { revision: _revision, published_at: _published, ...source } = snapshot()
  const offer = pricingOfferSchema.parse({
    type: 'B2B_CONTRACT', company_id: 'company', unit_price: 60, id: 'contract', description: 'Contract',
    skus: ['A'], priority: 1, status: 'ACTIVE', valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
  })
  expect(() => publicationSchema.parse({ ...source, use_app_management_config: false, offers: [offer] })).toThrow('removed')
  expect(publicationSchema.parse({ ...source, use_app_management_config: false, offers: [{ ...offer, status: 'ARCHIVED' }] }).offers[0]?.status).toBe('ARCHIVED')
})
