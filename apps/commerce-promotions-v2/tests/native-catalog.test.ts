import { nativeCatalogDraftSchema, nativeCatalogRequestSchema, type NativeCatalogRule } from '../src/types/native-catalog'
import { snapshot } from './fixtures'
import { testDatabase } from './database-fixture'
import type { DbClient } from '@adobe/aio-lib-db'

const get = jest.fn()
const post = jest.fn()
const put = jest.fn()
jest.mock('../src/runtime/commerce-data', () => ({
  commerceDataClient: jest.fn(async () => ({
    client: { get, post, put },
    connection: { storeCode: 'default', currency: 'USD' }
  }))
}))
jest.mock('../src/db/repositories/management', () => ({ currentPublication: jest.fn(), workspaceStores: jest.fn(async () => []) }))
const publication = jest.mocked(require('../src/db/repositories/management') as typeof import('../src/db/repositories/management'))
const { manageNativeCatalog, nativeCatalogFingerprint }: typeof import('../src/runtime/native-catalog') =
  require('../src/runtime/native-catalog')
const metadata = {
  simple_actions: ['by_percent', 'by_fixed', 'to_percent', 'to_fixed'],
  condition_attributes: [
    { attribute_code: 'category_ids', label: 'Category', input_type: 'select', operators: ['()', '!()'], value_source: '/V1/categories' },
    { attribute_code: 'sku', label: 'SKU', input_type: 'text', operators: ['()', '!()'] }
  ]
}
const draft = () => ({
  name: 'Native catalog ten', description: 'Native only', simple_action: 'by_percent' as const, discount_amount: 10,
  customer_group_ids: [0, 1], sort_order: 10, stop_rules_processing: 0 as const, from_date: '', to_date: '',
  condition: { aggregator: 'all' as const, match: true, conditions: [{ attribute_code: 'category_ids', operator: '()', value: '42' }] }
})
const rule = (overrides: Partial<NativeCatalogRule> = {}): NativeCatalogRule => ({
  ...draft(), rule_id: 7, website_ids: [4], is_active: 0, ...overrides
})
const params = { COMMERCE_STORE_ID: '1' }
let db: DbClient
let saved: NativeCatalogRule
beforeAll(async () => { db = await testDatabase() })
beforeEach(() => {
  jest.clearAllMocks()
  publication.workspaceStores.mockResolvedValue([])
  saved = rule()
  publication.currentPublication.mockResolvedValue(snapshot())
  get.mockImplementation((path: string) => ({ json: async () => {
    if (path === 'store/storeViews') return [{ id: 0, code: 'admin', website_id: 0 }, { id: 1, code: 'default', website_id: 4 }]
    if (path === 'catalogPriceRules/metadata') return metadata
    if (path === 'catalogPriceRules/search') return { items: [saved, rule({ rule_id: 8, website_ids: [99] })], total_count: 2 }
    if (path === 'catalogPriceRules/7') return saved
    throw new Error(`Unexpected test GET ${path}`)
  } }))
  post.mockImplementation((_path: string, options: { json: { rule: Partial<NativeCatalogRule> } }) => ({
    json: async () => ({ ...saved, ...options.json.rule })
  }))
  put.mockImplementation((_path: string, options: { json: { rule: Partial<NativeCatalogRule> } }) => ({
    json: async () => ({ ...saved, ...options.json.rule })
  }))
})

test('listing binds website, filters foreign rules and preserves native pagination', async () => {
  const result = await manageNativeCatalog(db, params, { operation: 'nativeCatalogList', page: 2 })
  expect(result).toMatchObject({ websiteId: 4, activationReady: true, rules: [saved], page: 2, total: 2 })
  expect(get.mock.calls.find(([path]) => path === 'catalogPriceRules/search')?.[1].searchParams.get('searchCriteria[currentPage]')).toBe('2')
  expect(post).not.toHaveBeenCalled()
  expect(put).not.toHaveBeenCalled()
})
test('SKU targeting is made available once when the tenant does not offer it, resending the attribute unchanged', async () => {
  const skuAttribute = { attribute_id: 74, attribute_code: 'sku', frontend_input: 'text', is_used_for_promo_rules: '0', scope: 'global' }
  let flagged = false
  const base = get.getMockImplementation()!
  get.mockImplementation((path: string, options?: unknown) => path === 'products/attributes/sku'
    ? { json: async () => skuAttribute }
    : path === 'catalogPriceRules/metadata'
      ? { json: async () => ({ ...metadata, condition_attributes: metadata.condition_attributes
        .filter(attribute => flagged || attribute.attribute_code !== 'sku') }) }
      : base(path, options))
  put.mockImplementation((path: string) => { if (path === 'products/attributes/sku') flagged = true; return { json: async () => ({}) } })
  const result = await manageNativeCatalog(db, params, { operation: 'nativeCatalogList', page: 1 })
  expect(put).toHaveBeenCalledWith('products/attributes/sku', expect.objectContaining({ json: { attribute: { ...skuAttribute, is_used_for_promo_rules: '1' } } }))
  expect(result.metadata?.condition_attributes.map(attribute => attribute.attribute_code)).toContain('sku')
  put.mockClear()
  await manageNativeCatalog(db, params, { operation: 'nativeCatalogList', page: 1 })
  expect(put).not.toHaveBeenCalled()
})
test('create defaults to a draft (inactive) native catalog rule, scoped by the server, with no custom publication', async () => {
  const result = await manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: draft() })
  expect(result).toMatchObject({ rule: saved, fingerprint: nativeCatalogFingerprint(saved) })
  expect(post).toHaveBeenCalledWith('catalogPriceRules', expect.objectContaining({
    retry: 0, json: { rule: { ...draft(), website_ids: [4], is_active: 0 } }
  }))
  expect(nativeCatalogRequestSchema.safeParse({ operation: 'nativeCatalogSave', rule: { ...draft(), is_active: 1 } }).success).toBe(false)
})
test('editing requires a fresh fingerprint and exclusive website scope', async () => {
  const request = { operation: 'nativeCatalogSave', rule: draft(), ruleId: 7, expectedFingerprint: nativeCatalogFingerprint(saved) }
  saved = rule({ name: 'Changed elsewhere' })
  await expect(manageNativeCatalog(db, params, request)).rejects.toMatchObject({ status: 409 })
  saved = rule({ website_ids: [4, 99] })
  await expect(manageNativeCatalog(db, params, { ...request, expectedFingerprint: nativeCatalogFingerprint(saved) })).rejects.toThrow('Only rules on websites that use USD')
  expect(put).not.toHaveBeenCalled()
})
test('editing patches the current ID with the state chosen in the flow, including enabled promotions', async () => {
  const update = { ...draft(), discount_amount: 15 }
  await manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: update, ruleId: 7, expectedFingerprint: nativeCatalogFingerprint(saved) })
  expect(put).toHaveBeenLastCalledWith('catalogPriceRules/7', expect.objectContaining({ json: { rule: { ...update, website_ids: [4], is_active: 0 } } }))
  saved = rule({ is_active: 1 })
  await manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: update, enabled: true, ruleId: 7, expectedFingerprint: nativeCatalogFingerprint(saved) })
  expect(put).toHaveBeenLastCalledWith('catalogPriceRules/7', expect.objectContaining({ json: { rule: { ...update, website_ids: [4], is_active: 1 } } }))
})
const engineProfile = (enabled: boolean, status: string) => ({
  schemaVersion: 2, enabled, websiteId: 'main', websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }],
  promotions: [{
    id: 'catalog', description: 'Custom catalog', status, valid_from: null, valid_to: null, priority: 1,
    requires_redemption: false, scope: 'CATALOG', benefit: { type: 'PERCENT', value: 10 }
  }]
}) as never
test.each([['ACTIVE', true], ['SCHEDULED', true], ['DRAFT', true], ['ACTIVE', false]] as const)(
  'activation readiness with a published %s custom catalog definition in a profile enabled=%s', async (status, enabled) => {
    publication.currentPublication.mockResolvedValue(snapshot({ rules: [], promotion_profile: engineProfile(enabled, status) }))
    const blocked = enabled && status !== 'DRAFT'
    expect(await manageNativeCatalog(db, params, { operation: 'nativeCatalogList', page: 1 })).toMatchObject({
      activationReady: !blocked,
      activationMessage: blocked ? expect.stringContaining('still published') : expect.stringContaining('Commerce owns catalog pricing')
    })
    const activation = manageNativeCatalog(db, params, { operation: 'nativeCatalogStatus', ruleId: 7,
      expectedFingerprint: nativeCatalogFingerprint(saved), enabled: true, confirmed: true })
    if (blocked) {
      await expect(activation).rejects.toMatchObject({ status: 409 })
      expect(put).not.toHaveBeenCalled()
    } else await expect(activation).resolves.toMatchObject({ rule: { is_active: 1 } })
    const enabledSave = manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: draft(), enabled: true })
    if (blocked) {
      await expect(enabledSave).rejects.toMatchObject({ status: 409 })
      expect(post).not.toHaveBeenCalled()
    } else await expect(enabledSave).resolves.toMatchObject({ rule: { is_active: 1 } })
  }
)
test('confirmed activation changes only the native active flag; disabling remains possible without a pricing publication', async () => {
  const request = { operation: 'nativeCatalogStatus', ruleId: 7, expectedFingerprint: nativeCatalogFingerprint(saved), enabled: true, confirmed: true }
  await expect(manageNativeCatalog(db, params, request)).resolves.toMatchObject({ rule: { is_active: 1 } })
  expect(put).toHaveBeenCalledWith('catalogPriceRules/7', expect.objectContaining({ json: { rule: { is_active: 1 } } }))
  saved = rule({ is_active: 1 })
  publication.currentPublication.mockResolvedValue(null)
  await expect(manageNativeCatalog(db, params, { ...request, expectedFingerprint: nativeCatalogFingerprint(saved), enabled: false }))
    .resolves.toMatchObject({ rule: { is_active: 0 } })
})
test.each([
  { attribute_code: 'cost', operator: '==', value: '5' },
  { attribute_code: 'sku', operator: '==', value: 'A' }
])('conditions not advertised by this tenant are rejected before writes: %j', async condition => {
  await expect(manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: {
    ...draft(), condition: { aggregator: 'all', match: true, conditions: [condition] }
  } })).rejects.toMatchObject({ status: 400 })
  expect(post).not.toHaveBeenCalled()
})
test('invalid dates, unsupported fields and missing update proof reject rather than silently changing semantics', () => {
  expect(nativeCatalogDraftSchema.safeParse({ ...draft(), from_date: '2026-02-30' }).success).toBe(false)
  expect(nativeCatalogDraftSchema.safeParse({ ...draft(), from_date: '2026-11-18 12:00:00', to_date: '2026-11-18' }).success).toBe(true)
  expect(nativeCatalogDraftSchema.safeParse({ ...draft(), discount_amount: 101 }).success).toBe(false)
  expect(nativeCatalogRequestSchema.safeParse({ operation: 'nativeCatalogSave', ruleId: 7, rule: draft() }).success).toBe(false)
})
test('native write failures are explicit, not retried, and tell the merchant to reconcile before saving again', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  post.mockReturnValue({ json: async () => { throw new Error('Connection lost') } })
  await expect(manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: draft() })).rejects.toThrow('may have been saved')
  expect(post).toHaveBeenCalledTimes(1)
  log.mockRestore()
})

describe('catalog promotions on several websites', () => {
  const view = (id: number, websiteId: number, currency: string) => ({
    id, code: `view${id}`, name: `View ${id}`, storeId: websiteId, storeCode: `store${websiteId}`, storeName: `Store ${websiteId}`,
    websiteId, websiteCode: `site${websiteId}`, websiteName: `Website ${websiteId}`, currency
  })
  beforeEach(() => { publication.workspaceStores.mockResolvedValue([view(1, 4, 'USD'), view(2, 5, 'USD'), view(3, 6, 'EUR')]) })

  test('lists and edits rules on any website in the store currency; other currencies stay read-only', async () => {
    get.mockImplementation((path: string) => ({ json: async () => {
      if (path === 'store/storeViews') return [{ id: 1, code: 'default', website_id: 4 }]
      if (path === 'catalogPriceRules/metadata') return metadata
      if (path === 'catalogPriceRules/search') return { items: [saved, rule({ rule_id: 8, website_ids: [5] }), rule({ rule_id: 9, website_ids: [6] })], total_count: 3 }
      if (path === 'catalogPriceRules/7') return saved
      throw new Error(`Unexpected test GET ${path}`)
    } }))
    const list = await manageNativeCatalog(db, params, { operation: 'nativeCatalogList', page: 1 })
    expect(list).toMatchObject({ allowedWebsiteIds: [4, 5] })
    expect('rules' in list && list.rules?.map(value => value.rule_id)).toEqual([7, 8])
    await manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: { ...draft(), website_ids: [5, 4] }, ruleId: 7, expectedFingerprint: nativeCatalogFingerprint(saved) })
    expect(put).toHaveBeenLastCalledWith('catalogPriceRules/7', expect.objectContaining({ json: { rule: expect.objectContaining({ website_ids: [4, 5] }) } }))
    await expect(manageNativeCatalog(db, params, { operation: 'nativeCatalogSave', rule: { ...draft(), website_ids: [6] } }))
      .rejects.toThrow('Choose websites that use USD')
  })
})
