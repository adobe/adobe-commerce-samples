import { couponCreationAttempt, finishCouponCreation, initialCouponSetup } from '../web-src/src/coupon-creation'
import type { CouponRequest, CouponResponse } from '../src/types/coupons'

test.each(['SHARED', 'UNIQUE'] as const)('external %s setup creates an empty inactive group with unchanged recovery receipts', async type => {
  const attempt = couponCreationAttempt({
    ...initialCouponSetup(true), method: 'IMPORT', type, code: '', count: ''
  }, { id: 'promotion', description: 'External import', valid_to: '2099-01-01T00:00:00Z' }, false)
  attempt.saved = true
  const pool = { ...attempt.create, id: attempt.create.id, status: 'DRAFT' as const, version: 1,
    createdAt: '2026-11-14T00:00:00Z', updatedAt: '2026-11-14T00:00:00Z' }
  const request = jest.fn<Promise<CouponResponse>, [CouponRequest]>()
    .mockRejectedValueOnce(new Error('Response lost'))
    .mockResolvedValue({ redemptionEnabled: false, pools: [pool], next: null })
  await expect(finishCouponCreation(attempt, request)).rejects.toThrow('Response lost')
  await expect(finishCouponCreation(attempt, request)).resolves.toMatchObject({ status: 'DRAFT' })
  expect(request.mock.calls.map(([body]) => body)).toEqual([attempt.create, attempt.create])
})

test('external import preparation cannot activate an empty group', () => {
  expect(() => couponCreationAttempt({
    ...initialCouponSetup(true), method: 'IMPORT'
  }, { id: 'promotion', description: 'External import', valid_to: '2099-01-01T00:00:00Z' }, true))
    .toThrow('Import codes before activating')
})
