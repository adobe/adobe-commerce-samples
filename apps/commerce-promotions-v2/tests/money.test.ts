import { currencyDigits, markupMinorCeil, moneyFor, percentOfMinor } from '../src/engine/money'

const usd = moneyFor('USD')

test('rounds half up on the decimal value, not its binary approximation', () => {
  expect(usd.toMinor(10.075)).toBe(1008)
  expect(usd.toMinor(1.005)).toBe(101)
  expect(usd.toMinor(0.1 + 0.2)).toBe(30)
  expect(usd.toMinor(1.005, 3)).toBe(302)
})

test('uses ISO minor units capped at Commerce price precision', () => {
  expect(currencyDigits('JPY')).toBe(0)
  expect(currencyDigits('KWD')).toBe(2)
  expect(moneyFor('JPY').toMinor(1234.5)).toBe(1235)
  expect(moneyFor('KWD').toMinor(1.235)).toBe(124)
  expect(moneyFor('KWD').fromMinor(124)).toBe(1.24)
  expect(() => moneyFor('XYZ1')).toThrow('Unsupported currency')
})

test('ceil conversions and markups round up', () => {
  expect(usd.toMinorCeil(10.001)).toBe(1001)
  expect(usd.toMinorCeil(10, 1, 12.5)).toBe(1125)
  expect(usd.toMinorCeil(0.07, 3, 10)).toBe(24)
  expect(markupMinorCeil(1000, 33.3)).toBe(1333)
})

test('percentages of minor units are exact for fractional rates', () => {
  expect(percentOfMinor(2005, 10)).toBe(201)
  expect(percentOfMinor(1, 50)).toBe(1)
  expect(percentOfMinor(999, 12.5)).toBe(125)
  expect(percentOfMinor(Number.MAX_SAFE_INTEGER - 1, 100)).toBe(Number.MAX_SAFE_INTEGER - 1)
})

test.each([-1, NaN, Infinity])('rejects invalid amounts: %s', invalid => {
  expect(() => usd.toMinor(invalid)).toThrow()
  expect(() => usd.fromMinor(invalid)).toThrow()
})
