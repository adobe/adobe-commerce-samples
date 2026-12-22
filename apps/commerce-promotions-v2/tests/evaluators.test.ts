import { cartSkus, evaluateTotals } from '../src/engine/evaluators'
import { productFactsFor } from '../src/engine/product-facts'
import { cart, context, facts, rule } from './fixtures'
import { totalsSchema, type Patch, type DiscountResult } from '../src/types/webhooks'
import type { PricingOffer } from '../src/types/offers'

const values = <T>(patches: Patch[]): T => {
  const patch = patches.find(p => p.op === 'replace')
  if (!patch || !('value' in patch)) throw new Error('Missing replace operation')
  return patch.value as T
}
const bogo = (overrides: Partial<PricingOffer> = {}) => ({
  id: 'bogo', description: 'Buy 2, get 1 free', status: 'ACTIVE', type: 'BOGO', buy: 2, free: 1, skus: ['A'],
  valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', priority: 5, requires_redemption: false, ...overrides
}) as PricingOffer

test('cart promotions discount the Commerce item price, which already includes native catalog pricing', () => {
  const payload = cart()
  const item = payload.shippingAssignment.items[0]!
  item.base_price = item.price = 80
  item.base_row_total = item.row_total = 80
  payload.total.base_subtotal = payload.total.subtotal = 80
  expect(values<DiscountResult>(evaluateTotals(payload, context())).base_discount).toBe(8)
})

test.each([[], null, {}])('native extension attributes do not block scalar line discount calculation: %j', attributes => {
  const source = cart()
  const payload = totalsSchema.parse({
    ...source, shippingAssignment: { items: [{ ...source.shippingAssignment.items[0], extension_attributes: attributes }] }
  })
  expect(values<DiscountResult>(evaluateTotals(payload, context())).base_discount).toBe(10)
})

test('totals returns supported base-currency patch shape and conservative allocation', () => {
  const patches = evaluateTotals(cart(), context())
  expect(values<DiscountResult>(patches)).toMatchObject({
    code: 'discount', base_discount: 10, discount_type: 'fixed', discount_item_id_array: ['1']
  })
  expect(patches[1]).toEqual({ op: 'add', path: 'shippingAssignment/items/0/base_discount_amount', value: 10 })
})
test('BOGO records the free units exactly once as a line discount at the Commerce price', () => {
  const payload = cart()
  const item = payload.shippingAssignment.items[0]!
  item.qty = 3
  item.base_row_total = item.row_total = 300
  const ctx = context({ rules: [], offers: [bogo()] })
  const patches = evaluateTotals(payload, ctx)
  expect(values<DiscountResult>(patches).base_discount).toBe(100)
  expect(patches[1]).toMatchObject({ value: 100 })
  expect(patches[2]).toEqual({ op: 'add', path: 'shippingAssignment/items/0/discount_amount', value: 100 })
  expect(evaluateTotals(payload, ctx)).toEqual(patches)
})

test('different SKU promotions retain their individual line amounts and one truthful cart summary', () => {
  const payload = cart()
  payload.shippingAssignment.items.push({ ...payload.shippingAssignment.items[0]!, item_id: '2', sku: 'B' })
  payload.total.base_subtotal = payload.total.subtotal = 200
  const patches = evaluateTotals(payload, context({
    rules: [rule({ id: 'fixed', description: 'Fixed A', kind: 'FIXED', value: 10, skus: ['A'] }),
      rule({ id: 'percent', description: 'Percent B', priority: 20, value: 20, skus: ['B'] })]
  }))
  expect(values<DiscountResult>(patches)).toMatchObject({ base_discount: 30, discount_description_array: ['Fixed A ($10.00)\nPercent B ($20.00)'] })
  expect(patches).toContainEqual(expect.objectContaining({
    path: 'shippingAssignment/items/0/discount_amount', value: 10
  }))
  expect(patches).toContainEqual(expect.objectContaining({
    path: 'shippingAssignment/items/1/discount_amount', value: 20
  }))
})

test('named discount contributions are formatted once while the cart amount remains aggregate', () => {
  const payload = cart()
  const item = payload.shippingAssignment.items[0]!
  item.price = item.base_price = item.row_total = item.base_row_total = 886.99
  payload.total.subtotal = payload.total.base_subtotal = 886.99
  const discount = values<DiscountResult>(evaluateTotals(payload, context({ rules: [
    rule({ id: 'diwali', description: 'Diwali Discount', kind: 'FIXED', value: 89 }),
    rule({ id: 'fixed', description: 'Fixed Amount Discount', kind: 'FIXED', value: 20, priority: 20 })
  ] })))
  expect(discount.base_discount).toBe(109)
  expect(discount.discount_description_array).toEqual(['Diwali Discount ($89.00)\nFixed Amount Discount ($20.00)'])
})

test('label contributions reflect compound percentages instead of configured percentages', () => {
  const discount = values<DiscountResult>(evaluateTotals(cart(), context({ rules: [
    rule({ id: 'first', description: 'First offer', value: 10 }),
    rule({ id: 'second', description: 'Second offer', value: 10, priority: 20 }),
    rule({ id: 'zero', description: 'Zero offer', value: 0, priority: 30 })
  ] })))
  expect(discount.base_discount).toBe(19)
  expect(discount.discount_description_array).toEqual(['First offer ($10.00)\nSecond offer ($9.00)'])
})

test('overlapping line promotions sum their compound amounts in quote currency', () => {
  const payload = cart()
  payload.shippingAssignment.items[0]!.price = 200
  payload.shippingAssignment.items[0]!.row_total = 200
  payload.shippingAssignment.items[0]!.extension_attributes = { retained: 'metadata' }
  const patches = evaluateTotals(payload, context({ rules: [
    rule({ id: 'fixed', description: 'Fixed', kind: 'FIXED', value: 10 }),
    rule({ id: 'percent', description: 'Percent', priority: 20, value: 10 })
  ] }))
  expect(values<DiscountResult>(patches).base_discount).toBe(19)
  expect(values<DiscountResult>(patches).discount_description_array).toEqual(['Fixed (USD $10.00)\nPercent (USD $9.00)'])
  expect(patches[2]).toEqual({ op: 'add', path: 'shippingAssignment/items/0/discount_amount', value: 38 })
  expect(payload.shippingAssignment.items[0]!.extension_attributes).toEqual({ retained: 'metadata' })
})

test('category promotions target lines by their live Commerce categories', () => {
  const payload = cart()
  payload.shippingAssignment.items.push({ ...payload.shippingAssignment.items[0]!, item_id: '2', sku: 'B' })
  payload.total.base_subtotal = payload.total.subtotal = 200
  const overrides = { rules: [rule({ id: 'shoes', description: 'Shoes', kind: 'FIXED' as const, value: 10, category_ids: ['10'] })] }
  const patches = evaluateTotals(payload, context(overrides, facts({ A: { categoryIds: ['10'] }, B: { categoryIds: ['11'] } })))
  expect(values<DiscountResult>(patches)).toMatchObject({ base_discount: 10, discount_item_id_array: ['1'] })
  expect(() => evaluateTotals(payload, context(overrides))).toThrow('PRODUCT_FACTS_NOT_LOADED')
})

test('configurable lines inherit their parent product categories and attributes when Commerce supplies the parent SKU', () => {
  const payload = cart()
  const line = payload.shippingAssignment.items[0]!
  line.sku = 'TEE-BLUE-M'
  const overrides = { rules: [rule({ category_ids: ['10'] })] }
  const products = facts({ 'TEE-BLUE-M': { attributes: { size: 'M' } }, TEE: { categoryIds: ['10'], attributes: { size: 'any', brand: 'X' } } })
  expect(evaluateTotals(payload, context(overrides, products))).toEqual([{ op: 'success' }])
  line.parent_sku = 'TEE'
  expect(values<DiscountResult>(evaluateTotals(payload, context(overrides, products))).base_discount).toBe(10)
  expect(cartSkus(payload)).toEqual(['TEE-BLUE-M', 'TEE'])
  expect(productFactsFor(context(overrides, products), line)).toEqual({ categoryIds: ['10'], attributes: { size: 'M', brand: 'X' } })
})

test('BOGO uses exact free-unit savings and cart percentages apply only to the paid remainder', () => {
  const payload = cart()
  const item = payload.shippingAssignment.items[0]!
  item.qty = 3
  item.base_row_total = item.row_total = 300
  payload.total.base_subtotal = payload.total.subtotal = 300
  const patches = evaluateTotals(payload, context({ offers: [bogo()] }))
  expect(values<DiscountResult>(patches).base_discount).toBe(120)
  expect(patches[2]).toEqual({ op: 'add', path: 'shippingAssignment/items/0/discount_amount', value: 120 })
  expect(values<DiscountResult>(patches).discount_description_array).toEqual(['Buy 2, get 1 free ($100.00)\nTest promotion ($20.00)'])
})

test('BOGO avoids averaged-unit rounding artifacts', () => {
  const payload = cart()
  const item = payload.shippingAssignment.items[0]!
  item.qty = 2
  item.price = item.base_price = 59.99
  item.row_total = item.base_row_total = 119.98
  payload.total.subtotal = payload.total.base_subtotal = 119.98
  const ctx = context({ rules: [], offers: [bogo({ buy: 1, free: 1 })] })
  expect(values<DiscountResult>(evaluateTotals(payload, ctx)).base_discount).toBe(59.99)
})
test('existing native discounts are left untouched rather than overwritten', () => {
  const payload = cart()
  payload.total.base_discount_amount = -5
  expect(() => evaluateTotals(payload, context())).toThrow('NATIVE_DISCOUNT')
})
test('existing quote-currency item discounts are protected even when their base field is absent', () => {
  const payload = cart()
  payload.shippingAssignment.items[0]!.discount_amount = 5
  expect(() => evaluateTotals(payload, context())).toThrow('NATIVE_DISCOUNT')
})
test('wrong store, currency and unsupported shipping fail explicitly', () => {
  const payload = cart()
  payload.quote.store_id = 2
  expect(() => evaluateTotals(payload, context())).toThrow('CONTEXT')
  payload.quote.store_id = 1
  payload.quote.base_currency_code = 'EUR'
  expect(() => evaluateTotals(payload, context())).toThrow('CONTEXT')
  expect(() => evaluateTotals(cart(), context({ rules: [rule({ scope: 'SHIPPING' })] }))).toThrow('SHIPPING')
})

test('free-shipping thresholds see every discount: the shipping address subtotal-with-discount is updated', () => {
  const payload = cart()
  ;(payload.shippingAssignment as Record<string, unknown>).shipping = { address: { base_subtotal_with_discount: 100 } }
  const patches = evaluateTotals(payload, context({ rules: [rule({ value: 25 })] }))
  expect(patches).toEqual(expect.arrayContaining([
    { op: 'add', path: 'shippingAssignment/shipping/address/base_subtotal_with_discount', value: 75 },
    { op: 'add', path: 'shippingAssignment/shipping/address/subtotal_with_discount', value: 75 }
  ]))
  expect(evaluateTotals(cart(), context({ rules: [rule({ value: 25 })] }))
    .some(patch => 'path' in patch && patch.path.startsWith('shippingAssignment/shipping'))).toBe(false)
})
