import * as z from 'zod'
import { AppError } from '../errors'
import type { DbClient } from '@adobe/aio-lib-db'
import type { RuntimeParams } from '../types/webhooks'
import { totalsSchema } from '../types/webhooks'
import { commerceDataClient, commerceClientForConnection } from '../runtime/commerce-data'
import type { CommerceConnection } from '../types/commerce-data'
import { findDocument, normalizeDocument } from '../db/documents'
import { ManagementError } from '../runtime/management-error'
import { couponCartOwner, couponCustomerKey } from './keys'
import type { TrustedShopperCart } from './shopper'
import { findQuoteForCartItem, quoteForCartItem } from './cart-identity'
import { CouponLedger } from './ledger'

const money = z.object({ value: z.number().finite().nonnegative(), currency: z.string() })
const graphCart = z.object({
  id: z.string(), itemsV2: z.object({ items: z.array(z.object({
    uid: z.string(), quantity: z.number().positive(), product: z.object({ sku: z.string() }),
    configured_variant: z.object({ sku: z.string() }).nullish(),
    prices: z.object({ price: money, row_total: money })
  })).max(1000) }),
  prices: z.object({ subtotal_excluding_tax: money })
})
const dataSchema = z.object({
  cart: graphCart, customerGroup: z.object({ uid: z.string() }), customer: z.object({ id: z.string() }).nullish(),
  customerSegments: z.unknown().optional()
})
const segmentsSchema = z.array(z.object({ uid: z.string().min(1) })).max(1000)
/** Commerce's own cart, priced and discounted by the checkout webhook, plus the shopper's identity. */
function shopperCartQuery(authenticated: boolean) {
  return `query ShopperCart($id: String!) {
  cart(cart_id: $id) {
    id
    prices { subtotal_excluding_tax { value currency } }
    itemsV2(pageSize: 1000, currentPage: 1, sort: {field: CREATED_AT, order: ASC}) {
      items {
        uid quantity product { sku }
        ... on ConfigurableCartItem { configured_variant { sku } }
        prices { price { value currency } row_total { value currency } }
      }
    }
  }
  customerGroup { uid }
  ${authenticated ? 'customer { id }' : ''}
  customerSegments(cartId: $id) { uid }
}`
}
export function numericCommerceUid(value: string, allowZero = false) {
  const valid = allowZero ? /^(?:0|[1-9]\d*)$/ : /^[1-9]\d*$/
  if (valid.test(value)) return value
  const decoded = Buffer.from(value, 'base64').toString('utf8')
  if (!valid.test(decoded) || Buffer.from(decoded).toString('base64') !== value) {
    throw new ManagementError(502, 'Commerce returned an unsupported identifier.')
  }
  return decoded
}
function verifiedSegmentIds(value: unknown): string[] | undefined {
  const parsed = segmentsSchema.safeParse(value)
  if (!parsed.success) return undefined
  try { return [...new Set(parsed.data.map(segment => numericCommerceUid(segment.uid)))] }
  catch (error) {
    if (error instanceof ManagementError && error.status === 502) return undefined
    throw error
  }
}
export interface VerifiedCartContext {
  native: z.infer<typeof dataSchema>
  connection: Pick<CommerceConnection, 'baseUrl' | 'storeCode'>
}
interface CartIdentity { _id: string; storeId: number; quoteId: string }

export async function loadInactiveCouponStatus(params: RuntimeParams, cartId: string, db: DbClient) {
  const authorization = params.__ow_headers?.authorization
  if (authorization && !/^Bearer [A-Za-z0-9._~+/-]+=*$/.test(authorization)) {
    throw new ManagementError(401, 'Invalid customer authorization.')
  }
  const storeId = Number(params.COMMERCE_STORE_ID)
  const ledger = new CouponLedger(db)
  const saved = await findDocument(db.collection<CartIdentity>('coupon_shopper_carts'), { _id: `${storeId}:${cartId}`, storeId })
  if (saved) {
    const current = await ledger.read(storeId, saved.quoteId)
    if (current && current.phase !== 'RELEASED') return undefined
  }
  const { connection } = await commerceDataClient(params)
  // Verify access without requesting prices or a full cart-pricing payload.
  const result = await fetch(`${connection.baseUrl}/graphql`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json', Store: connection.storeCode, ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify({
      query: `query CouponCartAccess($id: String!) {
        cart(cart_id: $id) { id itemsV2(pageSize: 1, currentPage: 1) { items { uid } } }
        ${authorization ? 'customer { id }' : ''}
      }`,
      variables: { id: cartId }
    })
  })
  if (!result.ok) throw new ManagementError(502, 'Commerce could not verify the shopper cart.')
  let json: unknown
  try { json = await result.json() }
  catch (error) {
    if (error instanceof SyntaxError || error && typeof error === 'object' && 'name' in error && error.name === 'SyntaxError') {
      throw new ManagementError(502, 'Commerce returned an unsupported cart response.')
    }
    throw error
  }
  const envelope = z.object({ data: z.unknown().optional(), errors: z.array(z.unknown()).optional() }).safeParse(json)
  if (!envelope.success) throw new ManagementError(502, 'Commerce returned an unsupported cart response.')
  if (envelope.data.errors?.length) throw new ManagementError(404, 'Cart is not accessible with this customer session.')
  const native = z.object({
    cart: z.object({ id: z.string(), itemsV2: z.object({ items: z.array(z.object({ uid: z.string() })) }) }),
    customer: z.object({ id: z.string() }).nullish()
  }).safeParse(envelope.data.data)
  if (!native.success) throw new ManagementError(502, 'Commerce returned an unsupported cart response.')
  if (native.data.cart.id !== cartId || authorization && !native.data.customer || !authorization && native.data.customer) {
    throw new ManagementError(404, 'Cart session mismatch.')
  }
  const firstItem = native.data.cart.itemsV2.items[0]
  if (!firstItem) return undefined
  const quoteId = await findQuoteForCartItem(db, storeId, numericCommerceUid(firstItem.uid))
  if (!quoteId) return undefined
  const current = await ledger.read(storeId, quoteId)
  if (current && current.phase !== 'RELEASED') return undefined
  return {
    version: current?.version ?? 0, phase: current ? 'RELEASED' as const : 'NONE' as const,
    expiresAt: current ? new Date(current.expiresAt).toISOString() : null,
    canRemove: false, codes: [], promotions: [],
    ...(current?.removals?.length ? { removals: current.removals }
      : current?.reconciliation?.removed.length ? { removals: current.reconciliation.removed } : {})
  }
}

export async function loadShopperCart(
  params: RuntimeParams, cartId: string, db: DbClient,
  options: { allowEmpty?: boolean; verified?: VerifiedCartContext } = {}
): Promise<TrustedShopperCart> {
  const authorization = params.__ow_headers?.authorization
  if (authorization && !/^Bearer [A-Za-z0-9._~+/-]+=*$/.test(authorization)) {
    throw new ManagementError(401, 'Invalid customer authorization.')
  }
  try { return await loadVerifiedCart(params, cartId, authorization, db, options) }
  catch (error) {
    if (error instanceof z.ZodError || error && typeof error === 'object' && 'name' in error && error.name === 'SyntaxError') {
      throw new ManagementError(502, 'Commerce returned an unsupported cart response.')
    }
    throw error
  }
}
async function loadVerifiedCart(
  params: RuntimeParams, cartId: string, authorization: string | undefined, db: DbClient,
  options: { allowEmpty?: boolean; verified?: VerifiedCartContext }
): Promise<TrustedShopperCart> {
  const storeId = Number(params.COMMERCE_STORE_ID)
  const identities = db.collection<CartIdentity>('coupon_shopper_carts')
  const [savedIdentity, { client, connection }] = await Promise.all([
    findDocument(identities, { _id: `${storeId}:${cartId}`, storeId }),
    options.verified
      ? { client: commerceClientForConnection(params, options.verified.connection), connection: options.verified.connection }
      : commerceDataClient(params)
  ])
  let nativeData: unknown = options.verified?.native
  if (!options.verified) {
    const result = await fetch(`${connection.baseUrl}/graphql`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json', Store: connection.storeCode, ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify({ query: shopperCartQuery(!!authorization), variables: { id: cartId } })
    })
    if (!result.ok) throw new ManagementError(502, 'Commerce could not verify the shopper cart.')
    const envelope = z.object({ data: z.unknown().optional(), errors: z.array(z.unknown()).optional() }).parse(await result.json())
    nativeData = envelope.data
    if (envelope.errors?.length) {
      const segmentErrorsOnly = envelope.errors.every(error => error && typeof error === 'object'
        && 'path' in error && Array.isArray(error.path) && error.path[0] === 'customerSegments')
      if (!segmentErrorsOnly) throw new ManagementError(404, 'Cart is not accessible with this customer session.')
      if (nativeData && typeof nativeData === 'object' && !Array.isArray(nativeData)) {
        nativeData = { ...nativeData, customerSegments: undefined }
      }
    }
  }
  const native = dataSchema.parse(nativeData)
  if (native.cart.id !== cartId || authorization && !native.customer || !authorization && native.customer) {
    throw new ManagementError(404, 'Cart session mismatch.')
  }
  const firstItem = native.cart.itemsV2.items[0]
  if (!firstItem && !options.allowEmpty) throw new ManagementError(422, 'Add a product before using coupons.')
  const quoteId = firstItem
    ? await quoteForCartItem(db, storeId, numericCommerceUid(firstItem.uid))
    : savedIdentity?.quoteId
  if (!quoteId || !/^[1-9]\d*$/.test(quoteId)) throw new ManagementError(409, 'This empty cart has no verified coupon history.')
  const quote = z.object({
    id: z.number().int().positive(), store_id: z.number().int().positive(),
    items: z.array(z.object({ item_id: z.number().int().positive() })),
    customer: z.object({ id: z.number().int().positive().nullable().optional(), email: z.string().email().nullish() }),
    customer_email: z.string().email().nullish(),
    currency: z.object({ base_currency_code: z.string(), quote_currency_code: z.string() })
  }).parse(await client.get(`carts/${encodeURIComponent(quoteId)}`, { timeout: 5000 }).json())
  const customerId = native.customer ? numericCommerceUid(native.customer.id) : undefined
  if (String(quote.id) !== quoteId || String(quote.customer.id ?? '') !== (customerId ?? '')
    || quote.store_id !== Number(params.COMMERCE_STORE_ID)
    || !firstItem && quote.items.length !== 0
    || native.cart.itemsV2.items.some(item => !quote.items.some(saved => String(saved.item_id) === numericCommerceUid(item.uid)))) {
    throw new ManagementError(404, 'Cart ownership or store mismatch.')
  }
  if (quote.currency.base_currency_code !== quote.currency.quote_currency_code
    || native.cart.prices.subtotal_excluding_tax.currency !== quote.currency.base_currency_code
    || native.cart.itemsV2.items.some(item => Object.values(item.prices).some(price => price.currency !== quote.currency.base_currency_code))) {
    throw new ManagementError(422, 'Coupons currently require the store base currency.')
  }
  const pricing = totalsSchema.parse({
    quote: {
      entity_id: quote.id, store_id: quote.store_id, base_currency_code: quote.currency.base_currency_code,
      customer_id: customerId, customer_group_id: numericCommerceUid(native.customerGroup.uid, true)
    },
    total: {
      subtotal: native.cart.prices.subtotal_excluding_tax.value, base_subtotal: native.cart.prices.subtotal_excluding_tax.value
    },
    shippingAssignment: { items: native.cart.itemsV2.items.map(item => ({
      item_id: numericCommerceUid(item.uid), sku: item.configured_variant?.sku ?? item.product.sku,
      parent_sku: item.configured_variant ? item.product.sku : undefined, qty: item.quantity,
      price: item.prices.price.value, base_price: item.prices.price.value,
      row_total: item.prices.row_total.value, base_row_total: item.prices.row_total.value
    })) }
  })
  if (firstItem && savedIdentity?.quoteId !== quoteId) {
    const saved = normalizeDocument(await identities.findOneAndUpdate(
      { _id: `${storeId}:${cartId}`, storeId }, { $set: { quoteId } }, { upsert: true, returnDocument: 'after' }
    ))
    if (saved?.quoteId !== quoteId) throw new AppError('COUPON_SHOPPER_CART_IDENTITY_NOT_ACKNOWLEDGED')
  }
  return {
    quoteId: String(quote.id), owner: couponCartOwner(quote.store_id, String(quote.id), customerId, params.COUPON_SECRET_KEY), pricing,
    customerKey: couponCustomerKey(quote.store_id, customerId, quote.customer.email ?? quote.customer_email ?? undefined, params.COUPON_SECRET_KEY),
    segmentIds: verifiedSegmentIds(native.customerSegments)
  }
}
