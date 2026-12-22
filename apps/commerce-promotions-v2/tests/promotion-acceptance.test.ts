import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import specification from '../docs/testing/promotion-acceptance-tests.json'
import { defaultConfig } from '../src/types/config'
import type { Rule } from '../src/types/rules'
import { pricingOfferSchema, type PricingOffer } from '../src/types/offers'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { evaluateTotalsDetailed } from '../src/engine/evaluators'
import { withCouponAuthorization, promotionFingerprint } from '../src/coupons/authorization'
import { couponCartOwner, couponLookupId } from '../src/coupons/keys'
import { CouponLedger } from '../src/coupons/ledger'
import { REDEMPTION_CONTRACT } from '../src/coupons/readiness'
import type { RuntimeParams } from '../src/types/webhooks'
import { cart, now, rule, snapshot } from './fixtures'
import { redemptionDatabase, type RedemptionDatabase } from './redemption-fixture'

jest.mock('../src/db/connection-pool', () => ({ connectDatabase: jest.fn() }))
jest.mock('../src/cache/published-cache', () => ({ getPublishedSnapshot: jest.fn() }))
jest.mock('../src/coupons/commerce-cart', () => ({
  loadShopperCart: jest.fn(), loadInactiveCouponStatus: jest.fn()
}))
jest.mock('../src/runtime/commerce-data', () => ({ commerceDataClient: jest.fn() }))
const database = jest.mocked(require('../src/db/connection-pool') as typeof import('../src/db/connection-pool'))
const publication = jest.mocked(require('../src/cache/published-cache') as typeof import('../src/cache/published-cache'))
const gateway = jest.mocked(require('../src/coupons/commerce-cart') as typeof import('../src/coupons/commerce-cart'))
const { main }: typeof import('../actions/shopper-coupons') = require('../actions/shopper-coupons')

const fixtureSchema = z.object({
  historical_name: z.string(), status: z.string().optional(), kind: z.string().optional(),
  type: z.string().optional(), eligible_product: z.enum(['plan', 'battery']).optional(),
  value_minor: z.number().optional(), minimum_spend_minor: z.number().optional(),
  buy: z.number().optional(), free: z.number().optional(),
  discount_percent: z.number().optional(), discount_amount: z.number().optional(),
  discount_kind: z.string().optional(), discount_amount_minor: z.number().optional(),
  amount_per_sales_uom_minor: z.number().optional(), family_id: z.string().optional(),
  amount_per_started_pallet_minor: z.number().optional(), pallet_units: z.number().optional(),
  tiers: z.array(z.object({
    threshold_minor: z.number().optional(), discount_minor: z.number().optional(),
    minimum_units: z.number().optional(), unit_price_minor: z.number().optional(),
    unit_price: z.number().optional()
  })).optional()
})
const stepSchema = z.object({
  action: z.string(), fixture: z.string().optional(), status: z.string().optional(),
  product: z.enum(['plan', 'battery']).optional(), quantity: z.number().optional(),
  minimum_spend_minor: z.number().optional(), value_minor: z.number().optional(),
  record: z.string().optional(),
  assert: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).optional()
})
const caseSchema = z.object({
  id: z.string(), title: z.string(), recorded_result: z.string(),
  setup: z.object({
    catalog_rule: z.string().optional(), cart_rule: z.string().optional(),
    items: z.object({ plan: z.number(), battery: z.number() }).optional(),
    continue_from: z.string().optional(), applied_coupon_fixture: z.string().optional(),
    applied_coupons: z.array(z.string()).optional(), coupon_group_status: z.string().optional()
  }).optional(),
  additional_fixtures: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(stepSchema)
})
const cases = z.array(caseSchema).parse(specification.cases)
// Cases for features Commerce now owns natively are listed with their reason; their recorded results stay as history.
const skippedCases: Record<string, string> = z.record(z.string(), z.string()).parse(specification.ci_automation.skipped_cases)
type Scenario = z.infer<typeof caseSchema>
type Step = z.infer<typeof stepSchema>
type Product = 'plan' | 'battery'
const secret = 'ab'.repeat(32)
const cartId = 'acceptance-fixture-cart-only'
const code = 'ACCEPTANCE-SHARED'
const owner = couponCartOwner(1, '1', undefined, secret)
const minor = (value: number) => Math.round(value * 100)
const active = (status?: string) => status === 'enabled' || status === 'ACTIVE'
const required = <T>(value: T | undefined, label: string): T => {
  if (value === undefined) throw new Error(`Missing acceptance fixture ${label}`)
  return value
}
const browserOnly = new Set([
  'cart_message_visible', 'mini_cart_message_visible', 'equal_price_strikethrough_visible',
  'custom_fee_row_visible'
])
let db: RedemptionDatabase

beforeEach(async () => {
  db = await redemptionDatabase()
  jest.spyOn(Date, 'now').mockReturnValue(now)
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
  database.connectDatabase.mockResolvedValue(db.db)
  gateway.loadInactiveCouponStatus.mockResolvedValue(undefined)
  await db.db.collection('coupon_readiness').insertOne({
    _id: 'store:1', contract: REDEMPTION_CONTRACT, expiresAt: now + 100000,
    nativeHooksVerified: true, samples: 1000, addedWarmP95Ms: 99
  })
})
afterEach(async () => { await db.db.close(); jest.restoreAllMocks() })

class AcceptanceCart {
  readonly scenario: Scenario
  quantities: Record<Product, number>
  rules = new Map<string, Rule>()
  offers = new Map<string, PricingOffer>()
  nativePrice: number
  desiredNativePrice: number
  couponBenefit?: Rule
  couponGroup = 'ACTIVE'
  rejected?: string

  constructor(scenario: Scenario) {
    this.scenario = scenario
    const parent = cases.find(candidate => candidate.id === scenario.setup?.continue_from)
    this.quantities = { ...(scenario.setup?.items ?? parent?.setup?.items ?? { plan: 5, battery: 1 }) }
    this.nativePrice = scenario.setup?.catalog_rule === 'enabled'
      ? specification.fixtures.plan.catalog_unit_minor : specification.fixtures.plan.regular_unit_minor
    this.desiredNativePrice = this.nativePrice
    this.rules.set('cart_rule', rule({
      id: 'cart_rule', description: specification.fixtures.cart_rule.historical_name,
      status: active(scenario.setup?.cart_rule) ? 'ACTIVE' : 'DRAFT',
      skus: [specification.fixtures.plan.sku]
    }))
    for (const [key, value] of Object.entries(scenario.additional_fixtures ?? {})) {
      if (key === 'unissued_code') continue
      const definition = fixtureSchema.parse(value)
      if (scenario.steps.some(step => step.fixture === key && step.action.startsWith('create'))) {
        definition.status = 'DRAFT'
      }
      if (definition.type && definition.type !== 'SHARED') this.addOffer(key, definition)
      else if (definition.kind) this.addRule(key, definition)
    }
  }

  addRule(key: string, definition: z.infer<typeof fixtureSchema>) {
    this.rules.set(key, rule({
      id: key, description: definition.historical_name,
      status: active(definition.status) ? 'ACTIVE' : 'DRAFT',
      kind: definition.kind === 'MILESTONE' ? 'MILESTONE' : 'FIXED',
      value: (definition.value_minor ?? 0) / 100,
      minimum_subtotal: (definition.minimum_spend_minor ?? 0) / 100,
      milestones: definition.tiers?.map(tier => ({
        threshold: required(tier.threshold_minor, 'threshold') / 100,
        discount: required(tier.discount_minor, 'tier discount') / 100
      })) ?? []
    }))
  }

  addOffer(key: string, definition: z.infer<typeof fixtureSchema>) {
    const common = {
      id: key, description: definition.historical_name,
      status: active(definition.status) ? 'ACTIVE' : 'DRAFT',
      priority: 10, valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z',
      skus: definition.type === 'FAMILY_VOLUME' ? []
        : [specification.fixtures[definition.eligible_product ?? 'plan'].sku]
    }
    this.offers.set(key, pricingOfferSchema.parse({
      ...common, type: definition.type,
      ...(definition.type === 'BOGO' ? { buy: definition.buy, free: definition.free } : {}),
      ...(definition.type === 'HAZARDOUS_FEE' ? { amount: required(definition.amount_per_sales_uom_minor, 'fee') / 100 } : {}),
      ...(definition.type === 'PALLET_FEE' ? {
        amount: required(definition.amount_per_started_pallet_minor, 'pallet fee') / 100,
        pallet_units: required(definition.pallet_units, 'pallet units')
      } : {}),
      ...(['UOM_TIER', 'FAMILY_VOLUME'].includes(definition.type ?? '') ? {
        tiers: definition.tiers?.map(tier => ({
          minimum_units: tier.minimum_units,
          unit_price: tier.unit_price ?? required(tier.unit_price_minor, 'unit price') / 100
        }))
      } : {}),
      ...(definition.type === 'FAMILY_VOLUME' ? { family_id: definition.family_id } : {})
    }))
  }

  payload() {
    const items = (['plan', 'battery'] as const).filter(product => this.quantities[product] > 0)
      .map((product, index) => {
        const price = product === 'plan' ? this.nativePrice : specification.fixtures.battery.regular_unit_minor
        const qty = this.quantities[product]
        return {
          item_id: String(index + 1), sku: specification.fixtures[product].sku, qty,
          price: price / 100, base_price: price / 100,
          row_total: price * qty / 100, base_row_total: price * qty / 100
        }
      })
    const subtotal = items.reduce((sum, item) => sum + minor(item.base_row_total), 0) / 100
    return cart({ total: { subtotal, base_subtotal: subtotal, base_discount_amount: 0,
      base_shipping_amount: 0, base_shipping_discount_amount: 0 }, shippingAssignment: { items } })
  }

  compiled() {
    return compileSnapshot(snapshot({
      config: defaultConfig,
      rules: [...this.rules.values()], offers: [...this.offers.values()]
    }))
  }

  async coupon(operation: 'status' | 'apply' | 'remove', invalid = false) {
    const reservation = await new CouponLedger(db.db).read(1, '1')
    const body = {
      operation, cartId,
      ...(operation === 'apply' ? { codes: invalid ? [code, 'UNISSUED-CODE'] : [code] } : {}),
      ...(operation !== 'status' ? { version: reservation?.version ?? 0, requestId: randomUUID() } : {})
    }
    const params: RuntimeParams = {
      COMMERCE_STORE_ID: '1', COUPON_SECRET_KEY: secret, COUPON_REDEMPTION_ENABLED: 'true',
      STOREFRONT_REPOSITORY: 'owner/shop', __ow_method: 'post',
      __ow_headers: { origin: 'https://main--shop--owner.aem.page' },
      __ow_body: Buffer.from(JSON.stringify(body)).toString('base64')
    }
    gateway.loadShopperCart.mockResolvedValue({ quoteId: '1', owner, pricing: this.payload() })
    publication.getPublishedSnapshot.mockResolvedValue(this.compiled())
    const response = await main(params)
    if (operation !== 'status' && response.statusCode === 200) {
      expect(await main(params)).toEqual(response)
    }
    return response
  }

  async prepareCoupon() {
    if (Number(this.scenario.id.slice(5)) < 36 || Number(this.scenario.id.slice(5)) > 45) return
    const value = this.scenario.additional_fixtures?.fixed_coupon_promotion
      ?? cases.find(candidate => candidate.id === 'TEST-36')?.additional_fixtures?.coupon_promotion
    const definition = fixtureSchema.parse(value)
    this.couponBenefit = rule({
      id: 'coupon-benefit', description: definition.historical_name, status: 'DRAFT',
      requires_redemption: true, skus: [specification.fixtures.plan.sku],
      kind: definition.discount_kind === 'FIXED' ? 'FIXED' : 'PERCENT',
      value: definition.discount_kind === 'FIXED'
        ? required(definition.discount_amount_minor, 'coupon fixed value') / 100
        : required(definition.discount_percent, 'coupon percent')
    })
    this.rules.set('coupon-benefit', this.couponBenefit)
    this.couponGroup = this.scenario.setup?.coupon_group_status ?? 'ACTIVE'
    await db.db.collection('coupon_codes').insertOne({
      _id: couponLookupId(1, code, Buffer.from(secret, 'hex')), storeId: 1, poolId: 'acceptance-pool'
    })
    await db.db.collection('coupon_pools').insertOne({
      _id: '1:acceptance-pool', storeId: 1, pool: {
        id: 'acceptance-pool', promotionId: this.couponBenefit.id, status: this.couponGroup,
        maximumUses: 10, type: 'SHARED', expiresAt: '2099-01-01T00:00:00Z',
        promotionHash: promotionFingerprint(this.couponBenefit)
      }
    })
    if (this.scenario.setup?.applied_coupon_fixture || this.scenario.id === 'TEST-39') {
      expect(await this.coupon('apply')).toMatchObject({ statusCode: 200, body: { phase: 'RESERVED' } })
    }
  }

  definition(key: string) {
    return fixtureSchema.parse(required(this.scenario.additional_fixtures?.[key], key))
  }

  async step(step: Step) {
    const key = step.fixture ?? 'cart_rule'
    switch (step.action) {
      case 'set_quantity':
      case 'add_item':
      case 'add_product':
        this.quantities[required(step.product, 'product')] = required(step.quantity, 'quantity')
        this.nativePrice = this.desiredNativePrice
        break
      case 'remove_item':
      case 'remove_product':
        this.quantities[required(step.product, 'product')] = 0
        this.nativePrice = this.desiredNativePrice
        break
      case 'set_cart_rule_status':
        this.rules.set(key, { ...required(this.rules.get(key), key), status: active(step.status) ? 'ACTIVE' : 'DRAFT' })
        break
      case 'set_offer_status':
        this.offers.set(key, { ...required(this.offers.get(key), key), status: active(step.status) ? 'ACTIVE' : 'DRAFT' })
        break
      case 'create_fixed_cart_rule':
      case 'create_milestone_cart_rule':
        this.addRule(key, { ...this.definition(key), status: 'enabled' })
        break
      case 'set_minimum_spend':
        this.rules.set(key, { ...required(this.rules.get(key), key),
          minimum_subtotal: required(step.minimum_spend_minor, 'minimum spend') / 100 })
        break
      case 'set_fixed_discount':
        this.rules.set(key, { ...required(this.rules.get(key), key), value: required(step.value_minor, 'fixed value') / 100 })
        break
      case 'create_bogo_offer':
        this.addOffer(key, { ...this.definition(key), status: 'enabled' })
        break
      case 'set_catalog_rule_status':
        this.desiredNativePrice = active(step.status)
          ? key === 'fixed_catalog_rule' ? specification.fixtures.plan.regular_unit_minor
            - minor(required(this.definition(key).discount_amount, 'native fixed amount'))
            : specification.fixtures.plan.catalog_unit_minor
          : specification.fixtures.plan.regular_unit_minor
        break
      case 'wait_for_catalog_sync':
      case 'recalculate_cart':
        this.nativePrice = this.desiredNativePrice
        break
      case 'apply_coupon':
        expect(await this.coupon('apply')).toMatchObject({ statusCode: 200, body: { phase: 'RESERVED' } })
        break
      case 'remove_coupon':
        expect(await this.coupon('remove')).toMatchObject({ statusCode: 200, body: { phase: 'RELEASED' } })
        break
      case 'apply_coupon_expect_rejection':
      case 'apply_unissued_coupon_expect_rejection':
      case 'apply_coupon_expect_suspension_rejection': {
        const response = await this.coupon('apply', step.action === 'apply_unissued_coupon_expect_rejection')
        expect(response.statusCode).toBeGreaterThanOrEqual(400)
        expect(response.statusCode).toBeLessThan(500)
        this.rejected = step.action
        break
      }
      case 'suspend_coupon_group':
      case 'activate_coupon_group':
        this.couponGroup = step.action === 'suspend_coupon_group' ? 'SUSPENDED' : 'ACTIVE'
        await db.db.collection('coupon_pools').findOneAndUpdate(
          { _id: '1:acceptance-pool' },
          { $set: { pool: { id: 'acceptance-pool', promotionId: required(this.couponBenefit, 'coupon benefit').id,
            status: this.couponGroup, maximumUses: 10, type: 'SHARED', expiresAt: '2099-01-01T00:00:00Z',
            promotionHash: promotionFingerprint(this.couponBenefit) } } }
        )
        break
      case 'verify_cart_publication':
        // Prices always come from Commerce: the publication carries no product data of its own.
        expect(this.compiled().data).not.toHaveProperty('catalog')
        break
      case 'verify_coupon_checkout_and_storefront_controls':
      case 'create_or_verify_coupon_promotion_and_activate_group':
      case 'create_catalog_rule':
      case 'read_cart':
      case 'read_cart_and_mini_cart':
      case 'refresh_cart':
      case 'wait_and_refresh_cart':
        break
      default: throw new Error(`Unimplemented acceptance action: ${step.action}`)
    }
    if (!step.assert || step.record?.startsWith('refresh_only')) return
    await this.assert(step.assert)
  }

  async assert(expected: NonNullable<Step['assert']>) {
    if (this.couponBenefit && this.couponGroup !== 'SUSPENDED') {
      expect((await this.coupon('status')).statusCode).toBe(200)
    } else if (this.couponBenefit && expected.coupon_applied === false) {
      expect((await this.coupon('status')).statusCode).toBe(200)
    }
    const compiled = this.compiled()
    const reservation = await new CouponLedger(db.db).read(1, '1')
    const authorized = reservation?.phase === 'RESERVED'
    const baseContext = { snapshot: compiled, time: now, checkBudget: () => {} }
    const context = authorized ? withCouponAuthorization(baseContext, reservation, owner) : baseContext
    const payload = this.payload()
    const pricing = evaluateTotalsDetailed(payload, context)
    expect(pricing.patches[0]).toEqual(pricing.result
      ? { op: 'replace', path: 'result', value: pricing.result } : { op: 'success' })
    payload.shippingAssignment.items.forEach((item, index) => {
      const allocated = pricing.applied.reduce((sum, promotion) =>
        sum + (promotion.allocations.get(String(item.item_id)) ?? 0), 0)
      for (const field of ['base_discount_amount', 'discount_amount']) {
        const path = `shippingAssignment/items/${index}/${field}`
        expect(pricing.patches.filter(patch => 'path' in patch && patch.path === path))
          .toEqual(allocated ? [{ op: 'add', path, value: allocated / 100 }] : [])
      }
    })
    const totalFee = 0
    const discount = minor(pricing.result?.base_discount ?? 0)
    const subtotal = minor(payload.total.base_subtotal)
    const battery = payload.shippingAssignment.items.find(item => item.sku === specification.fixtures.battery.sku)
    const plan = payload.shippingAssignment.items.find(item => item.sku === specification.fixtures.plan.sku)
    expect(pricing.applied.reduce((sum, value) =>
      sum + [...value.allocations.values()].reduce((allocated, amount) => allocated + amount, 0), 0)).toBe(discount)
    const observed: Record<string, number | boolean | string> = {
      plan_row_minor: minor(plan?.base_row_total ?? 0), battery_row_minor: minor(battery?.base_row_total ?? 0),
      battery_cart_discount_minor: pricing.applied.reduce((sum, value) =>
        sum + (battery ? value.allocations.get(String(battery.item_id)) ?? 0 : 0), 0),
      catalog_savings_minor: (specification.fixtures.plan.regular_unit_minor - this.nativePrice) * this.quantities.plan,
      before_cart_discount_minor: subtotal, cart_discount_minor: discount,
      after_cart_discount_minor: subtotal - discount,
      coupon_applied: authorized, applied_coupon_count: authorized ? reservation.coupons.length : 0,
      coupon_group_status: this.couponGroup,
      coupon_apply_rejected: this.rejected === 'apply_coupon_expect_rejection',
      unissued_coupon_rejected: this.rejected === 'apply_unissued_coupon_expect_rejection',
      suspended_coupon_rejected: this.rejected === 'apply_coupon_expect_suspension_rejection',
      custom_fee_minor: totalFee, merchandise_plus_custom_fees_minor: subtotal - discount + totalFee
    }
    for (const [key, value] of Object.entries(expected)) {
      if (browserOnly.has(key)) continue
      if (key === 'no_duplicate_discount' || key === 'no_duplicate_fee') {
        expect(evaluateTotalsDetailed(this.payload(), context).patches).toEqual(pricing.patches)
        continue
      }
      if (!(key in observed)) throw new Error(`Unimplemented acceptance assertion: ${key}`)
      expect({ [key]: observed[key] }).toEqual({ [key]: value })
    }
  }
}

for (const scenario of cases) {
  if (scenario.recorded_result === 'deferred' || scenario.recorded_result === 'retired') {
    test.skip(`${scenario.id}: ${scenario.title} (${scenario.recorded_result}; not executed manually)`, () => {})
    continue
  }
  if (skippedCases[scenario.id]?.startsWith('Removed:')) {
    test.skip(`${scenario.id}: ${scenario.title} (${skippedCases[scenario.id]})`, () => {})
    continue
  }
  test(`${scenario.id}: ${scenario.title} (backend fixtures${scenario.id === 'TEST-08' ? '; post-mutation only' : ''})`, async () => {
    const fixture = new AcceptanceCart(scenario)
    await fixture.prepareCoupon()
    for (const step of scenario.steps) await fixture.step(step)
  })
}

test.todo('TEST-08: native refresh-only repricing needs a live Commerce integration; historical limitation preserved')
