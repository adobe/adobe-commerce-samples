import type { StoreView } from '../src/types/scope'
import { generateKeyPairSync, createSign } from 'node:crypto'
import { defaultConfig } from '../src/types/config'
import { ruleSchema, snapshotSchema, type Rule, type Snapshot } from '../src/types/rules'
import { totalsSchema, type RuntimeParams, type TotalsExecutePayload } from '../src/types/webhooks'
import { compileSnapshot } from '../src/cache/compile-snapshot'
import type { ProductFactsBySku } from '../src/engine/product-facts'

export const now = Date.parse('2030-01-15T12:00:00Z')
export const rule = (overrides: Partial<Rule> = {}): Rule => ruleSchema.parse({
  id: 'a', description: 'Test promotion', status: 'ACTIVE',
  valid_from: '2020-01-01T00:00:00Z', valid_to: '2099-01-01T00:00:00Z',
  priority: 10, scope: 'CART', kind: 'PERCENT', value: 10, ...overrides
})

export const snapshot = (overrides: Partial<Snapshot> = {}): Snapshot => snapshotSchema.parse({
  revision: 'test-revision', store_id: 1, base_currency_code: 'USD',
  published_at: '2020-01-01T00:00:00Z', expires_at: '2099-01-01T00:00:00Z',
  config: defaultConfig, rules: [rule()], ...overrides
})

export const cart = (overrides: Partial<TotalsExecutePayload> = {}): TotalsExecutePayload => totalsSchema.parse({
  quote: { entity_id: '1', store_id: 1, base_currency_code: 'USD', customer_group_id: '1' },
  total: { subtotal: 100, base_subtotal: 100 },
  shippingAssignment: { items: [
    { item_id: '1', sku: 'A', qty: 1, price: 100, base_price: 100, row_total: 100, base_row_total: 100 }
  ] },
  ...overrides
})

export const context = (overrides: Partial<Snapshot> = {}, products?: ProductFactsBySku) => ({
  snapshot: compileSnapshot(snapshot(overrides)), time: now, checkBudget: () => {}, ...products ? { products } : {}
})

/** Live product facts as the Catalog Service lookup would return them. */
export const facts = (entries: Record<string, { categoryIds?: string[]; attributes?: Record<string, string | number | boolean> }>): ProductFactsBySku =>
  new Map(Object.entries(entries).map(([sku, value]) => [sku, { categoryIds: value.categoryIds ?? [], attributes: value.attributes ?? {} }]))

const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
})
export const publicKey = keys.publicKey

export function webhookRequest(payload: unknown): RuntimeParams {
  return {
    __ow_method: 'post', __ow_body: Buffer.from(JSON.stringify(payload)).toString('base64'),
    COMMERCE_STORE_ID: '1',
    __ow_headers: { authorization: 'Bearer test-runtime-validated-token', 'x-gw-ims-org-id': 'test-org' }
  }
}

export function signed(payload: unknown): RuntimeParams {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64')
  const signer = createSign('SHA256')
  signer.update(body)
  return {
    __ow_method: 'post', __ow_body: body, PUBLIC_KEY: keys.publicKey, COMMERCE_STORE_ID: '1',
    __ow_headers: { 'x-adobe-commerce-webhook-signature': signer.sign(keys.privateKey, 'base64') }
  }
}

export function previewToken(claims: Record<string, unknown> = {}, algorithm = 'RS256'): string {
  const header = Buffer.from(JSON.stringify({ alg: algorithm, typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify({
    iss: 'trusted-admin', aud: 'commerce-promotions-preview', store_id: 1,
    permissions: ['promotions:preview'], iat: now / 1000, exp: now / 1000 + 60, ...claims
  })).toString('base64url')
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${body}`)
  return `${header}.${body}.${signer.sign(keys.privateKey, 'base64url')}`
}

/** Store views: Main Website (default + French views), a second USD website, and a EUR website. */
export const storeMap: StoreView[] = [
  { id: 1, code: 'default', name: 'English', storeId: 1, storeCode: 'main', storeName: 'Main Store', websiteId: 1, websiteCode: 'base', websiteName: 'Main Website', currency: 'USD' },
  { id: 2, code: 'fr', name: 'French', storeId: 1, storeCode: 'main', storeName: 'Main Store', websiteId: 1, websiteCode: 'base', websiteName: 'Main Website', currency: 'USD' },
  { id: 3, code: 'outlet', name: 'Outlet', storeId: 2, storeCode: 'outlet', storeName: 'Outlet Store', websiteId: 2, websiteCode: 'outlet', websiteName: 'Outlet Website', currency: 'USD' },
  { id: 4, code: 'eu', name: 'Europe', storeId: 3, storeCode: 'eu', storeName: 'EU Store', websiteId: 3, websiteCode: 'eu', websiteName: 'EU Website', currency: 'EUR' }
]
