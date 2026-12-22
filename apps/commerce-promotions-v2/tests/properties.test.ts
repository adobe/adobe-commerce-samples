import fc from 'fast-check'
import { randomUUID } from 'node:crypto'
import { allocateCents } from '../src/engine/allocator'
import { moneyFor } from '../src/engine/money'
import { evaluatePromotions } from '../src/promotion-engine/engine'
import { CouponLedger } from '../src/coupons/ledger'
import { promotionProfileSchema } from '../src/promotion-engine/types'
import type { Rule } from '../src/types/rules'
import { now, rule } from './fixtures'
import { redemptionDatabase } from './redemption-fixture'

const runs = { numRuns: 300 }

describe('allocator', () => {
  test('conserves every minor unit and never exceeds a line or funds a zero-weight line', () => {
    fc.assert(fc.property(
      fc.uniqueArray(fc.record({ id: fc.string({ minLength: 1, maxLength: 4 }), weight: fc.nat(1_000_000) }), { selector: line => line.id, maxLength: 12 }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      (lines, fraction) => {
        const total = Math.floor(lines.reduce((sum, line) => sum + line.weight, 0) * fraction)
        const shares = allocateCents(total, lines)
        expect([...shares.values()].reduce((sum, value) => sum + value, 0)).toBe(total)
        for (const line of lines) {
          const share = shares.get(line.id)!
          expect(share).toBeGreaterThanOrEqual(0)
          expect(share).toBeLessThanOrEqual(line.weight)
          if (!line.weight) expect(share).toBe(0)
        }
        expect(allocateCents(total, lines)).toEqual(shares)
      }), runs)
  })
})

describe('money', () => {
  test('conversion matches exact integer arithmetic, including values on the half-unit boundary', () => {
    const usd = moneyFor('USD')
    // value = thousandths / 1000, so value × quantity × 100 = thousandths × quantity / 10 exactly.
    fc.assert(fc.property(fc.nat(10_000_000_000), fc.integer({ min: 1, max: 1000 }), (thousandths, quantity) => {
      const exact = thousandths * quantity
      expect(usd.toMinor(thousandths / 1000, quantity)).toBe(Math.floor((exact + 5) / 10))
      expect(usd.toMinorCeil(thousandths / 1000, quantity)).toBe(Math.ceil(exact / 10))
    }), { numRuns: 2000 })
  })

  test('minor units round-trip exactly and ceiling never undercuts half-up rounding', () => {
    fc.assert(fc.property(fc.constantFrom('USD', 'JPY', 'KWD', 'EUR'), fc.nat(10_000_000_000), fc.integer({ min: 1, max: 1000 }), (currency, minor, quantity) => {
      const money = moneyFor(currency)
      const major = money.fromMinor(minor)
      expect(money.toMinor(major)).toBe(minor)
      expect(money.toMinor(major, quantity)).toBe(minor * quantity)
      expect(money.toMinorCeil(major / 3)).toBeGreaterThanOrEqual(money.toMinor(major / 3))
    }), runs)
  })
})

const price = fc.integer({ min: 1, max: 50_000 }).map(minor => minor / 100)
const lineArbitrary = fc.uniqueArray(fc.record({ sku: fc.constantFrom('A', 'B', 'C', 'D'), price, qty: fc.integer({ min: 1, max: 20 }) }),
  { selector: line => line.sku, minLength: 1, maxLength: 4 })
const ruleArbitrary = fc.record({
  kind: fc.constantFrom('PERCENT' as const, 'FIXED' as const),
  percent: fc.integer({ min: 1, max: 5000 }).map(value => value / 100),
  fixed: fc.integer({ min: 1, max: 20_000 }).map(value => value / 100),
  mode: fc.constantFrom('ADDITIVE' as const, 'COMPOUND' as const),
  skus: fc.subarray(['A', 'B', 'C', 'D']),
  minimum: fc.constantFrom(0, 50, 500)
})
const rulesArbitrary = fc.array(ruleArbitrary, { minLength: 1, maxLength: 5 }).map(specs => specs.map((spec, index): Rule => rule({
  id: `rule-${index}`, priority: index + 1, kind: spec.kind, value: spec.kind === 'PERCENT' ? spec.percent : spec.fixed,
  stacking_mode: spec.mode, skus: spec.skus, minimum_subtotal: spec.minimum
})))

const profile = promotionProfileSchema.parse({
  schemaVersion: 2, enabled: true, websiteId: 'main', promotions: [],
  websites: [{ id: 'main', currency: 'USD', timeZone: 'UTC', storeIds: [1] }]
})

describe('unified promotion evaluation engine', () => {
  test('discounts stay within each line, sum to the total and ignore rule input order', () => {
    fc.assert(fc.property(lineArbitrary, rulesArbitrary, (lines, rules) => {
      const items = lines.map((line, index) => ({
        id: String(index + 1), sku: line.sku, quantity: line.qty, unitPrice: moneyFor('USD').toMinor(line.price)
      }))
      const input = { websiteId: 'main', currency: 'USD', time: now, items }
      const result = evaluatePromotions(profile, { ...input, legacyRules: rules })
      let allocated = 0
      for (const item of items) {
        const share = result.allocations.get(item.id) ?? 0
        expect(share).toBeGreaterThanOrEqual(0)
        expect(share).toBeLessThanOrEqual(item.unitPrice * item.quantity)
        allocated += share
      }
      expect(allocated).toBe(result.discount)
      expect(evaluatePromotions(profile, { ...input, legacyRules: [...rules].reverse() }).discount).toBe(result.discount)
    }), runs)
  })

  test('an additive percentage is not lost when an earlier promotion exhausted one line', () => {
    // Cart: B 1¢, A 4¢. The 3¢ fixed discount lands on A, leaving 1¢ on each line; 30% of the
    // original 5¢ rounds to 2¢ and must still be granted across both lines.
    const items = [
      { id: '1', sku: 'B', quantity: 1, unitPrice: 1 },
      { id: '2', sku: 'A', quantity: 2, unitPrice: 2 }
    ]
    const result = evaluatePromotions(profile, {
      websiteId: 'main', currency: 'USD', time: now, items,
      legacyRules: [
        rule({ id: 'fixed', priority: 1, kind: 'FIXED', value: 0.03, stacking_mode: 'ADDITIVE' }),
        rule({ id: 'percent', priority: 2, kind: 'PERCENT', value: 30, stacking_mode: 'ADDITIVE' })
      ]
    })
    expect(result.discount).toBe(5)
  })
})

describe('coupon ledger accounting', () => {
  test('available + held + committed always equals capacity across interleaved carts', async () => {
    const action = fc.record({ cart: fc.integer({ min: 1, max: 4 }), op: fc.constantFrom('apply', 'release', 'expire') })
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 3 }), fc.array(action, { maxLength: 25 }), async (capacity, actions) => {
      const fixture = await redemptionDatabase()
      let time = 1_000_000
      const ledger = new CouponLedger(fixture.db, () => time, () => {}, async () => {})
      const coupon = { codeId: 'shared', poolId: 'pool', promotionId: 'promotion', capacity, expiresAt: 9_999_999_999_999 }
      for (const { cart: quote, op } of actions) {
        const current = fixture.tables.get('coupon_reservations')?.get(`1:${quote}`)
        try {
          if (op === 'apply') {
            await ledger.apply({ storeId: 1, quoteId: String(quote), owner: `owner-${quote}`, revision: 'r', cartHash: 'h',
              requestId: randomUUID(), version: (current?.version as number | undefined) ?? 0, coupons: [coupon] })
          } else if (op === 'release' && current) {
            await ledger.release(1, String(quote), `owner-${quote}`, current.version as number, randomUUID())
          } else if (op === 'expire') {
            time += 16 * 60_000
            for (const row of fixture.tables.get('coupon_reservations')?.values() ?? []) {
              await ledger.reconcile(structuredClone(row) as never)
            }
          }
        } catch (error) {
          // Business rejections (exhausted capacity, stale versions) are expected; accounting must still hold.
          if (!(error instanceof Error) || !('status' in error)) throw error
        }
        const usage = fixture.tables.get('coupon_usage')?.get('shared')
        if (!usage) continue
        const claims = Object.values(usage.claims as Record<string, { phase: string }>)
        const held = claims.filter(claim => claim.phase === 'HELD').length
        expect(usage.available as number).toBeGreaterThanOrEqual(0)
        expect((usage.available as number) + held + (usage.committed as number)).toBe(capacity)
      }
      await fixture.db.close()
    }), { numRuns: 60 })
  })
})
