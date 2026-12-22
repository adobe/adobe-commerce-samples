import { AppError } from '../errors'
import type { EvaluationContext } from '../runtime/webhook'

export type AttributeValue = string | number | boolean
/** What checkout knows about a cart product beyond its SKU, price and quantity. */
export interface ProductFacts {
  /** Referenced category IDs this product is directly assigned to. */
  readonly categoryIds: readonly string[]
  readonly attributes: Readonly<Record<string, AttributeValue>>
}
export type ProductFactsBySku = ReadonlyMap<string, ProductFacts>

/** Authenticated subscription facts attached to a cart or renewal line (enabler for S1-S7). */
export interface VerifiedSubscriptionFacts {
  readonly isSubscription: boolean
  readonly subscriptionId?: string
  readonly planId?: string
  readonly cycleNumber?: number
  readonly subscriberSince?: string
  readonly renewalCycleId?: string
}

/** Unified per-line facts available to promotion evaluation, coupons, order guard, and preview. */
export interface LineContext {
  readonly product: ProductFacts
  readonly subscription?: VerifiedSubscriptionFacts
}

/** What the published promotions need to know about cart products. */
export interface ProductLookupNeeds {
  readonly categoryIds: readonly string[]
  readonly attributes: boolean
}

export function productLookupNeeded(needs: ProductLookupNeeds): boolean {
  return needs.categoryIds.length > 0 || needs.attributes
}

const NO_FACTS: ProductFacts = Object.freeze({ categoryIds: Object.freeze([]), attributes: Object.freeze({}) })

/** A cart line's SKU and, for configurable products, the parent product's SKU. */
export interface LineProduct { readonly sku: string; readonly parent_sku?: string | null }

/** SKUs to look up for cart lines: each line's own SKU and its parent's, when known. */
export const lineSkus = (lines: readonly LineProduct[]) => lines.flatMap(line => line.parent_sku ? [line.sku, line.parent_sku] : [line.sku])

/**
 * Product facts for a cart line. A configurable line carries the child SKU, which Catalog Service does not
 * return, and the parent's SKU when Commerce supplies it: the line gets the parent's categories as well
 * as its own, and child attributes override the parent's. Throws if promotions need facts that were not
 * looked up first.
 */
export function productFactsFor(context: Pick<EvaluationContext, 'snapshot' | 'products'>, line: string | LineProduct): ProductFacts {
  if (!productLookupNeeded(context.snapshot.lookup)) return NO_FACTS
  if (!context.products) throw new AppError('PRODUCT_FACTS_NOT_LOADED')
  const { sku, parent_sku: parent } = typeof line === 'string' ? { sku: line, parent_sku: undefined } : line
  const own = context.products.get(sku) ?? NO_FACTS
  const inherited = parent && parent !== sku ? context.products.get(parent) : undefined
  if (!inherited) return own
  return {
    categoryIds: [...new Set([...inherited.categoryIds, ...own.categoryIds])],
    attributes: { ...inherited.attributes, ...own.attributes }
  }
}
