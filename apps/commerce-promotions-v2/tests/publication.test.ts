import { testDatabase } from './database-fixture'
import { snapshot, signed, publicKey, rule } from './fixtures'
import { pricingOfferSchema } from '../src/types/offers'

jest.mock('@adobe/aio-commerce-lib-config', () => ({
  initialize: jest.fn(), getConfiguration: jest.fn(), getScopeTree: jest.fn(), byScopeId: jest.fn()
}))
jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
jest.mock('../src/db/repositories/publications', () => ({ savePublication: jest.fn() }))
jest.mock('../src/cache/state-sync', () => ({ notifyRevision: jest.fn() }))

const { publicationSchema, main }: typeof import('../actions/config-sync') = require('../actions/config-sync')
const database = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const repository = jest.mocked(require('../src/db/repositories/publications') as typeof import('../src/db/repositories/publications'))
const state = jest.mocked(require('../src/cache/state-sync') as typeof import('../src/cache/state-sync'))

const publication = () => {
  const { revision: _revision, published_at: _published, ...source } = snapshot()
  return { ...source, use_app_management_config: false }
}

test('publication schema accepts supported canonical data', () => {
  expect(publicationSchema.parse(publication()).store_id).toBe(1)
})
test('unsafe unsupported mutations are rejected explicitly at publish time', () => {
  expect(() => publicationSchema.parse({ ...publication(), rules: [rule({ requires_redemption: true })] })).toThrow('reservation')
  expect(() => publicationSchema.parse({ ...publication(), rules: [rule({ scope: 'SHIPPING' })] })).toThrow('Shipping')
  const offer = { description: 'Removed', status: 'ACTIVE', priority: 1, skus: ['A'], valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z' }
  expect(() => publicationSchema.parse({ ...publication(), offers: [{ ...offer, id: 'freight', type: 'FREIGHT_CREDIT', eligibility_definition: 'weight', density_unit: 'KG_PER_M3', amount: 10, maximum_credit: 50 }] })).toThrow('Freight-density credit')
  expect(publicationSchema.parse({ ...publication(), offers: [{ ...offer, id: 'gift', type: 'GWP', gift_sku: 'GIFT', buy_quantity: 1, gift_quantity: 1 }] }).offers).toHaveLength(1)
  expect(() => publicationSchema.parse({ ...publication(), offers: [{ ...offer, id: 'moq', type: 'MOQ', minimum_quantity: 5 }] })).toThrow('Archive these campaigns')
  expect(publicationSchema.parse({ ...publication(), offers: [{ ...offer, id: 'moq', type: 'MOQ', minimum_quantity: 5, status: 'ARCHIVED' }] }).offers).toHaveLength(1)
})
test('legacy publications with a stored catalog, contracts and removed settings still parse without them', () => {
  const legacy = {
    ...publication(),
    catalog: [{ sku: 'A', family_id: 'family', base_unit_price: 100, cogs: 70 }],
    contracts: [{ company_id: 'C1', sku: 'A', unit_price: 90 }],
    config: { ...publication().config, general: { ...publication().config.general, catalog_price_source: 'COMMERCE' }, margin_protection: { enforce_margin_floor: true } }
  }
  const parsed = publicationSchema.parse(legacy)
  expect(parsed).not.toHaveProperty('catalog')
  expect(parsed).not.toHaveProperty('contracts')
  expect(parsed.config).toEqual(publication().config)
})
test('publishing requires its separately provisioned signing key', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect((await main(signed(publication()))).statusCode).toBe(401)
    const params = signed({ ...publication(), rules: [rule({ scope: 'SHIPPING' })] })
    params.PUBLISH_PUBLIC_KEY = publicKey
    expect((await main(params)).statusCode).toBe(400)
  } finally {
    jest.restoreAllMocks()
  }
})

test('successful publication persists before notification and never activates the current container', async () => {
  const db = await testDatabase()
  database.connectDatabase.mockResolvedValue(db)
  repository.savePublication.mockResolvedValue(undefined)
  state.notifyRevision.mockResolvedValue(undefined)
  const offers = [pricingOfferSchema.parse({
    id: 'bogo', description: 'BOGO', type: 'BOGO', buy: 2, free: 1, status: 'ACTIVE', priority: 1,
    skus: ['A'], valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z'
  })]
  const params = signed({ ...publication(), offers })
  params.PUBLISH_PUBLIC_KEY = publicKey
  const previousSnapshot = globalThis.commercePromotionsSnapshot
  const result = await main(params)
  expect(result.statusCode).toBe(200)
  expect(result.body).toMatchObject({ status: 'PUBLISHED_PENDING_DEPLOYMENT', revision: expect.any(String) })
  expect(repository.savePublication).toHaveBeenCalled()
  expect(repository.savePublication).toHaveBeenCalledWith(db, expect.objectContaining({ offers }))
  expect(state.notifyRevision).toHaveBeenCalled()
  expect(repository.savePublication.mock.invocationCallOrder[0]).toBeLessThan(state.notifyRevision.mock.invocationCallOrder[0]!)
  expect(globalThis.commercePromotionsSnapshot).toBe(previousSnapshot)
})

test('a State failure after commit returns an explicit committed revision and HTTP 503', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  const db = await testDatabase()
  database.connectDatabase.mockResolvedValue(db)
  repository.savePublication.mockResolvedValue(undefined)
  state.notifyRevision.mockRejectedValue(new Error('State disconnected'))
  const params = signed(publication())
  params.PUBLISH_PUBLIC_KEY = publicKey
  try {
    const result = await main(params)
    expect(result.statusCode).toBe(503)
    expect(result.body).toMatchObject({
      committedRevision: expect.any(String), status: 'DATABASE_COMMITTED_NOTIFICATION_FAILED'
    })
  } finally {
    jest.restoreAllMocks()
  }
})
