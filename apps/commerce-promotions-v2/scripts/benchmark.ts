import { compileSnapshot } from '../src/cache/compile-snapshot'
import { snapshotSchema, ruleSchema } from '../src/types/rules'
import { defaultConfig } from '../src/types/config'
import { totalsSchema, type RuntimeParams, type ActionResponse } from '../src/types/webhooks'
import { runWebhook } from '../src/runtime/webhook'
import { evaluateTotals } from '../src/engine/evaluators'

// Category and attribute promotions add one memoized Catalog Service lookup before evaluation; this
// benchmark measures evaluation itself.
const totals = (params: RuntimeParams) => runWebhook(params, totalsSchema, evaluateTotals)
const data = snapshotSchema.parse({
  revision: 'local-benchmark-only', store_id: 1, base_currency_code: 'USD',
  published_at: '2020-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z', config: defaultConfig,
  rules: Array.from({ length: 50 }, (_, index) => ruleSchema.parse({
    id: `rule-${String(index).padStart(3, '0')}`, description: `Benchmark rule ${index}`,
    status: 'ACTIVE', valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z',
    priority: index, scope: 'CART', kind: 'PERCENT', value: 0.1
  })),
  offers: Array.from({ length: 10 }, (_, index) => ({
    id: `offer-${index}`, description: `Benchmark offer ${index}`, status: 'ACTIVE', type: 'BOGO', buy: 2, free: 1,
    valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z', priority: index,
    skus: Array.from({ length: 10 }, (_, sku) => `SKU-${sku * 10 + index}`)
  }))
})
const cart = totalsSchema.parse({
  quote: { entity_id: '1', store_id: 1, base_currency_code: 'USD' },
  total: { subtotal: 30000, base_subtotal: 30000 },
  shippingAssignment: { items: Array.from({ length: 100 }, (_, i) => ({
    item_id: String(i + 1), sku: `SKU-${i}`, qty: 3, price: 100, base_price: 100, row_total: 300, base_row_total: 300
  })) }
})
function request(payload: unknown): RuntimeParams {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64')
  return {
    COMMERCE_STORE_ID: '1', __ow_method: 'post', __ow_body: body,
    __ow_headers: { authorization: 'Bearer benchmark-runtime-validated-token' }
  }
}
globalThis.commercePromotionsSnapshot = compileSnapshot(data)
const params = request(cart)
const results: Record<string, unknown> = {}
for (const [name, action, input, p95Limit, p99Limit] of [
  ['totals', totals, params, 40, 60]
] as const) {
  const times: number[] = []
  for (let iteration = 0; iteration < 1100; iteration++) {
    const start = performance.now()
    const result: ActionResponse = action(input)
    if (result.statusCode !== 200) throw new Error(`${name} request failed`)
    if (!Array.isArray(result.body) || !result.body.some(p => 'path' in p && p.path === 'result')) {
      throw new Error(`Benchmark rejected: ${name} did not actually apply a discount`)
    }
    if (iteration >= 100) times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  const p95 = times[Math.ceil(times.length * 0.95) - 1]!
  const p99 = times[Math.ceil(times.length * 0.99) - 1]!
  results[name] = { samples: times.length, p50_ms: times[499], p95_ms: p95, p99_ms: p99, passes_local_budget: p95 < p95Limit && p99 < p99Limit }
  if (p95 >= p95Limit || p99 >= p99Limit) process.exitCode = 1
}
console.log(JSON.stringify({
  note: 'Local cached calculation and payload validation; excludes Runtime OAuth validation, publication refresh, HTTP transport, queueing and cold start.',
  workload: { cart_lines: 100, rules: 50, pricing_offers: 50 }, node: process.version, results
}, null, 2))
