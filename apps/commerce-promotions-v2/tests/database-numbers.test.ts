import { Long } from 'bson'
import { normalizeDocument } from '../src/db/documents'

test('database Long timestamps and nested counters become safe JavaScript numbers', () => {
  const timestamp = 1794346000000
  const input = {
    expiresAt: Long.fromNumber(timestamp),
    coupons: [{ expiresAt: Long.fromNumber(timestamp), capacity: Long.fromNumber(3000000000) }],
    committed: Long.fromNumber(0), absent: null, ordinary: 42, code: 'not-a-number'
  }
  expect(normalizeDocument(input)).toEqual({
    expiresAt: timestamp, coupons: [{ expiresAt: timestamp, capacity: 3000000000 }],
    committed: 0, absent: null, ordinary: 42, code: 'not-a-number'
  })
  expect(Long.isLong(input.expiresAt)).toBe(true)
})
test.each([Long.MAX_VALUE, Long.MIN_VALUE, Long.MAX_UNSIGNED_VALUE])(
  'unsafe database integers fail closed instead of silently rounding: %s', integer => {
    expect(() => normalizeDocument({ nested: [integer] })).toThrow('DATABASE_INTEGER_OUT_OF_RANGE')
  }
)
test('normalization preserves dates and empty result values', () => {
  const date = new Date(1794346000000)
  expect(normalizeDocument({ date }).date).toBe(date)
  expect(normalizeDocument(null)).toBeNull()
  expect(normalizeDocument(undefined)).toBeUndefined()
})
