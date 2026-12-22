import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'
jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
jest.mock('../src/runtime/commerce-data', () => ({ commerceDataClient: jest.fn() }))
jest.mock('../src/coupons/reconcile', () => ({ reconcileCoupons: jest.fn() }))
const database = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const reconciliation = jest.mocked(require('../src/coupons/reconcile') as typeof import('../src/coupons/reconcile'))
const commerce: { commerceDataClient: jest.Mock<Promise<{ client: { get: jest.Mock } }>> } = require('../src/runtime/commerce-data')
const { main }: typeof import('../actions/coupon-reconcile') = require('../actions/coupon-reconcile')
let fixture: RedemptionDatabase
const get = jest.fn()
beforeEach(async () => {
  fixture = await redemptionDatabase()
  database.connectDatabase.mockResolvedValue(fixture.db)
  commerce.commerceDataClient.mockResolvedValue({ client: { get } })
  reconciliation.reconcileCoupons.mockResolvedValue({ processed: 0, failures: 0, unresolved: 0 })
})
afterEach(async () => { await fixture.db.close() })
test('private worker wires bounded native reads and all three AND-filtered lookup identities', async () => {
  expect(await main({ COMMERCE_STORE_ID: '1' })).toMatchObject({ failures: 0 })
  const [, storeId, readOrder, findOrder] = reconciliation.reconcileCoupons.mock.calls[0]!
  expect(storeId).toBe(1)
  get.mockReturnValueOnce({ json: async () => ({ entity_id: '12' }) })
  expect(await readOrder('12')).toEqual({ entity_id: '12' })
  expect(get).toHaveBeenLastCalledWith('orders/12', { timeout: 5000 })
  get.mockReturnValueOnce({ json: async () => ({ items: [{ entity_id: '12' }], total_count: 1 }) })
  expect(await findOrder('45', 'ORDER-12')).toEqual({ entity_id: '12' })
  const [path, options] = get.mock.calls.at(-1)!
  expect(path).toBe('orders')
  expect(options.timeout).toBe(5000)
  const search = options.searchParams as URLSearchParams
  for (const [index, [field, value]] of [['quote_id', '45'], ['increment_id', 'ORDER-12'], ['store_id', '1']].entries()) {
    const prefix = `searchCriteria[filterGroups][${index}][filters][0]`
    expect(search.get(`${prefix}[field]`)).toBe(field)
    expect(search.get(`${prefix}[value]`)).toBe(value)
    expect(search.get(`${prefix}[conditionType]`)).toBe('eq')
  }
  expect(search.get('searchCriteria[pageSize]')).toBe('2')
  get.mockReturnValueOnce({ json: async () => ({ items: [], total_count: 0 }) })
  expect(await findOrder('45', 'ORDER-12')).toBeNull()
  get.mockReturnValueOnce({ json: async () => ({ items: [{}, {}], total_count: 2 }) })
  await expect(findOrder('45', 'ORDER-12')).rejects.toThrow('COUPON_ORDER_LOOKUP_AMBIGUOUS')
})
test('invalid stores are rejected before I/O, and upstream failures close the database', async () => {
  await expect(main({ COMMERCE_STORE_ID: '0' })).rejects.toThrow()
  expect(database.connectDatabase).not.toHaveBeenCalled()
  commerce.commerceDataClient.mockRejectedValueOnce(new Error('NATIVE_UNAVAILABLE'))
  const close = jest.spyOn(fixture.db, 'close')
  await expect(main({ COMMERCE_STORE_ID: '1' })).rejects.toThrow('NATIVE_UNAVAILABLE')
  expect(close).toHaveBeenCalledTimes(1)
})
