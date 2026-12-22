import * as z from 'zod'

const numeric = z.union([z.number(), z.string().regex(/^-?\d+(?:\.\d+)?$/)]).transform(Number)
const amount = numeric.pipe(z.number().finite().min(0).max(1_000_000_000))
const storeId = z.union([z.number(), z.string().regex(/^[1-9]\d*$/)])
  .transform(Number).pipe(z.number().int().positive())
const id = z.union([z.string().regex(/^\d+$/), z.number().int().positive()])
export const itemSchema = z.object({
  item_id: id,
  sku: z.string().min(1),
  qty: numeric.pipe(z.number().positive().max(1_000_000)),
  price: amount,
  base_price: amount,
  row_total: amount,
  base_row_total: amount,
  base_discount_amount: amount.optional(),
  discount_amount: amount.optional(),
  /**
   * Parent product SKU for configurable lines. Not part of Commerce's default payload: add it with a webhook
   * field mapping once verified on the tenant (see README, Live product data).
   */
  parent_sku: z.string().min(1).nullish()
}).passthrough()

export const totalsSchema = z.object({
  quote: z.object({
    entity_id: id,
    store_id: storeId,
    base_currency_code: z.string().length(3),
    customer_group_id: z.union([z.string(), z.number()]).optional(),
    customer_id: z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
      .nullish().transform(value => value === null ? undefined : value),
    customer_email: z.union([z.email(), z.literal('')]).nullish(),
    company_id: z.string().optional()
  }).passthrough(),
  total: z.object({
    subtotal: amount,
    base_subtotal: amount,
    base_shipping_amount: amount.default(0),
    base_discount_amount: numeric.pipe(z.number().finite().max(0)).default(0),
    base_shipping_discount_amount: amount.default(0)
  }).passthrough(),
  shippingAssignment: z.object({
    items: z.array(itemSchema).max(1000)
  }).passthrough()
}).passthrough().superRefine((payload, ctx) => {
  const ids = payload.shippingAssignment.items.map(i => String(i.item_id))
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Duplicate item IDs' })
  for (const item of payload.shippingAssignment.items) {
    if (Math.abs(item.base_row_total - item.base_price * item.qty) > 0.02) {
      ctx.addIssue({ code: 'custom', message: 'Inconsistent base row total' })
    }
  }
})

// Configure observer fields to send these exact product/info properties.
export const productAddSchema = z.object({
  store_id: storeId,
  product: z.object({ sku: z.string().min(1) }).passthrough(),
  info: z.object({ qty: numeric.pipe(z.number().positive().max(1_000_000)) }).passthrough()
}).passthrough()

export type CartItem = z.infer<typeof itemSchema>
export type TotalsExecutePayload = z.infer<typeof totalsSchema>
export type ItemPricesPayload = TotalsExecutePayload
export type CustomFeesPayload = TotalsExecutePayload
export type ProductAddBeforePayload = z.infer<typeof productAddSchema>

export interface PriceUpdate { item_id: number; base_price: number }
export interface Fee { code: string; label: string; base_fee: number }
export interface DiscountResult {
  code: 'discount'
  base_discount: number
  discount_type: 'fixed'
  discount_description_array: string[]
  discount_rule_id_array: string[]
  discount_item_id_array: string[]
}
export type Patch =
  | { op: 'success' }
  | { op: 'exception'; message: string }
  | { op: 'replace' | 'add'; path: string; value: unknown }
export type ProductAddBeforeResponse = Patch[]
export type ItemPricesResponse = Patch[]
export type CustomFeesResponse = Patch[]
export type TotalsExecuteResponse = Patch[]
export interface RuntimeParams {
  __ow_body?: string
  __ow_headers?: Record<string, string>
  __ow_method?: string
  PUBLIC_KEY?: string
  PUBLISH_PUBLIC_KEY?: string
  PREVIEW_PUBLIC_KEY?: string
  PREVIEW_ISSUER?: string
  PREVIEW_AUDIENCE?: string
  COMMERCE_STORE_ID?: string | number
  AIO_DB_REGION?: string
  AIO_RUNTIME_NAMESPACE?: string
  AIO_runtime_namespace?: string
  [key: string]: unknown
}
export interface ActionResponse {
  statusCode: number
  headers: Record<string, string>
  body: Patch[] | Record<string, unknown>
}
