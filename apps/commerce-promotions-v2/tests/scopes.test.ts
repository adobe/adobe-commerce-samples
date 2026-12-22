jest.mock('../src/runtime/commerce-data', () => ({ commerceDataClient: jest.fn() }))
import { compileSnapshot, snapshotForStoreView } from '../src/cache/compile-snapshot'
import { evaluateTotals } from '../src/engine/evaluators'
import { executePromotionsQuery } from '../src/storefront/promotions-graphql'
import { pricingOfferSchema } from '../src/types/offers'
import { scopeLabel } from '../src/types/scope'
import { inScopeFilter, scopeFromViews, selectedViews, validateScope } from '../web-src/src/scope'
import { cart, rule, snapshot, now, storeMap } from './fixtures'
const { nativeFreeShippingRule }: typeof import('../src/runtime/free-shipping') = require('../src/runtime/free-shipping')

const offer = (extra: Record<string, unknown>) => pricingOfferSchema.parse({
  id: 'offer', description: 'Offer', status: 'ACTIVE', priority: 10,
  valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', ...extra
})
const rules = [
  rule({ id: 'legacy', description: 'Legacy (no scope)' }),
  rule({ id: 'outlet', description: 'Outlet only', website_ids: ['2'] }),
  rule({ id: 'french', description: 'French view', website_ids: ['1'], store_view_ids: ['2'] }),
  rule({ id: 'everywhere', description: 'Both USD websites', website_ids: ['1', '2'] })
]
const published = compileSnapshot(snapshot({ rules, stores: storeMap, storefront: { storeCode: 'default', websiteCode: 'base', storeGroupCode: 'main' } }))
const ids = (storeViewId: number) => snapshotForStoreView(published, storeViewId)?.data.rules.map(value => value.id)

describe('checkout scoping', () => {
  test('each store view sees only its promotions; promotions without a scope stay on the app website', () => {
    expect(ids(1)).toEqual(['everywhere', 'legacy'])
    expect(ids(2)).toEqual(['everywhere', 'french', 'legacy'])
    expect(ids(3)).toEqual(['everywhere', 'outlet'])
  })
  test('store views in another currency, unknown store views and pre-scope publications get no promotions elsewhere', () => {
    expect(snapshotForStoreView(published, 4)).toBeUndefined()
    expect(snapshotForStoreView(published, 99)).toBeUndefined()
    const legacy = compileSnapshot(snapshot({ rules }))
    expect(snapshotForStoreView(legacy, 1)).toBe(legacy)
    expect(snapshotForStoreView(legacy, 3)).toBeUndefined()
  })
  test('a scoped view is compiled once, uses the view store codes, and prices carts from that store view only', () => {
    const outlet = snapshotForStoreView(published, 3)!
    expect(snapshotForStoreView(published, 3)).toBe(outlet)
    expect(outlet.data.storefront).toMatchObject({ storeCode: 'outlet', websiteCode: 'outlet', storeGroupCode: 'outlet' })
    const context = { snapshot: outlet, time: now, checkBudget: () => {} }
    const outletCart = cart({ quote: { ...cart().quote, store_id: 3 } })
    // 10% (everywhere) then 10% compounding (outlet) on 100.00.
    expect(evaluateTotals(outletCart, context)[0]).toMatchObject({ value: { base_discount: 19, discount_rule_id_array: ['everywhere', 'outlet'] } })
    expect(() => evaluateTotals(cart(), context)).toThrow('CART_CONTEXT_MISMATCH')
  })
})

describe('scope validation and labels', () => {
  test('free shipping cannot be narrowed to store views, and its Commerce rule targets the chosen websites', () => {
    expect(() => offer({ type: 'FREE_SHIPPING', minimum_subtotal: 50, website_ids: ['1'], store_view_ids: ['2'] })).toThrow('whole websites')
    const scoped = offer({ type: 'FREE_SHIPPING', minimum_subtotal: 50, website_ids: ['1', '2'] })
    expect(nativeFreeShippingRule(scoped as never, 1, [0], now).website_ids).toEqual([1, 2])
    expect(nativeFreeShippingRule(offer({ type: 'FREE_SHIPPING', minimum_subtotal: 50 }) as never, 1, [0], now).website_ids).toEqual([1])
  })
  test('labels name a website, a store view or a count', () => {
    expect(scopeLabel({}, storeMap, 1)).toBe('Main Website')
    expect(scopeLabel({ website_ids: ['1', '2'] }, storeMap, 1)).toBe('2 websites')
    expect(scopeLabel({ website_ids: ['1', '2', '3'] }, storeMap, 1)).toBe('All websites')
    expect(scopeLabel({ website_ids: ['1'], store_view_ids: ['2'] }, storeMap, 1)).toBe('Main Store · French')
    expect(scopeLabel({ website_ids: ['1', '2'], store_view_ids: ['2', '3'] }, storeMap, 1)).toBe('2 store views')
  })
})

describe('admin scope picker and filter', () => {
  test('selected store views turn into whole websites or narrowed store views', () => {
    expect(scopeFromViews([1, 2], storeMap)).toEqual({ website_ids: ['1'] })
    expect(scopeFromViews([2], storeMap)).toEqual({ website_ids: ['1'], store_view_ids: ['2'] })
    expect(scopeFromViews([1, 2, 3], storeMap)).toEqual({ website_ids: ['1', '2'] })
    expect(scopeFromViews([2, 3], storeMap)).toEqual({ website_ids: ['1', '2'], store_view_ids: ['2', '3'] })
    expect(scopeFromViews([2], storeMap, true)).toEqual({ website_ids: ['1'] })
    expect(selectedViews({}, storeMap, 1)).toEqual([1, 2])
    expect(selectedViews({ website_ids: ['1'], store_view_ids: ['2'] }, storeMap, 1)).toEqual([2])
  })
  test('an empty selection or another currency is rejected', () => {
    expect(() => validateScope([], storeMap, 'USD')).toThrow('at least one')
    expect(() => validateScope([1, 4], storeMap, 'USD')).toThrow('EU Website uses EUR')
    expect(() => validateScope([], [], 'USD')).not.toThrow()
  })
  test('the list filter shows promotions that apply anywhere in the chosen website, store or store view', () => {
    const shown = (filter: string) => rules.filter(value => inScopeFilter(value, filter, storeMap, 1)).map(value => value.id)
    expect(shown('all')).toEqual(['legacy', 'outlet', 'french', 'everywhere'])
    expect(shown('w:1')).toEqual(['legacy', 'french', 'everywhere'])
    expect(shown('s:2')).toEqual(['outlet', 'everywhere'])
    expect(shown('v:1')).toEqual(['legacy', 'everywhere'])
    expect(shown('v:4')).toEqual([])
  })
})

describe('storefront feed by store view', () => {
  const sources = (storeViewCode?: string) => ({
    snapshot: async () => published.data, pricing: async () => published, now: () => now,
    catalog: async () => ({ websiteId: 1, rules: [
      { rule_id: 5, name: 'Outlet prices', is_active: 1, website_ids: [2], customer_group_ids: [0], simple_action: 'by_percent',
        discount_amount: 20, sort_order: 1, from_date: '', to_date: '', condition: {} }
    ] }),
    ...storeViewCode ? { storeViewCode } : {}
  })
  const list = async (query: string, storeViewCode?: string) => {
    const result = await executePromotionsQuery(query, undefined, sources(storeViewCode))
    return ('data' in result ? result.data?.activePromotions as { id: string }[] : []).map(value => value.id)
  }
  test('lists the promotions of the requested store view, the Store header, or the app store view', async () => {
    expect(await list('{ activePromotions { id } }')).toEqual(['everywhere', 'legacy'])
    expect(await list('{ activePromotions(storeViewCode: "outlet") { id } }')).toEqual(['catalog:5', 'everywhere', 'outlet'])
    expect(await list('{ activePromotions { id } }', 'fr')).toEqual(['everywhere', 'french', 'legacy'])
    expect(await list('{ activePromotions(storeViewCode: "eu") { id } }')).toEqual([])
    expect(await list('{ activePromotions(storeViewCode: "missing") { id } }')).toEqual([])
  })
})
