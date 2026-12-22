import { webhookRequest } from './fixtures'
import { AppError } from '../src/errors'

const readNativeOrder = jest.fn()
const confirmCouponCancellation = jest.fn()
const readReservation = jest.fn()
const close = jest.fn()
jest.mock('../src/runtime/order-promotions', () => ({ readNativeOrder }))
jest.mock('../src/coupons/orders', () => ({ confirmCouponCancellation }))
jest.mock('../src/coupons/ledger', () => ({ CouponLedger: jest.fn().mockImplementation(() => ({ read: readReservation })) }))
jest.mock('../src/db/connection-pool', () => ({ connectDatabase: async () => ({ close }) }))
const { main }: typeof import('../actions/coupon-order-cancel/index') = require('../actions/coupon-order-cancel/index')

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { jest.restoreAllMocks() })

test('cancellation uses freshly verified proof instead of trusting event state', async () => {
  const nativeProof = { entity_id: 123, quote_id: '1', store_id: 1, state: 'processing' }
  readNativeOrder.mockResolvedValue({ proof: nativeProof, order: nativeProof })
  readReservation.mockResolvedValue({ phase: 'COMMITTED' })
  confirmCouponCancellation.mockRejectedValue(new AppError('COUPON_NOT_FULLY_CANCELLED'))
  const result = await main(webhookRequest({ order: { entity_id: '123', state: 'canceled' } }))
  expect(result.statusCode).toBe(503)
  expect(confirmCouponCancellation).toHaveBeenCalledWith(nativeProof, expect.anything(), 1)
  expect(close).toHaveBeenCalledTimes(1)
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"code":"COUPON_NOT_FULLY_CANCELLED"'))
})

test('unrelated native cancellations are acknowledged without releasing coupon usage', async () => {
  readNativeOrder.mockResolvedValue({ proof: {}, order: { quote_id: '1' } })
  readReservation.mockResolvedValue(null)
  expect((await main(webhookRequest({ order: { entity_id: '123' } }))).body)
    .toEqual([{ op: 'success' }])
  expect(confirmCouponCancellation).not.toHaveBeenCalled()
})

test('missing Runtime authentication cannot trigger proof lookup or usage release', async () => {
  expect((await main({ ...webhookRequest({ order: { entity_id: '123' } }), __ow_headers: {} })).statusCode).toBe(401)
  expect(readNativeOrder).not.toHaveBeenCalled()
  expect(confirmCouponCancellation).not.toHaveBeenCalled()
})

test('native order-management callbacks accept the method id and return valid webhook operations', async () => {
  const proof = { entity_id: 123, quote_id: '1', store_id: 1, state: 'canceled' }
  readNativeOrder.mockResolvedValue({ proof, order: proof })
  readReservation.mockResolvedValue({ phase: 'COMMITTED' })
  confirmCouponCancellation.mockResolvedValueOnce(undefined)
  const params = webhookRequest({ id: 123 })
  expect((await main(params)).body).toEqual([{ op: 'success' }])
  expect(readNativeOrder).toHaveBeenCalledWith(params, '123')
  expect(confirmCouponCancellation).toHaveBeenCalledWith(proof, expect.anything(), 1)
  expect(close).toHaveBeenCalledTimes(1)
})
