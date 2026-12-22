import { FAIL_CLOSED_MESSAGE, runWebhook, webhookFailPolicy } from '../src/runtime/webhook'
import { totalsSchema } from '../src/types/webhooks'
import { evaluateTotals } from '../src/engine/evaluators'
import { defaultConfig } from '../src/types/config'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import { cart, webhookRequest, snapshot, rule } from './fixtures'

jest.mock('../src/cache/published-cache', () => ({
  getPublishedSnapshot: jest.fn(async (params: { COMMERCE_STORE_ID: string }) =>
    require('../src/cache/memory-cache').getSnapshot(Number(params.COMMERCE_STORE_ID), Date.now()))
}))
jest.mock('../src/db/connection-pool', () => ({
  connectDatabase: jest.fn(async () => ({ close: async () => {} }))
}))
jest.mock('../src/coupons/ledger', () => ({
  CouponLedger: jest.fn().mockImplementation(() => ({ read: async () => undefined }))
}))
const { main: totalsAction }: typeof import('../actions/calculate-totals') = require('../actions/calculate-totals')

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => { jest.restoreAllMocks(); globalThis.commercePromotionsSnapshot = undefined })

test('every pricing handler is deployed behind Runtime OAuth validation', () => {
  const yaml: { load: (source: string) => unknown } = require('js-yaml')
  const manifest = z.object({
    application: z.object({
      runtimeManifest: z.object({ packages: z.object({
        promotions: z.object({ actions: z.record(z.string(), z.object({
          web: z.string(),
          annotations: z.object({ 'raw-http': z.boolean(), 'require-adobe-auth': z.boolean() }).optional()
        })) })
      }) })
    })
  }).parse(yaml.load(readFileSync('app.config.yaml', 'utf8')))
  for (const name of ['calculate-totals']) {
    expect(manifest.application.runtimeManifest.packages.promotions.actions[name]?.annotations)
      .toMatchObject({ 'raw-http': true, 'require-adobe-auth': true })
  }
  for (const name of ['coupon-reconcile', 'coupon-latency-probe']) {
    expect(manifest.application.runtimeManifest.packages.promotions.actions[name]?.web).toBe('no')
  }
})

test.each(['upstream timeout', 'storage disconnected'])('%s returns HTTP 200 without mutation or discounts', message => {
  const payload = cart()
  const before = JSON.stringify(payload)
  const result = runWebhook(webhookRequest(payload), totalsSchema, evaluateTotals, {
    getSnapshot: () => { throw new Error(message) }
  })
  expect(result.statusCode).toBe(200)
  expect(result.body).toEqual([{ op: 'success' }])
  expect(JSON.stringify(payload)).toBe(before)
  expect(console.error).toHaveBeenCalled()
})
test('a CLOSED fail policy blocks the operation with a retry message, while authentication failures stay 401', () => {
  const failing = { getSnapshot: () => { throw new Error('storage disconnected') } }
  const closed = runWebhook(webhookRequest(cart()), totalsSchema, evaluateTotals, failing, { failPolicy: 'CLOSED' })
  expect(closed).toMatchObject({ statusCode: 200, body: [{ op: 'exception', message: FAIL_CLOSED_MESSAGE }] })
  const { authorization: _token, ...headers } = webhookRequest(cart()).__ow_headers!
  const unauthenticated = runWebhook({ ...webhookRequest(cart()), __ow_headers: headers }, totalsSchema, evaluateTotals, failing, { failPolicy: 'CLOSED' })
  expect(unauthenticated.statusCode).toBe(401)
})

test('fail policy inputs default to OPEN and ignore unknown values', () => {
  expect(webhookFailPolicy({}, 'PRODUCT_ADD_FAIL_POLICY')).toBe('OPEN')
  expect(webhookFailPolicy({ PRODUCT_ADD_FAIL_POLICY: '' } as never, 'PRODUCT_ADD_FAIL_POLICY')).toBe('OPEN')
  expect(webhookFailPolicy({ PRODUCT_ADD_FAIL_POLICY: 'CLOSED' } as never, 'PRODUCT_ADD_FAIL_POLICY')).toBe('CLOSED')
  expect(webhookFailPolicy({ PRODUCT_ADD_FAIL_POLICY: 'closed' } as never, 'PRODUCT_ADD_FAIL_POLICY')).toBe('OPEN')
})

test('measured local fail-open P99 is below 5 ms (no network wait)', () => {
  const params = webhookRequest(cart())
  const times: number[] = []
  for (let i = 0; i < 250; i++) {
    const start = performance.now()
    runWebhook(params, totalsSchema, evaluateTotals, { getSnapshot: () => { throw new Error('timeout') } })
    if (i >= 50) times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  expect(times[Math.ceil(times.length * 0.99) - 1]).toBeLessThan(5)
})
test('cold action without snapshot fails open', async () => {
  expect((await totalsAction(webhookRequest(cart()))).body).toEqual([{ op: 'success' }])
})
test('warm deployed action responds with an actual supported discount result', async () => {
  globalThis.commercePromotionsSnapshot = compileSnapshot(snapshot())
  expect((await totalsAction(webhookRequest(cart()))).body).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'result', value: expect.objectContaining({ base_discount: 10 }) })
  ]))
})
test('missing OAuth headers reject and no Commerce signing key is required', async () => {
  expect((await totalsAction({})).body).toEqual([expect.objectContaining({ op: 'exception' })])
  const params = webhookRequest(cart())
  expect(params.PUBLIC_KEY).toBeUndefined()
  expect((await totalsAction(params)).statusCode).toBe(200)
  params.__ow_headers = { authorization: 'Basic invalid' }
  expect((await totalsAction(params)).body).toEqual([expect.objectContaining({ op: 'exception' })])
})
test('OAuth-authenticated missing cart identity cannot bypass coupon obligation routing', async () => {
  expect((await totalsAction(webhookRequest({ unexpected: true }))).body)
    .toEqual([expect.objectContaining({ op: 'exception' })])
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"issues":'))
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('"path":"quote"'))
})
test.each(['BYPASS', 'SHADOW_SIMULATION'] as const)('%s never applies mutations', async mode => {
  globalThis.commercePromotionsSnapshot = compileSnapshot(snapshot({
    config: { ...defaultConfig, general: { ...defaultConfig.general, execution_mode: mode } }
  }))
  expect((await totalsAction(webhookRequest(cart()))).body).toEqual([{ op: 'success' }])
  if (mode === 'SHADOW_SIMULATION') expect(console.info).toHaveBeenCalled()
})
test('evaluation timeout recovers to a no-op', () => {
  const params = webhookRequest(cart())
  const provider = () => compileSnapshot(snapshot({
    config: { ...defaultConfig, general: { ...defaultConfig.general, execution_timeout_ms: 1 } }
  }))
  const response = runWebhook(params, totalsSchema, (_payload, context) => {
    const start = performance.now()
    while (performance.now() - start < 2) {}
    context.checkBudget()
    return []
  }, { getSnapshot: provider })
  expect(response.body).toEqual([{ op: 'success' }])
})
test('cached automatic calculation performs no fetch calls after an empty obligation lookup', async () => {
  globalThis.commercePromotionsSnapshot = compileSnapshot(snapshot())
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network forbidden'))
  expect((await totalsAction(webhookRequest(cart()))).statusCode).toBe(200)
  expect(fetchSpy).not.toHaveBeenCalled()
})
test('explicit Runtime diagnostics report revision and modifications without shopper data', async () => {
  globalThis.commercePromotionsSnapshot = compileSnapshot(snapshot())
  const params = webhookRequest(cart())
  params.__ow_headers!['x-ow-extra-logging'] = 'on'
  expect((await totalsAction(params)).statusCode).toBe(200)
  expect(console.info).toHaveBeenCalledWith(JSON.stringify({
    event: 'pricing_evaluated', revision: 'test-revision', modifications: 3
  }))
})
test('Commerce guest payload numeric strings produce the fixed cart discount', async () => {
  globalThis.commercePromotionsSnapshot = compileSnapshot(snapshot({
    rules: [rule({ kind: 'FIXED', value: 10 })]
  }))
  const payload = cart()
  const request = {
    ...payload,
    quote: { ...payload.quote, store_id: '1', customer_id: null },
    total: { ...payload.total, subtotal: '100.0000', base_subtotal: '100.0000', base_discount_amount: '-0.0000' },
    shippingAssignment: { items: payload.shippingAssignment.items.map(item => ({
      ...item, qty: '1.0000', price: '100.0000', base_price: '100.0000',
      row_total: '100.0000', base_row_total: '100.0000', base_discount_amount: '0.0000'
    })) }
  }
  expect(totalsSchema.parse(request).quote.customer_id).toBeUndefined()
  expect((await totalsAction(webhookRequest(request))).body).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'result', value: expect.objectContaining({ base_discount: 10 }) })
  ]))
  expect(console.error).not.toHaveBeenCalled()
})
test.each(['', ' ', 'abc', 'Infinity', 'NaN', '1e2', null, true])('malformed numeric input %j is not coerced into a valid price', value => {
  const payload = cart()
  expect(totalsSchema.safeParse({
    ...payload, shippingAssignment: { items: [{ ...payload.shippingAssignment.items[0], base_price: value }] }
  }).success).toBe(false)
})
test.each(['', '0', '-1', '1.5', null, true])('invalid store ID %j is rejected', value => {
  const payload = cart()
  expect(totalsSchema.safeParse({ ...payload, quote: { ...payload.quote, store_id: value } }).success).toBe(false)
})
import { readFileSync } from 'node:fs'
import { z } from 'zod'
