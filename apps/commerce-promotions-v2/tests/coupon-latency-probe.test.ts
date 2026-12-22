import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'

jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
const connection = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const { main }: typeof import('../actions/coupon-latency-probe') = require('../actions/coupon-latency-probe')
let fixture: RedemptionDatabase
beforeEach(async () => {
  fixture = await redemptionDatabase()
  connection.connectDatabase.mockResolvedValue(fixture.db)
})
afterEach(async () => { await fixture.db.close(); jest.restoreAllMocks() })

test('the private probe checks contention and deletes only its exact synthetic ledger records', async () => {
  await fixture.db.collection('coupon_usage').insertOne({ _id: 'business-code', available: 5 })
  await fixture.db.collection('coupon_reservations').insertOne({ _id: '1:17', owner: 'real-owner' })
  await fixture.db.collection('coupon_operations').insertOne({ _id: '1:real-operation' })
  const closed = jest.spyOn(fixture.db, 'close')
  const result = await main({ COMMERCE_STORE_ID: '1' })
  if (!('contention' in result)) throw new Error('Expected the synthetic contention probe')
  expect(result.contention).toEqual([
    { capacity: 1, contenders: 20, successful: 1 }, { capacity: 3, contenders: 12, successful: 3 }
  ])
  expect(result.readsMs).toHaveLength(20)
  expect([...fixture.tables.get('coupon_usage')!.keys()]).toEqual(['business-code'])
  expect([...fixture.tables.get('coupon_reservations')!.keys()]).toEqual(['1:17'])
  expect([...fixture.tables.get('coupon_operations')!.keys()]).toEqual(['1:real-operation'])
  expect(closed).toHaveBeenCalledTimes(1)
  expect(result.note).toContain('Not a checkout acceptance receipt')
})
test('checkout timing requires private test scope before opening storage', async () => {
  await expect(main({ COMMERCE_STORE_ID: '1', operation: 'checkout-read-timing' }))
    .rejects.toThrow('COUPON_PRIVATE_SCOPE_REQUIRED')
  expect(connection.connectDatabase).not.toHaveBeenCalled()
})
test('checkout timing cannot inspect unlisted inventory or delete test or business records', async () => {
  const closed = jest.spyOn(fixture.db, 'close')
  const now = Date.now()
  await fixture.db.collection('coupon_reservations').insertOne({
    _id: '1:14', storeId: 1, quoteId: '14', coupons: [{ poolId: 'unlisted-pool' }]
  })
  await expect(main({
    COMMERCE_STORE_ID: '1', AIO_RUNTIME_NAMESPACE: 'private-test', operation: 'checkout-read-timing',
    COUPON_ACCEPTANCE_SCOPE: JSON.stringify({
      namespace: 'private-test', storeId: 1, quoteIds: ['14'],
      poolIds: ['e06b9956-bfd5-49e1-9e19-3c6149a045ea'], issuedAt: now - 1000, expiresAt: now + 60000
    })
  })).rejects.toThrow('COUPON_PRIVATE_RESERVATION_REQUIRED')
  expect(fixture.tables.get('coupon_reservations')?.size).toBe(1)
  expect(closed).toHaveBeenCalledTimes(1)
})
test('probe cleanup drains all collections and closes the client even when one deletion fails', async () => {
  fixture.setHook(async (collection, operation) => {
    if (collection === 'coupon_usage' && operation === 'delete') throw new Error('DELETE_UNAVAILABLE')
  })
  const closed = jest.spyOn(fixture.db, 'close')
  await expect(main({ COMMERCE_STORE_ID: '1' })).rejects.toThrow('PROBE_CLEANUP_NOT_ACKNOWLEDGED')
  expect(fixture.tables.get('coupon_reservations')!.size).toBe(0)
  expect(fixture.tables.get('coupon_operations')!.size).toBe(0)
  expect(closed).toHaveBeenCalledTimes(1)
})
