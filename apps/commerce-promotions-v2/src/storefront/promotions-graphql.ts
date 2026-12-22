import { buildSchema, graphql, type GraphQLSchema } from 'graphql'
import {
  activeStorefrontPromotions, type CatalogRuleSource, type PromotionFilters, type PromotionType
} from './active-promotions'
import type { Snapshot } from '../types/rules'
import { snapshotForStoreView, type CompiledSnapshot } from '../cache/compile-snapshot'
import type { ProductFactsBySku } from '../engine/product-facts'
import { approachingCart, approachingPromotions, type ApproachingCartLine } from './approaching-promotions'

export const promotionsSchemaSource = /* GraphQL */ `
  "What a promotion gives."
  enum PromotionType { PERCENT_OFF AMOUNT_OFF SPEND_MORE_SAVE_MORE BUY_X_GET_Y FREE_SHIPPING CATALOG_PRICE }
  "Where the promotion applies: product prices, the cart, or shipping."
  enum PromotionScope { CATALOG CART SHIPPING }

  type Promotion {
    id: ID!
    "Merchant-facing promotion name."
    name: String!
    type: PromotionType!
    scope: PromotionScope!
    "Shopper-ready description, for example \\"20% off on orders of $100.00 or more\\"."
    summary: String!
    "Percent or amount for the benefit (amount or unit price for buy-X-get-Y amount rewards); null for tiered and free-shipping promotions."
    value: Float
    "Cart subtotal required, after other discounts for free shipping."
    minimumSubtotal: Float
    "Most the promotion takes off one order; null when unlimited."
    maximumDiscount: Float
    "Spend per step for promotions like \\"$10 off every $100\\" (value is the amount off per step)."
    stepAmount: Float
    currency: String!
    startsAt: String
    endsAt: String
    "True when every product qualifies."
    appliesToAllProducts: Boolean!
    skus: [String!]!
    categoryIds: [ID!]!
    "Products discounted by a buy-X-get-Y promotion when they differ from the qualifying products."
    rewardSkus: [String!]!
    "Empty means every customer group."
    customerGroupIds: [ID!]!
  }

  "A cart line as the storefront shows it."
  input CartLineInput {
    sku: String!
    quantity: Float!
    "Unit price the cart charges, in the store currency."
    price: Float!
  }
  input CartInput { items: [CartLineInput!]! }

  "A promotion the cart is close to earning."
  type ApproachingPromotion {
    promotion: Promotion!
    "Spend still needed, in the store currency; null for item-count promotions."
    amountNeeded: Float
    "Units still to add; null for spend promotions."
    itemsNeeded: Int
    "The product to add, for item-count promotions."
    sku: String
    "Shopper-ready message, for example \\"Spend $23.50 more for free shipping\\"."
    message: String!
  }

  type Query {
    """
    Automatic promotions live now. Coupon-only promotions are never listed. Filter for a customer group,
    a product (by SKU) or a category to build banners, badges and landing pages. Lists the promotions of
    \`storeViewCode\` (default: the request's Store header, then the app's own store view).
    """
    activePromotions(customerGroupId: ID, sku: String, categoryId: ID, types: [PromotionType!], storeViewCode: String): [Promotion!]!
    """
    Promotions this cart is close to earning, closest first, priced exactly as checkout prices them. Earned,
    coupon-only and individually targeted promotions are never listed. Responses are not cached.
    """
    approachingPromotions(cart: CartInput!, customerGroupId: ID, limit: Int, storeViewCode: String): [ApproachingPromotion!]!
  }
`

let schema: GraphQLSchema | undefined
export const MAX_QUERY_LENGTH = 10_000

export interface PromotionSources {
  snapshot: () => Promise<Pick<Snapshot, 'rules' | 'offers' | 'base_currency_code'>>
  catalog: () => Promise<{ rules: readonly CatalogRuleSource[]; websiteId: number } | undefined>
  /** The compiled publication checkout prices with; needed for approachingPromotions. */
  pricing?: () => Promise<CompiledSnapshot>
  /** Live categories and attributes for cart SKUs, when the publication needs them. */
  productFacts?: (snapshot: CompiledSnapshot, skus: readonly string[]) => Promise<ProductFactsBySku | undefined>
  /** Called when the response depends on the shopper's cart and must not be shared. */
  personalized?: () => void
  /** Store view code from the request (the Store header), when no storeViewCode argument is given. */
  storeViewCode?: string
  now?: () => number
}

/**
 * The publication as the requested store view sees it. Without a store view code, the app's own store view.
 * Undefined when the code is unknown or the view has no promotions from this app.
 */
async function scopedPricing(sources: PromotionSources, code: string | undefined) {
  const compiled = await sources.pricing!()
  const stores = compiled.data.stores
  const view = code ? stores?.find(value => value.code === code) : stores?.find(value => value.id === compiled.data.store_id)
  if (code && !view && (stores || code !== compiled.data.storefront?.storeCode)) return undefined
  const scoped = snapshotForStoreView(compiled, view?.id ?? compiled.data.store_id)
  return scoped && { scoped, websiteId: view?.websiteId }
}

/** Runs a storefront promotions query. Only the read-only Query type exists, so nothing can be changed. */
export async function executePromotionsQuery(
  source: string, variables: Record<string, unknown> | undefined, sources: PromotionSources
) {
  if (source.length > MAX_QUERY_LENGTH) return { errors: [{ message: 'Query is too large.' }] }
  schema ??= buildSchema(promotionsSchemaSource)
  const root = {
    activePromotions: async (args: { customerGroupId?: string; sku?: string; categoryId?: string; types?: PromotionType[]; storeViewCode?: string | null }) => {
      const code = args.storeViewCode ?? sources.storeViewCode
      const [resolved, catalogRules] = await Promise.all([
        sources.pricing ? scopedPricing(sources, code ?? undefined) : sources.snapshot().then(data => ({ data, websiteId: undefined })),
        sources.catalog()
      ])
      if (!resolved) return []
      const snapshot = 'scoped' in resolved ? resolved.scoped.data : resolved.data
      const catalog = catalogRules && { ...catalogRules, websiteId: resolved.websiteId ?? catalogRules.websiteId }
      const filters: PromotionFilters = {
        ...args.customerGroupId != null ? { customerGroupId: String(args.customerGroupId) } : {},
        ...args.sku != null ? { sku: args.sku } : {},
        ...args.categoryId != null ? { categoryId: String(args.categoryId) } : {},
        ...args.types?.length ? { types: args.types } : {}
      }
      return activeStorefrontPromotions(snapshot, (sources.now ?? Date.now)(), filters, catalog)
    },
    approachingPromotions: async (args: { cart: { items: ApproachingCartLine[] }; customerGroupId?: string | null; limit?: number | null; storeViewCode?: string | null }) => {
      sources.personalized?.()
      if (!sources.pricing) throw new Error('Approaching promotions are not available here.')
      const items = args.cart.items
      approachingCart(items)
      const resolved = await scopedPricing(sources, (args.storeViewCode ?? sources.storeViewCode) ?? undefined)
      if (!resolved) return []
      const snapshot = resolved.scoped
      const products = await sources.productFacts?.(snapshot, [...new Set(items.map(item => item.sku))])
      const list = approachingPromotions(snapshot, items, {
        time: (sources.now ?? Date.now)(), ...products ? { products } : {},
        ...args.customerGroupId != null ? { customerGroupId: String(args.customerGroupId) } : {}
      })
      return args.limit != null && args.limit >= 0 ? list.slice(0, args.limit) : list
    }
  }
  return graphql({ schema, source, rootValue: root, variableValues: variables })
}
