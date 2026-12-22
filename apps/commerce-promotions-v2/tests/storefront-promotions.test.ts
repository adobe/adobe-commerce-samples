import { activeStorefrontPromotions, type CatalogRuleSource } from '../src/storefront/active-promotions'
import { executePromotionsQuery } from '../src/storefront/promotions-graphql'
import { pricingOfferSchema } from '../src/types/offers'
import { rule, snapshot, now } from './fixtures'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { approachingPromotions } from '../src/storefront/approaching-promotions'

const offer = (extra: Record<string, unknown>) => pricingOfferSchema.parse({
  id: 'offer', description: 'Offer', status: 'ACTIVE', priority: 10,
  valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', ...extra
})
const catalogRule = (extra: Partial<CatalogRuleSource> = {}): CatalogRuleSource => ({
  rule_id: 4, name: 'Summer prices', is_active: 1, website_ids: [1], customer_group_ids: [0, 1], simple_action: 'by_percent',
  discount_amount: 15, sort_order: 1, from_date: '', to_date: '',
  condition: { aggregator: 'all', match: true, conditions: [{ attribute_code: 'sku', operator: '()', value: 'A, B' }] }, ...extra
})
const published = snapshot({
  rules: [
    rule({ id: 'ten', description: 'Ten off', value: 10, minimum_subtotal: 100, category_ids: ['9'] }),
    rule({ id: 'vip', description: 'VIP', kind: 'FIXED', value: 5, customer_groups: ['3'] }),
    rule({ id: 'tiers', description: 'Tiers', kind: 'MILESTONE', value: 0, milestones: [{ threshold: 100, discount: 10 }, { threshold: 200, discount: 25 }] }),
    rule({ id: 'personal', description: 'Personal', customer_ids: ['42'] }),
    rule({ id: 'coupon', description: 'Coupon only', status: 'DRAFT', requires_redemption: true }),
    rule({ id: 'later', description: 'Later', status: 'SCHEDULED', valid_from: '2099-01-01T00:00:00Z', valid_to: '2099-02-01T00:00:00Z' })
  ],
  offers: [
    offer({ id: 'ship', description: 'Ship free', type: 'FREE_SHIPPING', minimum_subtotal: 50 }),
    offer({ id: 'tie', description: 'Shirt earns a tie', type: 'BOGO', skus: ['SHIRT'], reward_skus: ['TIE'], buy: 2, free: 1, reward_percent: 50 })
  ]
})
const catalog = { websiteId: 1, rules: [catalogRule(), catalogRule({ rule_id: 5, is_active: 0 }), catalogRule({ rule_id: 6, to_date: '2020-01-01' })] }

test('lists only live automatic promotions with shopper-ready summaries: catalog, cart, then shipping, by priority and ID', () => {
  const list = activeStorefrontPromotions(published, now, {}, catalog)
  expect(list.map(item => [item.id, item.type, item.summary])).toEqual([
    ['catalog:4', 'CATALOG_PRICE', '15% off'],
    ['ten', 'PERCENT_OFF', '10% off on orders of $100.00 or more'],
    ['tie', 'BUY_X_GET_Y', 'Buy 2, get 1 reward item 50% off'],
    ['tiers', 'SPEND_MORE_SAVE_MORE', 'Spend $100.00, save $10.00; Spend $200.00, save $25.00'],
    ['vip', 'AMOUNT_OFF', '$5.00 off'],
    ['ship', 'FREE_SHIPPING', 'Free shipping on orders of $50.00 or more']
  ])
  expect(list.find(item => item.id === 'catalog:4')).toMatchObject({ skus: ['A', 'B'], appliesToAllProducts: false, customerGroupIds: ['0', '1'] })
})

test('filters by customer group, product, category and type', () => {
  const ids = (filters: Parameters<typeof activeStorefrontPromotions>[2]) => activeStorefrontPromotions(published, now, filters, catalog).map(item => item.id)
  expect(ids({ customerGroupId: '0' })).not.toContain('vip')
  expect(ids({ customerGroupId: '3' })).toContain('vip')
  expect(ids({ sku: 'TIE' })).toEqual(['tie', 'tiers', 'vip', 'ship'])
  expect(ids({ categoryId: '9' })).toEqual(['ten', 'tiers', 'vip', 'ship'])
  expect(ids({ types: ['FREE_SHIPPING'] })).toEqual(['ship'])
})

test('the GraphQL query returns requested fields and cannot change anything', async () => {
  const sources = { snapshot: async () => published, catalog: async () => catalog, now: () => now }
  const result = await executePromotionsQuery(
    'query($sku:String){ activePromotions(sku:$sku, types:[BUY_X_GET_Y]){ id name summary skus rewardSkus } }', { sku: 'SHIRT' }, sources)
  expect(result).toEqual({ data: { activePromotions: [{ id: 'tie', name: 'Shirt earns a tie', summary: 'Buy 2, get 1 reward item 50% off', skus: ['SHIRT'], rewardSkus: ['TIE'] }] } })
  expect((await executePromotionsQuery('mutation { activePromotions { id } }', undefined, sources)).errors?.length).toBeGreaterThan(0)
  expect(await executePromotionsQuery('x'.repeat(10_001), undefined, sources)).toEqual({ errors: [{ message: 'Query is too large.' }] })
})

test('catalog promotions are optional: cart and shipping promotions still list without them', async () => {
  const result = await executePromotionsQuery('{ activePromotions { id } }', undefined, { snapshot: async () => published, catalog: async () => undefined, now: () => now })
  const data = 'data' in result ? result.data as { activePromotions: { id: string }[] } : undefined
  expect(data?.activePromotions.map(item => item.id)).toEqual(['ten', 'tie', 'tiers', 'vip', 'ship'])
})

describe('storefront-promotions action', () => {
  jest.mock('../src/cache/published-cache', () => ({ getPublishedSnapshot: jest.fn(async () => ({ data: published })) }))
  jest.mock('../src/runtime/commerce-data', () => ({ commerceDataClient: jest.fn(async () => { throw new Error('offline') }) }))
  const { main }: typeof import('../actions/storefront-promotions') = require('../actions/storefront-promotions')
  const introspection = '{ __schema { queryType { name } } }'
  beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => {}) })

  test.each([
    ['a JSON POST, which Runtime parses into params (how GraphQL tools send introspection)', { __ow_method: 'post', query: introspection }],
    ['a GET query string', { __ow_method: 'get', query: introspection }],
    ['a raw-http body', { __ow_method: 'post', __ow_body: Buffer.from(JSON.stringify({ query: introspection })).toString('base64') }],
    ['a browser GraphQL client on any origin', { __ow_method: 'post', query: introspection, __ow_headers: { origin: 'https://studio.apollographql.com' } }]
  ])('answers %s', async (_label, params) => {
    const result = await main(params as never)
    expect(result.statusCode).toBe(200)
    expect(result.body).toEqual({ data: { __schema: { queryType: { name: 'Query' } } } })
  })

  test('variables arrive as an object from POST and as a JSON string from GET', async () => {
    const query = 'query($t:[PromotionType!]){ activePromotions(types:$t){ id } }'
    for (const variables of [{ t: ['FREE_SHIPPING'] }, JSON.stringify({ t: ['FREE_SHIPPING'] })]) {
      const result = await main({ __ow_method: 'post', query, variables } as never)
      expect(result.body).toEqual({ data: { activePromotions: [{ id: 'ship' }] } })
    }
  })

  test('requests without a query are rejected clearly', async () => {
    expect(await main({ __ow_method: 'post' } as never)).toMatchObject({ statusCode: 400, body: { errors: [{ message: 'Provide a GraphQL query.' }] } })
    expect((await main({ __ow_method: 'put', query: introspection } as never)).statusCode).toBe(405)
  })
})

test('summaries and fields describe caps, every-$X steps and buy-X-get-Y reward options', async () => {
  const source = snapshot({
    rules: [
      rule({ id: 'capped', description: 'Capped', value: 20, maximum_discount: 50 }),
      rule({ id: 'step', description: 'Step', kind: 'STEP', value: 10, step_amount: 100 })
    ],
    offers: [
      offer({ id: 'tie', description: 'Tie deal', type: 'BOGO', skus: ['SHIRT'], reward_skus: ['TIE'], buy: 2, free: 1,
        reward_type: 'FIXED_PRICE', reward_amount: 9.99, maximum_rewards: 2 }),
      offer({ id: 'same', description: 'Same', type: 'BOGO', skus: ['A'], buy: 1, free: 1, reward_type: 'AMOUNT_OFF', reward_amount: 5, maximum_discount: 20 })
    ]
  })
  expect(Object.fromEntries(activeStorefrontPromotions(source, now).map(item => [item.id, item.summary]))).toEqual({
    capped: '20% off, up to $50.00',
    step: '$10.00 off every $100.00 spent',
    tie: 'Buy 2, get 1 reward item for $9.99 (limit 2)',
    same: 'Buy 1, get 1 $5.00 off, up to $20.00'
  })
  const result = await executePromotionsQuery('{ activePromotions { id type value maximumDiscount stepAmount } }', undefined, {
    snapshot: async () => source, catalog: async () => undefined, now: () => now
  })
  expect('data' in result ? result.data?.activePromotions : undefined).toEqual(expect.arrayContaining([
    { id: 'capped', type: 'PERCENT_OFF', value: 20, maximumDiscount: 50, stepAmount: null },
    { id: 'step', type: 'SPEND_MORE_SAVE_MORE', value: 10, maximumDiscount: null, stepAmount: 100 },
    { id: 'tie', type: 'BUY_X_GET_Y', value: 9.99, maximumDiscount: null, stepAmount: null }
  ]))
})

describe('approaching promotions', () => {
  const compiled = (overrides: Parameters<typeof snapshot>[0]) => compileSnapshot(snapshot(overrides))
  const messages = (source: ReturnType<typeof compiled>, items: { sku: string; quantity: number; price: number }[], customerGroupId?: string) =>
    approachingPromotions(source, items, { time: now, ...customerGroupId ? { customerGroupId } : {} })
      .map(value => [value.promotion.id, value.amountNeeded ?? value.itemsNeeded, value.message])
  const source = compiled({
    rules: [
      rule({ id: 'min', description: 'Ten percent', value: 10, minimum_subtotal: 150 }),
      rule({ id: 'tiers', description: 'Tiers', kind: 'MILESTONE', value: 0, priority: 20, milestones: [{ threshold: 50, discount: 5 }, { threshold: 200, discount: 25 }] }),
      rule({ id: 'step', description: 'Step', kind: 'STEP', value: 10, step_amount: 75, priority: 30, skus: ['A'] }),
      rule({ id: 'vip', description: 'VIP', value: 50, minimum_subtotal: 110, customer_groups: ['3'] }),
      rule({ id: 'personal', description: 'Personal', value: 50, minimum_subtotal: 110, customer_ids: ['42'] }),
      rule({ id: 'coupon', description: 'Coupon', status: 'DRAFT', requires_redemption: true, minimum_subtotal: 110 })
    ],
    offers: [
      offer({ id: 'ship', description: 'Ship', type: 'FREE_SHIPPING', minimum_subtotal: 120 }),
      offer({ id: 'same', description: 'Same', type: 'BOGO', skus: ['A'], buy: 2, free: 1 }),
      offer({ id: 'tie', description: 'Tie', type: 'BOGO', skus: ['SHIRT'], reward_skus: ['TIE'], buy: 2, free: 1, reward_type: 'FIXED_PRICE', reward_amount: 5 })
    ]
  })

  test('lists spend and item shortfalls closest first, priced as checkout prices them', () => {
    // A: 1 × 100.00 earns the 5.00 tier first; the step then measures 95.00 (one step, 10.00 off), leaving 85.00.
    expect(messages(source, [{ sku: 'A', quantity: 1, price: 100 }])).toEqual([
      ['ship', 35, 'Spend $35.00 more for free shipping'],
      ['min', 50, 'Spend $50.00 more to get 10% off'],
      ['step', 55, 'Spend $55.00 more on eligible products for another $10.00 off'],
      ['tiers', 100, 'Spend $100.00 more to save $25.00'],
      ['same', 2, 'Add 2 more to get 1 free']
    ])
  })
  test('earned and capped promotions drop out; shoppers are told to add earned rewards', () => {
    const list = messages(source, [{ sku: 'A', quantity: 3, price: 100 }, { sku: 'SHIRT', quantity: 2, price: 10 }])
    expect(list.map(([id]) => id)).not.toEqual(expect.arrayContaining(['ship', 'min']))
    expect(list).toEqual(expect.arrayContaining([['tie', 1, 'Add 1 reward item to your cart to get it for $5.00']]))
    expect(list).toEqual(expect.arrayContaining([['same', 3, 'Add 3 more to get 1 free']]))
    const capped = compiled({ rules: [rule({ id: 'step', kind: 'STEP', value: 10, step_amount: 50, maximum_discount: 10 })] })
    expect(messages(capped, [{ sku: 'A', quantity: 1, price: 60 }])).toEqual([])
  })
  test('only the shopper group sees group promotions; personal and coupon promotions never show', () => {
    const ids = (group?: string) => messages(source, [{ sku: 'B', quantity: 1, price: 100 }], group).map(([id]) => id)
    expect(ids()).not.toContain('vip')
    expect(ids('3')).toContain('vip')
    expect(ids('3')).not.toEqual(expect.arrayContaining(['personal']))
    expect(ids('3')).not.toEqual(expect.arrayContaining(['coupon']))
  })
  test('GraphQL validates the cart, honours the limit and marks the answer as personal', async () => {
    let personal = false
    const sources = { snapshot: async () => source.data, catalog: async () => undefined, pricing: async () => source,
      personalized: () => { personal = true }, now: () => now }
    const result = await executePromotionsQuery(
      'query($cart: CartInput!){ approachingPromotions(cart: $cart, limit: 1){ promotion { id } amountNeeded itemsNeeded sku message } }',
      { cart: { items: [{ sku: 'A', quantity: 1, price: 100 }] } }, sources)
    expect(result).toEqual({ data: { approachingPromotions: [
      { promotion: { id: 'ship' }, amountNeeded: 35, itemsNeeded: null, sku: null, message: 'Spend $35.00 more for free shipping' }
    ] } })
    expect(personal).toBe(true)
    const invalid = await executePromotionsQuery('{ approachingPromotions(cart: { items: [{ sku: "A", quantity: -1, price: 1 }] }) { message } }', undefined, sources)
    expect('errors' in invalid && invalid.errors?.[0]?.message).toMatch('positive quantity')
  })

  test('P4, P5, and P6 emit active summaries and approaching messages', async () => {
    const p456 = compiled({
      rules: [
        rule({
          id: 'qt', description: 'Volume tiers', kind: 'QUANTITY_TIERS', value: 0, skus: ['A', 'B'],
          quantity_tiers: [{ minimum: 3, discount_type: 'PERCENT', value: 15 }]
        }),
        rule({
          id: 'set', description: 'Bundle set', kind: 'PRODUCT_SET', value: 99, set_discount_type: 'SET_PRICE',
          set_items: [{ sku: 'A', quantity: 1 }, { sku: 'CHARGER', quantity: 1 }]
        })
      ],
      offers: [
        offer({ id: 'pool', description: 'Mix & match', type: 'BOGO', skus: ['A', 'B'], buy: 2, free: 1, pool_across_products: true, selection: 'CHEAPEST' })
      ]
    })
    const feed = activeStorefrontPromotions(p456.data, now)
    expect(feed.map(item => [item.id, item.summary])).toEqual([
      ['pool', 'Buy 2, get 1 free (cheapest across selected products)'],
      ['qt', 'Buy 3+, save 15%'],
      ['set', 'A + CHARGER for $99.00']
    ])
    expect(messages(p456, [{ sku: 'A', quantity: 1, price: 50 }, { sku: 'B', quantity: 1, price: 30 }])).toEqual([
      ['pool', 1, 'Add 1 more eligible item to get the cheapest free'],
      ['qt', 1, 'Add 1 more to reach 15% off'],
      ['set', 1, 'Add CHARGER to complete the set']
    ])

    const gwpSnap = compiled({
      rules: [],
      offers: [offer({ id: 'gwp', description: 'Free gift', type: 'GWP', skus: [], minimum_subtotal: 100, buy_quantity: 1, gift_quantity: 1, gift_sku: 'G1', gift_skus: ['G1', 'G2'] })]
    })
    expect(messages(gwpSnap, [{ sku: 'A', quantity: 1, price: 120 }])).toEqual([
      ['gwp', 1, 'You earned a free bonus gift — choose one for your cart']
    ])
  })
})
