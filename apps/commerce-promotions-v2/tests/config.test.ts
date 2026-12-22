import { configSchema, defaultConfig } from '../src/types/config'
import { snapshotSchema, ruleSchema } from '../src/types/rules'
import { businessSchema, configFromAppManagement } from '../src/config/business-fields'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { snapshot, rule } from './fixtures'

test('App Management defaults round-trip to canonical nested configuration', () => {
  expect(configFromAppManagement(businessSchema.map(field => ({ name: field.name, value: field.default })))).toEqual(defaultConfig)
})
test('legacy pricing, margin and B2B settings are ignored wherever stored configuration is read', () => {
  const legacyEntries = [
    { name: 'general-unit-pricing-mode', value: 'LINE_DISCOUNT' }, { name: 'general-catalog-price-source', value: 'COMMERCE' },
    { name: 'margin-protection-enforce-margin-floor', value: true }
  ]
  const entries = [...businessSchema.map(field => ({ name: field.name, value: field.default })), ...legacyEntries]
  expect(configFromAppManagement(entries)).toEqual(defaultConfig)
  expect(configSchema.parse({
    general: { enabled: false, unit_pricing_mode: 'LINE_DISCOUNT', catalog_price_source: 'COMMERCE' },
    margin_protection: { enforce_margin_floor: true }, b2b_settings: { contract_arbitration: 'LOWEST' }
  })).toEqual({ ...defaultConfig, general: { ...defaultConfig.general, enabled: false } })
})
test('invalid config and unknown properties reject', () => {
  expect(() => configSchema.parse({ general: { enabled: 'true' } })).toThrow()
  expect(() => configSchema.parse({ unexpected: true })).toThrow()
  expect(() => configFromAppManagement([])).toThrow('Missing')
})
test('malformed dates, reversed windows and duplicate IDs reject', () => {
  expect(() => ruleSchema.parse({ ...rule(), valid_to: 'yesterday' })).toThrow()
  expect(() => ruleSchema.parse({ ...rule(), valid_to: '2019-01-01T00:00:00Z' })).toThrow()
  expect(() => snapshotSchema.parse({ ...snapshot(), rules: [rule(), rule()] })).toThrow('Duplicate')
})
test('compilation freezes nested rules, configuration and lookup needs', () => {
  const compiled = compileSnapshot(snapshot())
  expect(Object.isFrozen(compiled.data.config.general)).toBe(true)
  expect(Object.isFrozen(compiled.data.rules[0]?.skus)).toBe(true)
  expect(Object.isFrozen(compiled.lookup.categoryIds)).toBe(true)
})
test('compilation ignores removed offer types and catalog-scope engine promotions from older publications', () => {
  const window = { status: 'ACTIVE', priority: 1, skus: ['A'], valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z' }
  const engine = (id: string, scope: string) => ({
    id, description: id, status: 'ACTIVE', valid_from: null, valid_to: null, priority: 1, requires_redemption: false,
    scope, benefit: { type: 'PERCENT', value: 10 }
  })
  const compiled = compileSnapshot(snapshot({
    offers: [
      { ...window, id: 'map', description: 'MAP', type: 'MAP', minimum_price: 90 },
      { ...window, id: 'bogo', description: 'BOGO', type: 'BOGO', buy: 1, free: 1 }
    ] as never,
    promotion_profile: {
      schemaVersion: 2, enabled: true, websiteId: 'main', websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }],
      promotions: [engine('catalog', 'CATALOG'), engine('cart', 'CART')]
    } as never
  }))
  expect(compiled.data.offers.map(offer => offer.id)).toEqual(['bogo'])
  expect(compiled.offersBySku.get('A')?.map(offer => offer.id)).toEqual(['bogo'])
  expect(compiled.data.promotion_profile?.promotions.map(promotion => promotion.id)).toEqual(['cart'])
  expect(compiled.promotionsById.has('catalog')).toBe(false)
})
test('lookup needs cover the categories of evaluable rules only', () => {
  expect(compileSnapshot(snapshot()).lookup).toEqual({ categoryIds: [], attributes: false })
  expect(compileSnapshot(snapshot({ rules: [
    rule({ id: 'b', category_ids: ['20', '10'] }),
    rule({ id: 'coupon', status: 'DRAFT', requires_redemption: true, category_ids: ['30'] }),
    rule({ id: 'draft', status: 'DRAFT', category_ids: ['40'] }),
    rule({ id: 'archived', status: 'ARCHIVED', category_ids: ['50'] })
  ] })).lookup).toEqual({ categoryIds: ['10', '20', '30'], attributes: false })
})
