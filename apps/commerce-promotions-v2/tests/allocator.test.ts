import { allocateCents } from '../src/engine/allocator'

test('all leftover pennies go to highest-value line', () => {
  expect([...allocateCents(101, [{ id: 'a', weight: 1000 }, { id: 'b', weight: 2000 }])]).toEqual([['a', 33], ['b', 68]])
})
test('zero weights receive no discount', () => {
  expect([...allocateCents(1, [{ id: 'a', weight: 0 }, { id: 'b', weight: 5 }])]).toEqual([['a', 0], ['b', 1]])
})
test('zero discount and an empty cart are valid', () => {
  expect(allocateCents(0, [])).toEqual(new Map())
})
test.each([-1, 0.1, NaN, Infinity])('rejects invalid cents: %s', invalid => {
  expect(() => allocateCents(invalid, [{ id: 'a', weight: 100 }])).toThrow()
})
test('rejects over-allocation, duplicate IDs and invalid weights', () => {
  expect(() => allocateCents(5, [])).toThrow()
  expect(() => allocateCents(101, [{ id: 'a', weight: 100 }])).toThrow()
  expect(() => allocateCents(1, [{ id: 'a', weight: 100 }, { id: 'a', weight: 100 }])).toThrow()
  expect(() => allocateCents(1, [{ id: 'a', weight: -10 }])).toThrow()
})
test('conserves cents across 1000 deterministic carts without exceeding any row', () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const lines = Array.from({ length: seed % 30 + 1 }, (_, i) => ({ id: String(i), weight: (seed * (i + 17)) % 10000 + 1 }))
    const sum = lines.reduce((s, l) => s + l.weight, 0)
    const discount = seed * 31 % (sum + 1)
    const result = allocateCents(discount, lines)
    expect([...result.values()].reduce((s, v) => s + v, 0)).toBe(discount)
    for (const line of lines) expect(result.get(line.id)).toBeLessThanOrEqual(line.weight)
  }
})
